/**
 * Popup entry — vanilla DOM render (no React/ReactDOM).
 *
 * Bundle budget rationale: popup ≤ 150 KB raw. React + ReactDOM
 * minified is ~140 KB on its own, so including it via createRoot blows
 * the cap before any feature code lands. Popup is intentionally a
 * small surface (header + 3 KPI tiles + senders list + CTA), so we
 * render it with plain DOM helpers from ./App. Report keeps React
 * because it needs Recharts.
 *
 * Hawk is dynamic-imported so its SDK chunk is not eagerly preloaded
 * by popup.html. scripts/check-hawk-wiring.sh greps the source for
 * `initHawk(` which still matches the call below.
 */

import { mountPopup } from './App';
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
  bindDocumentTitle(() => t('appName'));
  void import('../../utils/hawk').then((m) => {
    void m.initHawk('popup').catch(() => {});
  });

  mountPopup(document.getElementById('root')!);
}

void start();
