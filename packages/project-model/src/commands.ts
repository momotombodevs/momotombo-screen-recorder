import { frameDuration, type Ticks } from '@momotombo/timing';
import { TEXT_PRESETS, newId, type TextPresetId } from './factory';
import { CUT_TRANSITION_LIMITS } from './cut-transition';
import { SPEED_LIMITS, layoutSegments, speedOf, timelineToSource, type SegmentPlacement } from './mapping';
import { regroupCaptions, rewriteLine } from './captions';
import type {
  CutTransition,
  AudioMix,
  CameraLayoutItem,
  Captions,
  ID,
  MagnifierItem,
  MusicTrack,
  PrivacyItem,
  Project,
  SourceKind,
  Style,
  TextItem,
  Variant,
  ZoomItem,
} from './types';

/**
 * Pure document commands. Each returns a new Project (structural sharing) and never
 * mutates its input, so history can keep previous documents by reference.
 */

export type DeepPartial<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

export function deepMerge<T>(base: T, patch: DeepPartial<T> | undefined): T {
  if (patch === undefined) return base;
  if (typeof base !== 'object' || base === null || Array.isArray(base)) return patch as T;
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return patch as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === undefined || k === '__proto__') continue;
    const b = (base as Record<string, unknown>)[k];
    // Discriminated unions (objects with a `kind`) are replaced, not merged, when the kind changes.
    const kindChanged = isObj(b) && isObj(v) && 'kind' in v && (b as { kind?: unknown }).kind !== (v as { kind?: unknown }).kind;
    out[k] = isObj(b) && isObj(v) && !kindChanged ? deepMerge(b, v as DeepPartial<typeof b>) : v;
  }
  return out as T;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ─── Segments ───────────────────────────────────────────────────────────────

/** Splits the segment under timeline time `t`. No-op at segment boundaries. */
export function splitAt(project: Project, t: Ticks): Project {
  const pos = timelineToSource(project, t);
  if (!pos) return project;
  const { segment } = pos.placement;
  const minLen = frameDuration(project.sequence.fps) * speedOf(segment);
  if (pos.sourceTime - segment.sourceStart < minLen || segment.sourceEnd - pos.sourceTime < minLen) return project;
  const left = { ...segment, sourceEnd: pos.sourceTime };
  const { transitionIn: _transitionIn, ...rest } = segment; // it stays at the cut it was put on
  const right = { ...rest, id: newId('seg'), sourceStart: pos.sourceTime };
  const segments = [...project.sequence.segments];
  segments.splice(pos.placement.index, 1, left, right);
  return { ...project, sequence: { ...project.sequence, segments } };
}

export function removeSegment(project: Project, segmentId: ID): Project {
  const segments = project.sequence.segments.filter((s) => s.id !== segmentId);
  if (segments.length === project.sequence.segments.length) return project;
  return { ...project, sequence: { ...project.sequence, segments } };
}

/** Moves one edge of a segment to a new source time, keeping at least one frame. */
export function trimSegment(project: Project, segmentId: ID, edge: 'start' | 'end', sourceTime: Ticks): Project {
  const segments = project.sequence.segments.map((s) => {
    if (s.id !== segmentId) return s;
    const minLen = Math.ceil(frameDuration(project.sequence.fps) * speedOf(s));
    const rec = project.recordings[s.recordingId];
    const max = rec ? rec.duration : s.sourceEnd;
    if (edge === 'start') return { ...s, sourceStart: Math.max(0, Math.min(sourceTime, s.sourceEnd - minLen)) };
    return { ...s, sourceEnd: Math.min(max, Math.max(sourceTime, s.sourceStart + minLen)) };
  });
  return { ...project, sequence: { ...project.sequence, segments } };
}

/** Plays a segment faster or slower than it was recorded; what is on it follows. */
export function setSegmentSpeed(project: Project, segmentId: ID, speed: number): Project {
  const to = Math.max(SPEED_LIMITS.min, Math.min(SPEED_LIMITS.max, speed));
  const segments = project.sequence.segments.map((s) => {
    if (s.id !== segmentId) return s;
    const { speed: _speed, ...plain } = s;
    return to === 1 ? plain : { ...plain, speed: to };
  });
  return { ...project, sequence: { ...project.sequence, segments } };
}

/** Sets how a section comes in, or makes it a plain cut with null. */
export function setCutTransition(project: Project, segmentId: ID, transition: CutTransition | null): Project {
  const segments = project.sequence.segments.map((s) => {
    if (s.id !== segmentId) return s;
    const { transitionIn: _transitionIn, ...plain } = s;
    if (!transition) return plain;
    const { min, max } = CUT_TRANSITION_LIMITS;
    return { ...plain, transitionIn: { ...transition, duration: Math.round(Math.max(min, Math.min(max, transition.duration))) } };
  });
  return { ...project, sequence: { ...project.sequence, segments } };
}

export function moveSegment(project: Project, segmentId: ID, toIndex: number): Project {
  const segments = [...project.sequence.segments];
  const from = segments.findIndex((s) => s.id === segmentId);
  if (from < 0) return project;
  const [seg] = segments.splice(from, 1);
  segments.splice(Math.max(0, Math.min(toIndex, segments.length)), 0, seg!);
  return { ...project, sequence: { ...project.sequence, segments } };
}

/** Removes the timeline range [start, end), splitting segments as needed (ripple delete). */
export function removeTimelineRange(project: Project, start: Ticks, end: Ticks): Project {
  let p = splitAt(splitAt(project, start), end);
  // By the middle of each piece: with a speed the cuts may land a tick away from the range.
  const removed = (pl: SegmentPlacement) => {
    const middle = (pl.timelineStart + pl.timelineEnd) / 2;
    return middle >= start && middle < end;
  };
  const keep = layoutSegments(p)
    .filter((pl) => !removed(pl))
    .map((pl) => pl.segment);
  p = { ...p, sequence: { ...p.sequence, segments: keep } };
  return p;
}

// ─── Items ──────────────────────────────────────────────────────────────────

type ItemKey = 'zooms' | 'cameraLayouts' | 'privacy' | 'magnifiers' | 'texts';
type ItemOf<K extends ItemKey> = Project[K][number];

function upsert<K extends ItemKey>(project: Project, key: K, item: ItemOf<K>): Project {
  const list = project[key] as ItemOf<K>[];
  const idx = list.findIndex((i) => i.id === item.id);
  const next = idx >= 0 ? list.map((i) => (i.id === item.id ? item : i)) : [...list, item];
  next.sort((a, b) => a.start - b.start);
  return { ...project, [key]: next };
}

function patchItem<K extends ItemKey>(project: Project, key: K, id: ID, patch: DeepPartial<ItemOf<K>>, markManual: boolean): Project {
  const list = project[key] as ItemOf<K>[];
  const current = list.find((i) => i.id === id);
  if (!current) return project;
  let next = deepMerge(current, patch);
  if (next.end <= next.start) next = { ...next, end: next.start + frameDuration(project.sequence.fps) };
  if (markManual) next = { ...next, origin: 'manual' };
  return upsert(project, key, next);
}

function removeItem(project: Project, key: ItemKey, id: ID): Project {
  const list = project[key] as { id: ID }[];
  const next = list.filter((i) => i.id !== id);
  return next.length === list.length ? project : { ...project, [key]: next };
}

export type NewZoom = Omit<ZoomItem, 'id' | 'type'> & { id?: ID };
export type NewCameraLayout = Omit<CameraLayoutItem, 'id' | 'type'> & { id?: ID };
export type NewPrivacy = Omit<PrivacyItem, 'id' | 'type'> & { id?: ID };
export type NewMagnifier = Omit<MagnifierItem, 'id' | 'type'> & { id?: ID };
export type NewText = Omit<TextItem, 'id' | 'type'> & { id?: ID };

export function addZoom(project: Project, z: NewZoom): { project: Project; id: ID } {
  const id = z.id ?? newId('zm');
  return { project: upsert(project, 'zooms', { ...z, id, type: 'zoom' }), id };
}
export const updateZoom = (p: Project, id: ID, patch: DeepPartial<ZoomItem>, markManual = true) => patchItem(p, 'zooms', id, patch, markManual);
export const removeZoom = (p: Project, id: ID) => removeItem(p, 'zooms', id);

export function addCameraLayout(project: Project, c: NewCameraLayout): { project: Project; id: ID } {
  const id = c.id ?? newId('cam');
  return { project: upsert(project, 'cameraLayouts', { ...c, id, type: 'camera' }), id };
}
export const updateCameraLayout = (p: Project, id: ID, patch: DeepPartial<CameraLayoutItem>) => patchItem(p, 'cameraLayouts', id, patch, true);
export const removeCameraLayout = (p: Project, id: ID) => removeItem(p, 'cameraLayouts', id);

export function addPrivacy(project: Project, item: NewPrivacy): { project: Project; id: ID } {
  const id = item.id ?? newId('prv');
  return { project: upsert(project, 'privacy', { ...item, id, type: 'privacy' }), id };
}
export const updatePrivacy = (p: Project, id: ID, patch: DeepPartial<PrivacyItem>) => patchItem(p, 'privacy', id, patch, true);
export const removePrivacy = (p: Project, id: ID) => removeItem(p, 'privacy', id);

export function addMagnifier(project: Project, item: NewMagnifier): { project: Project; id: ID } {
  const id = item.id ?? newId('mag');
  return { project: upsert(project, 'magnifiers', { ...item, id, type: 'magnifier' }), id };
}
export const updateMagnifier = (p: Project, id: ID, patch: DeepPartial<MagnifierItem>) => patchItem(p, 'magnifiers', id, patch, true);
export const removeMagnifier = (p: Project, id: ID) => removeItem(p, 'magnifiers', id);

export function addText(project: Project, item: NewText): { project: Project; id: ID } {
  const id = item.id ?? newId('txt');
  return { project: upsert(project, 'texts', { ...item, id, type: 'text' }), id };
}
export const updateText = (p: Project, id: ID, patch: DeepPartial<TextItem>) => patchItem(p, 'texts', id, patch, true);
export const removeText = (p: Project, id: ID) => removeItem(p, 'texts', id);

const OPTIONAL_TEXT_LOOK = ['background', 'stroke', 'shadow'] as const;
type OptionalTextLook = (typeof OPTIONAL_TEXT_LOOK)[number];

/** `null` removes background, stroke or shadow; a partial one is merged onto the current one. */
export type TextLookPatch = Omit<DeepPartial<TextItem>, OptionalTextLook | 'id' | 'type' | 'recordingId' | 'start' | 'end' | 'origin'> & {
  [K in OptionalTextLook]?: Partial<NonNullable<TextItem[K]>> | null;
};

export function updateTextLook(p: Project, id: ID, patch: TextLookPatch): Project {
  const { background, stroke, shadow, ...rest } = patch;
  const optional = { background, stroke, shadow };
  const next = updateText(p, id, rest as DeepPartial<TextItem>);
  return { ...next, texts: next.texts.map((item) => (item.id === id ? withOptionalLook(item, optional) : item)) };
}

function withOptionalLook<T extends Pick<TextItem, OptionalTextLook>>(look: T, patch: Pick<TextLookPatch, OptionalTextLook>): T {
  const out = { ...look };
  for (const key of OPTIONAL_TEXT_LOOK) {
    const value = patch[key];
    if (value === null) delete out[key];
    else if (value) Object.assign(out, { [key]: { ...look[key], ...value } });
  }
  return out;
}

export const setCaptions = (project: Project, captions: Captions | null): Project => ({ ...project, captions });

export type CaptionsPatch = Partial<Pick<Captions, 'highlight' | 'wordsPerLine'>> & { look?: Omit<TextLookPatch, 'text' | 'enter' | 'exit'> };

export function updateCaptions(project: Project, { look, highlight, wordsPerLine }: CaptionsPatch): Project {
  let captions = project.captions;
  if (!captions) return project;
  if (highlight !== undefined) captions = { ...captions, highlight };
  if (wordsPerLine !== undefined && wordsPerLine !== captions.wordsPerLine) captions = regroupCaptions(captions, wordsPerLine);
  if (look) {
    const { background, stroke, shadow, ...rest } = look;
    captions = {
      ...captions,
      look: withOptionalLook(deepMerge<Captions['look']>(captions.look, rest as DeepPartial<Captions['look']>), { background, stroke, shadow }),
    };
  }
  return { ...project, captions };
}

/** Corrects a caption line; without text the line goes away. */
export function setCaptionText(project: Project, id: ID, text: string): Project {
  if (!project.captions?.lines.some((l) => l.id === id)) return project;
  const lines = project.captions.lines.flatMap((l) => (l.id === id ? (rewriteLine(l, text) ?? []) : l));
  return { ...project, captions: lines.length ? { ...project.captions, lines } : null };
}

/** Gives a text a preset's look; its words, timing and place on the canvas stay. */
export function applyTextPreset(p: Project, id: ID, preset: TextPresetId): Project {
  const { position: _position, ...look } = TEXT_PRESETS[preset];
  return updateTextLook(p, id, { background: null, stroke: null, shadow: null, ...look });
}

/**
 * Replaces the automatic zoom suggestions of a recording. Items the user edited
 * (origin 'manual') are never touched; suggestions overlapping them are dropped.
 */
export function applyZoomSuggestions(project: Project, recordingId: ID, suggestions: Omit<ZoomItem, 'id'>[]): Project {
  const manual = project.zooms.filter((z) => z.recordingId === recordingId && z.origin === 'manual');
  const others = project.zooms.filter((z) => z.recordingId !== recordingId);
  const fresh = suggestions
    .filter((s) => !manual.some((m) => s.start < m.end && m.start < s.end))
    .map((s) => ({ ...s, id: newId('zm'), origin: 'auto' as const }));
  const zooms = [...others, ...manual, ...fresh].sort((a, b) => a.start - b.start);
  return { ...project, zooms };
}

export function clearAutoZooms(project: Project, recordingId: ID): Project {
  return { ...project, zooms: project.zooms.filter((z) => z.recordingId !== recordingId || z.origin === 'manual') };
}

// ─── Style, variants, audio, metadata ───────────────────────────────────────

export function setStyle(project: Project, patch: DeepPartial<Style>): Project {
  return { ...project, style: deepMerge<Style>(project.style, patch) };
}

export function setActiveVariant(project: Project, variantId: ID): Project {
  if (!project.variants.some((v) => v.id === variantId) || project.activeVariantId === variantId) return project;
  return { ...project, activeVariantId: variantId };
}

export function updateVariant(project: Project, variantId: ID, patch: DeepPartial<Variant>): Project {
  return { ...project, variants: project.variants.map((v) => (v.id === variantId ? deepMerge<Variant>(v, patch) : v)) };
}

export function renameProject(project: Project, name: string): Project {
  const trimmed = name.trim();
  return trimmed && trimmed !== project.name ? { ...project, name: trimmed } : project;
}

export function setAudio(project: Project, patch: DeepPartial<AudioMix>): Project {
  return { ...project, audio: deepMerge<AudioMix>(project.audio, patch) };
}

export const setMusic = (project: Project, music: MusicTrack | null): Project => ({ ...project, music });

export function updateMusic(project: Project, patch: DeepPartial<MusicTrack>): Project {
  return project.music ? { ...project, music: deepMerge<MusicTrack>(project.music, patch) } : project;
}

export function setSyncOffset(project: Project, recordingId: ID, kind: SourceKind, offset: Ticks): Project {
  const rec = project.recordings[recordingId];
  if (!rec) return project;
  return {
    ...project,
    recordings: { ...project.recordings, [recordingId]: { ...rec, syncOffsets: { ...rec.syncOffsets, [kind]: offset } } },
  };
}

export function setZoomSensitivity(project: Project, sensitivity: Project['zoomEngine']['sensitivity']): Project {
  return { ...project, zoomEngine: { ...project.zoomEngine, sensitivity } };
}
