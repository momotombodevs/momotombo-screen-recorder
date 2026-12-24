import { musicGainAt, musicTimeAt, type MusicTrack, type Project } from '@momotombo/project-model';
import { TICKS_PER_SECOND, secondsToTicks, type Ticks } from '@momotombo/timing';
import type { PreviewAudio } from '../audio/preview-audio';

const IN_SYNC = 0.06; // s
const FAR_OFF = 0.35; // s; beyond this the song is put back in place instead of nudged
const RESEEK_EVERY = 1500; // ms
const NUDGE = 0.03;

/**
 * The song of the preview. It follows the timeline clock and never leads it, and it plays on
 * through cuts, where the clock waits a moment for the next clip.
 */
export class MusicPlayer {
  private el: HTMLAudioElement | null = null;
  private file: string | null = null;
  private lastSeek = 0;

  constructor(
    private readonly mediaBase: string,
    private readonly audio: PreviewAudio,
  ) {}

  sync(project: Project): void {
    const file = project.music?.file ?? null;
    if (file === this.file) return;
    this.dispose();
    this.file = file;
    if (!file) return;
    const el = document.createElement('audio');
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.loop = true;
    el.src = this.mediaBase + file.split('/').map(encodeURIComponent).join('/');
    this.audio.attachMusic(el);
    this.el = el;
  }

  /** One step of playback at timeline time `t`; `waiting` while the clock has not started yet. */
  follow(music: MusicTrack | null, t: Ticks, end: Ticks, voice: number, waiting: boolean, now: number): void {
    const el = this.el;
    if (!el || !music || el.readyState < 1) return;
    this.audio.setMusicGain(el, musicGainAt(music, t, end, voice));
    const length = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : music.duration / TICKS_PER_SECOND;
    const want = musicTimeAt(music, t, secondsToTicks(length)) / TICKS_PER_SECOND;
    if (el.paused) {
      if (waiting) return;
      this.seek(el, want, now);
      void el.play().catch(() => undefined);
      return;
    }
    if (el.seeking || el.readyState < 2) return;
    const heard = el.currentTime - this.audio.latency(el) - want;
    const off = heard - Math.round(heard / length) * length; // around the point where the song starts over
    if (Math.abs(off) > FAR_OFF) {
      if (now - this.lastSeek > RESEEK_EVERY) this.seek(el, want, now);
      return;
    }
    const rate = Math.abs(off) < IN_SYNC ? 1 : 1 - Math.sign(off) * NUDGE;
    if (el.playbackRate !== rate) el.playbackRate = rate;
  }

  pause(): void {
    if (this.el && !this.el.paused) this.el.pause();
  }

  dispose(): void {
    const el = this.el;
    this.el = null;
    this.file = null;
    if (!el) return;
    this.audio.release(el);
    el.pause();
    el.removeAttribute('src');
    el.load();
  }

  private seek(el: HTMLAudioElement, to: number, now: number): void {
    this.lastSeek = now;
    el.playbackRate = 1;
    el.currentTime = to;
  }
}
