import type { MediaSource, Recording } from './types';

export interface Vec2 {
  x: number;
  y: number;
}

/** Axis-aligned rectangle. Units depend on context (normalized 0..1 or pixels). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

/** Interpolates positive magnitudes multiplicatively so perceived speed stays even. */
export function logLerp(a: number, b: number, u: number): number {
  if (a <= 0 || b <= 0) return lerp(a, b, u);
  return Math.exp(lerp(Math.log(a), Math.log(b), u));
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function lerpRect(a: Rect, b: Rect, u: number): Rect {
  return { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), w: lerp(a.w, b.w, u), h: lerp(a.h, b.h, u) };
}

export function normalizeRect(r: Rect): Rect {
  const x = r.w < 0 ? r.x + r.w : r.x;
  const y = r.h < 0 ? r.y + r.h : r.y;
  return { x, y, w: Math.abs(r.w), h: Math.abs(r.h) };
}

export function clampRectTo01(r: Rect): Rect {
  const x = Math.max(0, Math.min(1, r.x));
  const y = Math.max(0, Math.min(1, r.y));
  const w = Math.max(0, Math.min(1 - x, r.w));
  const h = Math.max(0, Math.min(1 - y, r.h));
  return { x, y, w, h };
}

/** Largest rect of aspect `aspect` (w/h) that fits inside `box`, centered. */
export function fitAspect(box: Rect, aspect: number): Rect {
  const boxAspect = box.w / box.h;
  if (boxAspect > aspect) {
    const w = box.h * aspect;
    return { x: box.x + (box.w - w) / 2, y: box.y, w, h: box.h };
  }
  const h = box.w / aspect;
  return { x: box.x, y: box.y + (box.h - h) / 2, w: box.w, h };
}

/**
 * Shape (width / height) a source's picture is shown with: its recorded display shape when the
 * frames were distorted (MediaSource.displayAspect), else the frames' own shape; null if unknown.
 */
export function pictureAspect(s: MediaSource | undefined): number | null {
  if (s?.displayAspect && Number.isFinite(s.displayAspect) && s.displayAspect > 0) return s.displayAspect;
  return s?.width && s?.height ? s.width / s.height : null;
}

/** The shape the recording shows of a source, `fallback` when unknown. */
export function sourceAspect(rec: Recording | undefined, kind: 'screen' | 'camera', fallback: number): number {
  const aspect = pictureAspect(rec?.sources[kind]);
  if (aspect === null) return fallback;
  // A region is a crop of the display, in normalized display coordinates.
  const crop = kind === 'screen' ? rec?.capture.crop : undefined;
  return crop ? (aspect * crop.w) / crop.h : aspect;
}
