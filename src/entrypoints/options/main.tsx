import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initHawk } from '../../utils/hawk';
import { applyDocumentLocale, bindDocumentTitle, initializeI18n, t } from '../../utils/i18n';
import { initializeAppearance } from '../../utils/appearance';
import '../../ui/styles/global.css';

async function start(): Promise<void> {
  await Promise.all([
    // App owns live appearance updates because it must coordinate storage
    // events with optimistic theme clicks; this call only prevents first-paint
    // flicker and still protects its initial read from a newer storage event.
    initializeAppearance(document.documentElement, { live: false }),
    // App owns live locale updates because it must coordinate storage events
    // with rapid optimistic language clicks, just as it does for appearance.
    initializeI18n({ syncDocument: true, live: false }).catch(() => {
      applyDocumentLocale();
    }),
  ]);
  bindDocumentTitle(() => t('settings_title'));
  void initHawk('options').catch(() => {});

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void start();
