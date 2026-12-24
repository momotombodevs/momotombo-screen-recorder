import { useEffect, useState } from 'react';
import type { AppInfo, BackendInfo, PermissionInfo } from '@momotombo/protocol';
import { APP_NAME, COPYRIGHT, DEVELOPER, LICENSE_NAME, WEBSITE_URL } from '../../shared/brand';
import type { LangSetting, SettingsInfo } from '../../shared/i18n';
import { api } from '../api';
import { Badge, Button, Kbd, Segmented } from '../ui/controls';
import { Icon } from '../ui/icons';
import { keyLabel, RECORDING_KEYS } from '../ui/keys';
import { LicensesSection } from './Licenses';
import { t } from '../i18n';

function LanguageSection() {
  const [s, setS] = useState<SettingsInfo | null>(null);
  useEffect(() => {
    void api.getSettings().then(setS);
    return api.onSettingsChanged(setS);
  }, []);
  if (!s) return null;
  return (
    <section>
      <h2>{t('Idioma')}</h2>
      <div className="card">
        <Segmented<LangSetting>
          value={s.language}
          hideLabel
          label={t('Idioma')}
          onChange={(language) => void api.setLanguage(language).then(setS)}
          options={[
            { value: 'auto', label: t('Automático') },
            { value: 'es', label: 'Español' },
            { value: 'en', label: 'English' },
          ]}
        />
      </div>
    </section>
  );
}

export function Settings() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [perms, setPerms] = useState<PermissionInfo | null>(null);
  const [backends, setBackends] = useState<BackendInfo[]>([]);
  const refresh = () => {
    void api.appInfo().then(setInfo);
    void api.permissions().then(setPerms);
    void api.backends().then(setBackends);
  };
  useEffect(refresh, []);
  const label = (s?: string) =>
    s === 'granted'
      ? t('Permitido')
      : s === 'denied'
        ? t('Denegado')
        : s === 'not-determined'
          ? t('Aún sin preguntar')
          : s === 'restricted'
            ? t('Restringido')
            : t('Desconocido');
  const tone = (s?: string) => (s === 'granted' ? 'success' : s === 'denied' ? 'warning' : 'neutral') as 'success' | 'warning' | 'neutral';
  const permCards: {
    key: keyof PermissionInfo;
    title: string;
    text?: string;
    pane: 'screen' | 'camera' | 'microphone' | 'input';
    request?: 'camera' | 'microphone';
  }[] = [
    { key: 'screen', title: t('Grabación de pantalla'), pane: 'screen' },
    { key: 'camera', title: t('Cámara'), pane: 'camera', request: 'camera' },
    { key: 'microphone', title: t('Micrófono'), pane: 'microphone', request: 'microphone' },
    {
      key: 'input',
      title: t('Eventos del mouse'),
      text: t('Para sugerir zooms. Nunca se graban las teclas.'),
      pane: 'input',
    },
  ];
  return (
    <div className="settings">
      <LanguageSection />
      <section>
        <h2>{t('Permisos')}</h2>
        <div className="card-grid">
          {permCards.map((c) => (
            <div key={c.key} className="card">
              <header>
                <strong>{c.title}</strong>
                <Badge tone={tone(perms?.[c.key])}>{label(perms?.[c.key])}</Badge>
              </header>
              {c.text && <p className="muted small">{c.text}</p>}
              <div className="row-actions">
                {c.request && perms?.[c.key] === 'not-determined' && (
                  <Button
                    size="sm"
                    onClick={async () => {
                      await api.requestPermission(c.request!);
                      refresh();
                    }}
                  >
                    {t('Pedir acceso')}
                  </Button>
                )}
                <Button size="sm" variant="ghost" icon="sliders" onClick={() => api.openPermissionSettings(c.pane)}>
                  {t('Abrir ajustes del sistema')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </section>
      <section>
        <h2>{t('Métodos de grabación')}</h2>
        <div className="card-grid">
          {backends.map((b) => (
            <div key={b.id} className="card">
              <header>
                <strong>
                  {b.id === 'web'
                    ? t('Grabación alternativa del navegador')
                    : b.id === 'native-macos'
                      ? t('Grabación nativa (macOS)')
                      : t('Grabación nativa (Windows)')}
                </strong>
                <Badge tone={b.available ? 'success' : 'neutral'}>{b.available ? t('Disponible') : t('No disponible')}</Badge>
              </header>
              {b.reason && <p className="muted small">{t(b.reason)}</p>}
              <ul className="caps">
                <li className={b.capabilities.separateCursor ? 'ok' : ''}>{t('Cursor grabado aparte')}</li>
                <li className={b.capabilities.clicks ? 'ok' : ''}>{t('Datos de clics')}</li>
                <li className={b.capabilities.systemAudio ? 'ok' : ''}>{t('Audio del sistema')}</li>
              </ul>
            </div>
          ))}
        </div>
      </section>
      <section>
        <h2>{t('Atajos')}</h2>
        <dl className="shortcut-list">
          <div>
            <dt>
              <Kbd>{keyLabel(RECORDING_KEYS.stop)}</Kbd>
            </dt>
            <dd>{t('Finalizar grabación')}</dd>
          </div>
          <div>
            <dt>
              <Kbd>{keyLabel(RECORDING_KEYS.pause)}</Kbd>
            </dt>
            <dd>{t('Pausar / reanudar la grabación')}</dd>
          </div>
          <div>
            <dt>
              <Kbd>{keyLabel(RECORDING_KEYS.mark)}</Kbd>
            </dt>
            <dd>{t('Añadir una marca')}</dd>
          </div>
          <div>
            <dt>
              <Kbd>?</Kbd>
            </dt>
            <dd>{t('Todos los atajos en el editor')}</dd>
          </div>
        </dl>
      </section>
      <section>
        <h2>{t('Almacenamiento y privacidad')}</h2>
        <p className="muted small">
          <Icon name="folder" size={14} /> {t('Proyectos:')} <code>{info?.projectsRoot}</code>
        </p>
        <p className="muted small">
          <Icon name="shield" size={14} /> {t('Todo se queda en esta computadora: sin conexión a la red ni telemetría.')}
        </p>
      </section>
      <LicensesSection />
      <section>
        <h2>{t('Acerca de')}</h2>
        <p>
          <strong>{APP_NAME}</strong> <span className="mono muted small">{info?.version}</span>
        </p>
        <p className="muted small">
          {t('Desarrollador:')} {DEVELOPER}
        </p>
        <p className="muted small">
          {COPYRIGHT} · {LICENSE_NAME} · <span className="mono">{WEBSITE_URL}</span>
        </p>
        <p className="muted small mono">
          Electron {info?.electron} · Chromium {info?.chrome} · {info?.platform} {info?.arch} · {info?.osVersion}
        </p>
      </section>
    </div>
  );
}
