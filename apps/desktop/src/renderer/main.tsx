import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api';
import { App } from './App';
import { initI18n } from './i18n';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/shell.css';
import './styles/home.css';
import './styles/new-recording.css';
import './styles/settings.css';
import './styles/editor.css';
import './styles/inspector.css';
import './styles/timeline.css';
import './styles/export.css';

document.documentElement.dataset.platform = window.momotombo.platform;

void api.appInfo().then(async (info) => {
  if (!info.smoke) return;
  document.documentElement.dataset.smoke = '1';
  // Test suites (shared/test-suite.ts). They are loaded on demand, so normal starts never run them.
  const run =
    info.suite === 'perf'
      ? (await import('./testing/perf')).runPerfTests
      : info.suite === 'ui'
        ? (await import('./testing/uitest')).runUiTest
        : info.suite === 'docs'
          ? (await import('./testing/docshots')).runDocShots
          : (await import('./smoke')).runSmokeTests;
  let report: unknown;
  try {
    report = await run();
  } catch (e) {
    report = { ok: false, error: (e as Error).stack ?? String(e) };
  }
  void api.smokeReport(report);
});

void initI18n().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
