import { TICKS_PER_SECOND, secondsToTicks, type Ticks } from '@momotombo/timing';
import type { SegmentPlacement } from './mapping';
import type { CutTransition } from './types';

export const CUT_TRANSITIONS = ['fade', 'flash', 'zoom', 'slide'] as const satisfies readonly CutTransition['kind'][];
/** Both halves together: the end of one section and the start of the next. */
export const CUT_TRANSITION_LIMITS = { min: secondsToTicks(0.1), max: secondsToTicks(3) };
export const DEFAULT_CUT_TRANSITION: CutTransition = { kind: 'zoom', duration: secondsToTicks(0.5) };

/** What a transition does to the finished picture of one moment; texts and captions stay out of it. */
export interface CutEffect {
  /** How far the picture moved left, in widths. Past its edge it goes on mirrored. */
  shift: number;
  scale: number;
  /** Movement while the shutter is open: widths, and how much the scale grows (log). */
  shiftBlur: number;
  scaleBlur: number;
  tint: { color: string; amount: number };
}

const SHUTTER = 1 / 40; // s; long enough to hide the cut, short enough to read the picture around it
const SLIDE = 1;
const ZOOM = Math.log(2.6);
/** The next picture comes from a little further away; any smaller and its mirrored edges show. */
const ZOOM_ARRIVAL = Math.log(1 / 0.87);

/** `near` goes from 0 (far from the cut) to 1 (at it); `half` is how long that takes, in seconds. */
function effect(kind: CutTransition['kind'], near: number, half: number, leaving: boolean): CutEffect {
  const rest: CutEffect = { shift: 0, scale: 1, shiftBlur: 0, scaleBlur: 0, tint: { color: '#000000', amount: 0 } };
  if (kind === 'fade') return { ...rest, tint: { color: '#000000', amount: near * near * (3 - 2 * near) } };
  if (kind === 'flash') return { ...rest, tint: { color: '#FFFFFF', amount: near * near } };
  // Speeds up towards the cut and slows down after it, in one direction.
  const moved = (leaving ? 1 : -1) * near ** 3;
  const blur = ((3 * near * near) / half) * SHUTTER;
  if (kind === 'slide') return { ...rest, shift: moved * SLIDE, shiftBlur: Math.min(0.5, blur * SLIDE) };
  return { ...rest, scale: Math.exp(moved * (leaving ? ZOOM : ZOOM_ARRIVAL)), scaleBlur: Math.min(0.6, blur * ZOOM) };
}

/**
 * The effect at timeline time `t`, or null away from a transition. A transition belongs to the
 * section after the cut: the section before plays its first half and the section itself the second,
 * so the timeline keeps its length and nothing that was cut out is ever shown.
 */
export function cutEffectAt(placements: readonly SegmentPlacement[], index: number, t: Ticks): CutEffect | null {
  const here = placements[index];
  if (!here) return null;
  const at = (after: SegmentPlacement | undefined, leaving: boolean): CutEffect | null => {
    const before = after && placements[after.index - 1];
    const transition = after?.segment.transitionIn;
    if (!before || !transition) return null;
    const half = Math.min(transition.duration, before.timelineEnd - before.timelineStart, after.timelineEnd - after.timelineStart) / 2;
    const away = leaving ? after.timelineStart - t : t - after.timelineStart;
    if (half <= 0 || away >= half) return null;
    return effect(transition.kind, 1 - away / half, half / TICKS_PER_SECOND, leaving);
  };
  return at(here, false) ?? at(placements[index + 1], true);
}
