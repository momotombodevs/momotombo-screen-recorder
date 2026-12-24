import { describe, expect, it } from 'vitest';
import { secondsToTicks as sec } from '@momotombo/timing';
import { addRecording, createProject, cutEffectAt, layoutSegments, parseProject, serializeProject, setCutTransition, splitAt } from './index';
import type { CutTransition, Project, Recording, Segment } from './types';

const clip = (id: string, start: number, end: number, transitionIn?: CutTransition): Segment =>
  ({ id, recordingId: 'r1', sourceStart: sec(start), sourceEnd: sec(end), ...(transitionIn && { transitionIn }) }) as Segment;
const fade = (seconds: number): CutTransition => ({ kind: 'fade', duration: sec(seconds) });
const at = (segments: Segment[], index: number, t: number) => cutEffectAt(layoutSegments({ sequence: { segments } } as unknown as Project), index, sec(t));

describe('transitions at a cut', () => {
  it('covers the end of one section and the start of the next, and nothing else', () => {
    const cut = [clip('a', 0, 4), clip('b', 6, 10, fade(1))];
    expect(at(cut, 0, 3.4)).toBeNull();
    expect(at(cut, 0, 3.75)!.tint.amount).toBeCloseTo(0.5, 5);
    expect(at(cut, 1, 4)!.tint.amount).toBeCloseTo(1, 5);
    expect(at(cut, 1, 4.25)!.tint.amount).toBeCloseTo(0.5, 5);
    expect(at(cut, 1, 4.6)).toBeNull();
  });

  it('does nothing on the first section', () => {
    expect(at([clip('a', 0, 4, fade(1)), clip('b', 4, 8)], 0, 0)).toBeNull();
  });

  it('fits in a section shorter than itself, with one on each side', () => {
    const cuts = [clip('a', 0, 4), clip('b', 4, 4.4, fade(2)), clip('c', 5, 9, fade(2))];
    expect(at(cuts, 0, 3.7)).toBeNull();
    expect(at(cuts, 1, 4.1)!.tint.amount).toBeCloseTo(0.5, 5);
    expect(at(cuts, 1, 4.3)!.tint.amount).toBeCloseTo(0.5, 5);
  });

  it('goes the same way on both sides of the cut', () => {
    const cut = [clip('a', 0, 4), clip('b', 4, 8, { kind: 'slide', duration: sec(1) })];
    expect(at(cut, 0, 3.9)!.shift).toBeGreaterThan(0);
    expect(at(cut, 1, 4.1)!.shift).toBeLessThan(0);
  });

  it('stays at its cut when the section is split, and is saved', () => {
    const rec = {
      id: 'r1',
      createdAt: '2026-01-01T00:00:00.000Z',
      duration: sec(20),
      sources: {},
      capture: {
        backend: 'web',
        platform: 'test',
        target: { kind: 'display', label: '', bounds: { x: 0, y: 0, w: 1440, h: 900 }, scaleFactor: 2 },
        cursorInFrames: false,
        hasClicks: false,
      },
      syncOffsets: {},
      markers: [],
    } as Recording;
    let p = splitAt(addRecording(createProject('p'), rec), sec(5));
    p = splitAt(setCutTransition(p, p.sequence.segments[1]!.id, fade(9)), sec(10));
    const saved = parseProject(JSON.parse(serializeProject(p)));
    expect(saved.sequence.segments.map((s) => s.transitionIn?.duration)).toEqual([undefined, sec(3), undefined]);
    expect(setCutTransition(p, p.sequence.segments[1]!.id, null).sequence.segments[1]).not.toHaveProperty('transitionIn');
  });
});
