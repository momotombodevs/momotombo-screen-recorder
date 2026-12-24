/** Points per second of the levels and of the curve. */
export const SPEECH_RATE = 100;

const FLOOR_DB = -50; // quieter than this is a room, not a voice
const BELOW_VOICE_DB = 20; // sound this far under the voice's own level is not the voice
const CLICK = 0.08; // s; a shorter sound is a click or a key, not a word
const WORD_GAP = 0.15;
const BREATH = 0.8; // a pause shorter than this stays inside the sentence
const LOWER = 0.25; // the music is down when the first word starts
const HOLD = 0.2;
const RAISE = 0.8;

const smooth = (x: number) => x * x * (3 - 2 * x);

/** Runs of speech in RMS levels, as [from, to) positions. */
export function speechRuns(levels: Float32Array): [number, number][] {
  const db = Array.from(levels, (v) => 20 * Math.log10(Math.max(v, 1e-9)));
  const loud = db.filter((v) => v > FLOOR_DB).sort((a, b) => a - b);
  if (loud.length === 0) return [];
  const threshold = Math.max(FLOOR_DB, loud[Math.floor(loud.length * 0.9)]! - BELOW_VOICE_DB);
  const runs: [number, number][] = [];
  db.forEach((v, i) => {
    if (v <= threshold) return;
    const last = runs.at(-1);
    if (last && i - last[1] <= WORD_GAP * SPEECH_RATE) last[1] = i + 1;
    else runs.push([i, i + 1]);
  });
  const joined: [number, number][] = [];
  for (const run of runs) {
    if (run[1] - run[0] < CLICK * SPEECH_RATE) continue;
    const last = joined.at(-1);
    if (last && run[0] - last[1] <= BREATH * SPEECH_RATE) last[1] = run[1];
    else joined.push(run);
  }
  return joined;
}

/**
 * How much the music gives way at each moment, 0 to 1. The whole track is known, so the music is
 * already down when a sentence starts and comes back slowly after it.
 */
export function speechCurve(levels: Float32Array, out = new Float32Array(levels.length)): Float32Array {
  for (const [from, to] of speechRuns(levels)) {
    const first = Math.max(0, Math.floor(from - LOWER * SPEECH_RATE));
    const last = Math.min(out.length, Math.ceil(to + (HOLD + RAISE) * SPEECH_RATE));
    for (let i = first; i < last; i++) {
      const before = (from - i) / (LOWER * SPEECH_RATE);
      const after = ((i - to) / SPEECH_RATE - HOLD) / RAISE;
      out[i] = Math.max(out[i]!, smooth(Math.min(1, Math.max(0, 1 - Math.max(before, after)))));
    }
  }
  return out;
}

/** The curve at `seconds`, between its points. */
export function curveAt(curve: Float32Array | null, seconds: number): number {
  if (!curve || curve.length === 0) return 0;
  const x = Math.min(curve.length - 1, Math.max(0, seconds * SPEECH_RATE));
  const i = Math.floor(x);
  const a = curve[i]!;
  return a + (curve[Math.min(i + 1, curve.length - 1)]! - a) * (x - i);
}
