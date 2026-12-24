import { describe, expect, it } from 'vitest';
import { stretch } from './stretch';

const RATE = 48_000;
const tone = (hz: number, seconds: number) => Float32Array.from({ length: seconds * RATE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE));
const cycles = (x: Float32Array) => {
  let n = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1]! < 0 && x[i]! >= 0) n++;
  return n;
};
const rms = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);

describe('stretch', () => {
  it.each([0.25, 0.5, 1.5, 2, 4, 8])('at %s× keeps the pitch and the level', (speed) => {
    const count = RATE / 2;
    const [out] = stretch([tone(220, 0.5 * speed)], count, speed);
    expect(out!.length).toBe(count);
    expect(cycles(out!)).toBeGreaterThanOrEqual(108);
    expect(cycles(out!)).toBeLessThanOrEqual(111);
    expect(rms(out!.subarray(4800, count - 4800))).toBeCloseTo(0.3536, 1);
  });

  it('keeps sounds where they were, in the new time, on both channels', () => {
    const x = new Float32Array(RATE * 2);
    x.set(tone(440, 0.2), RATE); // from second 1
    const [l, r] = stretch([x, x.map((v) => v / 2)], RATE, 2);
    const first = l!.findIndex((v) => Math.abs(v) > 0.05) / RATE;
    expect(Math.abs(first - 0.5)).toBeLessThan(0.025);
    expect(r![24_600]).toBeCloseTo(l![24_600]! / 2, 5);
  });

  it('is silent without sound', () => expect(stretch([new Float32Array(0)], 10, 2)[0]).toEqual(new Float32Array(10)));
});
