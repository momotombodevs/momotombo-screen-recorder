import { describe, expect, it } from 'vitest';
import { secondsToTicks as sec } from '@momotombo/timing';
import {
  addRecording,
  createProject,
  itemTimelineRanges,
  laneRange,
  layoutSegments,
  parseProject,
  removeTimelineRange,
  sequenceDuration,
  serializeProject,
  setSegmentSpeed,
  sourceToTimeline,
  splitAt,
  timelineToSource,
  trimSegment,
  type Project,
  type Recording,
} from './index';

const rec: Recording = {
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
};

/** 0–5 as recorded, 5–15 at `speed`, 15–20 as recorded. */
function fast(speed: number): Project {
  const p = splitAt(splitAt(addRecording(createProject('p'), rec), sec(5)), sec(15));
  return setSegmentSpeed(p, p.sequence.segments[1]!.id, speed);
}

describe('segment speed', () => {
  it('takes less time and goes through the recording faster', () => {
    const p = fast(2);
    expect(sequenceDuration(p)).toBe(sec(15));
    expect([4, 6, 9, 11].map((s) => timelineToSource(p, sec(s))!.sourceTime)).toEqual([4, 7, 13, 16].map(sec));
    expect(sourceToTimeline(p, 'r1', sec(13))).toBe(sec(9));
    expect(itemTimelineRanges(p, { recordingId: 'r1', start: sec(4), end: sec(7) })).toEqual([
      { start: sec(4), end: sec(5) },
      { start: sec(5), end: sec(6) },
    ]);
    expect(laneRange(p, 'texts', sec(6), sec(8))).toEqual({ recordingId: 'r1', start: sec(7), end: sec(11) });
  });

  it.each([0.25, 0.7, 1.1, 1.5, 3, 7.3])('never leaves the recording or loses a neighbour when cutting at %s×', (speed) => {
    const p = fast(speed);
    const end = sequenceDuration(p);
    let r = 7;
    const random = () => (r = (r * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 300; i++) {
      const a = Math.round(random() * end);
      const b = Math.round(a + random() * (end - a));
      const at = timelineToSource(p, a)!;
      expect(at.sourceTime).toBeGreaterThanOrEqual(at.placement.segment.sourceStart);
      expect(at.sourceTime).toBeLessThan(at.placement.segment.sourceEnd);
      const back = sourceToTimeline(p, 'r1', at.sourceTime)!;
      expect(Math.abs(back - a)).toBeLessThanOrEqual(8);
      // A cut closer than a frame to an edge moves to it, so up to two frames may differ.
      expect(Math.abs(end - sequenceDuration(removeTimelineRange(p, a, b)) - (b - a))).toBeLessThanOrEqual(sec(2 / 30) + 16);
    }
    const whole = removeTimelineRange(p, layoutSegments(p)[1]!.timelineStart, layoutSegments(p)[1]!.timelineEnd);
    expect(whole.sequence.segments.map((s) => s.sourceStart)).toEqual([0, sec(15)]);
  });

  it('is kept by splits and trims, limited, and left out at normal speed', () => {
    const p = fast(4);
    const cut = splitAt(p, sec(6));
    expect(cut.sequence.segments.map((s) => s.speed)).toEqual([undefined, 4, 4, undefined]);
    expect(cut.sequence.segments[2]!.sourceStart).toBe(sec(9));
    const id = p.sequence.segments[1]!.id;
    expect(trimSegment(p, id, 'end', 0).sequence.segments[1]!.sourceEnd).toBe(sec(5) + sec(4 / 30));
    expect(setSegmentSpeed(p, id, 99).sequence.segments[1]!.speed).toBe(8);
    expect('speed' in setSegmentSpeed(p, id, 1).sequence.segments[1]!).toBe(false);
  });

  it('is saved, and a file with an impossible speed is refused', () => {
    const saved = JSON.parse(serializeProject(fast(1.5)));
    expect(parseProject(saved).sequence.segments[1]!.speed).toBe(1.5);
    saved.sequence.segments[1].speed = 0;
    expect(() => parseProject(saved)).toThrow(/speed/);
  });
});
