import { describe, expect, it } from 'vitest';
import { lastAtOrBefore } from './decoded-video';

describe('lastAtOrBefore', () => {
  const samples = [0, 33, 67, 67, 500].map((time) => ({ time, offset: 0, size: 1, key: false }));
  it.each([
    [-1, undefined],
    [0, 0],
    [32, 0],
    [33, 33],
    [499, 67],
    [9999, 500],
  ])('at %i shows the picture of %s', (time, shown) => {
    expect(lastAtOrBefore(samples, time)?.time).toBe(shown);
  });
});
