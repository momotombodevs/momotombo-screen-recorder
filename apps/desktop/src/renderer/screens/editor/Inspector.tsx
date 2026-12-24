import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  BACKGROUND_PRESETS,
  DEFAULT_CAMERA_MOVE,
  DEFAULT_CAMERA_SPLIT,
  MAGNIFIER_LIMITS,
  activeVariant,
  addCameraMoveAt,
  setCameraMovePosition,
  layoutSegments,
  presetTransition,
  removeCameraLayout,
  removeMagnifier,
  removePrivacy,
  removeSegment,
  removeZoom,
  resolvedBaseCamera,
  resolvedFrameStyle,
  setAudio,
  setStyle,
  setSyncOffset,
  setZoomSensitivity,
  DEFAULT_CUT_TRANSITION,
  GRADE_LIMITS,
  GRADE_PRESETS,
  gradeOf,
  type Grade,
  setCutTransition,
  setSegmentSpeed,
  type CutTransition,
  type Segment,
  speedOf,
  timelineToSource,
  updateCameraLayout,
  updateMagnifier,
  updatePrivacy,
  updateVariant,
  updateZoom,
  AUDIO_LIMITS,
  MAX_AUDIO_GAIN,
  type AudioChannel,
  type Background,
  type CameraLayout,
  type CameraShape,
  type DeepPartial,
  type Easing,
  type MagnifierShape,
  type MagnifierStyle,
  type PrivacyEffect,
  type Project,
  type Transition,
  type ZoomItem,
  pictureAspect,
  MUSIC_LIMITS,
  sequenceDuration,
  setMusic,
  updateMusic,
  type MusicTrack,
} from '@momotombo/project-model';
import { TICKS_PER_SECOND, msToTicks, secondsToTicks, ticksToMs, ticksToSeconds, type Ticks } from '@momotombo/timing';
import type { Player } from '../../playback/player';
import { useEditor, type EditorStore, type InspectorTab } from '../../state/editor-store';
import { Badge, Button, ColorInput, Field, Section, Segmented, Select, Slider, Swatch, Toggle } from '../../ui/controls';
import { Icon } from '../../ui/icons';
import { place } from './placement';
import { CaptionPanel } from './CaptionPanel';
import { speedText } from './timeline-scale';
import { TextPanel } from './TextPanel';
import { PLACE_GRID, placeName } from './camera-names';
import { SelectedHeader } from './SelectedHeader';
import { clearZoomSuggestions, noSuggestionMessage, runZoomSuggestions, type ZoomRun } from './zoom-actions';
import { t } from '../../i18n';
import { probe } from '../../perf-probe';
import type { Loudness } from '../../audio/measure';
import { VOICE_PRESET, normalizeGainDb } from '../../audio/voice-chain';

const pct = (v: number) => `${Math.round(v * 100)}%`;
const secs = (v: number) => t('{n} s', { n: v.toFixed(2) });

const SPEEDS = [0.5, 1, 1.5, 2, 4, 8];

type TransitionChoice = 'smooth' | 'fast' | 'custom' | 'instant';

function choiceOf(t: Transition): TransitionChoice {
  if (t.easing.kind === 'instant') return 'instant';
  if (t.easing.kind === 'preset') return t.easing.name;
  return 'custom';
}

function TransitionEditor({ label, value, onChange }: { label: string; value: Transition; onChange: (t: Transition, commit?: boolean) => void }) {
  const choice = choiceOf(value);
  const custom = value.easing.kind === 'bezier' || value.easing.kind === 'spring' || value.easing.kind === 'linear';
  return (
    <div className="field-group">
      <Segmented<TransitionChoice>
        label={label}
        size="sm"
        value={choice}
        options={[
          { value: 'smooth', label: t('Suave') },
          { value: 'fast', label: t('Rápido') },
          { value: 'custom', label: t('Manual') },
          { value: 'instant', label: t('Inmediato') },
        ]}
        onChange={(c) => {
          if (c === 'smooth' || c === 'fast') onChange(presetTransition(c), true);
          else if (c === 'instant') onChange({ duration: 0, easing: { kind: 'instant' } }, true);
          else onChange({ duration: value.duration || secondsToTicks(0.6), easing: { kind: 'bezier', x1: 0.33, y1: 0, x2: 0.15, y2: 1 } }, true);
        }}
      />
      {custom && (
        <>
          <Slider
            label={t('Duración')}
            value={value.duration / TICKS_PER_SECOND}
            min={0.1}
            max={3}
            step={0.05}
            format={secs}
            onChange={(v) => onChange({ ...value, duration: secondsToTicks(v) })}
          />
          <Select<'bezier' | 'spring' | 'linear'>
            label={t('Curva')}
            value={value.easing.kind as 'bezier' | 'spring' | 'linear'}
            options={[
              { value: 'bezier', label: t('Desaceleración') },
              { value: 'spring', label: t('Resorte') },
              { value: 'linear', label: t('Lineal') },
            ]}
            onChange={(k) => {
              const easing: Easing =
                k === 'spring'
                  ? { kind: 'spring', zeta: 0.72, omega: 12 }
                  : k === 'linear'
                    ? { kind: 'linear' }
                    : { kind: 'bezier', x1: 0.33, y1: 0, x2: 0.15, y2: 1 };
              onChange({ ...value, easing }, true);
            }}
          />
        </>
      )}
    </div>
  );
}

// ─── Selected item panels ─────────────────────────────────────────────────────

function ZoomTarget({ store, player, item }: { store: EditorStore; player: Player; item: ZoomItem }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const rec = store.project.recordings[item.recordingId];
  const aspect = pictureAspect(rec?.sources.screen) ?? 16 / 10;
  useEffect(() => {
    const c = ref.current;
    const v = player.elementsFor(item.recordingId)?.screen;
    if (!c || !v) return;
    const draw = () => {
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#0a0910';
      ctx.fillRect(0, 0, c.width, c.height);
      if (v.readyState >= 2) ctx.drawImage(v, 0, 0, c.width, c.height);
    };
    draw();
    v.addEventListener('seeked', draw);
    return () => v.removeEventListener('seeked', draw);
  }, [item.recordingId, player]);
  const w = 1 / item.scale;
  const left = Math.min(1 - w, Math.max(0, item.center.x - w / 2));
  const top = Math.min(1 - w, Math.max(0, item.center.y - w / 2));
  const move = (e: React.PointerEvent) => {
    if (e.buttons !== 1) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const center = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    store.apply((p) => updateZoom(p, item.id, { center }), { coalesce: `zt-${item.id}` });
  };
  const nudge = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const at = (v: number, d: number) => Math.min(1, Math.max(0, v + d));
    const center = { x: at(item.center.x, step[0]!), y: at(item.center.y, step[1]!) };
    store.apply((p) => updateZoom(p, item.id, { center }), { coalesce: `zt-${item.id}` });
  };
  return (
    <div
      className="zoom-target"
      role="group"
      tabIndex={0}
      aria-label={t('Punto del zoom. Muévelo con las flechas.')}
      onKeyDown={nudge}
      onKeyUp={() => store.endGesture()}
      style={{ aspectRatio: String(aspect) }}
      onPointerDown={(e) => {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={move}
      onPointerUp={() => store.endGesture()}
    >
      <canvas ref={ref} width={320} height={Math.round(320 / aspect)} />
      <span className="zoom-target-rect" style={{ left: `${left * 100}%`, top: `${top * 100}%`, width: `${w * 100}%`, height: `${w * 100}%` }} />
    </div>
  );
}

function MusicPanel({ store, music, end }: { store: EditorStore; music: MusicTrack; end: Ticks }) {
  const set = (patch: DeepPartial<MusicTrack>, coalesce?: string) => store.apply((p) => updateMusic(p, patch), coalesce ? { coalesce } : {});
  const time = (key: 'start' | 'fadeIn' | 'fadeOut', label: string, max: number) => (
    <Slider
      label={label}
      value={ticksToSeconds(music[key])}
      min={0}
      max={max}
      step={0.1}
      onChange={(v) => set({ [key]: Math.min(secondsToTicks(v), key === 'start' ? music.duration - 1 : MUSIC_LIMITS.fade.max) }, `music-${key}`)}
      format={(v) => t('{n} s', { n: v.toFixed(1) })}
    />
  );
  return (
    <div className="selected-panel">
      <SelectedHeader lane="music" title={music.name} start={0} end={end} />
      <Slider label={t('Volumen')} value={music.gain} {...MUSIC_LIMITS.gain} step={0.01} onChange={(gain) => set({ gain }, 'music-gain')} format={pct} />
      <Toggle label={t('Silenciar')} checked={music.muted} onChange={(muted) => set({ muted })} />
      <Toggle label={t('Bajar cuando hay voz')} checked={music.duck.enabled} onChange={(enabled) => set({ duck: { enabled } })} />
      {music.duck.enabled && (
        <Slider
          label={t('Cuánto baja')}
          value={music.duck.amountDb}
          {...MUSIC_LIMITS.duckDb}
          step={1}
          onChange={(amountDb) => set({ duck: { amountDb } }, 'music-duck')}
          format={(v) => `${v} dB`}
        />
      )}
      {time('start', t('Empezar en el segundo'), Math.floor(ticksToSeconds(music.duration) * 10) / 10)}
      {time('fadeIn', t('Entrada gradual'), 10)}
      {time('fadeOut', t('Salida gradual'), 10)}
      <Button icon="trash" variant="ghost" size="sm" onClick={() => store.apply((p) => setMusic(p, null))}>
        {t('Quitar música')}
      </Button>
    </div>
  );
}

function SelectedPanel({ store, player }: { store: EditorStore; player: Player }) {
  const project = useEditor(store, (s) => s.project);
  const selection = useEditor(store, (s) => s.selection);
  const playhead = useEditor(store, (s) => s.settledPlayhead);
  if (!selection) return null;

  if (selection.kind === 'zoom') {
    const z = project.zooms.find((i) => i.id === selection.id);
    if (!z) return null;
    const set = (patch: Parameters<typeof updateZoom>[2], commit = false) =>
      store.apply((p) => updateZoom(p, z.id, patch), commit ? {} : { coalesce: `z-${z.id}` });
    return (
      <div className="selected-panel">
        <SelectedHeader lane="zoom" title={t('Zoom')} start={z.start} end={z.end}>
          {z.origin === 'auto' && <Badge>{t('Sugerencia')}</Badge>}
        </SelectedHeader>
        <Segmented<'region' | 'follow'>
          size="sm"
          label={t('Modo')}
          value={z.mode}
          options={[
            { value: 'region', label: t('Objetivo fijo') },
            { value: 'follow', label: t('Seguir el cursor') },
          ]}
          onChange={(mode) => set({ mode }, true)}
        />
        <Slider
          label={t('Nivel de zoom')}
          value={z.scale}
          min={1.1}
          max={4}
          step={0.05}
          format={(v) => `${v.toFixed(2)}×`}
          onChange={(scale) => set({ scale })}
        />
        {z.mode === 'region' && (
          <Field label={t('Punto del zoom')}>
            <ZoomTarget store={store} player={player} item={z} />
          </Field>
        )}
        <TransitionEditor label={t('Entrada')} value={z.enter} onChange={(enter, c) => set({ enter } as never, c)} />
        <TransitionEditor label={t('Salida')} value={z.exit} onChange={(exit, c) => set({ exit } as never, c)} />
        <Button icon="trash" variant="ghost" size="sm" onClick={() => store.apply((p) => removeZoom(p, z.id))}>
          {t('Eliminar zoom')}
        </Button>
      </div>
    );
  }

  if (selection.kind === 'magnifier') {
    const it = project.magnifiers.find((i) => i.id === selection.id);
    if (!it) return null;
    const L = MAGNIFIER_LIMITS;
    const set = (patch: Parameters<typeof updateMagnifier>[2]) => store.apply((p) => updateMagnifier(p, it.id, patch), { coalesce: `m-${it.id}` });
    return (
      <div className="selected-panel">
        <SelectedHeader lane="magnifier" title={t('Lupa')} start={it.start} end={it.end} />
        <Slider
          label={t('Tamaño')}
          value={it.size}
          min={L.size.min}
          max={L.size.max}
          step={10}
          onChange={(size) => set({ size })}
          format={(v) => `${Math.round(v)} px`}
        />
        <Slider
          label={t('Nivel de zoom')}
          value={it.zoom}
          min={L.zoom.min}
          max={L.zoom.max}
          step={0.05}
          onChange={(zoom) => set({ zoom })}
          format={(v) => `${v.toFixed(2)}×`}
        />
        <Button icon="trash" variant="ghost" size="sm" onClick={() => store.apply((p) => removeMagnifier(p, it.id))}>
          {t('Eliminar lupa')}
        </Button>
      </div>
    );
  }

  if (selection.kind === 'text') {
    const it = project.texts.find((i) => i.id === selection.id);
    return it ? <TextPanel key={it.id} store={store} item={it} /> : null;
  }

  if (selection.kind === 'privacy') {
    const it = project.privacy.find((i) => i.id === selection.id);
    if (!it) return null;
    const set = (patch: Parameters<typeof updatePrivacy>[2], commit = false) =>
      store.apply((p) => updatePrivacy(p, it.id, patch), commit ? {} : { coalesce: `p-${it.id}` });
    const kind = it.effect.kind;
    const notes: Record<PrivacyEffect['kind'], string> = {
      solid: t('El más seguro para datos sensibles.'),
      frosted: t('Lo que oculta no se puede recuperar.'),
      blur: t('Un texto corto se puede adivinar. Para datos sensibles, usa Opaco.'),
      pixelate: t('Un texto pequeño se puede recuperar. Para datos sensibles, usa Opaco.'),
    };
    const pos = timelineToSource(project, playhead, layoutSegments(project));
    return (
      <div className="selected-panel">
        <SelectedHeader lane="privacy" title={t('Área de privacidad')} start={it.start} end={it.end} />
        <Segmented<PrivacyEffect['kind']>
          size="sm"
          pairs
          label={t('Efecto')}
          value={kind}
          options={[
            { value: 'solid', label: t('Opaco') },
            { value: 'frosted', label: t('Vidrio esmerilado') },
            { value: 'blur', label: t('Desenfoque') },
            { value: 'pixelate', label: t('Pixelado') },
          ]}
          onChange={(k) =>
            set(
              {
                effect:
                  k === 'solid'
                    ? { kind: 'solid', color: '#16171B' }
                    : k === 'blur'
                      ? { kind: 'blur', strength: 0.6 }
                      : k === 'pixelate'
                        ? { kind: 'pixelate', block: 18 }
                        : { kind: 'frosted' },
              } as never,
              true,
            )
          }
        />
        <p className={`note${kind === 'blur' || kind === 'pixelate' ? ' is-warning' : ''}`}>
          <Icon name={kind === 'blur' || kind === 'pixelate' ? 'warning' : 'shield'} size={14} />
          {notes[kind]}
        </p>
        {it.effect.kind === 'solid' && (
          <ColorInput label={t('Color')} value={it.effect.color} onChange={(color) => set({ effect: { kind: 'solid', color } } as never)} />
        )}
        {it.effect.kind === 'blur' && (
          <Slider
            label={t('Intensidad')}
            value={it.effect.strength}
            min={0.2}
            max={1}
            onChange={(strength) => set({ effect: { kind: 'blur', strength } } as never)}
            format={pct}
          />
        )}
        {it.effect.kind === 'pixelate' && (
          <Slider
            label={t('Tamaño del bloque')}
            value={it.effect.block}
            min={12}
            max={64}
            step={1}
            onChange={(block) => set({ effect: { kind: 'pixelate', block } } as never)}
            format={(v) => `${v} px`}
          />
        )}
        <Slider label={t('Radio de las esquinas')} value={it.cornerRadius} min={0} max={0.5} onChange={(cornerRadius) => set({ cornerRadius })} format={pct} />
        <Slider
          label={t('Margen de seguridad')}
          value={it.padFrames}
          min={0}
          max={10}
          step={1}
          onChange={(padFrames) => set({ padFrames })}
          format={(v) => t('{n} fotogramas', { n: v })}
        />
        <div className="row-actions">
          <Button
            size="sm"
            icon="marker"
            disabled={!pos || pos.recordingId !== it.recordingId}
            onClick={() => {
              if (!pos) return;
              const t = pos.sourceTime;
              const region = it.keyframes.length ? it.keyframes.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)).region : it.region;
              const kf = [...it.keyframes.filter((k) => Math.abs(k.t - t) > secondsToTicks(1 / 60)), { t, region }].sort((a, b) => a.t - b.t);
              set({ keyframes: kf } as never, true);
            }}
          >
            {t('Añadir fotograma clave aquí')}
          </Button>
          {it.keyframes.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => set({ keyframes: [], region: it.keyframes[0]!.region } as never, true)}>
              {t('Borrar fotogramas clave ({n})', { n: it.keyframes.length })}
            </Button>
          )}
        </div>
        <Button icon="trash" variant="ghost" size="sm" onClick={() => store.apply((p) => removePrivacy(p, it.id))}>
          {t('Eliminar área')}
        </Button>
      </div>
    );
  }

  if (selection.kind === 'camera') {
    const it = project.cameraLayouts.find((i) => i.id === selection.id);
    if (!it) return null;
    return (
      <div className="selected-panel">
        <SelectedHeader lane="camera" title={t('Movimiento de cámara')} start={it.start} end={it.end} />
        {([1, 2] as const).map((which) => {
          const pos = which === 1 ? it.layout.position : it.second?.position;
          const size = which === 1 ? it.layout.size : (it.second?.size ?? it.layout.size);
          const set = (patch: { position?: { x: number; y: number }; size?: number }, commit = true) =>
            store.apply((p) => setCameraMovePosition(p, it.id, which, patch), commit ? {} : { coalesce: `c-pos-${it.id}-${which}` });
          return (
            <div key={which} className={`cam-position${pos ? '' : ' is-empty'}`}>
              <header>
                <span className="cam-badge">{which}</span>
                <strong>{which === 1 ? t('Posición 1') : t('Posición 2')}</strong>
                <span className="muted small">{pos ? placeName(pos) : t('Sin elegir')}</span>
              </header>
              <div className="place-grid" role="radiogroup" aria-label={which === 1 ? t('Posición 1') : t('Posición 2')}>
                {PLACE_GRID.map((c) => {
                  const on = !!pos && placeName(pos) === placeName(c);
                  return (
                    <button
                      key={`${c.x}-${c.y}`}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      className={on ? 'is-on' : ''}
                      title={placeName(c)}
                      onClick={() => set({ position: c })}
                    >
                      <span />
                    </button>
                  );
                })}
              </div>
              {pos && <Slider label={t('Tamaño')} value={size} min={0.1} max={0.95} onChange={(v) => set({ size: v }, false)} format={pct} />}
            </div>
          );
        })}
        <Slider
          label={t('Momento del movimiento')}
          value={it.split ?? DEFAULT_CAMERA_SPLIT}
          min={0.1}
          max={0.9}
          step={0.01}
          onChange={(split) => store.apply((p) => updateCameraLayout(p, it.id, { split }), { coalesce: `c-split-${it.id}` })}
          format={pct}
        />
        <TransitionEditor
          label={t('Transición')}
          value={it.enter}
          onChange={(enter, c) => store.apply((p) => updateCameraLayout(p, it.id, { enter } as never), c ? {} : { coalesce: `c-${it.id}` })}
        />
        <CameraFields
          layout={it.layout}
          compact
          onChange={(layout, commit) => store.apply((p) => updateCameraLayout(p, it.id, { layout } as never), commit ? {} : { coalesce: `c-${it.id}` })}
        />
        <Button icon="trash" variant="ghost" size="sm" onClick={() => store.apply((p) => removeCameraLayout(p, it.id))}>
          {t('Eliminar movimiento de cámara')}
        </Button>
      </div>
    );
  }

  if (selection.kind === 'caption') {
    const line = project.captions?.lines.find((l) => l.id === selection.id);
    return line && project.captions ? <CaptionPanel key={line.id} store={store} captions={project.captions} line={line} /> : null;
  }

  if (selection.kind === 'music') return project.music && <MusicPanel store={store} music={project.music} end={sequenceDuration(project)} />;

  const seg = project.sequence.segments.find((s) => s.id === selection.id);
  if (!seg) return null;
  return (
    <div className="selected-panel">
      <SelectedHeader
        lane="screen"
        title={t('Sección')}
        timesOf={t('Dentro de la grabación')}
        start={seg.sourceStart}
        end={seg.sourceEnd}
        speed={speedOf(seg)}
      />
      <Segmented
        label={t('Velocidad')}
        size="sm"
        value={String(speedOf(seg))}
        options={[...new Set([...SPEEDS, speedOf(seg)])].sort((a, b) => a - b).map((v) => ({ value: String(v), label: speedText(v) }))}
        onChange={(v) => store.apply((p) => setSegmentSpeed(p, seg.id, Number(v)))}
      />
      {seg !== project.sequence.segments[0] && <CutTransitionEditor store={store} segment={seg} />}
      <Button
        icon="trash"
        variant="ghost"
        size="sm"
        disabled={project.sequence.segments.length < 2}
        onClick={() => store.apply((p) => removeSegment(p, seg.id))}
      >
        {t('Eliminar sección')}
      </Button>
    </div>
  );
}

type GradePreset = keyof typeof GRADE_PRESETS;
type CutChoice = 'none' | CutTransition['kind'];

/** How a section comes in after the one before it. */
function CutTransitionEditor({ store, segment }: { store: EditorStore; segment: Segment }) {
  const value = segment.transitionIn;
  const set = (transition: CutTransition | null, coalesce?: string) => store.apply((p) => setCutTransition(p, segment.id, transition), { coalesce });
  const cuts = store.project.sequence.segments.slice(1);
  return (
    <>
      <Segmented<CutChoice>
        label={t('Transición')}
        size="sm"
        value={value?.kind ?? 'none'}
        options={[
          { value: 'none', label: t('Corte') },
          { value: 'fade', label: t('Fundido') },
          { value: 'flash', label: t('Destello') },
          { value: 'zoom', label: t('Zoom') },
          { value: 'slide', label: t('Barrido') },
        ]}
        onChange={(kind) => set(kind === 'none' ? null : { ...DEFAULT_CUT_TRANSITION, ...value, kind })}
      />
      {value && (
        <Slider
          label={t('Duración')}
          value={value.duration / TICKS_PER_SECOND}
          min={0.2}
          max={2}
          step={0.1}
          format={secs}
          onChange={(v) => set({ ...value, duration: secondsToTicks(v) }, `cut-${segment.id}`)}
        />
      )}
      {value && cuts.length > 1 && (
        <Button variant="ghost" size="sm" onClick={() => store.apply((p) => cuts.reduce((next, s) => setCutTransition(next, s.id, value), p))}>
          {t('Usar en todos los cortes')}
        </Button>
      )}
    </>
  );
}

// ─── Shared camera controls ───────────────────────────────────────────────────

/** Camera look. `compact` (inside a camera move) leaves out size and position, which each of the move's positions has. */
function CameraFields({
  layout,
  onChange,
  compact = false,
}: {
  layout: CameraLayout;
  onChange: (patch: Partial<CameraLayout>, commit?: boolean) => void;
  compact?: boolean;
}) {
  const shapes: { value: CameraShape; label: string }[] = [
    { value: 'circle', label: t('Círculo') },
    { value: 'squircle', label: t('Cuadrado suave') },
    { value: 'rounded', label: t('Redondeado') },
    { value: 'square', label: t('Cuadrado') },
    { value: 'rect', label: t('Rectángulo') },
    { value: 'free', label: t('Libre') },
  ];
  const corners: { label: string; pos: { x: number; y: number } }[] = [
    { label: t('Arriba a la izquierda'), pos: { x: 0.12, y: 0.2 } },
    { label: t('Arriba a la derecha'), pos: { x: 0.885, y: 0.2 } },
    { label: t('Centro'), pos: { x: 0.5, y: 0.5 } },
    { label: t('Abajo a la izquierda'), pos: { x: 0.12, y: 0.8 } },
    { label: t('Abajo a la derecha'), pos: { x: 0.885, y: 0.8 } },
    { label: t('Abajo al centro'), pos: { x: 0.5, y: 0.82 } },
  ];
  return (
    <>
      <Toggle label={t('Visible')} checked={layout.visible} onChange={(visible) => onChange({ visible }, true)} />
      <Field label={t('Forma')}>
        <div className="shape-grid" role="radiogroup" aria-label={t('Forma')}>
          {shapes.map((s) => (
            <button
              key={s.value}
              type="button"
              role="radio"
              aria-checked={layout.shape === s.value}
              className={`shape-btn${layout.shape === s.value ? ' is-on' : ''}`}
              onClick={() => onChange({ shape: s.value }, true)}
            >
              <span className={`shape-glyph shape-${s.value}`} />
              <small>{s.label}</small>
            </button>
          ))}
        </div>
      </Field>
      {!compact && <Slider label={t('Tamaño')} value={layout.size} min={0.1} max={0.95} onChange={(size) => onChange({ size })} format={pct} />}
      {(layout.shape === 'rounded' || layout.shape === 'rect' || layout.shape === 'free') && (
        <Slider
          label={t('Radio de las esquinas')}
          value={layout.cornerRadius}
          min={0}
          max={0.5}
          onChange={(cornerRadius) => onChange({ cornerRadius })}
          format={pct}
        />
      )}
      {layout.shape === 'free' && (
        <Slider
          label={t('Relación de aspecto')}
          value={layout.aspect}
          min={0.4}
          max={2.5}
          onChange={(aspect) => onChange({ aspect })}
          format={(v) => v.toFixed(2)}
        />
      )}
      <Slider label={t('Zoom de la cámara')} value={layout.zoom} min={1} max={2.5} onChange={(zoom) => onChange({ zoom })} format={(v) => `${v.toFixed(2)}×`} />
      {!compact && (
        <Field label={t('Posición')}>
          <div className="pos-grid" role="group" aria-label={t('Posición')}>
            {corners.map((c) => (
              <button key={c.label} type="button" className="pos-btn" title={c.label} aria-label={c.label} onClick={() => onChange({ position: c.pos }, true)}>
                <span style={{ left: `${c.pos.x * 100}%`, top: `${c.pos.y * 100}%` }} />
              </button>
            ))}
          </div>
        </Field>
      )}
      <Slider
        label={t('Borde')}
        value={layout.border.width}
        min={0}
        max={12}
        step={0.5}
        onChange={(width) => onChange({ border: { ...layout.border, width } })}
        format={(v) => `${v} px`}
      />
      {layout.border.width > 0 && (
        <ColorInput label={t('Color del borde')} value={layout.border.color} onChange={(color) => onChange({ border: { ...layout.border, color } })} />
      )}
      <Slider
        label={t('Sombra')}
        value={layout.shadow.opacity}
        min={0}
        max={0.8}
        onChange={(opacity) => onChange({ shadow: { ...layout.shadow, opacity } })}
        format={pct}
      />
      <Toggle label={t('Espejo')} checked={layout.mirror} onChange={(mirror) => onChange({ mirror }, true)} />
    </>
  );
}

// ─── Tabs ─────────────────────────────────────────────────────────────────────

/** Colour of the recording or of the camera: a starting point, then the detail. */
function ColorSection({ store, source, title }: { store: EditorStore; source: 'screen' | 'camera'; title: string }) {
  const grade = gradeOf(
    useEditor(store, (s) => s.project),
    source,
  );
  const set = (patch: Partial<Grade>, commit = false) =>
    store.apply((p) => setStyle(p, { color: { [source]: patch } }), commit ? {} : { coalesce: `grade-${source}` });
  const isPreset = (g: Grade) => (Object.keys(g) as (keyof Grade)[]).every((k) => g[k] === grade[k]);
  const preset = (Object.keys(GRADE_PRESETS) as GradePreset[]).find((k) => isPreset(GRADE_PRESETS[k]));
  const slider = (key: keyof Grade, label: string, format: (v: number) => string) => (
    <Slider label={label} value={grade[key]} {...GRADE_LIMITS[key]} step={0.05} format={format} onChange={(v) => set({ [key]: v })} />
  );
  const signed = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`;
  return (
    <Section title={title}>
      <Segmented<GradePreset | ''>
        size="sm"
        label={t('Aspecto')}
        value={preset ?? ''}
        options={[
          { value: 'none', label: t('Original') },
          { value: 'cinema', label: t('Cine') },
          { value: 'warm', label: t('Cálido') },
          { value: 'cold', label: t('Frío') },
          { value: 'mono', label: t('B y N') },
        ]}
        onChange={(k) => k && set(GRADE_PRESETS[k], true)}
      />
      {slider('exposure', t('Luz'), (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`)}
      {slider('contrast', t('Contraste'), signed)}
      {slider('saturation', t('Saturación'), signed)}
      {slider('temperature', t('Temperatura'), signed)}
    </Section>
  );
}

function StyleTab({ store }: { store: EditorStore }) {
  const project = useEditor(store, (s) => s.project);
  const variant = activeVariant(project);
  const frame = resolvedFrameStyle(project, variant);
  const bg = project.style.background;
  const setBg = (background: Background) => store.apply((p) => setStyle(p, { background } as never));
  const setFrame = (patch: Partial<typeof frame>, commit = false) => {
    const variantKeys = ['aspectMode', 'area'];
    const isVariantKey =
      Object.keys(patch).some((k) => variantKeys.includes(k)) || (variant.frameOverride && Object.keys(patch).some((k) => k in (variant.frameOverride ?? {})));
    store.apply(
      (p) => (isVariantKey ? updateVariant(p, variant.id, { frameOverride: patch }) : setStyle(p, { frame: patch })),
      commit ? {} : { coalesce: 'frame' },
    );
  };
  const presetColors = (b: Background): string[] =>
    b.kind === 'solid' ? [b.color] : b.kind === 'gradient' ? [b.from, b.to] : b.kind === 'aurora' ? [...b.colors] : ['#333'];
  return (
    <>
      <Section title={t('Fondo')}>
        <div className="swatch-grid">
          {BACKGROUND_PRESETS.map((p) => (
            <Swatch
              key={p.id}
              label={p.name}
              colors={presetColors(p.background)}
              active={JSON.stringify(p.background) === JSON.stringify(bg)}
              onClick={() => setBg(p.background)}
            />
          ))}
        </div>
        <Segmented<'solid' | 'gradient' | 'aurora'>
          size="sm"
          label={t('Tipo')}
          value={bg.kind === 'image' ? 'solid' : bg.kind}
          options={[
            { value: 'solid', label: t('Sólido') },
            { value: 'gradient', label: t('Degradado') },
            { value: 'aurora', label: t('Resplandor') },
          ]}
          onChange={(k) =>
            setBg(
              k === 'solid'
                ? { kind: 'solid', color: '#17181C' }
                : k === 'gradient'
                  ? { kind: 'gradient', from: '#1F2B24', to: '#7FB08E', angle: 135 }
                  : BACKGROUND_PRESETS[0]!.background,
            )
          }
        />
        {bg.kind === 'solid' && <ColorInput label={t('Color')} value={bg.color} onChange={(color) => setBg({ kind: 'solid', color })} />}
        {bg.kind === 'gradient' && (
          <>
            <ColorInput label={t('Inicio')} value={bg.from} onChange={(from) => setBg({ ...bg, from })} />
            <ColorInput label={t('Fin')} value={bg.to} onChange={(to) => setBg({ ...bg, to })} />
            <Slider
              label={t('Ángulo')}
              value={bg.angle}
              min={0}
              max={360}
              step={1}
              onChange={(angle) => setBg({ ...bg, angle })}
              format={(v) => `${Math.round(v)}°`}
            />
          </>
        )}
        {bg.kind === 'aurora' && (
          <>
            <div className="color-quad">
              {bg.colors.map((c, i) => (
                <ColorInput
                  key={i}
                  label={[t('Base'), t('Luz 1'), t('Luz 2'), t('Acento')][i]!}
                  value={c}
                  onChange={(v) => {
                    const colors = [...bg.colors] as typeof bg.colors;
                    colors[i] = v;
                    setBg({ ...bg, colors });
                  }}
                />
              ))}
            </div>
            <Slider label={t('Dispersión')} value={bg.seed} min={1} max={40} step={1} onChange={(seed) => setBg({ ...bg, seed })} format={(v) => String(v)} />
            <Slider
              label={t('Grano')}
              value={bg.grain}
              min={0}
              max={0.08}
              step={0.005}
              onChange={(grain) => setBg({ ...bg, grain })}
              format={(v) => pct(v / 0.08)}
            />
          </>
        )}
      </Section>
      <Section title={t('Marco de pantalla · {name}', { name: variant.name })}>
        <Segmented<'source' | 'fill'>
          size="sm"
          label={t('Ajuste')}
          value={frame.aspectMode}
          options={[
            { value: 'source', label: t('Proporción de la grabación') },
            { value: 'fill', label: t('Llenar el área') },
          ]}
          onChange={(aspectMode) => setFrame({ aspectMode }, true)}
        />
        <Slider
          label={t('Relleno')}
          value={frame.padding}
          min={0}
          max={0.16}
          step={0.005}
          onChange={(padding) => setFrame({ padding })}
          format={(v) => (v <= 0.0005 ? t('Ninguna') : pct(v / 0.16))}
        />
        {frame.padding <= 0.0005 && <p className="muted small">{t('Sin relleno no hay esquinas, sombra ni borde.')}</p>}
        <Slider
          label={t('Radio de las esquinas')}
          value={frame.radius}
          min={0}
          max={40}
          step={1}
          onChange={(radius) => setFrame({ radius })}
          format={(v) => `${v} px`}
        />
        <Slider
          label={t('Sombra')}
          value={frame.shadow.opacity}
          min={0}
          max={0.8}
          onChange={(opacity) => setFrame({ shadow: { ...frame.shadow, opacity } })}
          format={pct}
        />
        <Slider
          label={t('Suavidad de la sombra')}
          value={frame.shadow.blur}
          min={0}
          max={120}
          step={1}
          onChange={(blur) => setFrame({ shadow: { ...frame.shadow, blur } })}
          format={(v) => `${v} px`}
        />
        <Slider
          label={t('Borde')}
          value={frame.border.width}
          min={0}
          max={8}
          step={0.5}
          onChange={(width) => setFrame({ border: { ...frame.border, width } })}
          format={(v) => `${v} px`}
        />
        {frame.border.width > 0 && (
          <ColorInput label={t('Color del borde')} value={frame.border.color} onChange={(color) => setFrame({ border: { ...frame.border, color } })} />
        )}
      </Section>
      <ColorSection store={store} source="screen" title={t('Color de la grabación')} />
    </>
  );
}

function CameraTab({ store }: { store: EditorStore }) {
  const project = useEditor(store, (s) => s.project);
  const variant = activeVariant(project);
  const base = resolvedBaseCamera(project, variant);
  const hasCamera = Object.values(project.recordings).some((r) => r.sources.camera);
  if (!hasCamera)
    return (
      <p className="note">
        <Icon name="info" size={14} />
        {t('Este proyecto no tiene cámara.')}
      </p>
    );
  const setBase = (patch: Partial<CameraLayout>, commit?: boolean) =>
    store.apply(
      (p) => (variant.cameraOverride ? updateVariant(p, variant.id, { cameraOverride: patch }) : setStyle(p, { camera: patch })),
      commit ? {} : { coalesce: 'cam-base' },
    );
  /** Quick move from the playhead: starts where the camera is and goes to `to`. */
  const addMoveTo = (to: { position: { x: number; y: number }; size: number }) => {
    const r = addCameraMoveAt(project, store.getState().playhead, to);
    if (!r) {
      store.notify(t('Aquí no hay espacio.'));
      return;
    }
    store.apply(() => r.project);
    store.select({ kind: 'camera', id: r.id });
  };
  const addChange = (layout: CameraLayout) => {
    const pos = timelineToSource(project, store.getState().playhead, layoutSegments(project));
    if (!pos) return;
    place(store, 'cameraLayouts', {
      recordingId: pos.recordingId,
      start: pos.sourceTime,
      end: Math.min(pos.placement.segment.sourceEnd, pos.sourceTime + DEFAULT_CAMERA_MOVE * speedOf(pos.placement.segment)),
      origin: 'manual',
      layout,
      enter: presetTransition('smooth'),
    });
  };
  return (
    <>
      <Section title={t('Diseño predeterminado · {name}', { name: variant.name })}>
        <CameraFields layout={base} onChange={setBase} />
      </Section>
      <ColorSection store={store} source="camera" title={t('Color de la cámara')} />
      <Section title={t('Cámara dinámica')}>
        <div className="row-actions">
          <Button size="sm" icon="layout" onClick={() => addMoveTo({ position: { x: 0.5, y: 0.5 }, size: Math.min(0.62, base.size * 2.2) })}>
            {t('Agrandar y centrar')}
          </Button>
          <Button size="sm" icon="layout" onClick={() => addMoveTo({ position: { x: 0.12, y: base.position.y }, size: base.size })}>
            {t('Mover a la izquierda')}
          </Button>
          <Button size="sm" icon="privacy" onClick={() => addChange({ ...base, visible: false })}>
            {t('Ocultar en este intervalo')}
          </Button>
        </div>
      </Section>
    </>
  );
}

function CursorTab({ store }: { store: EditorStore }) {
  const project = useEditor(store, (s) => s.project);
  const c = project.style.cursor;
  const baked = Object.values(project.recordings).every((r) => r.capture.cursorInFrames);
  const set = (patch: Partial<typeof c>, commit = false) => store.apply((p) => setStyle(p, { cursor: patch }), commit ? {} : { coalesce: 'cursor' });
  return (
    <>
      {baked && (
        <p className="note is-warning">
          <Icon name="warning" size={14} />
          {t('El cursor ya viene en el video y no se puede cambiar.')}
        </p>
      )}
      <Section title={t('Cursor')}>
        <Toggle label={t('Mostrar el cursor')} checked={c.visible} onChange={(visible) => set({ visible }, true)} disabled={baked} />
        <Slider label={t('Tamaño')} value={c.scale} min={0.6} max={3} onChange={(scale) => set({ scale })} format={(v) => `${v.toFixed(2)}×`} />
        <Slider label={t('Suavizado del movimiento')} value={c.smoothing} min={0} max={1} onChange={(smoothing) => set({ smoothing })} format={pct} />
        <Segmented<'none' | 'ring' | 'pulse'>
          size="sm"
          label={t('Efecto de clic')}
          value={c.clickEffect}
          options={[
            { value: 'none', label: t('Ninguna') },
            { value: 'ring', label: t('Anillo') },
            { value: 'pulse', label: t('Onda') },
          ]}
          onChange={(clickEffect) => set({ clickEffect }, true)}
        />
        <Toggle label={t('Ocultar en reposo')} checked={c.hideWhenIdle} onChange={(hideWhenIdle) => set({ hideWhenIdle }, true)} />
      </Section>
    </>
  );
}

function MagnifierTab({ store }: { store: EditorStore }) {
  const project = useEditor(store, (s) => s.project);
  const cursors = useEditor(store, (s) => s.cursors);
  const m = project.style.magnifier;
  const L = MAGNIFIER_LIMITS;
  const noPointer = !Object.values(project.recordings).some((r) => cursors[r.id]?.hasSamples);
  const set = (patch: DeepPartial<MagnifierStyle>, commit = false) =>
    store.apply((p) => setStyle(p, { magnifier: patch }), commit ? {} : { coalesce: 'magnifier' });
  return (
    <>
      {noPointer && (
        <p className="note is-warning">
          <Icon name="warning" size={14} />
          {t('Sin datos del cursor, la lupa no aparece.')}
        </p>
      )}
      <Section title={t('Para intervalos nuevos')}>
        <Slider
          label={t('Tamaño')}
          value={m.size}
          min={L.size.min}
          max={L.size.max}
          step={10}
          onChange={(size) => set({ size })}
          format={(v) => `${Math.round(v)} px`}
        />
        <Slider
          label={t('Nivel de zoom')}
          value={m.zoom}
          min={L.zoom.min}
          max={L.zoom.max}
          step={0.05}
          onChange={(zoom) => set({ zoom })}
          format={(v) => `${v.toFixed(2)}×`}
        />
      </Section>
      <Section title={t('Aspecto · todos los intervalos')}>
        <Segmented<MagnifierShape>
          size="sm"
          label={t('Forma')}
          value={m.shape}
          options={[
            { value: 'circle', label: t('Círculo') },
            { value: 'rounded', label: t('Redondeado') },
          ]}
          onChange={(shape) => set({ shape }, true)}
        />
        <Slider
          label={t('Borde')}
          value={m.border.width}
          min={L.border.min}
          max={L.border.max}
          step={0.5}
          onChange={(width) => set({ border: { width } })}
          format={(v) => `${v} px`}
        />
        {m.border.width > 0 && <ColorInput label={t('Color del borde')} value={m.border.color} onChange={(color) => set({ border: { color } })} />}
        <Toggle label={t('Ocultar en reposo')} checked={m.hideWhenIdle} onChange={(hideWhenIdle) => set({ hideWhenIdle }, true)} />
      </Section>
    </>
  );
}

const GAIN = { min: 0, max: MAX_AUDIO_GAIN, step: 0.05 };
const hasVoiceEnhance = (c: AudioChannel) => c.highpassHz > 0 || c.compressor.enabled || c.gate.enabled || c.normalize.enabled;
const VOICE_OFF = {
  highpassHz: 0,
  compressor: { enabled: false },
  gate: { enabled: false },
  normalize: { enabled: false },
} satisfies DeepPartial<AudioChannel>;
const db = (v: number) => t('{n} dB', { n: Math.round(v) });

function loudnessNote(l: Loudness, n: AudioChannel['normalize']): string {
  if (l.state === 'off') return '';
  if (l.state === 'measuring') return t('Midiendo el volumen…');
  if (l.state === 'failed') return t('No se pudo medir el volumen.');
  if (l.lufs === null) return t('No hay voz que medir.');
  const gain = normalizeGainDb(n, l.lufs);
  return t('Volumen medido: {n} LUFS · ganancia aplicada {g} dB', { n: l.lufs.toFixed(1), g: `${gain >= 0 ? '+' : '−'}${Math.abs(gain).toFixed(1)}` });
}

function VoiceEnhance({ store, player, mic }: { store: EditorStore; player: Player; mic: AudioChannel }) {
  const info = useSyncExternalStore(player.onAudioInfo, player.audioInfo);
  const set = (patch: DeepPartial<AudioChannel>, coalesce?: string) => store.apply((p) => setAudio(p, { mic: patch }), coalesce ? { coalesce } : {});
  const n = mic.normalize;
  return (
    <Section title={t('Mejora de voz')}>
      <Toggle label={t('Mejorar la voz')} checked={hasVoiceEnhance(mic)} onChange={(on) => set(on ? VOICE_PRESET : VOICE_OFF)} />
      <Slider
        label={t('Filtro de graves')}
        value={mic.highpassHz}
        min={0}
        max={300}
        step={10}
        onChange={(highpassHz) => set({ highpassHz }, 'mic-hp')}
        format={(v) => (v === 0 ? t('Apagado') : t('{n} Hz', { n: v }))}
      />
      <Toggle label={t('Compresor')} checked={mic.compressor.enabled} onChange={(enabled) => set({ compressor: { enabled } })} />
      {mic.compressor.enabled && (
        <>
          <Slider
            label={t('Umbral')}
            value={mic.compressor.thresholdDb}
            min={-60}
            max={0}
            step={1}
            onChange={(thresholdDb) => set({ compressor: { thresholdDb } }, 'mic-comp-t')}
            format={db}
          />
          <Slider
            label={t('Relación')}
            value={mic.compressor.ratio}
            min={1}
            max={10}
            step={0.5}
            onChange={(ratio) => set({ compressor: { ratio } }, 'mic-comp-r')}
            format={(v) => `${v}:1`}
          />
        </>
      )}
      <Toggle label={t('Puerta de ruido')} checked={mic.gate.enabled} onChange={(enabled) => set({ gate: { enabled } })} />
      {mic.gate.enabled && (
        <Slider
          label={t('Umbral de la puerta')}
          value={mic.gate.thresholdDb}
          min={-80}
          max={-20}
          step={1}
          onChange={(thresholdDb) => set({ gate: { thresholdDb } }, 'mic-gate')}
          format={db}
        />
      )}
      <Toggle label={t('Normalizar el volumen')} checked={n.enabled} onChange={(enabled) => set({ normalize: { enabled } })} />
      {n.enabled && (
        <Slider
          label={t('Volumen objetivo')}
          value={n.targetLufs}
          min={AUDIO_LIMITS.normalize.targetLufs.min}
          max={AUDIO_LIMITS.normalize.targetLufs.max}
          step={1}
          onChange={(targetLufs) => set({ normalize: { targetLufs } }, 'mic-lufs')}
          format={(v) => t('{n} LUFS', { n: v })}
        />
      )}
      {n.enabled && (
        <p className="muted small" aria-live="polite">
          {loudnessNote(info.mic, n)}
        </p>
      )}
      {info.enhancementUnavailable && hasVoiceEnhance(mic) && (
        <p className="note">
          <Icon name="info" size={14} />
          {t('La mejora de voz solo se oye al exportar.')}
        </p>
      )}
    </Section>
  );
}

function AudioTab({ store, player }: { store: EditorStore; player: Player }) {
  const project = useEditor(store, (s) => s.project);
  const a = project.audio;
  const recs = Object.values(project.recordings);
  const hasMic = recs.some((r) => r.sources.mic);
  return (
    <>
      <Section title={t('Niveles de audio')}>
        <Slider
          label={t('Micrófono')}
          value={a.mic.gain}
          {...GAIN}
          onChange={(gain) => store.apply((p) => setAudio(p, { mic: { gain } }), { coalesce: 'mic' })}
          format={pct}
        />
        <Toggle label={t('Silenciar el micrófono')} checked={a.mic.muted} onChange={(muted) => store.apply((p) => setAudio(p, { mic: { muted } }))} />
        <Slider
          label={t('Audio del sistema')}
          value={a.system.gain}
          {...GAIN}
          onChange={(gain) => store.apply((p) => setAudio(p, { system: { gain } }), { coalesce: 'sys' })}
          format={pct}
        />
        <Toggle
          label={t('Silenciar el audio del sistema')}
          checked={a.system.muted}
          onChange={(muted) => store.apply((p) => setAudio(p, { system: { muted } }))}
        />
      </Section>
      {hasMic && <VoiceEnhance store={store} player={player} mic={a.mic} />}
      {recs.map((r, i) => (
        <Section key={r.id} title={t('Sincronía · Grabación {n}', { n: i + 1 })} defaultOpen={false}>
          <p className="muted small">{t('Un valor positivo retrasa la fuente.')}</p>
          {(['camera', 'mic', 'system'] as const)
            .filter((k) => r.sources[k])
            .map((k) => (
              <Slider
                key={k}
                label={{ camera: t('Cámara'), mic: t('Micrófono'), system: t('Audio del sistema') }[k]}
                value={ticksToMs(r.syncOffsets[k] ?? 0)}
                min={-500}
                max={500}
                step={5}
                onChange={(ms) => store.apply((p) => setSyncOffset(p, r.id, k, msToTicks(ms)), { coalesce: `sync-${r.id}-${k}` })}
                format={(v) => `${Math.round(v)} ms`}
              />
            ))}
        </Section>
      ))}
    </>
  );
}

function ZoomTab({ store }: { store: EditorStore }) {
  const project = useEditor(store, (s) => s.project);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<ZoomRun | null>(null);
  const auto = project.zooms.filter((z) => z.origin === 'auto').length;
  const manual = project.zooms.length - auto;
  const noClicks = Object.values(project.recordings).some((r) => !r.capture.hasClicks);
  const d = project.style.zoomDefaults;
  const run = async () => {
    setBusy(true);
    try {
      setLast(await runZoomSuggestions(store));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Section title={t('Zoom automático')}>
        <Segmented<Project['zoomEngine']['sensitivity']>
          size="sm"
          label={t('Sensibilidad')}
          value={project.zoomEngine.sensitivity}
          options={[
            { value: 'low', label: t('Baja') },
            { value: 'medium', label: t('Media') },
            { value: 'high', label: t('Alta') },
          ]}
          onChange={(s) => store.apply((p) => setZoomSensitivity(p, s))}
        />
        <div className="row-actions">
          <Button size="sm" icon="sparkle" onClick={run} disabled={busy}>
            {busy ? t('Calculando…') : t('Generar sugerencias')}
          </Button>
          {auto > 0 && (
            <Button size="sm" variant="ghost" onClick={() => clearZoomSuggestions(store)}>
              {t('Borrar sugerencias')}
            </Button>
          )}
        </div>
        <span className="muted small">{t('{auto} sugeridos · {manual} a mano', { auto, manual })}</span>
        {last?.reason && (
          <p className="note" role="status">
            <Icon name="info" size={14} />
            {noSuggestionMessage(last.reason)}
          </p>
        )}
        {noClicks && (
          <p className="note">
            <Icon name="info" size={14} />
            {t('Sin datos de clics: se usan las pausas del cursor.')}
          </p>
        )}
      </Section>
      <Section title={t('Valores predeterminados')}>
        <Slider
          label={t('Nivel de zoom')}
          value={d.scale}
          min={1.2}
          max={3.5}
          step={0.05}
          format={(v) => `${v.toFixed(2)}×`}
          onChange={(scale) => store.apply((p) => setStyle(p, { zoomDefaults: { scale } }), { coalesce: 'zd' })}
        />
        <TransitionEditor
          label={t('Transición')}
          value={d.enter}
          onChange={(t, c) => store.apply((p) => setStyle(p, { zoomDefaults: { enter: t, exit: t } } as never), c ? {} : { coalesce: 'zd' })}
        />
      </Section>
    </>
  );
}

const ITEMS = { zoom: 'zooms', privacy: 'privacy', camera: 'cameraLayouts', magnifier: 'magnifiers', text: 'texts' } as const;

/** One thing at a time: the selected item, or the project settings when nothing is selected. */
export function Inspector({ store, player }: { store: EditorStore; player: Player }) {
  probe.count('react:Inspector');
  const tab = useEditor(store, (s) => s.tab);
  // Undo can take the selected item away; the settings come back then.
  const showsItem = useEditor(store, ({ selection: sel, project: p }) => {
    if (!sel) return false;
    if (sel.kind === 'music') return p.music !== null;
    if (sel.kind === 'caption') return !!p.captions?.lines.some((l) => l.id === sel.id);
    const list: readonly { id: string }[] = sel.kind === 'segment' ? p.sequence.segments : p[ITEMS[sel.kind]];
    return list.some((i) => i.id === sel.id);
  });
  const root = useRef<HTMLElement>(null);
  if (showsItem)
    return (
      <aside className="inspector" ref={root}>
        <button
          type="button"
          className="inspector-back"
          onClick={() => {
            store.select(null);
            // The button goes away with the panel: the focus moves to the tab now shown.
            requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.inspector-tabs [aria-checked=true]')?.focus());
          }}
        >
          <Icon name="back" size={15} />
          {t('Ajustes del proyecto')}
        </button>
        <div className="inspector-body">
          <SelectedPanel store={store} player={player} />
        </div>
      </aside>
    );
  return (
    <aside className="inspector" ref={root}>
      <div className="inspector-tabs">
        <Segmented<InspectorTab>
          size="sm"
          hideLabel
          label={t('Grupo de ajustes')}
          value={tab}
          onChange={(t) => store.setTab(t)}
          options={[
            { value: 'style', label: t('Estilo'), icon: 'brush' },
            { value: 'camera', label: t('Cámara'), icon: 'camera' },
            { value: 'cursor', label: t('Cursor'), icon: 'cursor' },
            { value: 'magnifier', label: t('Lupa'), icon: 'magnifier' },
            { value: 'audio', label: t('Audio'), icon: 'speaker' },
            { value: 'zoom', label: t('Zoom'), icon: 'zoom' },
          ]}
        />
      </div>
      <div className="inspector-body">
        {tab === 'style' && <StyleTab store={store} />}
        {tab === 'camera' && <CameraTab store={store} />}
        {tab === 'cursor' && <CursorTab store={store} />}
        {tab === 'magnifier' && <MagnifierTab store={store} />}
        {tab === 'audio' && <AudioTab store={store} player={player} />}
        {tab === 'zoom' && <ZoomTab store={store} />}
      </div>
    </aside>
  );
}
