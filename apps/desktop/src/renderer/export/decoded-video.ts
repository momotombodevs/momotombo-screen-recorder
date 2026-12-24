import { ByteReader, indexVideo, type VideoIndex, type VideoSample } from '@momotombo/media-web';

/** Pictures decoded ahead of the one asked for. */
const READY = 6;
/** Pictures handed to the decoder and not yet taken by it. */
const QUEUED = 6;
/** Jumping to a later key frame resets the decoder, so a short way is decoded instead. */
const JUMP = 30;
const READ_AHEAD = 4 * 1024 * 1024;
const WAIT_MS = 8000;

/**
 * Reads a video file front to back with a WebCodecs decoder, for readers that ask for times in
 * order (an export). `at` answers with the very picture a player shows at that time, or throws:
 * a file it cannot read exactly must be read another way.
 */
export class DecodedVideo {
  private ready: VideoFrame[] = [];
  private current: VideoFrame | null = null;
  private next = 0;
  private flushed = false;
  /** Goes up on every restart, so work begun before it is recognised as stale. */
  private run = 0;
  private feeding = false;
  private error: Error | null = null;
  private closed = false;
  private wake: () => void = () => undefined;
  private indexing: Promise<void> = Promise.resolve();
  /** The samples in the order they are shown (the same list unless the codec reorders pictures). */
  private readonly shown: VideoSample[];
  private readonly decoder: VideoDecoder;

  private constructor(
    private readonly index: VideoIndex,
    private readonly data: ByteReader,
    private readonly config: VideoDecoderConfig,
    private readonly signal?: AbortSignal,
  ) {
    const { samples } = index;
    const inOrder = samples.every((s, i) => i === 0 || s.time >= samples[i - 1]!.time);
    this.shown = inOrder ? samples : [...samples].sort((a, b) => a.time - b.time);
    this.decoder = new VideoDecoder({
      output: (frame) => {
        if (this.closed) {
          frame.close();
          return;
        }
        this.ready.push(frame);
        this.wake();
      },
      error: (e) => this.fail(e),
    });
    this.decoder.addEventListener('dequeue', () => void this.feed());
    this.decoder.configure(config);
  }

  /** `opaque`: the caller knows the pictures have no see-through parts, whatever the file says. */
  static async open(url: string, { opaque = false, signal }: { opaque?: boolean; signal?: AbortSignal } = {}): Promise<DecodedVideo> {
    const read = async (start: number, end: number) => {
      const res = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal });
      if (res.status !== 206) throw new Error(`media request failed (${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    };
    const whole = await fetch(url, { signal });
    const size = Number(whole.headers.get('Content-Length'));
    await whole.body?.cancel();
    if (!whole.ok || !(size > 0)) throw new Error(`media request failed (${whole.status})`);
    const index = await indexVideo(read, size);
    if (index.alpha && !opaque) throw new Error('transparency');
    const { codec, description, width, height, color } = index;
    const config: VideoDecoderConfig = {
      codec,
      codedWidth: width,
      codedHeight: height,
      ...(description ? { description } : {}),
      ...(color ? { colorSpace: color as VideoColorSpaceInit } : {}),
    };
    if (!(await VideoDecoder.isConfigSupported(config)).supported) throw new Error(`no decoder for ${codec}`);
    return new DecodedVideo(index, new ByteReader(read, size, READ_AHEAD), config, signal);
  }

  /** The picture shown at `seconds`. It belongs to this object and lasts until the next call. */
  async at(seconds: number): Promise<VideoFrame> {
    // Players keep whole microseconds and drop the rest.
    const time = Math.trunc(seconds * 1e6);
    await this.extend(time);
    const wanted = lastAtOrBefore(this.shown, time) ?? this.shown[0]!;
    if (this.current?.timestamp === wanted.time) return this.current;
    this.seek(wanted);
    const deadline = performance.now() + WAIT_MS;
    for (;;) {
      if (this.error) throw this.error;
      while (this.ready[0] && this.ready[0].timestamp < wanted.time) this.ready.shift()!.close();
      const frame = this.ready[0];
      if (frame) {
        // The decoder left the picture out: any other one would be wrong.
        if (frame.timestamp !== wanted.time) throw new Error(`picture ${wanted.time} missing`);
        this.ready.shift();
        this.current?.close();
        this.current = frame;
        void this.feed();
        return frame;
      }
      if (this.flushed) throw new Error(`picture ${wanted.time} missing at the end`);
      void this.feed();
      if (!this.error) await this.change(deadline - performance.now());
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.run++;
    this.dropPictures();
    if (this.decoder.state !== 'closed') this.decoder.close();
    this.wake();
  }

  /** Makes sure decoding goes on from a place that still leads to `wanted`. */
  private seek(wanted: VideoSample): void {
    const { samples } = this.index;
    const passed = this.ready[0] ?? this.current;
    const back = passed !== null && passed !== undefined && passed.timestamp > wanted.time;
    let key = -1;
    if (back) {
      for (let i = Math.min(samples.length, this.next) - 1; i >= 0 && key < 0; i--) {
        if (samples[i]!.key && samples[i]!.time <= wanted.time) key = i;
      }
      this.restart(Math.max(0, key));
      return;
    }
    // Codecs that reorder pictures do it within far less than a second.
    for (let i = this.next; i < samples.length && samples[i]!.time <= wanted.time + 1e6; i++) {
      if (samples[i]!.key && samples[i]!.time <= wanted.time) key = i;
    }
    if (key > this.next + JUMP) this.restart(key);
  }

  private restart(from: number): void {
    this.run++;
    this.dropPictures();
    this.decoder.reset();
    this.decoder.configure(this.config);
    this.next = from;
    this.flushed = false;
  }

  private dropPictures(): void {
    for (const f of this.ready) f.close();
    this.ready = [];
    this.current?.close();
    this.current = null;
  }

  private extend(time: number): Promise<void> {
    this.indexing = this.indexing.then(() => this.index.extend(time));
    return this.indexing;
  }

  /** Keeps the decoder busy; one loop at a time. */
  private async feed(): Promise<void> {
    if (this.feeding) return;
    this.feeding = true;
    try {
      while (!this.closed && !this.error && !this.flushed && this.ready.length < READY && this.decoder.decodeQueueSize < QUEUED) {
        const { samples } = this.index;
        if (this.next >= samples.length) await this.extend(samples.at(-1)!.time);
        const run = this.run;
        const sample = samples[this.next];
        if (!sample) {
          await this.decoder.flush().catch((e: unknown) => {
            // reset() and close() reject a flush under way.
            if (run === this.run) throw e;
          });
          if (run === this.run) {
            this.flushed = true;
            this.wake();
          }
          continue;
        }
        const data = await this.data.bytes(sample.offset, sample.size);
        if (run !== this.run) continue;
        this.decoder.decode(new EncodedVideoChunk({ type: sample.key ? 'key' : 'delta', timestamp: sample.time, data }));
        this.next++;
      }
    } catch (e) {
      this.fail(e);
    } finally {
      this.feeding = false;
    }
  }

  private fail(e: unknown): void {
    this.error ??= e instanceof Error ? e : new Error(String(e));
    this.wake();
  }

  /** Resolves when a picture, the end or an error arrives. */
  private change(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = (err?: Error) => {
        clearTimeout(timer);
        this.signal?.removeEventListener('abort', onAbort);
        this.wake = () => undefined;
        if (err) reject(err);
        else resolve();
      };
      const onAbort = () => done(new DOMException('aborted', 'AbortError'));
      const timer = setTimeout(() => done(new Error('decoder timeout')), Math.max(0, ms));
      this.wake = () => done();
      if (this.signal?.aborted) onAbort();
      else this.signal?.addEventListener('abort', onAbort);
    });
  }
}

/** Last sample whose time is at or before `time`, in a list sorted by time. */
export function lastAtOrBefore(sorted: readonly VideoSample[], time: number): VideoSample | undefined {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]!.time <= time) lo = mid + 1;
    else hi = mid;
  }
  return sorted[lo - 1];
}
