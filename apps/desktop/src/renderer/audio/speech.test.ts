import { describe, expect, it } from 'vitest';
import { SPEECH_RATE, curveAt, speechCurve, speechRuns } from './speech';

/** Levels in dB, given as [seconds, dB] stretches. */
const track = (...parts: [number, number][]) => Float32Array.from(parts.flatMap(([s, db]) => Array<number>(Math.round(s * SPEECH_RATE)).fill(10 ** (db / 20))));

describe('speech', () => {
  it('finds sentences over the noise of the room, whatever their level', () => {
    for (const voice of [-12, -28]) expect(speechRuns(track([1, -58], [2, voice], [3, -58]))).toEqual([[100, 300]]);
    expect(speechRuns(track([5, -58]))).toEqual([]);
    expect(speechRuns(new Float32Array(0))).toEqual([]);
  });

  it('keeps a sentence together over a breath and leaves out a key press', () => {
    expect(speechRuns(track([1, -20], [0.6, -70], [1, -20]))).toEqual([[0, 260]]);
    expect(speechRuns(track([1, -20], [1.5, -70], [0.03, -15], [1.5, -70], [1, -20]))).toEqual([
      [0, 100],
      [403, 503],
    ]);
  });

  it('is fully down when the voice starts and back up a second after it ends', () => {
    const c = speechCurve(track([2, -90], [1, -20], [3, -90]));
    expect([1.7, 2, 2.9, 3.15, 4.1].map((s) => curveAt(c, s))).toEqual([0, 1, 1, 1, 0]);
    expect(curveAt(c, 3.6)).toBeCloseTo(0.5);
    expect(curveAt(null, 1)).toBe(0);
  });
});
