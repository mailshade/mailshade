import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { applyDocumentLocale, bindDocumentTitle, initializeI18n, t } from '../../utils/i18n';
import { initializeAppearance } from '../../utils/appearance';
import '../../ui/styles/global.css';

async function start(): Promise<void> {
  await Promise.all([
    initializeAppearance(),
    initializeI18n({ syncDocument: true }).catch(() => {
      applyDocumentLocale();
    }),
  ]);
  bindDocumentTitle(() => `${t('appName')} — ${t('report_title')}`);
  // Hawk is dynamic-imported so its SDK chunk is NOT preloaded by
  // report.html. scripts/check-hawk-wiring.sh greps for `initHawk(`
  // which still matches the literal below.
  void import('../../utils/hawk').then((m) => {
    void m.initHawk('report').catch(() => {});
  });

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void start();
