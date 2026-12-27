/**
 * Popup — main UI. Spec: docs/02-screens-ui.md §1.
 *
 * Live-update mechanism (DoD #3 — ≤ 500 ms after a new BlockedEvent):
 *   Primary: `browser.runtime.onMessage` listener for
 *     `{type:'blockedEvent:new'}` broadcasts emitted by background.ts
 *     after a content script reports a detected tracker.
 *   Fallback: while no broadcast arrives, poll `report:get` every
 *     1000 ms. Unchanged snapshots do not rebuild the popup DOM, so keyboard
 *     focus and assistive-technology context remain stable between updates.
 *     Both paths reach the 500 ms SLA when the broadcast lands.
 *
 * Rendering is vanilla DOM (no React) to fit the 150 KB popup budget.
 * React + ReactDOM minified is ~140 KB which alone blows the cap, so
 * the popup ships its own tiny DOM builder. Recharts is intentionally
 * NOT imported here either.
 */

import { formatRelativeTime, subscribeI18n, t } from '../../utils/i18n';
import type {
  ClientId,
  LicenseState,
  Report,
  RuntimeNotification,
  Settings,
} from '../../core/types';
import { Kpi } from '../../ui/components/Kpi';
import { SenderRow } from '../../ui/components/SenderRow';
import { TrialBanner, type TrialBannerState } from '../../ui/components/TrialBanner';
import { EmptyToday } from '../../ui/components/EmptyToday';
import { isPro } from '../../core/featureGate';
import { daysLeftInTrial, trialStateLabel } from '../../core/license';
import { fetchLicense as fetchLicenseRpc } from '../../utils/popupBridge';
import { hasAnyActiveClient } from '../../core/onboarding';
import { isActiveTabHealth, type ActiveTabHealth } from '../../core/tabHealthProtocol';
import { SETTINGS_STORAGE_KEY } from '../../core/settings';
import { readShieldStatus, type ShieldStatus } from './shieldStatus';
import {
  acknowledgeHistoryRetentionDisclosure,
  isHistoryRetentionDisclosurePending,
} from '../../core/historyRetentionDisclosure';

const TOP_SENDERS_IN_POPUP = 4;
const POLL_INTERVAL_MS = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const CLIENT_LABEL_KEYS = {
  gmail: 'client_gmail',
  outlook: 'client_outlook',
  office365: 'client_office365',
  superhuman: 'client_superhuman',
  yahoo: 'client_yahoo',
  protonmail: 'client_protonmail',
} as const satisfies Record<ClientId, string>;

export interface PopupController {
  /** Re-render with the current state. Exposed for tests. */
  render: () => void;
  /** Pull a fresh Report from background. */
  refresh: () => Promise<void>;
  /** Tear down listeners + polling. */
  dispose: () => void;
  /** Current report cache — exposed for tests. */
  getState: () => {
    report: Report | null;
    license: LicenseState | null;
    settings: Settings | null;
    tabHealth: ActiveTabHealth | null;
    reviewPromptVisible: boolean;
  };
}

export function mountPopup(root: HTMLElement): PopupController {
  let report: Report | null = null;
  let renderedReportSnapshot: string | null = null;
  let license: LicenseState | null = null;
  let licenseRevision = 0;
  let reportRequestRevision = 0;
  let settingsRequestRevision = 0;
  let settings: Settings | null = null;
  let tabHealthRequestRevision = 0;
  let tabHealth: ActiveTabHealth | null = null;
  let tabHealthLoading = false;
  let shieldStatus: ShieldStatus = 'checking';
  let shieldRequestRevision = 0;
  let hasActiveClient = false;
  let reviewPromptVisible = false;
  let reviewPromptCheckStarted = false;
  let reviewPromptClaimStarted = false;
  let reviewPromptObserver: IntersectionObserver | undefined;
  let retryReviewPromptOnConfirmedReport = false;
  let reviewPromptRequestRevision = 0;
  let retentionDisclosureVisible = false;
  let retentionDisclosureError = false;
  let disposed = false;
  const unsubscribeI18n = subscribeI18n(() => render());

  function buildLoading(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'p-4 text-sm text-text-secondary';
    el.setAttribute('role', 'status');
    el.textContent = t('loading');
    return el;
  }

  function openClientSettings(): void {
    try {
      void chrome.tabs.create({ url: chrome.runtime.getURL('/options.html#clients') });
    } catch {
      // swallow in test harness
    }
  }

  function buildSetupCta(): HTMLElement | null {
    if (!settings) return null;
    if (hasActiveClient) return null;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-testid', 'popup-setup-cta');
    btn.className =
      'w-full rounded-md bg-amber-400 px-4 py-2.5 text-sm font-semibold text-amber-950 hover:bg-amber-500';
    btn.textContent = t('popup_setup_incomplete_cta');
    btn.addEventListener('click', openClientSettings);
    return btn;
  }

  function buildTabHealth(): HTMLElement | null {
    if (!tabHealth) return null;

    const card = document.createElement('section');
    card.className =
      'flex items-center justify-between gap-3 rounded-md border border-border-subtle bg-bg-secondary px-3 py-2';
    card.setAttribute('data-testid', 'tab-health');
    card.setAttribute('data-state', tabHealth.state);
    card.setAttribute('role', 'status');

    const details = document.createElement('div');
    details.className = 'min-w-0';
    const client = 'client' in tabHealth ? tabHealth.client : undefined;
    if (client) {
      const clientName = document.createElement('p');
      clientName.className = 'notranslate text-xs font-semibold text-text-primary';
      clientName.setAttribute('translate', 'no');
      clientName.textContent = t(CLIENT_LABEL_KEYS[client]);
      details.appendChild(clientName);
    }

    const message = document.createElement('p');
    message.className = 'text-xs text-text-secondary';

    switch (tabHealth.state) {
      case 'ready':
        message.textContent = t('tab_health_ready');
        break;
      case 'repaired':
        message.textContent = t('tab_health_repaired');
        break;
      case 'disabled':
        message.textContent = t('tab_health_disabled');
        break;
      case 'permission-required':
        message.textContent = t('tab_health_permission_required');
        break;
      case 'unavailable':
        message.textContent = client
          ? t('tab_health_unavailable')
          : t('tab_health_unavailable_generic');
        break;
      case 'unsupported':
        message.textContent = t('tab_health_unsupported');
        break;
    }
    details.appendChild(message);
    card.appendChild(details);

    if (tabHealth.state === 'disabled' || tabHealth.state === 'permission-required') {
      const manage = document.createElement('button');
      manage.type = 'button';
      manage.className =
        'shrink-0 rounded border border-border-strong px-2 py-1 text-xs font-semibold text-text-primary hover:bg-bg-elevated';
      manage.setAttribute('data-testid', 'tab-health-manage');
      manage.textContent = t('tab_health_manage');
      manage.addEventListener('click', openClientSettings);
      card.appendChild(manage);
    } else if (tabHealth.state === 'unavailable') {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className =
        'shrink-0 rounded border border-border-strong px-2 py-1 text-xs font-semibold text-text-primary hover:bg-bg-elevated disabled:cursor-wait disabled:opacity-60';
      retry.setAttribute('data-testid', 'tab-health-retry');
      retry.textContent = t('tab_health_retry');
      retry.disabled = tabHealthLoading;
      retry.addEventListener('click', () => void fetchTabHealth());
      card.appendChild(retry);
    }

    return card;
  }

  function buildShieldStatus(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'rounded-md border border-border-subtle bg-bg-secondary px-3 py-2';
    card.setAttribute('data-testid', 'popup-shield');
    card.setAttribute('data-state', shieldStatus);
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-3';
    const title = document.createElement('h2');
    title.className = 'text-xs font-semibold text-text-primary';
    title.textContent = t('popup_shield_title');
    const manage = document.createElement('button');
    manage.type = 'button';
    manage.className =
      'shrink-0 rounded border border-border-strong px-2 py-1 text-xs font-semibold text-text-primary hover:bg-bg-elevated';
    manage.setAttribute('data-testid', 'popup-shield-manage');
    manage.setAttribute('aria-label', t('popup_shield_manage'));
    manage.textContent = t('tab_health_manage');
    manage.addEventListener('click', () => {
      void browser.tabs.create({ url: browser.runtime.getURL('/options.html#blocking') });
    });
    row.append(title, manage);
    const status = document.createElement('p');
    status.className = 'mt-1 text-xs text-text-secondary';
    status.setAttribute('role', 'status');
    const messages: Record<ShieldStatus, string> = {
      checking: t('popup_shield_checking'),
      off: t('popup_shield_off'),
      enabled: t('popup_shield_enabled'),
      inactive: t('popup_shield_inactive'),
      'other-tab': t('popup_shield_other_tab'),
      unavailable: t('popup_shield_unavailable'),
    };
    status.textContent = messages[shieldStatus];
    card.append(row, status);
    return card;
  }

  function hideReviewPrompt(action: 'later' | 'never'): void {
    dismissReviewPrompt();
    try {
      void browser.runtime
        .sendMessage({ type: 'review-prompt:act', action })
        .catch(() => undefined);
    } catch {
      // Background unavailable — the prompt still closes for this popup.
    }
  }

  function dismissReviewPrompt(restoreFocus = true): void {
    reviewPromptVisible = false;
    render();
    if (restoreFocus) root.querySelector<HTMLElement>('[data-testid="popup-heading"]')?.focus();
  }

  function observeReviewPrompt(): void {
    reviewPromptObserver?.disconnect();
    const action = root.querySelector('[data-testid="review-prompt-leave"]');
    if (!action || document.hidden || reviewPromptClaimStarted) return;

    const revision = reviewPromptRequestRevision;
    // Require the real review action to be usable, allowing subpixel clipping.
    const visibleFraction = 0.9;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (
          !entry?.isIntersecting ||
          entry.intersectionRatio < visibleFraction ||
          !action.isConnected ||
          document.hidden ||
          disposed ||
          revision !== reviewPromptRequestRevision ||
          reviewPromptClaimStarted
        )
          return;
        observer.disconnect();
        reviewPromptClaimStarted = true;
        void claimVisibleReviewPrompt(revision);
      },
      { threshold: visibleFraction },
    );
    reviewPromptObserver = observer;
    observer.observe(action);
  }

  async function claimVisibleReviewPrompt(revision: number): Promise<void> {
    try {
      const result = (await browser.runtime.sendMessage({ type: 'review-prompt:claim' })) as
        | { show?: boolean }
        | undefined;
      if (result?.show === true) return;
    } catch {
      // The background could not reserve this impression.
    }
    if (disposed || revision !== reviewPromptRequestRevision || !reviewPromptVisible) return;
    const restoreFocus =
      root.querySelector('[data-testid="review-prompt"]')?.contains(document.activeElement) ??
      false;
    dismissReviewPrompt(restoreFocus);
  }

  function buildReviewPrompt(): HTMLElement | null {
    if (!reviewPromptVisible) return null;

    const card = document.createElement('section');
    card.className = 'rounded-md border border-border-subtle bg-bg-secondary p-3';
    card.setAttribute('data-testid', 'review-prompt');
    card.setAttribute('aria-label', t('review_prompt_title'));

    const title = document.createElement('p');
    title.className = 'text-sm font-semibold text-text-primary';
    title.textContent = t('review_prompt_title');

    const body = document.createElement('p');
    body.className = 'mt-1 text-xs text-text-secondary';
    body.textContent = t('review_prompt_body');

    const actions = document.createElement('div');
    actions.className = 'mt-3 flex items-center gap-2';

    const review = document.createElement('button');
    review.type = 'button';
    review.className =
      'flex-1 rounded border border-accent px-2.5 py-1.5 text-xs font-semibold text-accent hover:bg-bg-elevated disabled:cursor-wait disabled:opacity-70';
    review.setAttribute('data-testid', 'review-prompt-leave');
    review.textContent = t('review_prompt_leave');
    review.addEventListener('click', () => {
      review.disabled = true;
      review.setAttribute('aria-busy', 'true');
      const restore = (): void => {
        review.disabled = false;
        review.removeAttribute('aria-busy');
      };
      try {
        void browser.runtime
          .sendMessage({ type: 'review-prompt:act', action: 'review' })
          .then((result: unknown) => {
            if ((result as { ok?: boolean } | undefined)?.ok !== true) {
              restore();
              return;
            }
            dismissReviewPrompt();
          })
          .catch(restore);
      } catch {
        restore();
      }
    });

    const later = document.createElement('button');
    later.type = 'button';
    later.className =
      'rounded border border-border-strong px-2.5 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-elevated';
    later.setAttribute('data-testid', 'review-prompt-later');
    later.textContent = t('review_prompt_later');
    later.addEventListener('click', () => hideReviewPrompt('later'));
    actions.append(review, later);

    const never = document.createElement('button');
    never.type = 'button';
    never.className =
      'mt-1 min-h-[24px] px-1 py-1 text-xs text-text-secondary underline hover:text-text-primary';
    never.setAttribute('data-testid', 'review-prompt-never');
    never.textContent = t('review_prompt_never');
    never.addEventListener('click', () => hideReviewPrompt('never'));

    card.append(title, body, actions, never);
    return card;
  }

  function buildHistoryRetentionDisclosure(): HTMLElement | null {
    if (!retentionDisclosureVisible) return null;

    const card = document.createElement('section');
    card.className = 'rounded-md border border-warn/50 bg-warn/10 p-3 text-text-primary';
    card.setAttribute('data-testid', 'history-retention-disclosure');
    card.setAttribute('aria-labelledby', 'history-retention-disclosure-title');
    card.setAttribute('aria-describedby', 'history-retention-disclosure-body');

    const title = document.createElement('p');
    title.id = 'history-retention-disclosure-title';
    title.className = 'text-sm font-semibold';
    title.textContent = t('history_retention_disclosure_title');

    const body = document.createElement('p');
    body.id = 'history-retention-disclosure-body';
    body.className = 'mt-1 text-xs text-text-secondary';
    body.textContent = t('history_retention_disclosure_body');

    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className =
      'mt-2 rounded border border-border-strong bg-bg-elevated px-2.5 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-secondary disabled:cursor-wait disabled:opacity-60';
    dismiss.setAttribute('data-testid', 'history-retention-disclosure-dismiss');
    dismiss.textContent = t('history_retention_disclosure_dismiss');
    dismiss.addEventListener('click', () => {
      dismiss.disabled = true;
      dismiss.setAttribute('aria-busy', 'true');
      retentionDisclosureError = false;
      void acknowledgeHistoryRetentionDisclosure()
        .then(() => {
          retentionDisclosureVisible = false;
          render();
        })
        .catch(() => {
          retentionDisclosureError = true;
          render();
        });
    });

    card.append(title, body, dismiss);
    if (retentionDisclosureError) {
      const error = document.createElement('p');
      error.className = 'mt-2 text-xs text-danger';
      error.setAttribute('role', 'alert');
      error.textContent = t('history_retention_disclosure_error');
      card.appendChild(error);
    }
    return card;
  }

  function buildContent(r: Report): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'flex h-full flex-col gap-3 bg-bg-primary p-4 text-text-primary';

    const header = document.createElement('header');
    header.className = 'flex items-center justify-between';
    const brand = document.createElement('span');
    brand.className = 'flex items-center gap-2';
    const logo = document.createElement('img');
    logo.src = browser.runtime.getURL('/icon.svg');
    logo.alt = '';
    logo.width = 24;
    logo.height = 24;
    logo.className = 'h-6 w-6 rounded-md';
    logo.setAttribute('aria-hidden', 'true');
    const title = document.createElement('h1');
    title.className = 'm-0 text-base font-semibold';
    title.tabIndex = -1;
    title.setAttribute('data-testid', 'popup-heading');
    title.textContent = t('appName');
    const settings = document.createElement('button');
    settings.type = 'button';
    settings.setAttribute('aria-label', t('settings_label'));
    settings.className = 'text-text-secondary hover:text-text-primary';
    settings.setAttribute('data-testid', 'settings-button');
    settings.textContent = '⚙';
    settings.addEventListener('click', () => {
      void browser.runtime.openOptionsPage();
    });
    brand.append(logo, title);
    header.append(brand, settings);

    const todayLabel = document.createElement('p');
    todayLabel.className = 'text-xs font-semibold uppercase tracking-wide text-text-secondary';
    todayLabel.textContent = t('today_label');

    const kpiGrid = document.createElement('div');
    kpiGrid.className = 'grid grid-cols-3 gap-2';
    kpiGrid.setAttribute('data-testid', 'kpi-grid');
    kpiGrid.append(
      Kpi({ value: r.totalBlocked, label: t('kpi_trackers_blocked') }),
      Kpi({ value: r.uniqueSenders, label: t('kpi_senders_tracked') }),
      Kpi({ value: r.linkTrackers, label: t('kpi_links_stripped') }),
    );

    const suspectedSummary = document.createElement('p');
    suspectedSummary.className = 'text-xs text-text-secondary';
    suspectedSummary.setAttribute('data-testid', 'suspected-summary');
    suspectedSummary.textContent = t('suspected_signals_with_value', [
      String(r.suspectedCount ?? 0),
    ]);

    const topLabel = document.createElement('p');
    topLabel.className = 'text-xs font-semibold uppercase tracking-wide text-text-secondary';
    topLabel.textContent = t('this_week_top_trackers');

    const isEmpty = r.totalBlocked === 0;
    const totalCount = r.bySender.reduce((s, x) => s + x.count, 0);
    const lastEvent = r.recentActivity[0];

    let sendersBlock: HTMLElement;
    if (isEmpty) {
      sendersBlock = EmptyToday({
        lastDetectionAt: lastEvent?.timestamp,
        lastDetectionVendor: lastEvent?.trackerVendor,
        caveat:
          tabHealth && 'client' in tabHealth && tabHealth.client === 'protonmail'
            ? t('empty_proton_caveat')
            : undefined,
      });
    } else {
      const ul = document.createElement('ul');
      ul.className = 'space-y-2';
      ul.setAttribute('data-testid', 'senders-list');
      if (r.bySender.length === 0) {
        const li = document.createElement('li');
        li.className = 'rounded-md bg-bg-secondary p-3 text-center text-sm text-text-secondary';
        li.textContent = t('empty_today_message');
        ul.appendChild(li);
      } else {
        for (const s of r.bySender.slice(0, TOP_SENDERS_IN_POPUP)) {
          const percent = totalCount ? (s.count / totalCount) * 100 : 0;
          ul.appendChild(SenderRow({ sender: s.vendor ?? s.emailDomain, count: s.count, percent }));
        }
      }
      sendersBlock = ul;
    }

    const cta = document.createElement('button');
    cta.type = 'button';
    cta.className =
      'mt-auto rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover';
    cta.setAttribute('data-testid', 'open-report-button');
    cta.textContent = t('cta_open_full_report');
    cta.addEventListener('click', () => {
      void browser.tabs.create({ url: browser.runtime.getURL('/report.html') });
    });

    const setupCta = buildSetupCta();
    const health = buildTabHealth();
    if (setupCta) {
      wrap.append(header);
      const disclosure = buildHistoryRetentionDisclosure();
      if (disclosure) wrap.appendChild(disclosure);
      if (health) wrap.appendChild(health);
      wrap.appendChild(buildShieldStatus());
      wrap.append(setupCta);
    } else {
      wrap.append(header);
      const disclosure = buildHistoryRetentionDisclosure();
      if (disclosure) wrap.appendChild(disclosure);
      if (health) wrap.appendChild(health);
      wrap.appendChild(buildShieldStatus());
      wrap.append(todayLabel, kpiGrid);
      if ((r.suspectedCount ?? 0) > 0) wrap.appendChild(suspectedSummary);
      wrap.append(topLabel, sendersBlock, cta);
    }

    if (!setupCta) {
      const reviewPrompt = buildReviewPrompt();
      if (reviewPrompt) wrap.appendChild(reviewPrompt);
    }

    if (!setupCta && lastEvent) {
      const last = document.createElement('p');
      last.className = 'text-xs text-text-tertiary';
      last.textContent = t('last_detection_with_value', [formatRelativeTime(lastEvent.timestamp)]);
      wrap.appendChild(last);
    }

    if (!setupCta) {
      // Keep a single promotional surface in the height-constrained popup.
      // The trial/upgrade banner returns on the next open after this prompt.
      if (!reviewPromptVisible) {
        const banner = renderBanner();
        if (banner) wrap.appendChild(banner);
      }
    }

    return wrap;
  }

  function renderBanner(): HTMLElement | null {
    if (!license) return null;
    const now = Date.now();
    let state: TrialBannerState;
    let daysLeft = 0;
    if (isPro(license, now)) {
      if (license.licenseKey && !license.licenseRevoked) {
        // Paid Pro — banner hidden.
        state = 'pro';
      } else {
        // Trial-Pro — show countdown or 3-days-left CTA.
        state = trialStateLabel(license, now);
        daysLeft = daysLeftInTrial(license, now);
      }
    } else {
      state = 'expired';
    }
    return TrialBanner({ daysLeft, state });
  }

  function render(): void {
    if (disposed) return;
    const restoreHeading =
      document.activeElement === root.querySelector('[data-testid="popup-heading"]');
    root.textContent = '';
    if (report) {
      root.appendChild(buildContent(report));
    } else {
      const loadingShell = document.createElement('div');
      loadingShell.className = 'flex h-full flex-col gap-3 bg-bg-primary p-4 text-text-primary';
      const disclosure = buildHistoryRetentionDisclosure();
      if (disclosure) loadingShell.appendChild(disclosure);
      loadingShell.appendChild(buildLoading());
      root.appendChild(loadingShell);
    }
    if (restoreHeading) root.querySelector<HTMLElement>('[data-testid="popup-heading"]')?.focus();
    observeReviewPrompt();
    renderedReportSnapshot = report ? reportSnapshot(report) : null;
  }

  async function refresh(): Promise<void> {
    const requestRevision = ++reportRequestRevision;
    const now = Date.now();
    try {
      const r = (await browser.runtime.sendMessage({
        type: 'report:get',
        filter: { from: now - DAY_MS, to: now, bySenderLimit: TOP_SENDERS_IN_POPUP },
      })) as Report | undefined;
      if (r && requestRevision === reportRequestRevision && !disposed) {
        const nextSnapshot = reportSnapshot(r);
        const reportChanged = nextSnapshot !== renderedReportSnapshot;
        report = r;
        if (reportChanged) render();
        maybeCheckReviewPrompt();
      }
    } catch {
      // background not reachable — keep last state.
    }
  }

  async function fetchLicense(): Promise<void> {
    const revisionAtStart = licenseRevision;
    const lic = await fetchLicenseRpc();
    if (lic && revisionAtStart === licenseRevision) {
      license = lic;
      render();
    }
  }

  async function fetchSettings(): Promise<void> {
    const requestRevision = ++settingsRequestRevision;
    try {
      const s = (await browser.runtime.sendMessage({ type: 'settings:get' })) as
        | Settings
        | undefined;
      if (s) {
        const active = await hasAnyActiveClient(s);
        if (disposed || requestRevision !== settingsRequestRevision) return;
        settings = s;
        hasActiveClient = active;
        void fetchShieldStatus();
        render();
        maybeCheckReviewPrompt();
      }
    } catch {
      // background not reachable — keep last state.
    }
  }

  async function fetchRetentionDisclosure(): Promise<void> {
    try {
      const pending = await isHistoryRetentionDisclosurePending();
      if (disposed) return;
      retentionDisclosureVisible = pending;
      render();
    } catch {
      // Keep the popup usable if local storage is temporarily unavailable.
    }
  }

  async function fetchTabHealth(): Promise<void> {
    const requestRevision = ++tabHealthRequestRevision;
    tabHealthLoading = true;
    render();
    try {
      const next = await browser.runtime.sendMessage({
        type: 'tab-health:get',
      });
      if (disposed || requestRevision !== tabHealthRequestRevision) return;
      tabHealth = isActiveTabHealth(next) ? next : { state: 'unavailable' };
    } catch {
      if (disposed || requestRevision !== tabHealthRequestRevision) return;
      tabHealth = { state: 'unavailable' };
    } finally {
      if (!disposed && requestRevision === tabHealthRequestRevision) {
        tabHealthLoading = false;
        void fetchShieldStatus();
        render();
      }
    }
  }

  async function fetchShieldStatus(): Promise<void> {
    const requestRevision = ++shieldRequestRevision;
    const settingsAtStart = settings;
    const healthAtStart = tabHealth;
    const next = await readShieldStatus(settingsAtStart, healthAtStart);
    if (
      disposed ||
      requestRevision !== shieldRequestRevision ||
      settings !== settingsAtStart ||
      tabHealth !== healthAtStart
    ) {
      return;
    }
    if (next !== shieldStatus) {
      shieldStatus = next;
      render();
    }
  }

  function maybeCheckReviewPrompt(): void {
    if (!report || !settings || !hasActiveClient || disposed) return;
    const hasConfirmedTracker = report.totalBlocked > 0;
    if (reviewPromptCheckStarted && !(retryReviewPromptOnConfirmedReport && hasConfirmedTracker))
      return;
    reviewPromptCheckStarted = true;
    retryReviewPromptOnConfirmedReport = false;
    const requestRevision = ++reviewPromptRequestRevision;
    void browser.runtime
      .sendMessage({ type: 'review-prompt:check' })
      .then((result: unknown) => {
        if (disposed || requestRevision !== reviewPromptRequestRevision) return;
        reviewPromptVisible = (result as { show?: boolean } | undefined)?.show === true;
        // The first check can use eligibility from previous days. If it was
        // empty, retry once when this popup observes its first confirmed event.
        retryReviewPromptOnConfirmedReport = !reviewPromptVisible && !hasConfirmedTracker;
        render();
        maybeCheckReviewPrompt();
      })
      .catch(() => {
        // Background unavailable — keep the popup usable without the prompt.
      });
  }

  const onMessage = (msg: unknown): undefined => {
    const m = msg as Partial<RuntimeNotification>;
    if (m && m.type === 'blockedEvent:new') {
      void refresh();
    } else if (m && m.type === 'data:changed') {
      if (m.scope === 'all') {
        reviewPromptRequestRevision += 1;
        reviewPromptVisible = false;
        reviewPromptClaimStarted = false;
        retryReviewPromptOnConfirmedReport = false;
        render();
      }
      void refresh();
      if (m.scope === 'all') {
        void fetchSettings();
        void fetchTabHealth();
      }
    } else if (m && m.type === 'license:changed') {
      licenseRevision += 1;
      license = m.license ?? null;
      render();
    }
    return undefined;
  };
  browser.runtime.onMessage.addListener(onMessage);
  document.addEventListener('visibilitychange', observeReviewPrompt);

  const refreshProtection = (): void => {
    shieldRequestRevision += 1;
    shieldStatus = 'checking';
    render();
    void fetchSettings();
    void fetchTabHealth();
  };
  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ): void => {
    if (area === 'sync' && changes[SETTINGS_STORAGE_KEY]) refreshProtection();
  };
  chrome.storage.onChanged?.addListener(onStorageChanged);
  browser.permissions.onAdded?.addListener(refreshProtection);
  browser.permissions.onRemoved?.addListener(refreshProtection);

  const pollId = setInterval(() => {
    void refresh();
    // The settings write can precede asynchronous DNR reconciliation. Re-read
    // the browser state without rebuilding unchanged UI or taking focus away.
    void fetchShieldStatus();
  }, POLL_INTERVAL_MS);

  function dispose(): void {
    disposed = true;
    reviewPromptObserver?.disconnect();
    document.removeEventListener('visibilitychange', observeReviewPrompt);
    unsubscribeI18n();
    clearInterval(pollId);
    chrome.storage.onChanged?.removeListener(onStorageChanged);
    browser.permissions.onAdded?.removeListener(refreshProtection);
    browser.permissions.onRemoved?.removeListener(refreshProtection);
    try {
      browser.runtime.onMessage.removeListener(onMessage);
    } catch {
      // ignore
    }
  }

  // Initial paint (loading) + first data load.
  render();
  void refresh();
  void fetchLicense();
  void fetchSettings();
  void fetchTabHealth();
  void fetchRetentionDisclosure();

  return {
    render,
    refresh,
    dispose,
    getState: () => ({ report, license, settings, tabHealth, reviewPromptVisible }),
  };
}

/**
 * Background messages cross a structured-clone boundary, so an unchanged
 * report normally arrives as a fresh object. A compact deterministic snapshot
 * lets the one-second fallback poll distinguish new data from new identity.
 * Report arrays are already returned in stable display order by reportEngine.
 */
function reportSnapshot(report: Report): string {
  return JSON.stringify(report);
}
