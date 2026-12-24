import type { Ticks } from '@momotombo/timing';
import type { MusicTrack } from './types';

/** Moment of the song heard at timeline time `t`; past its end (`length`) the song starts over. */
export function musicTimeAt(music: MusicTrack, t: Ticks, length: Ticks = music.duration): Ticks {
  return (music.start + Math.max(0, t)) % length;
}

/**
 * Level of the music at timeline time `t` of a timeline of length `end`: its volume, its fades and
 * the drop under the voice. `voice` is how much it gives way there, 0 to 1. The preview and the
 * export both use it.
 */
export function musicGainAt(music: MusicTrack, t: Ticks, end: Ticks, voice: number): number {
  if (music.muted || t < 0 || t >= end) return 0;
  const fadeIn = music.fadeIn > 0 ? Math.min(1, t / music.fadeIn) : 1;
  const fadeOut = music.fadeOut > 0 ? Math.min(1, (end - t) / music.fadeOut) : 1;
  const duck = music.duck.enabled ? 10 ** ((-music.duck.amountDb * voice) / 20) : 1;
  return music.gain * fadeIn * fadeOut * duck;
}
