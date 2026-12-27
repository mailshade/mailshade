import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initHawk } from '../../utils/hawk';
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
  bindDocumentTitle(() => t('onboarding_welcome_title'));
  void initHawk('onboarding').catch(() => {});

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void start();
