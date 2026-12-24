import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import {
  DEFAULT_CAMERA_MOVE,
  cameraSplitTime,
  clampDrag,
  freeWindow,
  laneRange,
  itemTimelineRanges,
  layoutSegments,
  lineRange,
  lineText,
  sequenceDuration,
  sourceToTimeline,
  speedOf,
  timelineToSource,
  splitAt,
  trimSegment,
  updateCameraLayout,
  updateMagnifier,
  updatePrivacy,
  updateText,
  updateZoom,
  type ID,
  type ItemBase,
  type TrackItem,
  type TrackKey,
} from '@momotombo/project-model';
import { TICKS_PER_SECOND, formatTimecode, secondsToTicks, snapToFrame, type Ticks } from '@momotombo/timing';
import type { Player } from '../../playback/player';
import { Icon, type IconName } from '../../ui/icons';
import { useEditor, type EditorStore, type SelectionKind } from '../../state/editor-store';
import { DEFAULT_PRIVACY_REGION, placeRange } from './placement';
import { placeName } from './camera-names';
import { createCaptions, spokenRecordings } from './captions';
import { importMusic, importVideo } from './import-media';
import { ACTIVITY_BIN_SECONDS, activityBins, niceStep, speedText, tickLabel } from './timeline-scale';
import { t } from '../../i18n';
import { waveGain } from '../../audio/peaks';
import { WaveformPeaks, projectPeaksIo } from '../../audio/waveform-peaks';
import { AudioWave } from './AudioWave';
import { markerTimes } from './markers';
import { probe } from '../../perf-probe';

const LABEL_W = 140;
/** Height of a lane with nothing in it. It grows when it gets an item or its tool is on. */
const THIN = 18;
const ADD_LANE_H = 28;
/** The button that adds a video after the last clip (.tl-add-clip), and the room on both sides of it. */
const ADD_W = 124;
const ADD_GAP = 8;
const AFTER = ADD_W + 2 * ADD_GAP;
const DRAG_THRESHOLD = 3; // px before a press becomes a drag

type ItemKind = 'zoom' | 'privacy' | 'camera' | 'magnifier' | 'text';
/** Rows that new items are added to from the timeline. */
type DrawLane = ItemKind;
const LANE_KEY: Record<DrawLane, TrackKey> = { zoom: 'zooms', camera: 'cameraLayouts', privacy: 'privacy', magnifier: 'magnifiers', text: 'texts' };
const TRACK = LANE_KEY;
const isItemKind = (k: string): k is ItemKind => Object.hasOwn(TRACK, k);
/** Fade drawn at both ends of a magnifier range (the lens fades in and out). */
const MAGNIFIER_RAMP = secondsToTicks(0.25);

interface Drag {
  /** 'split': the line inside a camera move that sets when it heads for the 2. konum. */
  kind: ItemKind | 'segment' | 'playhead' | 'split';
  id?: ID;
  mode: 'move' | 'start' | 'end';
  x0: number;
  start0: Ticks;
  end0: Ticks;
  window: { lo: Ticks; hi: Ticks };
  /** Of the section under the press. */
  speed: number;
  active: boolean;
}

/** Assigns time-overlapping items (texts, and privacy areas in different places) to lanes. */
function lanes<T extends { start: number; end: number }>(items: T[]): number[] {
  const ends: number[] = [];
  return items.map((it) => {
    let lane = ends.findIndex((e) => e <= it.start);
    if (lane < 0) {
      lane = ends.length;
      ends.push(it.end);
    } else ends[lane] = it.end;
    return lane;
  });
}

/** The playhead line. Only this element is redrawn as the playhead moves. */
function PlayheadLine({ store, children }: { store: EditorStore; children: ReactNode }) {
  const playhead = useEditor(store, (s) => s.playhead);
  const pps = useEditor(store, (s) => s.pxPerSecond);
  return (
    <div className="tl-playhead" style={{ left: LABEL_W + (playhead / TICKS_PER_SECOND) * pps }}>
      {children}
    </div>
  );
}

/** Playhead time in the ruler's corner. */
function RulerTime({ store }: { store: EditorStore }) {
  const playhead = useEditor(store, (s) => s.playhead);
  const fps = useEditor(store, (s) => s.project.sequence.fps);
  return <div className="tl-ruler-label">{formatTimecode(playhead, fps)}</div>;
}

export function Timeline({ store, player }: { store: EditorStore; player: Player }) {
  probe.count('react:Timeline');
  const project = useEditor(store, (s) => s.project);
  const selection = useEditor(store, (s) => s.selection);
  const pps = useEditor(store, (s) => s.pxPerSecond);
  const cursors = useEditor(store, (s) => s.cursors);
  const tool = useEditor(store, (s) => s.tool);
  const cutting = tool === 'cut';
  const [cutAt, setCutAt] = useState<Ticks | null>(null);
  const [draft, setDraft] = useState<{ lane: DrawLane; start: Ticks; end: Ticks } | null>(null);
  const [addHover, setAddHover] = useState<Ticks | null>(null);
  const [importing, setImporting] = useState(false);
  const addVideo = async () => {
    if (importing) return;
    setImporting(true);
    try {
      // Show the new clip: scroll the timeline to its end.
      if (await importVideo(store))
        requestAnimationFrame(() => {
          const el = scrollRef.current;
          if (el) el.scrollLeft = el.scrollWidth;
        });
    } finally {
      setImporting(false);
    }
  };
  const { captions } = project;
  /** Selects a caption and shows it: its look can only be judged on the picture. */
  const openCaption = (id: ID, shown: { start: Ticks; end: Ticks }) => {
    const { playhead } = store.getState();
    if (playhead < shown.start || playhead >= shown.end) store.setPlayhead(shown.start);
    store.select({ kind: 'caption', id });
  };
  const [listening, setListening] = useState(false);
  const addCaptions = async () => {
    if (listening) return;
    setListening(true);
    try {
      await createCaptions(store);
    } finally {
      setListening(false);
    }
  };
  const addMusic = async () => {
    if (importing) return;
    setImporting(true);
    try {
      await importMusic(store);
    } finally {
      setImporting(false);
    }
  };
  const addLane: DrawLane | null = isItemKind(tool) ? tool : null;
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  const duration = sequenceDuration(project);
  // layoutSegments reads only the segments. Keyed on them, a zoom drag or a style change keeps the
  // placements, and with them the activity strip, which is costly to rebuild on long recordings.
  const segments = project.sequence.segments;
  const placements = useMemo(() => layoutSegments(project), [segments]); // eslint-disable-line react-hooks/exhaustive-deps
  const captionBlocks = useMemo(
    () =>
      project.captions?.lines.flatMap((line) =>
        itemTimelineRanges(project, { recordingId: line.recordingId, ...lineRange(project.captions!.lines, line) }, placements).map((r, i) => ({ line, r, i })),
      ) ?? [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the clips come in through placements
    [project.captions, placements],
  );
  const x = (t: Ticks) => (t / TICKS_PER_SECOND) * pps;

  useEffect(() => () => cleanupRef.current?.(), []);

  const audioInfo = useSyncExternalStore(player.onAudioInfo, player.audioInfo);
  const [waveform, setWaveform] = useState<WaveformPeaks | null>(null);
  useEffect(() => {
    const w = new WaveformPeaks(
      projectPeaksIo(store.project.id, store.getState().mediaBase, player.decodeCache, (k) => store.project.audio[k].normalize.enabled),
    );
    setWaveform(w);
    return () => w.dispose();
  }, [store, player]);
  const { recordings, music } = project;
  useEffect(() => {
    waveform?.update(recordings, music);
  }, [waveform, recordings, music]);

  const seekTo = (at: Ticks) => {
    if (store.getState().playing) player.pause();
    store.setPlayhead(at);
  };

  // Keep the playhead in view while playing. Done from the store, not from a redraw: the
  // timeline itself is not redrawn while the playhead moves (PlayheadLine and RulerTime are).
  useEffect(
    () =>
      store.subscribe(() => {
        const el = scrollRef.current;
        const s = store.getState();
        if (!el || !s.playing) return;
        const px = (s.playhead / TICKS_PER_SECOND) * s.pxPerSecond + LABEL_W;
        if (px > el.scrollLeft + el.clientWidth - 80) el.scrollLeft = px - LABEL_W - 80;
      }),
    [store],
  );

  // Fit the whole recording and the button after it into view when a project opens.
  const fitted = useRef(false);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || fitted.current || duration <= 0) return;
    fitted.current = true;
    store.setPxPerSecond(Math.max(4, (el.clientWidth - LABEL_W - AFTER) / (duration / TICKS_PER_SECOND)));
  }, [duration, store]);

  const onWheel = (e: React.WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const el = scrollRef.current!;
    const rect = el.getBoundingClientRect();
    const px = e.clientX - rect.left + el.scrollLeft - LABEL_W;
    const tUnder = (px / pps) * TICKS_PER_SECOND;
    store.setPxPerSecond(pps * Math.exp(-e.deltaY * 0.0025));
    requestAnimationFrame(() => {
      el.scrollLeft = (tUnder / TICKS_PER_SECOND) * store.getState().pxPerSecond - (e.clientX - rect.left - LABEL_W);
    });
  };

  const timelineTimeAt = (clientX: number): Ticks => {
    const el = scrollRef.current!;
    const px = clientX - el.getBoundingClientRect().left + el.scrollLeft - LABEL_W;
    return (px / store.getState().pxPerSecond) * TICKS_PER_SECOND;
  };

  const speedAt = (t: Ticks): number => {
    const pos = timelineToSource(store.project, t);
    return pos ? speedOf(pos.placement.segment) : 1;
  };

  /** Cut position under the pointer: snapped to frames, the playhead and segment edges (6 px). */
  const cutTimeAt = (clientX: number): Ticks | null => {
    const raw = timelineTimeAt(clientX);
    if (raw <= 0 || raw >= duration) return null;
    const snapPx = 6;
    const near = (t: Ticks) => Math.abs(x(t) - x(raw)) <= snapPx;
    if (near(store.getState().playhead)) return store.getState().playhead;
    for (const pl of placements) {
      if (near(pl.timelineStart)) return null; // already a cut here
      if (near(pl.timelineEnd)) return null;
    }
    return snapToFrame(Math.round(raw), project.sequence.fps);
  };

  const onCutMove = (e: RPointerEvent) => {
    if (!cutting) return;
    const target = e.target as HTMLElement;
    if (target.closest('.tl-ruler, .tl-row-label')) {
      setCutAt(null);
      return;
    }
    setCutAt(cutTimeAt(e.clientX));
  };

  /** In cut mode a click anywhere on the tracks cuts there; items are not dragged. */
  const onCutDown = (e: RPointerEvent) => {
    if (!cutting || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('.tl-ruler, .tl-row-label, .tl-playhead-knob')) return;
    e.stopPropagation();
    e.preventDefault();
    const at = cutTimeAt(e.clientX);
    if (at === null) return;
    const before = store.project.sequence.segments.length;
    store.apply((p) => splitAt(p, at));
    if (store.project.sequence.segments.length === before) store.notify(t('Demasiado cerca del borde para cortar.'));
  };

  /** Applies the current drag. Items stay inside their free window, so nothing can overlap. */
  const applyDrag = (d: Drag, clientX: number) => {
    if (d.kind === 'playhead') {
      store.setPlayhead(timelineTimeAt(clientX));
      return;
    }
    // Items and edges live in the recording, which moves faster under a faster section.
    const dt = ((clientX - d.x0) / store.getState().pxPerSecond) * TICKS_PER_SECOND * d.speed;
    const key = `${d.kind}-${d.id}`;
    if (d.kind === 'split') {
      const len = d.end0 - d.start0;
      const split = Math.min(0.9, Math.max(0.1, (d.window.lo + dt - d.start0) / len));
      store.apply((p) => updateCameraLayout(p, d.id!, { split }), { coalesce: key });
      return;
    }
    if (d.kind === 'segment') {
      const edge = d.mode === 'start' ? 'start' : 'end';
      const base = d.mode === 'start' ? d.start0 : d.end0;
      store.apply((p) => trimSegment(p, d.id!, edge, Math.round(base + dt)), { coalesce: key });
      return;
    }
    const patch = clampDrag(d.window, d.start0, d.end0, d.mode, dt);
    if (d.kind === 'zoom') store.apply((p) => updateZoom(p, d.id!, patch), { coalesce: key });
    if (d.kind === 'privacy') store.apply((p) => updatePrivacy(p, d.id!, patch), { coalesce: key });
    if (d.kind === 'camera') store.apply((p) => updateCameraLayout(p, d.id!, patch), { coalesce: key });
    if (d.kind === 'magnifier') store.apply((p) => updateMagnifier(p, d.id!, patch), { coalesce: key });
    if (d.kind === 'text') store.apply((p) => updateText(p, d.id!, patch), { coalesce: key });
  };

  /** Press on an item, an edge, or the playhead. Tracking runs on the window so it never gets stuck. */
  const press = (e: RPointerEvent, d: Omit<Drag, 'x0' | 'window' | 'active' | 'speed'>) => {
    if (e.button !== 0) return;
    // With a tool on, pressing an item of another kind adds the tool's item at that moment.
    const lane = toolLane();
    const itemKind = d.kind === 'split' ? 'camera' : d.kind;
    if (lane && isItemKind(itemKind) && itemKind !== lane) {
      addPress(e, lane, true);
      return;
    }
    e.stopPropagation();
    e.preventDefault();
    cleanupRef.current?.();
    if (d.kind !== 'playhead' && d.id) store.select({ kind: (d.kind === 'split' ? 'camera' : d.kind) as SelectionKind, id: d.id });
    if (d.kind === 'playhead' && store.getState().playing) player.pause();
    let win = { lo: 0, hi: Number.MAX_SAFE_INTEGER };
    if (d.kind === 'split') {
      const item = store.project.cameraLayouts.find((i) => i.id === d.id);
      if (item) win = { lo: cameraSplitTime(item), hi: cameraSplitTime(item) }; // split time at press
    } else if (isItemKind(d.kind)) {
      const item = (store.project[TRACK[d.kind]] as TrackItem[]).find((i) => i.id === d.id);
      if (item) win = freeWindow(store.project, TRACK[d.kind], item);
    }
    const drag: Drag = { ...d, x0: e.clientX, window: win, speed: speedAt(timelineTimeAt(e.clientX)), active: d.kind === 'playhead' };
    dragRef.current = drag;
    if (drag.active) applyDrag(drag, e.clientX);
    const move = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      if (!cur.active) {
        if (Math.abs(ev.clientX - cur.x0) < DRAG_THRESHOLD) return;
        cur.active = true;
      }
      applyDrag(cur, ev.clientX);
    };
    const end = (ev?: Event) => {
      const cur = dragRef.current;
      if (cur?.active) store.endGesture();
      dragRef.current = null;
      cleanupRef.current?.();
      // With a tool on, a click (no drag) on the playhead line adds the tool's item there.
      if (cur && !cur.active && cur.kind === 'playhead' && ev instanceof PointerEvent && ev.type === 'pointerup') {
        const lane = toolLane();
        if (lane) addAt(lane, store.getState().playhead);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    cleanupRef.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      cleanupRef.current = null;
    };
  };

  /** Row the active tool adds to: Zoom → zoom row, Lens → magnifier row, Dynamic camera → camera row, Hide → privacy row, Text → text row. */
  const toolLane = (): DrawLane | null => {
    const tl = store.getState().tool;
    return isItemKind(tl) ? tl : null;
  };
  const rangeOn = (lane: DrawLane, from: Ticks, to: Ticks) =>
    laneRange(store.project, LANE_KEY[lane], from, to, lane === 'privacy' ? DEFAULT_PRIVACY_REGION : undefined);
  const noRoom = () => store.notify(t('Aquí no hay espacio.'));

  /** Adds a default-length item for `lane` starting at timeline time `from`. */
  const addAt = (lane: DrawLane, from: Ticks) => {
    if (lane === 'camera' && !hasKind('camera')) {
      store.notify(t('Este proyecto no tiene cámara.'));
      return;
    }
    const r = rangeOn(lane, from, from + (lane === 'camera' ? DEFAULT_CAMERA_MOVE : secondsToTicks(3)));
    if (!r) noRoom();
    else placeRange(store, LANE_KEY[lane], r);
  };

  /**
   * A press that adds to `lane`. Dragging draws the range (shown in that lane's row); a plain
   * click adds a default-length item when it came from the active tool, otherwise it only
   * clears the selection. The playhead never moves.
   */
  const addPress = (e: RPointerEvent, lane: DrawLane, viaTool: boolean) => {
    e.stopPropagation();
    e.preventDefault();
    cleanupRef.current?.();
    const x0 = e.clientX;
    const from = timelineTimeAt(e.clientX);
    let active = false;
    const rangeTo = (clientX: number) => rangeOn(lane, from, timelineTimeAt(clientX));
    const move = (ev: PointerEvent) => {
      if (!active && Math.abs(ev.clientX - x0) < DRAG_THRESHOLD) return;
      active = true;
      setAddHover(null);
      const r = rangeTo(ev.clientX);
      const at = r ? sourceToTimeline(store.project, r.recordingId, r.start) : null;
      setDraft(r && at !== null ? { lane, start: at, end: at + (r.end - r.start) / speedAt(at) } : null);
    };
    const end = (ev: PointerEvent) => {
      cleanupRef.current?.();
      setDraft(null);
      if (!active) {
        if (viaTool) addAt(lane, from);
        else store.select(null);
        return;
      }
      if (lane === 'camera' && !hasKind('camera')) {
        store.notify(t('Este proyecto no tiene cámara.'));
        return;
      }
      const r = rangeTo(ev.clientX);
      if (!r) {
        noRoom();
        return;
      }
      if (placeRange(store, LANE_KEY[lane], r) && lane === 'camera') store.setTool('camera');
    };
    const cancel = () => {
      cleanupRef.current?.();
      setDraft(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    cleanupRef.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      cleanupRef.current = null;
    };
  };

  /**
   * Presses on empty row space, clips and the ruler. With Zoom, Lens, Dynamic camera or Hide on, a
   * press anywhere adds that tool's item at that moment in its own row, whichever row was hit.
   * Without a tool, dragging on the zoom, magnifier, camera or privacy row draws there; `otherwise` runs
   * for everything else (selecting a clip, clearing the selection).
   */
  const trackPress = (e: RPointerEvent, ownLane?: DrawLane, otherwise?: () => void) => {
    if (e.button !== 0) return;
    const lane = toolLane();
    if (lane) {
      addPress(e, lane, true);
      return;
    }
    if (ownLane) {
      addPress(e, ownLane, false);
      return;
    }
    otherwise?.();
  };

  /** Guide line under the pointer while a tool is on: shows where a press would add. */
  const onAddMove = (e: RPointerEvent) => {
    if (!addLane || draft || dragRef.current) {
      if (addHover !== null) setAddHover(null);
      return;
    }
    const target = e.target as HTMLElement;
    if (target.closest('.tl-row-label, .tl-ruler-label')) {
      setAddHover(null);
      return;
    }
    const at = timelineTimeAt(e.clientX);
    setAddHover(at >= 0 && at < duration ? at : null);
  };

  type Labeled = ItemBase & { label: string; auto?: boolean; ramp?: [number, number]; parts?: { split: number; first: string; second: string | null } };
  const blockLayout = (items: Labeled[]) => {
    const flat = items.flatMap((it) => itemTimelineRanges(project, it, placements).map((r) => ({ it, ...r }))).sort((a, b) => a.start - b.start);
    const laneOf = lanes(flat);
    return { flat, laneOf, count: Math.max(1, ...laneOf.map((l) => l + 1)) };
  };

  const itemBlocks = (kind: ItemKind, layout: ReturnType<typeof blockLayout>, laneHeight: number) =>
    layout.flat.map(({ it, start, end }, i) => {
      const selected = selection?.kind === kind && selection.id === it.id;
      const left = x(start);
      const w = Math.max(6, x(end) - left);
      const rampIn = it.ramp ? Math.min(w / 2, (it.ramp[0] / TICKS_PER_SECOND) * pps) : 0;
      const rampOut = it.ramp ? Math.min(w / 2, (it.ramp[1] / TICKS_PER_SECOND) * pps) : 0;
      return (
        <div
          key={`${it.id}-${start}`}
          className={`tl-item tl-${kind}${selected ? ' is-selected' : ''}${it.auto ? ' is-auto' : ''}`}
          style={{
            left,
            width: w,
            top: 3 + layout.laneOf[i]! * laneHeight,
            height: laneHeight - 6,
            ['--ramp-in' as string]: `${rampIn}px`,
            ['--ramp-out' as string]: `${rampOut}px`,
          }}
          onPointerDown={(e) => press(e, { kind, id: it.id, mode: 'move', start0: it.start, end0: it.end })}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            e.stopPropagation();
            store.select({ kind, id: it.id });
          }}
          role="button"
          tabIndex={0}
          aria-label={it.label}
          title={it.label}
        >
          <span className="tl-grip start" onPointerDown={(e) => press(e, { kind, id: it.id, mode: 'start', start0: it.start, end0: it.end })} />
          {it.parts ? (
            // Camera move: 1. konum | 2. konum, split by the moment the camera moves.
            <>
              <span className="tl-cam-part is-first" style={{ width: `${it.parts.split * 100}%` }}>
                <b>1</b>
                {it.parts.first}
              </span>
              <span
                className={`tl-cam-part is-second${it.parts.second ? '' : ' is-empty'}`}
                style={{ left: `${it.parts.split * 100}%`, width: `${(1 - it.parts.split) * 100}%` }}
              >
                <b>2</b>
                {it.parts.second ?? t('Elige una posición')}
              </span>
              <span
                className="tl-cam-divider"
                style={{ left: `${it.parts.split * 100}%` }}
                title={t('Paso a la posición 2')}
                onPointerDown={(e) => press(e, { kind: 'split', id: it.id, mode: 'move', start0: it.start, end0: it.end })}
              />
            </>
          ) : (
            <span className="tl-label">
              {it.auto && <Icon name="sparkle" size={11} />}
              {it.label}
            </span>
          )}
          <span className="tl-grip end" onPointerDown={(e) => press(e, { kind, id: it.id, mode: 'end', start0: it.start, end0: it.end })} />
        </div>
      );
    });

  const zoomLayout = blockLayout(
    project.zooms.map((z) => ({
      ...z,
      label: `${z.scale.toFixed(1)}×${z.mode === 'follow' ? ` ${t('seguir')}` : ''}`,
      auto: z.origin === 'auto',
      ramp: [z.enter.easing.kind === 'instant' ? 0 : z.enter.duration, z.exit.easing.kind === 'instant' ? 0 : z.exit.duration] as [number, number],
    })),
  );
  const magnifierLayout = blockLayout(
    project.magnifiers.map((m) => ({
      ...m,
      label: `${m.zoom.toFixed(1)}× · ${Math.round(m.size)} px`,
      ramp: [MAGNIFIER_RAMP, MAGNIFIER_RAMP] as [number, number],
    })),
  );
  const textLayout = blockLayout(
    project.texts.map((it) => ({
      ...it,
      label: it.text.split('\n').find((l) => l.trim()) ?? t('Texto'),
      ramp: [it.enter.kind === 'none' ? 0 : it.enter.duration, it.exit.kind === 'none' ? 0 : it.exit.duration] as [number, number],
    })),
  );
  const privacyLayout = blockLayout(
    project.privacy.map((p) => ({
      ...p,
      label:
        p.effect.kind === 'solid'
          ? t('Opaco')
          : p.effect.kind === 'frosted'
            ? t('Vidrio esmerilado')
            : p.effect.kind === 'blur'
              ? t('Desenfoque')
              : t('Pixelado'),
    })),
  );
  const cameraLayout = blockLayout(
    project.cameraLayouts.map((c) => ({
      ...c,
      label: c.layout.visible ? t('Movimiento de cámara') : t('Cámara oculta'),
      ramp: [c.enter.easing.kind === 'instant' ? 0 : c.enter.duration, 0] as [number, number],
      parts: c.layout.visible
        ? {
            split: (cameraSplitTime(c) - c.start) / Math.max(1, c.end - c.start),
            first: placeName(c.layout.position),
            second: c.second ? placeName(c.second.position) : null,
          }
        : undefined,
    })),
  );

  const hasKind = (k: 'camera' | 'mic' | 'system') => Object.values(project.recordings).some((r) => r.sources[k]);
  // Videos added from the computer carry their sound on this row too.
  const soundFrom = Object.values(project.recordings)
    .filter((r) => r.sources.system)
    .map((r) => r.capture.backend === 'import');
  const systemLabel = soundFrom.every(Boolean) ? t('Sonido del video') : soundFrom.some(Boolean) ? t('Audio del sistema / del video') : t('Audio del sistema');
  const segmentBlocks = (kind: 'screen' | 'camera' | 'mic' | 'system') =>
    placements.map((pl) => {
      const rec = project.recordings[pl.segment.recordingId];
      if (!rec?.sources[kind]) return null;
      const selected = selection?.kind === 'segment' && selection.id === pl.segment.id;
      const left = x(pl.timelineStart);
      const w = Math.max(2, x(pl.timelineEnd) - left);
      const main = kind === 'screen';
      return (
        <div
          key={pl.segment.id}
          className={`tl-seg tl-seg-${kind}${selected ? ' is-selected' : ''}`}
          style={{ left, width: w }}
          onPointerDown={(e) =>
            trackPress(e, undefined, () => {
              e.stopPropagation();
              store.select({ kind: 'segment', id: pl.segment.id });
            })
          }
          title={t('Sección')}
          // The screen lane is the keyboard's way to a clip; the others show the same clip.
          {...(main && {
            role: 'button',
            tabIndex: 0,
            'aria-label': t('Sección de {time}', { time: formatTimecode(pl.timelineEnd - pl.timelineStart) }),
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              e.stopPropagation();
              store.select({ kind: 'segment', id: pl.segment.id });
            },
          })}
        >
          {main && pl.index > 0 && pl.segment.transitionIn && <span className="tl-cut-mark" title={t('Transición')} />}
          {main && (
            <span
              className="tl-grip start"
              onPointerDown={(e) => press(e, { kind: 'segment', id: pl.segment.id, mode: 'start', start0: pl.segment.sourceStart, end0: pl.segment.sourceEnd })}
            />
          )}
          {main && (
            <span className="tl-label">
              {formatTimecode(pl.timelineEnd - pl.timelineStart)}
              {speedOf(pl.segment) !== 1 && ` · ${speedText(speedOf(pl.segment))}`}
            </span>
          )}
          {main && (
            <span
              className="tl-grip end"
              onPointerDown={(e) => press(e, { kind: 'segment', id: pl.segment.id, mode: 'end', start0: pl.segment.sourceStart, end0: pl.segment.sourceEnd })}
            />
          )}
        </div>
      );
    });

  // Activity strip: pointer speed + clicks per 0.5 s bin, drawn in timeline time.
  const activityStrip = useMemo(
    () =>
      activityBins(placements, cursors).map((b, i) => (
        <span
          key={i}
          style={{ left: (b.t / TICKS_PER_SECOND) * pps, width: Math.max(1, pps * ACTIVITY_BIN_SECONDS - 1), height: 2 + b.v * 9, opacity: 0.25 + b.v * 0.75 }}
        />
      )),
    [placements, cursors, pps],
  );

  const markers = useMemo(() => markerTimes(recordings, placements), [recordings, placements]);

  const step = niceStep(pps);
  const ticks: ReactNode[] = [];
  for (let i = 0; i * step <= duration / TICKS_PER_SECOND + step; i++) {
    const s = i * step;
    ticks.push(
      <span key={s} className="tl-tick" style={{ left: s * pps }}>
        {tickLabel(s, step)}
      </span>,
    );
  }

  const row = (label: string, icon: IconName, cls: string, height: number, children: ReactNode, draw?: { lane: DrawLane; empty: boolean; hint: string }) => {
    const thin = !!draw?.empty && addLane !== draw.lane;
    return (
      <div className={`tl-row ${cls}${thin ? ' is-thin' : ''}`} style={{ height: thin ? THIN : height }}>
        <div className="tl-row-label">
          <Icon name={icon} size={thin ? 12 : 14} />
          <span>{label}</span>
        </div>
        {/* Empty space never moves the playhead: it clears the selection, or draws a range on drawable lanes. */}
        <div
          className={`tl-row-body${draw ? ' is-drawable' : ''}`}
          data-lane={draw?.lane}
          onPointerDown={(e) => trackPress(e, draw?.lane, () => store.select(null))}
        >
          {draw?.empty && <span className="tl-lane-hint">{draw.hint}</span>}
          {children}
          {draft && draw && draft.lane === draw.lane && (
            <div className={`tl-draft tl-draft-${draft.lane}`} style={{ left: x(draft.start), width: Math.max(4, x(draft.end) - x(draft.start)) }}>
              <span className="mono">{t('{n} s', { n: ((draft.end - draft.start) / TICKS_PER_SECOND).toFixed(1) })}</span>
            </div>
          )}
        </div>
      </div>
    );
  };

  const ZL = 34;
  const TL = 28;
  const ML = 30;
  const CL = 30;
  const PL = 26;
  const AL = 40;
  const wave = (kind: 'mic' | 'system' | 'music') =>
    waveform && (
      <AudioWave
        kind={kind}
        gain={kind === 'music' ? (music?.gain ?? 0) : waveGain(project.audio[kind], audioInfo[kind])}
        project={project}
        placements={placements}
        pxPerSecond={pps}
        waveform={waveform}
        scrollRef={scrollRef}
        labelWidth={LABEL_W}
      />
    );

  return (
    <div className={`timeline${cutting ? ' is-cutting' : ''}${addLane ? ` is-adding adding-${addLane}` : ''}`}>
      <div className="tl-scroll" ref={scrollRef} onWheel={onWheel}>
        <div
          className="tl-content"
          style={{ width: LABEL_W + x(duration) + AFTER }}
          onPointerDownCapture={onCutDown}
          onPointerMove={(e) => {
            onCutMove(e);
            onAddMove(e);
          }}
          onPointerLeave={() => {
            setCutAt(null);
            setAddHover(null);
          }}
        >
          <div className="tl-ruler">
            <RulerTime store={store} />
            <div className="tl-ruler-body" onPointerDown={(e) => trackPress(e)}>
              {ticks}
              <div className="tl-activity">{activityStrip}</div>
              {markers.map((m) => {
                const label = t('Marca en {time}', { time: formatTimecode(m, project.sequence.fps) });
                return (
                  <button
                    key={m}
                    type="button"
                    className="tl-marker"
                    style={{ left: x(m) }}
                    title={label}
                    aria-label={label}
                    onPointerDown={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        seekTo(m);
                      }
                    }}
                    onClick={() => seekTo(m)}
                  >
                    <Icon name="marker" size={11} />
                  </button>
                );
              })}
            </div>
          </div>
          {row(t('Texto'), 'text', 'tr-text', TL * textLayout.count, itemBlocks('text', textLayout, TL), {
            lane: 'text',
            empty: textLayout.flat.length === 0,
            hint: t('Arrastra aquí para añadir un texto'),
          })}
          {captions
            ? row(
                t('Subtítulos'),
                'captions',
                'tr-caption',
                TL,
                <>
                  {captionBlocks.map(({ line, r, i }) => {
                    const on = selection?.kind === 'caption' && selection.id === line.id;
                    return (
                      <div
                        key={`${line.id}-${i}`}
                        className={`tl-item tl-caption${on ? ' is-selected' : ''}`}
                        style={{ left: x(r.start), width: Math.max(2, x(r.end) - x(r.start)) }}
                        role="button"
                        tabIndex={0}
                        aria-label={t('Subtítulo: {text}', { text: lineText(line) })}
                        onPointerDown={(e) =>
                          trackPress(e, undefined, () => {
                            e.stopPropagation();
                            openCaption(line.id, r);
                          })
                        }
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          e.preventDefault();
                          e.stopPropagation();
                          openCaption(line.id, r);
                        }}
                      >
                        <span className="tl-label">{lineText(line)}</span>
                      </div>
                    );
                  })}
                </>,
              )
            : spokenRecordings(project).length > 0 &&
              row(
                t('Subtítulos'),
                'captions',
                'tr-caption',
                ADD_LANE_H,
                <button
                  type="button"
                  className="tl-add-lane"
                  disabled={listening}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => void addCaptions()}
                >
                  <Icon name="plus" size={12} />
                  {listening ? t('Escuchando…') : t('Crear subtítulos')}
                </button>,
              )}
          {row(t('Zoom'), 'zoom', 'tr-zoom', ZL * zoomLayout.count, itemBlocks('zoom', zoomLayout, ZL), {
            lane: 'zoom',
            empty: zoomLayout.flat.length === 0,
            hint: t('Arrastra aquí para añadir un zoom'),
          })}
          {row(t('Lupa'), 'magnifier', 'tr-magnifier', ML * magnifierLayout.count, itemBlocks('magnifier', magnifierLayout, ML), {
            lane: 'magnifier',
            empty: magnifierLayout.flat.length === 0,
            hint: t('Arrastra aquí para añadir una lupa'),
          })}
          {hasKind('camera') &&
            row(t('Cámara dinámica'), 'layout', 'tr-camlayout', CL * cameraLayout.count, itemBlocks('camera', cameraLayout, CL), {
              lane: 'camera',
              empty: cameraLayout.flat.length === 0,
              hint: t('Arrastra aquí para añadir un movimiento de cámara'),
            })}
          {row(t('Privacidad'), 'privacy', 'tr-privacy', PL * privacyLayout.count + 4, itemBlocks('privacy', privacyLayout, PL), {
            lane: 'privacy',
            empty: privacyLayout.flat.length === 0,
            hint: t('Arrastra aquí para ocultar un área'),
          })}
          {row(
            t('Pantalla'),
            'screen',
            'tr-screen',
            46,
            <>
              {segmentBlocks('screen')}
              {/* End of the timeline: add another video from the computer. */}
              <button
                type="button"
                className="tl-add-clip"
                style={{ left: x(duration) + ADD_GAP, width: ADD_W }}
                title={t('Añadir un video desde tu computadora')}
                aria-label={t('Añadir un video desde tu computadora')}
                disabled={importing}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => void addVideo()}
              >
                <Icon name="plus" size={16} />
                <span>{importing ? t('Añadiendo…') : t('Añadir video')}</span>
              </button>
            </>,
          )}
          {hasKind('camera') && row(t('Cámara'), 'camera', 'tr-camera', 26, segmentBlocks('camera'))}
          {hasKind('mic') &&
            row(
              t('Micrófono'),
              'mic',
              'tr-mic',
              AL,
              <>
                {segmentBlocks('mic')}
                {wave('mic')}
              </>,
            )}
          {hasKind('system') &&
            row(
              systemLabel,
              'speaker',
              'tr-system',
              AL,
              <>
                {segmentBlocks('system')}
                {wave('system')}
              </>,
            )}
          {music
            ? row(
                t('Música'),
                'music',
                'tr-music',
                AL,
                <>
                  <div
                    className={`tl-seg tl-seg-music${selection?.kind === 'music' ? ' is-selected' : ''}`}
                    style={{ left: 0, width: Math.max(2, x(duration)) }}
                    role="button"
                    tabIndex={0}
                    aria-label={t('Música: {name}', { name: music.name })}
                    onPointerDown={(e) =>
                      trackPress(e, undefined, () => {
                        e.stopPropagation();
                        store.select({ kind: 'music', id: 'music' });
                      })
                    }
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      e.stopPropagation();
                      store.select({ kind: 'music', id: 'music' });
                    }}
                  >
                    <span className="tl-label tl-music-name">{music.name}</span>
                  </div>
                  {wave('music')}
                </>,
              )
            : duration > 0 &&
              row(
                t('Música'),
                'music',
                'tr-music',
                ADD_LANE_H,
                <button type="button" className="tl-add-lane" disabled={importing} onPointerDown={(e) => e.stopPropagation()} onClick={() => void addMusic()}>
                  <Icon name="plus" size={12} />
                  {t('Añadir música')}
                </button>,
              )}
          {addLane && addHover !== null && !draft && (
            <div className={`tl-addline tl-addline-${addLane}`} style={{ left: LABEL_W + x(addHover) }}>
              <span className="tl-addline-label">
                {addLane === 'zoom'
                  ? t('+ Zoom')
                  : addLane === 'camera'
                    ? t('+ Movimiento de cámara')
                    : addLane === 'magnifier'
                      ? t('+ Lupa')
                      : addLane === 'text'
                        ? t('+ Texto')
                        : t('+ Área de privacidad')}
              </span>
            </div>
          )}
          {cutting && cutAt !== null && (
            <div className="tl-cutline" style={{ left: LABEL_W + x(cutAt) }}>
              <span className="tl-cutline-label mono">{formatTimecode(cutAt, project.sequence.fps)}</span>
            </div>
          )}
          <PlayheadLine store={store}>
            <span
              className="tl-playhead-hit"
              title={t('Arrastra el cabezal de reproducción')}
              onPointerDown={(e) => press(e, { kind: 'playhead', mode: 'move', start0: 0, end0: 0 })}
            />
            <span
              className="tl-playhead-knob"
              title={t('Arrastra el cabezal de reproducción')}
              onPointerDown={(e) => press(e, { kind: 'playhead', mode: 'move', start0: 0, end0: 0 })}
            />
          </PlayheadLine>
        </div>
      </div>
    </div>
  );
}
