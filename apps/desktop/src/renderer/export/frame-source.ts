import type { FrameSource, FrameSources } from '@momotombo/compositor';
import type { RenderPlan, Project } from '@momotombo/project-model';
import { TICKS_PER_SECOND } from '@momotombo/timing';
import { t } from '../i18n';
import { probe } from '../perf-probe';
import { PICTURE_SLACK } from '../playback/picture-time';
import { DecodedVideo } from './decoded-video';

const MEDIA_WAIT_MS = 8000;

/** A source frame could not be read; the export stops instead of drawing a frame without it. */
class MediaReadError extends Error {
  override name = 'MediaReadError';
}

/** A decoded picture of a recording and its size as a player shows it. */
export interface SourceFrame {
  image: FrameSource;
  width: number;
  height: number;
}

/**
 * The pictures of a project's video files by time. A picture is valid until the next one of the
 * same file is asked for.
 *
 * `inOrder` is for a reader that walks the timeline, like an export: files are decoded front to
 * back, many times faster than seeking a player to every picture. A file that cannot be read that
 * way with the same result goes on with the player, from the picture that failed.
 */
export class ExportMedia {
  private els = new Map<string, HTMLVideoElement>();
  private decoded = new Map<string, Promise<DecodedVideo | null>>();
  private shown = new WeakSet<HTMLVideoElement>();
  private reasons = new Map<string, string>();
  private disposed = false;
  private readonly signal?: AbortSignal;
  private readonly inOrder: boolean;

  constructor(
    private readonly mediaBase: string,
    o: { signal?: AbortSignal; inOrder?: boolean } = {},
  ) {
    this.signal = o.signal;
    this.inOrder = o.inOrder ?? false;
  }

  /** The screen and camera pictures `plan` draws, for Compositor.render. */
  async sourcesFor(project: Project, plan: RenderPlan): Promise<FrameSources> {
    const rec = plan.recordingId ? project.recordings[plan.recordingId] : undefined;
    // The app's own recorder films screens and cameras; an imported video may be see-through.
    const opaque = !!rec && rec.capture.backend !== 'import';
    const read = async (file: string | undefined, at: { mediaTime: number } | null | undefined) =>
      file && at ? this.frameAt(file, at.mediaTime / TICKS_PER_SECOND + PICTURE_SLACK, opaque) : null;
    const [screen, camera] = await Promise.all([read(rec?.sources.screen?.file, plan.screen), read(rec?.sources.camera?.file, plan.camera)]);
    return { screen: screen?.image, screenSize: screen ?? undefined, camera: camera?.image, cameraSize: camera ?? undefined };
  }

  /**
   * The picture of `file` at `seconds`. A timeout or media error is retried once on a fresh
   * player; after that it throws a MediaReadError naming the file.
   */
  async frameAt(file: string, seconds: number, opaque = false): Promise<SourceFrame> {
    return retryOnce(
      () => this.tryFrameAt(file, seconds, opaque),
      () => this.drop(file),
      (e) => {
        if (isAbort(e)) return e;
        const name = file.split('/').pop() ?? file;
        return new MediaReadError(t('No se pudo leer el video {file}. Puede estar dañado o faltar.', { file: name }));
      },
    );
  }

  /** Why `file` is read with the player although this reader goes in order; null while it is decoded. */
  whyPlayer(file: string): string | null {
    return this.reasons.get(file) ?? null;
  }

  dispose(): void {
    this.disposed = true;
    for (const d of this.decoded.values())
      void d.then(
        (v) => v?.close(),
        () => undefined,
      );
    this.decoded.clear();
    for (const file of [...this.els.keys()]) this.drop(file);
  }

  private url(file: string): string {
    return this.mediaBase + file.split('/').map(encodeURIComponent).join('/');
  }

  private async tryFrameAt(file: string, seconds: number, opaque: boolean): Promise<SourceFrame> {
    const v = this.el(file);
    if (v.error) throw new Error(v.error.message || `media error ${v.error.code}`);
    if (v.readyState < 1) await waitFor(v, 'loadedmetadata', MEDIA_WAIT_MS, this.signal);
    const target = Math.max(0, Math.min(seconds, (Number.isFinite(v.duration) ? v.duration : seconds) - 0.001));
    const decoded = await this.decodedAt(file, Math.max(0, seconds), opaque, v);
    probe.count(decoded ? 'source-decoded' : 'source-player');
    return decoded ?? this.seekTo(v, target);
  }

  private async decodedAt(file: string, target: number, opaque: boolean, player: HTMLVideoElement): Promise<SourceFrame | null> {
    if (!this.inOrder) return null;
    let opening = this.decoded.get(file);
    if (!opening) {
      opening = DecodedVideo.open(this.url(file), { opaque, signal: this.signal }).catch((e: unknown) => this.giveUp(file, e));
      this.decoded.set(file, opening);
    }
    const video = await opening;
    if (this.disposed) {
      video?.close();
      throw abortError();
    }
    if (!video) return null;
    try {
      const image = await video.at(target);
      const { displayWidth: width, displayHeight: height } = image;
      if (width !== player.videoWidth || height !== player.videoHeight) throw new Error(`size ${width}×${height}`);
      return { image, width, height };
    } catch (e) {
      video.close();
      this.decoded.set(file, Promise.resolve(this.giveUp(file, e)));
      return null;
    }
  }

  /** Notes why a file is read with the player from now on; an abort is passed on. */
  private giveUp(file: string, e: unknown): null {
    if (this.signal?.aborted || isAbort(e)) throw abortError();
    this.reasons.set(file, (e as Error).message);
    return null;
  }

  private async seekTo(v: HTMLVideoElement, target: number): Promise<SourceFrame> {
    // A player that has not been moved yet may have its first picture decoded but not on show (black).
    const first = !this.shown.has(v);
    if (first || Math.abs(v.currentTime - target) > 0.0005 || v.readyState < 2) {
      const done = waitFor(v, 'seeked', MEDIA_WAIT_MS, this.signal);
      v.preload = 'auto';
      v.currentTime = target;
      await done;
    }
    if (v.readyState < 2) throw new Error('frame not decoded');
    this.shown.add(v);
    return { image: v, width: v.videoWidth, height: v.videoHeight };
  }

  private el(file: string): HTMLVideoElement {
    let v = this.els.get(file);
    if (!v) {
      v = document.createElement('video');
      v.crossOrigin = 'anonymous';
      v.muted = true;
      v.preload = this.inOrder ? 'metadata' : 'auto';
      v.src = this.url(file);
      this.els.set(file, v);
    }
    return v;
  }

  private drop(file: string): void {
    const v = this.els.get(file);
    if (!v) return;
    v.removeAttribute('src');
    v.load();
    this.els.delete(file);
  }
}

export const isAbort = (e: unknown): boolean => (e as Error | null)?.name === 'AbortError';
export const abortError = () => new DOMException(t('Cancelado'), 'AbortError');

/** Runs `attempt`; on failure calls `reset` and tries once more, then throws `wrap(error)`. Aborts are never retried. */
export async function retryOnce<T>(attempt: () => Promise<T>, reset: () => void, wrap: (e: unknown) => unknown): Promise<T> {
  try {
    return await attempt();
  } catch (e) {
    if (isAbort(e)) throw e;
    reset();
  }
  try {
    return await attempt();
  } catch (e) {
    throw wrap(e);
  }
}

/** Resolves on `event`; rejects on timeout, a media error or abort. */
function waitFor(el: HTMLMediaElement, event: string, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const done = (err?: unknown) => {
      clearTimeout(timer);
      el.removeEventListener(event, onEvent);
      el.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };
    const onEvent = () => done();
    const onError = () => done(new Error(el.error?.message || `media error ${el.error?.code ?? ''}`));
    const onAbort = () => done(abortError());
    const timer = setTimeout(() => done(new Error(`${event} timeout`)), ms);
    el.addEventListener(event, onEvent);
    el.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort);
  });
}
