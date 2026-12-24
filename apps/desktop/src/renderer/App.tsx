import { useEffect, useRef, useState } from 'react';
import type { CaptureState, OpenedProject, RecoveryNotice } from '@momotombo/protocol';
import { api } from './api';
import { CliExportStatus } from './export/CliExportStatus';
import { t, useLang } from './i18n';
import { Editor } from './screens/editor/Editor';
import { Home } from './screens/Home';
import { NewRecording } from './screens/NewRecording';
import { Settings } from './screens/Settings';
import { Button, Segmented } from './ui/controls';
import { BrandMark, Icon } from './ui/icons';

type Route = { name: 'home' } | { name: 'settings' } | { name: 'new'; kind?: 'display' | 'window' | 'region' } | { name: 'editor'; opened: OpenedProject };

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function App() {
  useLang(); // re-render the whole tree when the language changes
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const openProjectId = useRef<string | null>(null);
  openProjectId.current = route.name === 'editor' ? route.opened.id : null;
  const [capture, setCapture] = useState<CaptureState | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [recoveries, setRecoveries] = useState<RecoveryNotice[]>([]);

  useEffect(() => {
    void api.captureState().then(setCapture);
    void api.recoveries().then(setRecoveries);
    const off1 = api.onCaptureState(setCapture);
    const off3 = api.onRecovered((list) => {
      setRecoveries(list);
      setRefreshKey((k) => k + 1);
    });
    const off2 = api.onCaptureFinished(async (r) => {
      try {
        const opened = await api.openProject(r.projectId);
        setRoute({ name: 'editor', opened });
      } catch (e) {
        setError((e as Error).message);
      }
      setRefreshKey((k) => k + 1);
    });
    const openRequested = async () => {
      const id = await api.takeOpenRequest();
      if (id && id !== openProjectId.current) void open(id);
    };
    void openRequested();
    const off4 = api.onOpenRequest(() => void openRequested());
    // Test hooks (only in --smoke mode).
    const onSmoke = (e: Event) => {
      if (document.documentElement.dataset.smoke === '1') void open((e as CustomEvent<string>).detail);
    };
    window.addEventListener('momotombo:smoke-open', onSmoke);
    return () => {
      off1();
      off2();
      off3();
      off4();
      window.removeEventListener('momotombo:smoke-open', onSmoke);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const open = async (id: string) => {
    try {
      setRoute({ name: 'editor', opened: await api.openProject(id) });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // The setup screen stays mounted through preparing/countdown so its camera preview keeps
  // the device alive until the recorder has taken it over.
  const recording = capture && (capture.phase === 'recording' || capture.phase === 'paused' || capture.phase === 'finishing');

  if (route.name === 'editor') {
    // A recording just rebuilt after a crash: say so once in the editor.
    const recovered = recoveries.find((r) => r.projectId === route.opened.id);
    return (
      <>
        <CliExportStatus editingProjectId={openProjectId} />
        <Editor
          key={route.opened.id}
          opened={route.opened}
          notice={recovered?.message}
          onNoticeShown={() => {
            if (recovered) void api.dismissRecovery(recovered.recordingId);
          }}
          onBack={() => {
            void api.closeProject();
            setRoute({ name: 'home' });
            setRefreshKey((k) => k + 1);
          }}
        />
      </>
    );
  }

  return (
    <>
      <CliExportStatus editingProjectId={openProjectId} />
      <div className="shell">
        <header className="topbar drag">
          <div className="brand no-drag">
            <BrandMark />
            <span>{t('Momotombo Record')}</span>
          </div>
          <nav className="no-drag">
            <Segmented<'home' | 'settings'>
              size="sm"
              hideLabel
              label={t('Sección')}
              value={route.name === 'settings' ? 'settings' : 'home'}
              onChange={(v) => setRoute(v === 'home' ? { name: 'home' } : { name: 'settings' })}
              options={[
                { value: 'home', label: t('Proyectos'), icon: 'film' },
                { value: 'settings', label: t('Ajustes'), icon: 'sliders' },
              ]}
            />
          </nav>
        </header>
        {error && (
          <div className="banner is-error" role="alert">
            <Icon name="warning" size={15} />
            {error}
            <span className="banner-actions">
              <button className="link" onClick={() => setError(null)}>
                {t('Cerrar')}
              </button>
            </span>
          </div>
        )}
        {recoveries.map((r) => (
          <div key={r.recordingId} className="banner" role="status">
            <Icon name="info" size={15} />
            {r.message}
            <span className="banner-actions">
              <button className="link" onClick={() => void open(r.projectId)}>
                {t('Abrir proyecto')}
              </button>
              <button className="link" onClick={() => void api.dismissRecovery(r.recordingId)}>
                {t('Cerrar')}
              </button>
            </span>
          </div>
        ))}
        {capture?.phase === 'error' && (
          <div className="banner is-error" role="alert">
            <Icon name="warning" size={15} />
            {t('Error de grabación:')} {capture.message}
            <span className="banner-actions">
              <button className="link" onClick={() => void api.dismissCaptureError()}>
                {t('Cerrar')}
              </button>
            </span>
          </div>
        )}
        <main className="shell-main">
          {recording ? (
            <div className="recording-live">
              <h1>
                {capture.phase === 'recording' && <span className="live-dot" />}
                {capture.phase === 'finishing' ? t('Guardando la grabación…') : capture.phase === 'paused' ? t('Grabación en pausa') : t('Grabando')}
              </h1>
              <p className="mono time">{formatElapsed(capture.elapsedMs)}</p>
              <div className="row-actions">
                {capture.phase === 'recording' && (
                  <Button icon="pause" onClick={() => void api.pauseCapture()}>
                    {t('Pausar')}
                  </Button>
                )}
                {capture.phase === 'paused' && (
                  <Button icon="play" onClick={() => void api.resumeCapture()}>
                    {t('Reanudar')}
                  </Button>
                )}
                <Button variant="record" icon="stop" onClick={() => void api.stopCapture()} disabled={capture.phase === 'finishing'}>
                  {t('Finalizar')}
                </Button>
                <Button variant="ghost" onClick={() => void api.cancelCapture()} disabled={capture.phase === 'finishing'}>
                  {t('Cancelar')}
                </Button>
              </div>
              {capture.message && (
                <p className="note is-warning">
                  <Icon name="warning" size={14} />
                  {capture.message}
                </p>
              )}
            </div>
          ) : route.name === 'new' ? (
            <NewRecording initialKind={route.kind} onBack={() => setRoute({ name: 'home' })} />
          ) : route.name === 'settings' ? (
            <div className="page">
              <Settings />
            </div>
          ) : (
            <Home refreshKey={refreshKey} onNewRecording={(kind) => setRoute({ name: 'new', kind })} onOpen={open} />
          )}
        </main>
      </div>
    </>
  );
}
