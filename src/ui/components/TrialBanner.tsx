/**
 * Trial / license banner — vanilla DOM (popup-friendly).
 *
 * Renders one of four states:
 *   - 'pro'         → null (banner hidden — paid license is its own success state)
 *   - 'active'      → "✦ TRIAL — N days left" + Upgrade button
 *   - '3-days-left' → founder-pricing prompt with Upgrade CTA → options.html#upgrade
 *   - 'expired'     → expiry message + Export JSON and Upgrade actions
 *
 * The wrapping <div> stays vanilla DOM so the popup can use it without
 * pulling React into its bundle. A thin React wrapper (TrialBannerReact)
 * is exported for the report dashboard.
 */

import { useEffect, useRef } from 'react';
import { t, formatRelativeDays } from '../../utils/i18n';
import { useT } from '../../utils/i18n-react';

export type TrialBannerState = 'active' | '3-days-left' | 'expired' | 'pro';

export interface TrialBannerProps {
  daysLeft: number;
  state: TrialBannerState;
}

function buildUpgradeButton(state: TrialBannerState): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className =
    'max-w-full shrink-0 whitespace-normal break-words rounded bg-accent px-2 py-1 text-[11px] font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover';
  btn.setAttribute('data-testid', 'trial-upgrade');
  btn.textContent = t('upgrade_label');
  btn.addEventListener('click', () => {
    try {
      const url = chrome.runtime.getURL('/options.html#upgrade');
      void chrome.tabs.create({ url });
    } catch {
      // popup may be in a test harness without chrome.tabs — swallow.
    }
  });
  if (state === '3-days-left') {
    btn.setAttribute('data-variant', 'founder');
  }
  return btn;
}

function buildPrivacyExportButton(): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className =
    'rounded border border-border-strong bg-bg-primary px-2 py-1 text-[11px] font-semibold text-text-primary hover:bg-bg-secondary';
  btn.setAttribute('data-testid', 'trial-export-json');
  btn.textContent = t('privacy_export_button');
  btn.addEventListener('click', () => {
    try {
      const url = chrome.runtime.getURL('/options.html#privacy');
      void chrome.tabs.create({ url });
    } catch {
      // popup may be in a test harness without chrome.tabs — swallow.
    }
  });
  return btn;
}

export function TrialBanner({ daysLeft, state }: TrialBannerProps): HTMLElement | null {
  if (state === 'pro') return null;

  const root = document.createElement('div');
  root.setAttribute('role', 'status');
  root.setAttribute('data-state', state);

  const message = document.createElement('span');
  message.className = 'min-w-0 flex-1 basis-40 break-words';
  message.setAttribute('data-testid', 'trial-message');

  if (state === 'active') {
    root.className =
      'flex flex-wrap items-center justify-between gap-2 rounded-md bg-accent/10 px-3 py-2 text-xs text-text-primary';
    root.setAttribute('data-testid', 'trial-banner');
    message.textContent = t('trial_active_n_days', [formatRelativeDays(daysLeft)]);
  } else if (state === '3-days-left') {
    root.className =
      'flex flex-wrap items-center justify-between gap-2 rounded-md bg-accent/20 px-3 py-2 text-xs font-medium text-text-primary';
    root.setAttribute('data-testid', 'trial-banner-3d');
    message.textContent = t('trial_3_days_left_cta', [formatRelativeDays(daysLeft)]);
  } else {
    message.className = 'min-w-0 break-words';
    root.className =
      'flex flex-col items-start gap-2 rounded-md bg-bg-secondary px-3 py-2 text-xs text-text-secondary';
    root.setAttribute('data-testid', 'trial-banner-expired');
    message.textContent = t('trial_expired_cta');
  }

  root.appendChild(message);
  if (state === 'expired') {
    const actions = document.createElement('div');
    actions.className = 'flex w-full flex-wrap items-center gap-2';
    actions.setAttribute('data-testid', 'trial-expired-actions');
    actions.append(buildPrivacyExportButton(), buildUpgradeButton(state));
    root.appendChild(actions);
  } else {
    root.appendChild(buildUpgradeButton(state));
  }
  return root;
}

/**
 * React-friendly host for the vanilla DOM banner. Mounts the result of
 * TrialBanner(...) inside a <div ref>; null state renders an empty
 * placeholder so React doesn't have to special-case the null branch.
 */
export function TrialBannerReact({ daysLeft, state }: TrialBannerProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const translate = useT();
  useEffect(() => {
    // Translator identity changes on each runtime-locale revision.
    void translate;
    const host = ref.current;
    if (!host) return;
    host.textContent = '';
    const node = TrialBanner({ daysLeft, state });
    if (node) host.appendChild(node);
  }, [daysLeft, state, translate]);
  return <div ref={ref} data-testid="trial-banner-host" />;
}
