/** Length of a grain and of its overlap with the next one, in samples at 48 kHz (21 and 11 ms). */
const GRAIN = 1024;
const HOP = GRAIN / 2;
/** How far a grain may move from its place to line up with the sound before it (±8 ms: one cycle of a 60 Hz voice). */
const SEARCH = 400;
const COARSE = 8;

const RISE = Float32Array.from({ length: HOP }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / HOP));

/** Difference between the sound at `a` and at `b`; smaller is more alike. */
function mismatch(x: Float32Array, a: number, b: number, step: number): number {
  let dot = 0;
  let ea = 1e-9;
  let eb = 1e-9;
  for (let i = 0; i < HOP; i += step) {
    const u = x[a + i] ?? 0;
    const v = x[b + i] ?? 0;
    dot += u * v;
    ea += u * u;
    eb += v * v;
  }
  return -dot / Math.sqrt(ea * eb);
}

/**
 * Plays `channels` `speed` times faster in `count` samples without changing the pitch, as a media
 * element does when its rate changes (WSOLA). All channels move together, so a stereo image stays.
 */
export function stretch(channels: readonly Float32Array[], count: number, speed: number): Float32Array[] {
  const length = channels[0]?.length ?? 0;
  const out = channels.map(() => new Float32Array(count));
  if (length === 0 || count === 0) return out;
  let mono = channels[0]!;
  if (channels.length > 1) {
    mono = new Float32Array(length);
    for (const c of channels) for (let i = 0; i < length; i++) mono[i]! += c[i]!;
  }
  const last = Math.max(0, length - GRAIN); // a whole grain is left there, so the end does not run dry
  let from = 0;
  for (let at = 0; at < count; at += HOP) {
    if (at > 0) {
      const natural = from + HOP; // what would follow if nothing were skipped
      const place = Math.min(last, Math.round(at * speed));
      let best = place;
      let score = Infinity;
      const consider = (candidate: number, step: number) => {
        if (candidate < 0 || candidate > last) return;
        const s = mismatch(mono, natural, candidate, step);
        if (s < score) {
          score = s;
          best = candidate;
        }
      };
      for (let d = -SEARCH; d <= SEARCH; d += COARSE) consider(place + d, 4);
      const near = best;
      score = Infinity;
      for (let d = -COARSE; d <= COARSE; d++) consider(near + d, 2);
      channels.forEach((c, n) => {
        const o = out[n]!;
        // The grain before fades out while this one fades in.
        for (let i = 0; i < HOP && at + i < count; i++) o[at + i] = (c[natural + i] ?? 0) * (1 - RISE[i]!) + (c[best + i] ?? 0) * RISE[i]!;
      });
      from = best;
    } else {
      channels.forEach((c, n) => out[n]!.set(c.subarray(0, Math.min(HOP, count))));
    }
  }
  return out;
}
