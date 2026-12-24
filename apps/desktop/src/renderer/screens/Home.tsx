import { useEffect, useRef, useState } from 'react';
import type { ProjectSummary } from '@momotombo/protocol';
import { TICKS_PER_SECOND } from '@momotombo/timing';
import { api } from '../api';
import { Button, Empty, IconButton } from '../ui/controls';
import { Icon } from '../ui/icons';
import { APP_VERSION } from '../../shared/brand';
import { currentLocale, durationText, t } from '../i18n';

function relativeDate(iso: string): string {
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return t('hace un momento');
  if (diff < 3600) return t('hace {n} min', { n: Math.floor(diff / 60) });
  if (diff < 86400) return t('hace {n} h', { n: Math.floor(diff / 3600) });
  return d.toLocaleDateString(currentLocale(), { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

function bytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** The actions of one project. Opens on click, closes with Escape or when the focus leaves it. */
function ProjectMenu(props: { onOpen: () => void; onReveal: () => void; onTrash: () => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const run = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  useEffect(() => {
    if (open) wrap.current?.querySelector<HTMLButtonElement>('.menu button')?.focus();
  }, [open]);
  return (
    <div
      ref={wrap}
      className="menu-wrap"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        setOpen(false);
        wrap.current?.querySelector('button')?.focus();
      }}
    >
      <button
        type="button"
        className="icon-btn"
        title={t('Menú del proyecto')}
        aria-label={t('Menú del proyecto')}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="more" size={17} />
      </button>
      {open && (
        <div className="menu">
          <button type="button" onClick={run(props.onOpen)}>
            <Icon name="film" size={15} />
            {t('Abrir')}
          </button>
          <button type="button" onClick={run(props.onReveal)}>
            <Icon name="folder" size={15} />
            {t('Mostrar en la carpeta')}
          </button>
          <button type="button" onClick={run(props.onTrash)}>
            <Icon name="trash" size={15} />
            {t('Mover a la papelera')}
          </button>
        </div>
      )}
    </div>
  );
}

export function Home(props: { onNewRecording: (kind: 'display' | 'window' | 'region') => void; onOpen: (id: string) => void; refreshKey: number }) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api
      .listProjects()
      .then((list) => {
        setProjects(list);
        setError(null);
      })
      .catch((e: Error) => setError(t('No se pudieron cargar los proyectos: {msg}', { msg: e.message })));
  useEffect(() => {
    void load();
  }, [props.refreshKey]);

  return (
    <div className="page">
      <section className="record-bar" aria-label={t('Nueva grabación')}>
        <button type="button" className="btn btn-primary btn-lg record-cta" onClick={() => props.onNewRecording('display')}>
          <Icon name="screen" size={18} />
          {t('Grabar pantalla')}
        </button>
        <Button size="lg" icon="window" onClick={() => props.onNewRecording('window')}>
          {t('Grabar ventana')}
        </Button>
        <Button size="lg" icon="region" onClick={() => props.onNewRecording('region')}>
          {t('Grabar región')}
        </Button>
        <p className="muted small">{t('Pantalla, cámara y voz se guardan por separado. Todo se puede cambiar después.')}</p>
      </section>

      <header className="section-head">
        <h1>{t('Proyectos')}</h1>
        <IconButton icon="refresh" label={t('Actualizar')} onClick={() => void load()} />
      </header>
      {error && (
        <div className="note is-error" role="alert">
          <Icon name="warning" size={14} />
          <div className="note-body">
            <span>{error}</span>
            <button type="button" className="link" onClick={() => void load()}>
              {t('Reintentar')}
            </button>
          </div>
        </div>
      )}
      {projects === null && !error && (
        <p className="muted" role="status">
          {t('Cargando proyectos…')}
        </p>
      )}
      {projects && projects.length === 0 && (
        <Empty icon="film" title={t('Aún no hay proyectos')}>
          {t('Cada grabación crea un proyecto. Graba tu pantalla con los botones de arriba y aparecerá aquí, lista para editar.')}
        </Empty>
      )}
      <div className="project-grid">
        {projects?.map((p) => (
          <article key={p.id} className="project-card" onDoubleClick={() => props.onOpen(p.id)}>
            <button type="button" className="project-thumb" onClick={() => props.onOpen(p.id)} aria-label={t('Abrir el proyecto {name}', { name: p.name })}>
              {p.thumbnail ? <img src={p.thumbnail} alt="" /> : <Icon name="film" size={24} />}
              {p.durationTicks > 0 && <span className="duration-chip mono">{durationText(p.durationTicks / TICKS_PER_SECOND)}</span>}
            </button>
            <div className="project-meta">
              <div>
                <strong title={p.name}>{p.name}</strong>
                <small>
                  {relativeDate(p.updatedAt)} · {bytes(p.sizeBytes)}
                </small>
              </div>
              <ProjectMenu
                onOpen={() => props.onOpen(p.id)}
                onReveal={() => void api.revealProject(p.id)}
                onTrash={() =>
                  void api
                    .trashProject(p.id)
                    .then(load)
                    .catch((e: Error) => setError(t('No se pudo mover el proyecto a la papelera: {msg}', { msg: e.message })))
                }
              />
            </div>
          </article>
        ))}
      </div>
      <footer className="home-foot muted small">
        <span>{t('Los proyectos se guardan en tu computadora junto con tus grabaciones. No se envía nada a la nube.')}</span>
        <span>{t('Versión {v}', { v: APP_VERSION })}</span>
      </footer>
    </div>
  );
}
