import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_RECORDER_PREFS,
  type BackendInfo,
  type CaptureConfig,
  type PermissionInfo,
  type PermissionStatus,
  type RecorderPrefs,
  type SourceInfo,
} from '@momotombo/protocol';
import type { DiskEstimate } from '../../shared/recording-budget';
import { api } from '../api';
import { inputProblem, micConstraints, resolveDeviceId, startBlocker, type InputProblem, type StartBlocker } from '../recorder-inputs';
import { streamReadings, useMicMeter } from '../use-mic-meter';
import { Badge, Button, IconButton, Kbd, Section, Segmented, Select, Toggle } from '../ui/controls';
import { Icon } from '../ui/icons';
import { keyLabel, RECORDING_KEYS } from '../ui/keys';
import { t } from '../i18n';

type Kind = 'display' | 'window' | 'region';
interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}
type OpenState = 'opening' | 'open' | 'failed';

function openFailure(e: unknown): { permission?: PermissionStatus } {
  const name = (e as DOMException).name;
  return name === 'NotAllowedError' || name === 'SecurityError' ? { permission: 'denied' } : {};
}

function useDevices(kind: 'videoinput' | 'audioinput', enabled: boolean) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const refresh = useCallback(async () => {
    const all = await navigator.mediaDevices.enumerateDevices();
    setDevices(all.filter((d) => d.kind === kind && d.deviceId));
  }, [kind]);
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    navigator.mediaDevices.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh);
  }, [enabled, refresh]);
  return { devices, refresh };
}

export function NewRecording(props: { initialKind?: Kind; onBack: () => void }) {
  const [kind, setKind] = useState<Kind>(props.initialKind ?? 'display');
  const [sources, setSources] = useState<SourceInfo[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [region, setRegion] = useState<Region | null>(null);
  const [perms, setPerms] = useState<PermissionInfo | null>(null);
  const [backends, setBackends] = useState<BackendInfo[]>([]);
  const [backend, setBackend] = useState<'auto' | 'native' | 'web'>('auto');
  const [prefs, setPrefs] = useState<RecorderPrefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [camState, setCamState] = useState<OpenState>('opening');
  const [micState, setMicState] = useState<OpenState>('opening');
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const [disk, setDisk] = useState<DiskEstimate | null>(null);
  const camVideo = useRef<HTMLVideoElement>(null);
  const streams = useRef<MediaStream[]>([]);
  const p = prefs ?? DEFAULT_RECORDER_PREFS;
  const { cameraOn, micOn, systemAudio, fps, quality, countdown } = p;
  const prefsLoaded = prefs !== null;
  const cams = useDevices('videoinput', prefsLoaded && cameraOn);
  const mics = useDevices('audioinput', prefsLoaded && micOn);
  const cameraId = resolveDeviceId(cams.devices, p.cameraDeviceId);
  const micId = resolveDeviceId(mics.devices, p.micDeviceId);

  useEffect(() => {
    void api.recorderPrefs().then(setPrefs, () => setPrefs(DEFAULT_RECORDER_PREFS));
  }, []);
  const remember = useCallback((patch: Partial<RecorderPrefs>) => {
    setPrefs((cur) => ({ ...(cur ?? DEFAULT_RECORDER_PREFS), ...patch }));
    void api.setRecorderPrefs(patch).catch(() => undefined);
  }, []);

  const loadSources = useCallback(async () => {
    setSources(null);
    try {
      const list = await api.sources();
      setSources(list);
      setPerms(await api.permissions());
    } catch (e) {
      // Without screen recording permission the system refuses the list. Show the permission note
      // instead of loading forever; any other failure is reported as it is.
      setSources([]);
      const p = await api.permissions().catch(() => null);
      setPerms(p);
      if (p?.screen === 'granted') setError(t('No se pudieron cargar las fuentes: {msg}', { msg: (e as Error).message }));
    }
  }, []);

  useEffect(() => {
    void loadSources();
    void api.backends().then(setBackends);
  }, [loadSources]);

  const visible = (sources ?? []).filter((s) => (kind === 'window' ? s.kind === 'window' : s.kind === 'display'));
  useEffect(() => {
    if (!visible.some((s) => s.id === selected)) setSelected(visible[0]?.id ?? null);
  }, [kind, sources]); // eslint-disable-line react-hooks/exhaustive-deps

  const stopPreviews = () => {
    for (const s of streams.current) for (const t of s.getTracks()) t.stop();
    streams.current = [];
  };

  // The preview keeps the camera on until the recorder has opened and warmed it up, so the
  // device never switches off between preview and recording. If the recorder cannot open a
  // device the preview holds (exclusive cameras on Windows), it asks us to let go.
  useEffect(() => {
    const offState = api.onCaptureState((s) => {
      if (s.devicesReady || s.phase === 'recording') stopPreviews();
      if (s.phase === 'error' || s.phase === 'idle') setStarting(false);
    });
    const offRelease = api.onReleaseDevices(stopPreviews);
    return () => {
      offState();
      offRelease();
    };
  }, []);

  // Camera preview (released before recording so the capture backend can open the device).
  useEffect(() => {
    if (!prefsLoaded || !cameraOn) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    setCamState('opening');
    void navigator.mediaDevices
      .getUserMedia({ video: cameraId ? { deviceId: { exact: cameraId }, width: { ideal: 640 } } : { width: { ideal: 640 } } })
      .then((s) => {
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        streams.current.push(s);
        if (camVideo.current) camVideo.current.srcObject = s;
        void cams.refresh();
        setCamState('open');
        // The preview runs, so access was granted (perhaps just now, in the system's own dialog).
        setPerms((p) => (p ? { ...p, camera: 'granted' } : p));
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        void cams.refresh();
        setCamState('failed');
        const f = openFailure(e);
        if (f.permission) setPerms((p) => (p ? { ...p, camera: 'denied' } : p));
      });
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [prefsLoaded, cameraOn, cameraId, cams.refresh]);

  // Opened exactly as the recording opens it, so the meter shows the level that gets recorded.
  useEffect(() => {
    if (!prefsLoaded || !micOn) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    setMicState('opening');
    void navigator.mediaDevices
      .getUserMedia(micConstraints(micId))
      .then((s) => {
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        streams.current.push(s);
        setMicStream(s);
        setMicState('open');
        void mics.refresh();
        setPerms((p) => (p ? { ...p, microphone: 'granted' } : p));
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        void mics.refresh();
        setMicState('failed');
        if (openFailure(e).permission) setPerms((p) => (p ? { ...p, microphone: 'denied' } : p));
      });
    return () => {
      cancelled = true;
      setMicStream(null);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [prefsLoaded, micOn, micId, mics.refresh]);

  // Electron names displays in English ("Entire screen"), so they get a translated name here. The stored label stays as it is.
  const displays = (sources ?? []).filter((s) => s.kind === 'display');
  const nameOf = (s: SourceInfo) =>
    s.kind === 'window' ? s.name : displays.length > 1 ? t('Pantalla {n}', { n: displays.indexOf(s) + 1 }) : t('Pantalla completa');

  const native = backends.find((b) => b.id === 'native-macos' || b.id === 'native-windows');
  const effective = backend === 'web' || (backend === 'auto' && !native?.available) ? backends.find((b) => b.id === 'web') : native;
  const systemAudioSupported = !!effective?.capabilities.systemAudio;
  const source = visible.find((s) => s.id === selected);
  const camProblem =
    camState === 'opening'
      ? null
      : inputProblem({ on: cameraOn, permission: perms?.camera ?? 'unknown', deviceId: cameraId, openFailed: camState === 'failed' });
  const micProblem =
    micState === 'opening' ? null : inputProblem({ on: micOn, permission: perms?.microphone ?? 'unknown', deviceId: micId, openFailed: micState === 'failed' });
  const devicesPending = (cameraOn && camState === 'opening') || (micOn && micState === 'opening');

  const config = useMemo((): CaptureConfig | null => {
    if (!source) return null;
    const cam = cams.devices.find((d) => d.deviceId === cameraId);
    const mic = mics.devices.find((d) => d.deviceId === micId);
    const r =
      kind === 'region' && region && source.bounds
        ? {
            x: Math.round(region.x * source.bounds.w),
            y: Math.round(region.y * source.bounds.h),
            w: Math.round(region.w * source.bounds.w),
            h: Math.round(region.h * source.bounds.h),
          }
        : undefined;
    return {
      target: { kind, sourceId: source.id, displayId: source.displayId, label: source.name, ...(r ? { region: r } : {}) },
      cameraDeviceId: cameraOn && cam ? cam.deviceId : null,
      cameraLabel: cameraOn && cam ? cam.label : null,
      micDeviceId: micOn && mic ? mic.deviceId : null,
      micLabel: micOn && mic ? mic.label : null,
      systemAudio: systemAudio && systemAudioSupported,
      fps,
      quality,
      countdown,
      backend,
    };
  }, [source, cams.devices, mics.devices, cameraId, micId, kind, region, cameraOn, micOn, systemAudio, systemAudioSupported, fps, quality, countdown, backend]);

  const estimateKey = config && JSON.stringify({ ...config, cameraLabel: null, micLabel: null, countdown: 0 });
  useEffect(() => {
    if (!estimateKey) return;
    const estimated = JSON.parse(estimateKey) as CaptureConfig;
    let live = true;
    const run = () =>
      void api.diskEstimate(estimated).then(
        (d) => {
          if (live) setDisk(d);
        },
        () => undefined,
      );
    run();
    const timer = window.setInterval(run, 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [estimateKey]);

  const blocker = startBlocker({
    starting,
    sourcesLoaded: sources !== null,
    hasSource: !!config,
    needsRegion: kind === 'region' && !region,
    cameraProblem: camProblem,
    micProblem,
    devicesPending,
    diskFull: disk?.level === 'insufficient',
  });

  const start = async () => {
    if (!config) return;
    setError(null);
    setStarting(true);
    try {
      await api.startCapture(config);
    } catch (e) {
      setError((e as Error).message);
      setStarting(false);
    }
  };

  const qualityNames = { standard: t('Estándar'), high: t('Alta'), max: t('Máxima') };
  const countdownNames = { 0: t('sin cuenta regresiva'), 3: t('3 s'), 5: t('5 s') };
  const waiting: StartBlocker[] = ['loading-sources', 'opening-devices'];
  const blockerText: Record<Exclude<StartBlocker, 'starting'>, string> = {
    'loading-sources': t('Buscando pantallas y ventanas…'),
    'no-source': kind === 'window' ? t('Falta elegir una ventana.') : t('No hay ninguna pantalla para grabar. Revisa el aviso de arriba.'),
    'no-region': t('Falta el área: arrastra sobre la pantalla para elegirla.'),
    camera: t('La cámara no está lista. Revisa su aviso o apágala.'),
    microphone: t('El micrófono no está listo. Revisa su aviso o apágalo.'),
    'opening-devices': t('Abriendo la cámara y el micrófono…'),
    disk: t('No hay espacio suficiente en disco para grabar con esta calidad. Libera espacio o baja la calidad.'),
  };

  const inputNote = (device: 'camera' | 'microphone', problem: InputProblem, turnOff: () => void) => {
    const text = {
      camera: {
        permission: t('Momotombo Record no tiene permiso para usar la cámara. Permítelo en Ajustes del Sistema o graba sin cámara.'),
        'no-device': t('No se encontró ninguna cámara. Conecta una o graba sin cámara.'),
        unavailable: t('No se pudo abrir la cámara. Puede que otra app la esté usando: ciérrala, elige otra o graba sin cámara.'),
      },
      microphone: {
        permission: t('Momotombo Record no tiene permiso para usar el micrófono. Permítelo en Ajustes del Sistema o graba sin micrófono.'),
        'no-device': t('No se encontró ningún micrófono. Conecta uno o graba sin micrófono.'),
        unavailable: t('No se pudo abrir el micrófono. Puede que otra app lo esté usando: ciérrala, elige otro o graba sin micrófono.'),
      },
    }[device][problem];
    return (
      <div className="note is-error" role="alert">
        <Icon name="warning" size={14} />
        <div className="note-body">
          <span>{text}</span>
          <div className="row-actions">
            {problem === 'permission' && (
              <button type="button" className="link" onClick={() => api.openPermissionSettings(device)}>
                {t('Abrir ajustes')}
              </button>
            )}
            <button type="button" className="link" onClick={turnOff}>
              {device === 'camera' ? t('Grabar sin cámara') : t('Grabar sin micrófono')}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const permRow = (label: string, key: keyof PermissionInfo, pane: 'screen' | 'camera' | 'microphone' | 'input') => {
    const st = perms?.[key] ?? 'unknown';
    const ok = st === 'granted';
    return (
      <div className="perm-row">
        <span>{label}</span>
        <span className="muted">{ok ? t('Permitido') : st === 'denied' ? t('Denegado') : st === 'not-determined' ? t('Sin preguntar') : t('Desconocido')}</span>
        {!ok && (
          <button type="button" className="link" onClick={() => api.openPermissionSettings(pane)}>
            {t('Abrir ajustes')}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="new-recording">
      <header className="page-head">
        <IconButton
          icon="back"
          label={t('Atrás')}
          onClick={() => {
            stopPreviews();
            props.onBack();
          }}
        />
        <h1>{t('Nueva grabación')}</h1>
      </header>
      <div className="nr-grid">
        <section className="nr-sources">
          <div className="nr-toolbar">
            <Segmented<Kind>
              value={kind}
              onChange={setKind}
              hideLabel
              label={t('Tipo de grabación')}
              options={[
                { value: 'display', label: t('Pantalla'), icon: 'screen' },
                { value: 'window', label: t('Ventana'), icon: 'window' },
                { value: 'region', label: t('Región'), icon: 'region' },
              ]}
            />
            <IconButton icon="refresh" label={t('Actualizar fuentes')} onClick={() => void loadSources()} />
          </div>
          {sources === null && (
            <p className="muted" role="status">
              {t('Buscando pantallas y ventanas…')}
            </p>
          )}
          {sources && visible.length === 0 && (
            <div className="note is-warning" role="alert">
              <Icon name="warning" size={14} />
              <div className="note-body">
                <span>
                  {perms?.screen === 'denied'
                    ? t(
                        'No hay permiso de grabación de pantalla. Activa Momotombo Record en Ajustes del Sistema › Privacidad y seguridad › Grabación de pantalla y audio del sistema y luego reinicia Momotombo Record. Si Momotombo Record ya aparece activado ahí (por ejemplo, después de una actualización), quítalo de la lista con "–" y vuelve a darle permiso.',
                      )
                    : t(
                        'No se encontraron fuentes. En macOS quizá debas dar acceso en Ajustes del Sistema › Privacidad y seguridad › Grabación de pantalla y audio del sistema.',
                      )}
                </span>
                <div className="row-actions">
                  <button type="button" className="link" onClick={() => api.openPermissionSettings('screen')}>
                    {t('Abrir ajustes')}
                  </button>
                  {perms?.screen === 'denied' && (
                    <button type="button" className="link" onClick={() => void api.relaunch()}>
                      {t('Reiniciar')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
          {kind === 'region' && source ? (
            <RegionPicker source={source} region={region} onChange={setRegion} others={visible} nameOf={nameOf} onSelect={setSelected} />
          ) : (
            <div className="source-grid">
              {visible.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`source-card${s.id === selected ? ' is-on' : ''}`}
                  aria-pressed={s.id === selected}
                  title={nameOf(s)}
                  onClick={() => setSelected(s.id)}
                >
                  <span className="source-thumb">
                    {s.thumbnail ? <img src={s.thumbnail} alt="" /> : <Icon name={s.kind === 'window' ? 'window' : 'screen'} size={28} />}
                  </span>
                  <span className="source-name">
                    {s.appIcon && <img src={s.appIcon} alt="" className="app-icon" />}
                    <span>{nameOf(s)}</span>
                    {s.id === selected && <Icon name="check" size={16} />}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <aside className="nr-side">
          <div className="card">
            <header>
              <Icon name="camera" size={16} />
              <strong>{t('Cámara')}</strong>
              <Toggle label={t('Grabar la cámara')} hideLabel checked={cameraOn} onChange={(v) => remember({ cameraOn: v })} />
            </header>
            {cameraOn && (
              <>
                <div className="cam-preview">
                  <video ref={camVideo} autoPlay muted playsInline />
                </div>
                {camProblem && inputNote('camera', camProblem, () => remember({ cameraOn: false }))}
                {cams.devices.length > 0 && (
                  <Select
                    label={t('Dispositivo')}
                    value={cameraId ?? ''}
                    onChange={(id) => remember({ cameraDeviceId: id })}
                    options={cams.devices.map((d) => ({ value: d.deviceId, label: d.label || t('Cámara') }))}
                  />
                )}
                <p className="muted small">{t('Su posición y su forma se pueden cambiar después.')}</p>
              </>
            )}
          </div>
          <div className="card">
            <header>
              <Icon name="mic" size={16} />
              <strong>{t('Micrófono')}</strong>
              <Toggle label={t('Grabar el micrófono')} hideLabel checked={micOn} onChange={(v) => remember({ micOn: v })} />
            </header>
            {micOn && (
              <>
                {micProblem && inputNote('microphone', micProblem, () => remember({ micOn: false }))}
                {mics.devices.length > 0 && (
                  <Select
                    label={t('Dispositivo')}
                    value={micId ?? ''}
                    onChange={(id) => remember({ micDeviceId: id })}
                    options={mics.devices.map((d) => ({ value: d.deviceId, label: d.label || t('Micrófono') }))}
                  />
                )}
                {micStream && <MicLevel stream={micStream} />}
              </>
            )}
          </div>
          <div className="card">
            <header>
              <Icon name="speaker" size={16} />
              <strong>{t('Audio del sistema')}</strong>
              <Toggle
                label={t('Grabar el audio del sistema')}
                hideLabel
                checked={systemAudio && systemAudioSupported}
                disabled={!systemAudioSupported}
                onChange={(v) => remember({ systemAudio: v })}
              />
            </header>
            {!systemAudioSupported && (
              <p className="muted small">
                {window.momotombo.platform === 'darwin'
                  ? t(
                      'En macOS, esta versión no puede grabar el audio de la computadora. El micrófono, la cámara y la grabación de pantalla funcionan con normalidad.',
                    )
                  : t('Con este método de grabación no se puede capturar el audio de la computadora.')}
              </p>
            )}
          </div>
          <Section title={t('Opciones avanzadas')} defaultOpen={false} summary={`${fps} fps · ${qualityNames[quality]} · ${countdownNames[countdown]}`}>
            <Segmented<'30' | '60'>
              size="sm"
              label={t('Fotogramas por segundo')}
              value={String(fps) as '30' | '60'}
              onChange={(v) => remember({ fps: Number(v) as 30 | 60 })}
              options={[
                { value: '30', label: t('30 fps') },
                { value: '60', label: t('60 fps') },
              ]}
            />
            <Segmented<'standard' | 'high' | 'max'>
              size="sm"
              label={t('Calidad')}
              value={quality}
              onChange={(v) => remember({ quality: v })}
              options={(['standard', 'high', 'max'] as const).map((value) => ({ value, label: qualityNames[value] }))}
            />
            <Segmented<'0' | '3' | '5'>
              size="sm"
              label={t('Cuenta regresiva')}
              value={String(countdown) as '0' | '3' | '5'}
              onChange={(v) => remember({ countdown: Number(v) as 0 | 3 | 5 })}
              options={[
                { value: '0', label: t('Ninguna') },
                { value: '3', label: t('3 s') },
                { value: '5', label: t('5 s') },
              ]}
            />
            <Segmented<'auto' | 'native' | 'web'>
              size="sm"
              label={t('Método de grabación')}
              value={backend}
              onChange={setBackend}
              options={[
                { value: 'auto', label: t('Automático') },
                { value: 'native', label: t('Nativo') },
                { value: 'web', label: t('Alternativo') },
              ]}
            />
            {effective && (
              <>
                <span>
                  <Badge tone={effective.id === 'web' ? 'warning' : 'success'}>
                    {effective.id === 'web' ? t('Grabación alternativa del navegador') : t('Grabación nativa')}
                  </Badge>
                </span>
                <ul className="caps">
                  <li className={effective.capabilities.separateCursor ? 'ok' : ''}>{t('Cursor grabado aparte')}</li>
                  <li className={effective.capabilities.clicks ? 'ok' : ''}>{t('Datos de clics (zoom automático)')}</li>
                  <li className={effective.capabilities.systemAudio ? 'ok' : ''}>{t('Audio del sistema')}</li>
                </ul>
              </>
            )}
            {native && !native.available && <p className="muted small">{native.reason && t(native.reason)}</p>}
            {window.momotombo.platform === 'darwin' && (
              <div className="field">
                <span className="field-label">{t('Permisos')}</span>
                {permRow(t('Grabación de pantalla'), 'screen', 'screen')}
                {permRow(t('Cámara'), 'camera', 'camera')}
                {permRow(t('Micrófono'), 'microphone', 'microphone')}
              </div>
            )}
          </Section>
        </aside>
      </div>
      <footer className="nr-start">
        <div className="nr-status">
          {error && (
            <p className="nr-reason" role="alert">
              <Icon name="warning" size={15} />
              {error}
            </p>
          )}
          <p id="nr-reason" className="nr-reason" role="status">
            {blocker && blocker !== 'starting' && (
              <>
                <Icon name={waiting.includes(blocker) ? 'info' : 'warning'} size={15} />
                {blockerText[blocker]}
              </>
            )}
          </p>
          {!blocker && <DiskLine disk={disk} />}
          <p className="muted small">
            {t('Durante la grabación:')} <Kbd>{keyLabel(RECORDING_KEYS.stop)}</Kbd> {t('finalizar ·')} <Kbd>{keyLabel(RECORDING_KEYS.pause)}</Kbd>{' '}
            {t('pausar ·')} <Kbd>{keyLabel(RECORDING_KEYS.mark)}</Kbd> {t('marca')}
          </p>
        </div>
        <Button variant="record" size="lg" icon="record" onClick={start} disabled={!!blocker} describedBy="nr-reason">
          {starting ? t('Preparando la cámara y la grabación…') : t('Iniciar grabación')}
        </Button>
      </footer>
    </div>
  );
}

function MicLevel(props: { stream: MediaStream }) {
  const source = useMemo(() => streamReadings(props.stream), [props.stream]);
  const m = useMicMeter(source);
  return (
    <>
      <div className="meter-row">
        <span className="meter" ref={m.bar} role="meter" aria-label={t('Nivel del micrófono')} aria-valuemin={-60} aria-valuemax={0} aria-valuenow={-60}>
          <span className="meter-fill" ref={m.fill} />
          <span className="meter-hold" ref={m.hold} />
        </span>
        <span
          className={`meter-clip${m.clipping ? ' is-on' : ''}`}
          title={t('Saturación: el sonido llega al máximo y se distorsiona. Aleja el micrófono o baja su volumen.')}
          aria-hidden="true"
        >
          {t('SAT')}
        </span>
        <span className="sr-only" role="status">
          {m.clipping ? t('Saturación: el sonido llega al máximo y se distorsiona. Aleja el micrófono o baja su volumen.') : ''}
        </span>
      </div>
      <div className="meter-scale mono" aria-hidden="true">
        <span>-60</span>
        <span>-40</span>
        <span>-20</span>
        <span>0 dB</span>
      </div>
      {m.silent && (
        <p className="note is-warning" role="status">
          <Icon name="warning" size={14} />
          {t('El micrófono no capta sonido. Revisa que no esté silenciado o elige otro dispositivo.')}
        </p>
      )}
    </>
  );
}

function recordingTime(minutes: number): string {
  return minutes >= 120 ? t('unas {n} h', { n: Math.floor(minutes / 60) }) : t('unos {n} min', { n: minutes });
}

function DiskLine(props: { disk: DiskEstimate | null }) {
  const d = props.disk;
  if (!d || d.level === 'unknown' || d.level === 'insufficient' || d.minutesLeft === null) return null;
  if (d.level === 'low')
    return (
      <p className="nr-reason">
        <Icon name="warning" size={15} />
        {t('Queda poco espacio en disco: {time} de grabación con esta calidad.', { time: recordingTime(d.minutesLeft) })}
      </p>
    );
  return <p className="muted small">{t('Espacio en disco para {time} de grabación con esta calidad.', { time: recordingTime(d.minutesLeft) })}</p>;
}

function RegionPicker(props: {
  source: SourceInfo;
  region: Region | null;
  onChange: (r: Region | null) => void;
  others: SourceInfo[];
  nameOf: (s: SourceInfo) => string;
  onSelect: (id: string) => void;
}) {
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [lock, setLock] = useState<'free' | '16:9' | '9:16' | '1:1'>('16:9');
  const ref = useRef<HTMLDivElement>(null);
  const b = props.source.bounds;
  const displayAspect = b ? b.w / b.h : 16 / 9;
  const ratio = lock === 'free' ? null : lock === '16:9' ? 16 / 9 : lock === '9:16' ? 9 / 16 : 1;
  const pt = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const update = (a: { x: number; y: number }, c: { x: number; y: number }, centred = false) => {
    let w = Math.abs(c.x - a.x);
    let h = Math.abs(c.y - a.y);
    if (ratio) {
      // Normalized units: width fraction × display aspect = pixel aspect.
      const want = ratio / displayAspect;
      if (w / Math.max(h, 1e-6) > want) w = h * want;
      else h = w / want;
    }
    if (centred) {
      props.onChange({ x: (1 - w) / 2, y: (1 - h) / 2, w, h });
      return;
    }
    const x = c.x >= a.x ? a.x : a.x - w;
    const y = c.y >= a.y ? a.y : a.y - h;
    props.onChange({ x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] }[e.key];
    const cur = props.region;
    if (e.key === 'Enter') {
      update({ x: 0.2, y: 0.1 }, { x: 0.8, y: 0.9 }, true);
    } else if (step && cur) {
      const [dx, dy] = step as [number, number];
      if (e.shiftKey) update(cur, { x: Math.min(1, cur.x + cur.w + (dx || (ratio ? dy : 0))), y: Math.min(1, cur.y + cur.h + (dy || (ratio ? dx : 0))) });
      else props.onChange({ ...cur, x: Math.min(1 - cur.w, Math.max(0, cur.x + dx)), y: Math.min(1 - cur.h, Math.max(0, cur.y + dy)) });
    } else return;
    e.preventDefault();
  };
  return (
    <>
      <div className="nr-toolbar">
        <Select
          label={t('Pantalla')}
          value={props.source.id}
          onChange={props.onSelect}
          options={props.others.map((s) => ({ value: s.id, label: props.nameOf(s) }))}
        />
        <Segmented<'free' | '16:9' | '9:16' | '1:1'>
          size="sm"
          hideLabel
          label={t('Proporción')}
          value={lock}
          onChange={setLock}
          options={[
            { value: '16:9', label: '16:9' },
            { value: '9:16', label: '9:16' },
            { value: '1:1', label: '1:1' },
            { value: 'free', label: t('Libre') },
          ]}
        />
      </div>
      <div
        ref={ref}
        className="region-canvas"
        role="application"
        tabIndex={0}
        aria-label={t('Área de grabación')}
        onKeyDown={onKeyDown}
        style={{ aspectRatio: String(displayAspect) }}
        onPointerDown={(e) => {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          const p = pt(e);
          setDrag(p);
          props.onChange({ x: p.x, y: p.y, w: 0, h: 0 });
        }}
        onPointerMove={(e) => {
          if (drag) update(drag, pt(e));
        }}
        onPointerUp={() => {
          setDrag(null);
          if (props.region && (props.region.w < 0.02 || props.region.h < 0.02)) props.onChange(null);
        }}
      >
        {props.source.thumbnail && <img src={props.source.thumbnail} alt="" draggable={false} />}
        {props.region && (
          <span
            className="region-rect"
            style={{ left: `${props.region.x * 100}%`, top: `${props.region.y * 100}%`, width: `${props.region.w * 100}%`, height: `${props.region.h * 100}%` }}
          >
            {b && (
              <small className="mono">
                {Math.round(props.region.w * b.w)}×{Math.round(props.region.h * b.h)}
              </small>
            )}
          </span>
        )}
        {!props.region && <span className="region-hint">{t('Arrastra para elegir el área que quieres grabar')}</span>}
      </div>
      <p className="muted small">{t('Con el teclado: Enter crea un área centrada, las flechas la mueven y Mayús + flechas cambian su tamaño.')}</p>
    </>
  );
}
