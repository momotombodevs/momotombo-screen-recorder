import type { Ticks, TimeRange } from '@momotombo/timing';
import type { ID, ItemBase, Project, Segment } from './types';

export interface SegmentPlacement {
  segment: Segment;
  index: number;
  timelineStart: Ticks;
  timelineEnd: Ticks;
}

/** Limits of a segment's speed. */
export const SPEED_LIMITS = { min: 0.25, max: 8 };

export const speedOf = (segment: Segment): number => segment.speed ?? 1;

/** How long a segment takes on the timeline. */
const segmentLength = (s: Segment): Ticks => Math.max(0, Math.round((s.sourceEnd - s.sourceStart) / speedOf(s)));

/** The moment of the recording a segment shows at timeline time `t`, always inside the segment. */
export function sourceAt({ segment: s, timelineStart }: SegmentPlacement, t: Ticks): Ticks {
  return Math.max(s.sourceStart, Math.min(s.sourceEnd - 1, s.sourceStart + Math.round((t - timelineStart) * speedOf(s))));
}

/** The timeline time at which a segment reaches a moment of its recording. */
export function timelineAt({ segment: s, timelineStart }: SegmentPlacement, sourceTime: Ticks): Ticks {
  return timelineStart + Math.round((sourceTime - s.sourceStart) / speedOf(s));
}

export function layoutSegments(project: Project): SegmentPlacement[] {
  const out: SegmentPlacement[] = [];
  let cursor = 0;
  project.sequence.segments.forEach((segment, index) => {
    const len = segmentLength(segment);
    out.push({ segment, index, timelineStart: cursor, timelineEnd: cursor + len });
    cursor += len;
  });
  return out;
}

export function sequenceDuration(project: Project): Ticks {
  let total = 0;
  for (const s of project.sequence.segments) total += segmentLength(s);
  return total;
}

export interface SourcePosition {
  placement: SegmentPlacement;
  recordingId: ID;
  sourceTime: Ticks;
}

/** Maps timeline time to recording time. `t` past the end resolves to the last instant. */
export function timelineToSource(project: Project, t: Ticks, placements = layoutSegments(project)): SourcePosition | null {
  if (placements.length === 0) return null;
  const last = placements[placements.length - 1]!;
  const tt = Math.max(0, Math.min(t, last.timelineEnd - 1));
  let lo = 0;
  let hi = placements.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = placements[mid]!;
    if (tt < p.timelineStart) hi = mid - 1;
    else if (tt >= p.timelineEnd) lo = mid + 1;
    else {
      return { placement: p, recordingId: p.segment.recordingId, sourceTime: sourceAt(p, tt) };
    }
  }
  return null;
}

/** First timeline time showing `sourceTime` of the recording, or null if that moment was cut. */
export function sourceToTimeline(project: Project, recordingId: ID, sourceTime: Ticks, placements = layoutSegments(project)): Ticks | null {
  for (const p of placements) {
    const s = p.segment;
    if (s.recordingId === recordingId && sourceTime >= s.sourceStart && sourceTime < s.sourceEnd) {
      return Math.min(p.timelineEnd - 1, timelineAt(p, sourceTime));
    }
  }
  return null;
}

/** Timeline ranges where a source-anchored item is visible (an item can be split by cuts). */
export function itemTimelineRanges(project: Project, item: Pick<ItemBase, 'recordingId' | 'start' | 'end'>, placements = layoutSegments(project)): TimeRange[] {
  const out: TimeRange[] = [];
  for (const p of placements) {
    const s = p.segment;
    if (s.recordingId !== item.recordingId) continue;
    const start = Math.max(item.start, s.sourceStart);
    const end = Math.min(item.end, s.sourceEnd);
    if (end > start) out.push({ start: timelineAt(p, start), end: timelineAt(p, end) });
  }
  return out;
}
