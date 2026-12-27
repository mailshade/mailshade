/**
 * Popup App — render + live-update + Trial banner + CTA.
 *
 * Popup is vanilla DOM (no React) — see src/entrypoints/popup/main.tsx
 * for the bundle-budget rationale. Tests drive `mountPopup(container)`
 * directly and assert on container's DOM after microtask flushes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountPopup, type PopupController } from '../App';
import type { LicenseState, Report, RuntimeMessage, Settings } from '../../../core/types';
import type { ActiveTabHealth } from '../../../core/tabHealthProtocol';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from '../../../core/settings';
import { __resetI18nForTests, activateLocale } from '../../../utils/i18n';
import jaMessages from '../../../public/_locales/ja/messages.json';
import { HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY } from '../../../core/historyRetentionDisclosure';

type MessageHandler = (msg: unknown) => unknown;
type StorageChangeHandler = (
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
) => void;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function mkReport(overrides: Partial<Report> = {}): Report {
  return {
    totalBlocked: 12,
    suspectedCount: 0,
    uniqueSenders: 8,
    linkTrackers: 4,
    vsPrevious: 0,
    byDay: [],
    bySender: [
      { emailDomain: 'hubspot.com', vendor: 'HubSpot', count: 7, lastSeen: Date.now() },
      { emailDomain: 'mailchimp.com', vendor: 'Mailchimp', count: 3, lastSeen: Date.now() },
      { emailDomain: 'convertkit.com', vendor: 'ConvertKit', count: 2, lastSeen: Date.now() },
    ],
    recentActivity: [
      {
        id: 'evt-1',
        timestamp: Date.now() - 60_000,
        type: 'pixel',
        evidenceKind: 'known-pixel-endpoint',
        confidence: 'confirmed',
        outcome: 'detected',
        url: 'https://hubspot.com/track.gif',
        domain: 'hubspot.com',
        trackerVendor: 'HubSpot',
        client: 'gmail',
        tabId: 1,
      },
    ],
    ...overrides,
  };
}

function stubChrome(
  report: Report | Promise<Report>,
  license: LicenseState | null | Promise<LicenseState | null>,
  settings: Settings = DEFAULT_SETTINGS,
  permissionGranted = Object.values(settings.clients).some(Boolean),
  reviewClaim: { show: boolean } | Promise<{ show: boolean }> = { show: false },
  health?: ActiveTabHealth | Promise<ActiveTabHealth>,
  retentionDisclosurePending = false,
): {
  listeners: MessageHandler[];
  sendMessage: ReturnType<typeof vi.fn>;
  tabsCreate: ReturnType<typeof vi.fn>;
  openOptionsPage: ReturnType<typeof vi.fn>;
  enabledRulesets: ReturnType<typeof vi.fn>;
  containsPermission: ReturnType<typeof vi.fn>;
  storageListeners: StorageChangeHandler[];
  addedPermissionListeners: (() => void)[];
  removedPermissionListeners: (() => void)[];
} {
  const listeners: MessageHandler[] = [];
  const storageListeners: StorageChangeHandler[] = [];
  const addedPermissionListeners: (() => void)[] = [];
  const removedPermissionListeners: (() => void)[] = [];
  const enabledRulesets = vi.fn(async (): Promise<string[]> => []);
  const containsPermission = vi.fn(async () => permissionGranted);
  function event<T>(handlers: T[]) {
    return {
      addListener: (handler: T) => handlers.push(handler),
      removeListener: (handler: T) => {
        const index = handlers.indexOf(handler);
        if (index >= 0) handlers.splice(index, 1);
      },
    };
  }
  const firstEnabledClient = Object.entries(settings.clients).find(
    ([, enabled]) => enabled,
  )?.[0] as keyof Settings['clients'] | undefined;
  const defaultHealth: ActiveTabHealth = firstEnabledClient
    ? permissionGranted
      ? { state: 'ready', client: firstEnabledClient }
      : { state: 'permission-required', client: firstEnabledClient }
    : { state: 'unsupported' };
  const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
    if (msg.type === 'report:get') return report;
    if (msg.type === 'license:get') return license;
    if ((msg as { type: string }).type === 'settings:get') return settings;
    if (msg.type === 'review-prompt:check') return reviewClaim;
    if (msg.type === 'review-prompt:claim') return { show: true };
    if ((msg as { type: string }).type === 'review-prompt:act') return { ok: true };
    if ((msg as { type: string }).type === 'tab-health:get') return health ?? defaultHealth;
    return undefined;
  });
  const tabsCreate = vi.fn();
  const openOptionsPage = vi.fn();
  const localBacking = new Map<string, unknown>();
  if (retentionDisclosurePending) {
    localBacking.set(HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY, {
      pending: true,
      requiredAt: 1,
    });
  }

  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: string, subs?: string | string[]) => {
        const list = Array.isArray(subs) ? subs : subs ? [subs] : [];
        return list.length ? `${key}:${list.join(',')}` : key;
      },
      getUILanguage: () => 'en',
    },
    runtime: {
      sendMessage,
      openOptionsPage,
      getURL: (p: string) => `chrome-extension://test${p}`,
      onMessage: {
        addListener: (l: MessageHandler) => listeners.push(l),
        removeListener: (l: MessageHandler) => {
          const i = listeners.indexOf(l);
          if (i >= 0) listeners.splice(i, 1);
        },
      },
    },
    storage: {
      onChanged: event(storageListeners),
      local: {
        get: vi.fn(async (key: string) =>
          localBacking.has(key) ? { [key]: localBacking.get(key) } : {},
        ),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) localBacking.set(key, value);
        }),
      },
    },
    tabs: { create: tabsCreate },
    permissions: {
      contains: containsPermission,
      onAdded: event(addedPermissionListeners),
      onRemoved: event(removedPermissionListeners),
    },
    declarativeNetRequest: { getEnabledRulesets: enabledRulesets },
  });
  vi.stubGlobal('browser', (globalThis as unknown as { chrome: unknown }).chrome);
  return {
    listeners,
    sendMessage,
    tabsCreate,
    openOptionsPage,
    enabledRulesets,
    containsPermission,
    storageListeners,
    addedPermissionListeners,
    removedPermissionListeners,
  };
}

let container: HTMLDivElement;
let ctrl: PopupController | null;
let reviewActionVisible: boolean;
let observedReviewAction: Element;
let reportActionIntersection: (visible: boolean | number) => void;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  ctrl = null;
  reviewActionVisible = true;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        observedReviewAction = target;
        reportActionIntersection = (visible) =>
          this.callback(
            [
              {
                isIntersecting: Boolean(visible),
                intersectionRatio: Number(visible),
                target,
              } as IntersectionObserverEntry,
            ],
            this as unknown as IntersectionObserver,
          );
        queueMicrotask(() => {
          if (target.isConnected) reportActionIntersection(reviewActionVisible);
        });
      }
      disconnect() {}
    },
  );
});

afterEach(() => {
  ctrl?.dispose();
  container.remove();
  __resetI18nForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount(
  report: Report | Promise<Report>,
  license: LicenseState | null | Promise<LicenseState | null>,
  settings?: Settings,
  permissionGranted?: boolean,
  reviewClaim?: { show: boolean } | Promise<{ show: boolean }>,
  health?: ActiveTabHealth | Promise<ActiveTabHealth>,
  retentionDisclosurePending = false,
) {
  const stubs = stubChrome(
    report,
    license,
    settings ?? DEFAULT_SETTINGS,
    permissionGranted,
    reviewClaim,
    health,
    retentionDisclosurePending,
  );
  ctrl = mountPopup(container);
  // Flush report/license/settings hydration plus the one-shot review claim.
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  return stubs;
}

// Helper: settings with at least one client enabled so popup shows KPI view
function activeSettings(): Settings {
  return { ...DEFAULT_SETTINGS, clients: { ...DEFAULT_SETTINGS.clients, gmail: true } };
}

describe('Popup App', () => {
  describe('Inbox Shield status', () => {
    const card = () => container.querySelector<HTMLElement>('[data-testid="popup-shield"]');
    const flush = async () => {
      for (let i = 0; i < 25; i += 1) await Promise.resolve();
    };
    const shieldSettings = (): Settings => ({ ...activeSettings(), adBlockingMode: 'webmail' });

    it('makes the opt-in discoverable while off and opens the exact blocking settings', async () => {
      const stubs = await mount(mkReport(), null, activeSettings());

      expect(card()?.dataset.state).toBe('off');
      expect(card()?.textContent).toContain('popup_shield_off');
      expect(stubs.enabledRulesets).toHaveBeenCalled();
      const manage = card()?.querySelector<HTMLButtonElement>(
        '[data-testid="popup-shield-manage"]',
      );
      expect(manage?.getAttribute('aria-label')).toBe('popup_shield_manage');
      manage?.click();
      expect(stubs.tabsCreate).toHaveBeenCalledWith({
        url: 'chrome-extension://test/options.html#blocking',
      });
    });

    it.each([
      [true, ['inbox-ads-gmail'], 'enabled'],
      [true, [], 'inactive'],
      [true, ['inbox-ads-outlook'], 'inactive'],
      [false, ['inbox-ads-gmail'], 'unavailable'],
    ] as const)('shows %s grant and %j rules as %s', async (granted, rules, state) => {
      const stubs = stubChrome(
        mkReport(),
        null,
        shieldSettings(),
        granted,
        { show: false },
        { state: 'ready', client: 'gmail' },
      );
      stubs.enabledRulesets.mockResolvedValue([...rules]);
      ctrl = mountPopup(container);
      await flush();

      expect(card()?.dataset.state).toBe(state);
      expect(card()?.textContent).toContain(`popup_shield_${state}`);
    });

    it('does not claim off while a Mailshade Shield ruleset is still enabled', async () => {
      const stubs = stubChrome(mkReport(), null, activeSettings());
      stubs.enabledRulesets.mockResolvedValue(['inbox-ads-gmail']);
      ctrl = mountPopup(container);
      await flush();

      expect(card()?.dataset.state).toBe('unavailable');
    });

    it('refreshes its localized copy without changing the protection state', async () => {
      await mount(mkReport(), null, activeSettings());
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            ({
              ok: true,
              status: 200,
              json: async () => jaMessages,
            }) as Response,
        ),
      );

      await activateLocale('ja');

      expect(card()?.dataset.state).toBe('off');
      expect(card()?.textContent).toContain(jaMessages.popup_shield_title.message);
      expect(card()?.textContent).toContain(jaMessages.popup_shield_off.message);
      expect(card()?.querySelector('button')?.getAttribute('aria-label')).toBe(
        jaMessages.popup_shield_manage.message,
      );
    });

    it('ignores an older enabled response after the user switches Shield off', async () => {
      const pendingRules = deferred<string[]>();
      const stubs = stubChrome(mkReport(), null, shieldSettings());
      stubs.enabledRulesets.mockReturnValue(pendingRules.promise);
      ctrl = mountPopup(container);
      await flush();
      expect(stubs.enabledRulesets).toHaveBeenCalled();
      const original = stubs.sendMessage.getMockImplementation()!;
      stubs.sendMessage.mockImplementation((message: RuntimeMessage) =>
        message.type === 'settings:get' ? Promise.resolve(activeSettings()) : original(message),
      );
      stubs.enabledRulesets.mockResolvedValue([]);
      stubs.storageListeners.forEach((listener) =>
        listener({ [SETTINGS_STORAGE_KEY]: { newValue: activeSettings() } }, 'sync'),
      );
      await flush();
      expect(card()?.dataset.state).toBe('off');
      pendingRules.resolve(['inbox-ads-gmail']);
      await flush();
      expect(card()?.dataset.state).toBe('off');
    });

    it('refreshes after permission changes and after asynchronous DNR reconciliation', async () => {
      const stubs = stubChrome(mkReport(), null, shieldSettings());
      stubs.enabledRulesets.mockResolvedValue(['inbox-ads-gmail']);
      ctrl = mountPopup(container);
      await flush();
      expect(card()?.dataset.state).toBe('enabled');

      stubs.containsPermission.mockResolvedValue(false);
      stubs.enabledRulesets.mockResolvedValue([]);
      stubs.removedPermissionListeners.forEach((listener) => listener());
      await flush();
      expect(card()?.dataset.state).toBe('inactive');

      stubs.containsPermission.mockResolvedValue(true);
      stubs.enabledRulesets.mockResolvedValue([]);
      stubs.addedPermissionListeners.forEach((listener) => listener());
      await flush();
      expect(card()?.dataset.state).toBe('inactive');
      stubs.enabledRulesets.mockResolvedValue(['inbox-ads-gmail']);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(card()?.dataset.state).toBe('enabled');
    });

    it('retains button identity and keyboard focus when rule polling is unchanged', async () => {
      const stubs = stubChrome(mkReport(), null, shieldSettings());
      stubs.enabledRulesets.mockResolvedValue(['inbox-ads-gmail']);
      ctrl = mountPopup(container);
      await flush();
      const manage = container.querySelector<HTMLButtonElement>(
        '[data-testid="popup-shield-manage"]',
      )!;
      manage.focus();

      await vi.advanceTimersByTimeAsync(2_000);

      expect(card()?.querySelector('[data-testid="popup-shield-manage"]')).toBe(manage);
      expect(document.activeElement).toBe(manage);
    });

    it('removes protection listeners and ignores pending results after disposal', async () => {
      const pendingRules = deferred<string[]>();
      const stubs = stubChrome(mkReport(), null, shieldSettings());
      stubs.enabledRulesets.mockReturnValue(pendingRules.promise);
      ctrl = mountPopup(container);
      await flush();
      const html = container.innerHTML;
      ctrl.dispose();
      pendingRules.resolve(['inbox-ads-gmail']);
      await flush();

      expect(container.innerHTML).toBe(html);
      expect(stubs.storageListeners).toHaveLength(0);
      expect(stubs.addedPermissionListeners).toHaveLength(0);
      expect(stubs.removedPermissionListeners).toHaveLength(0);
    });
  });

  it('shows and persistently dismisses the update-only retention disclosure', async () => {
    await mount(mkReport(), null, activeSettings(), true, { show: false }, undefined, true);

    const disclosure = container.querySelector('[data-testid="history-retention-disclosure"]');
    expect(disclosure).not.toBeNull();
    expect(disclosure?.getAttribute('aria-labelledby')).toBe('history-retention-disclosure-title');
    expect(disclosure?.textContent).toContain('history_retention_disclosure_body');

    container
      .querySelector<HTMLButtonElement>('[data-testid="history-retention-disclosure-dismiss"]')!
      .click();
    for (let i = 0; i < 8; i += 1) await Promise.resolve();

    expect(container.querySelector('[data-testid="history-retention-disclosure"]')).toBeNull();
  });

  it('shows the update disclosure even while the report RPC is unavailable', async () => {
    const pendingReport = deferred<Report>();
    await mount(
      pendingReport.promise,
      null,
      activeSettings(),
      true,
      { show: false },
      undefined,
      true,
    );

    expect(container.querySelector('[data-testid="history-retention-disclosure"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });

  it('does not show the retention disclosure for fresh installs', async () => {
    await mount(mkReport(), null, activeSettings());
    expect(container.querySelector('[data-testid="history-retention-disclosure"]')).toBeNull();
  });

  it('renders 3 KPI cards from the mocked report', async () => {
    await mount(mkReport(), null, activeSettings());
    const grid = container.querySelector('[data-testid="kpi-grid"]');
    expect(grid).not.toBeNull();
    const values = container.querySelectorAll('[data-testid="kpi-value"]');
    expect(values.length).toBe(3);
    expect(values[0]?.textContent).toBe('12');
    expect(values[1]?.textContent).toBe('8');
    expect(values[2]?.textContent).toBe('4');
  });

  it('shows suspected signals separately without adding them to confirmed KPI values', async () => {
    await mount(
      mkReport({ totalBlocked: 0, uniqueSenders: 0, linkTrackers: 0, suspectedCount: 2 }),
      null,
      activeSettings(),
    );

    expect(
      Array.from(
        container.querySelectorAll('[data-testid="kpi-value"]'),
        (node) => node.textContent,
      ),
    ).toEqual(['0', '0', '0']);
    expect(container.querySelector('[data-testid="suspected-summary"]')?.textContent).toBe(
      'suspected_signals_with_value:2',
    );
  });

  it('shows the EmptyToday placeholder when totalBlocked is 0', async () => {
    await mount(mkReport({ totalBlocked: 0, bySender: [] }), null, activeSettings());
    expect(container.querySelector('[data-testid="empty-today"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="senders-list"]')).toBeNull();
  });

  it('shows a provider limitation for a zero-result Proton inbox', async () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients, protonmail: true },
    };
    await mount(
      mkReport({ totalBlocked: 0, bySender: [], recentActivity: [] }),
      null,
      settings,
      true,
      { show: false },
      { state: 'ready', client: 'protonmail' },
    );

    expect(container.querySelector('[data-testid="empty-provider-caveat"]')?.textContent).toBe(
      'empty_proton_caveat',
    );
  });

  describe('Active-tab health', () => {
    it('shows a connected state with the localized client brand', async () => {
      await mount(mkReport(), null, activeSettings());

      const health = container.querySelector('[data-testid="tab-health"]');
      expect(health?.getAttribute('data-state')).toBe('ready');
      expect(health?.textContent).toContain('client_gmail');
      expect(health?.textContent).toContain('tab_health_ready');
    });

    it('opens client settings when the active inbox still needs permission', async () => {
      const stubs = await mount(mkReport(), null, activeSettings(), false);

      container.querySelector<HTMLButtonElement>('[data-testid="tab-health-manage"]')?.click();
      expect(stubs.tabsCreate).toHaveBeenCalledWith({
        url: 'chrome-extension://test/options.html#clients',
      });
    });

    it('retries an unavailable runtime and replaces the stale state', async () => {
      const stubs = await mount(
        mkReport(),
        null,
        activeSettings(),
        true,
        { show: false },
        { state: 'unavailable', client: 'gmail' },
      );
      const original = stubs.sendMessage.getMockImplementation()!;
      stubs.sendMessage.mockImplementation((message: RuntimeMessage) => {
        if (message.type === 'tab-health:get') {
          return Promise.resolve({ state: 'repaired', client: 'gmail' });
        }
        return original(message);
      });

      container.querySelector<HTMLButtonElement>('[data-testid="tab-health-retry"]')?.click();
      for (let i = 0; i < 8; i += 1) await Promise.resolve();

      expect(
        container.querySelector('[data-testid="tab-health"]')?.getAttribute('data-state'),
      ).toBe('repaired');
    });
  });

  it('renders the trial banner while license.trialEndsAt > now', async () => {
    const license: LicenseState = {
      installedAt: Date.now() - 1000,
      trialEndsAt: Date.now() + 11 * 24 * 60 * 60 * 1000,
    };
    await mount(mkReport(), license, activeSettings());
    const banner = container.querySelector('[data-testid="trial-banner"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain('11');
  });

  it('opens the report tab when the CTA is clicked', async () => {
    const stubs = await mount(mkReport(), null, activeSettings());
    const cta = container.querySelector<HTMLButtonElement>('[data-testid="open-report-button"]');
    expect(cta).not.toBeNull();
    cta!.click();
    expect(stubs.tabsCreate).toHaveBeenCalledWith({
      url: 'chrome-extension://test/report.html',
    });
  });

  describe('Review prompt', () => {
    it('claims once when the rendered review action enters view without replacing focused controls', async () => {
      reviewActionVisible = false;
      const stubs = await mount(mkReport(), null, activeSettings(), true, { show: true });
      const reviewAction = container.querySelector('[data-testid="review-prompt-leave"]');
      const reportButton = container.querySelector<HTMLButtonElement>(
        '[data-testid="open-report-button"]',
      )!;
      reportButton.focus();
      expect(stubs.sendMessage).toHaveBeenCalledWith({ type: 'review-prompt:check' });
      expect(stubs.sendMessage).not.toHaveBeenCalledWith({ type: 'review-prompt:claim' });
      expect(reviewAction).not.toBeNull();
      expect(observedReviewAction).toBe(reviewAction);

      reportActionIntersection(0.5);
      expect(stubs.sendMessage).not.toHaveBeenCalledWith({ type: 'review-prompt:claim' });
      reportActionIntersection(0.99);
      reportActionIntersection(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(
        stubs.sendMessage.mock.calls.filter(([msg]) => msg.type === 'review-prompt:claim'),
      ).toHaveLength(1);
      expect(container.querySelector('[data-testid="review-prompt-leave"]')).toBe(reviewAction);
      expect(document.activeElement).toBe(reportButton);
    });

    it('retries once if the first confirmed tracker arrives during the initial eligibility check', async () => {
      const firstClaim = deferred<{ show: boolean }>();
      const stubs = await mount(
        mkReport({ totalBlocked: 0, suspectedCount: 1 }),
        null,
        activeSettings(),
        true,
        firstClaim.promise,
      );
      expect(container.querySelector('[data-testid="review-prompt"]')).toBeNull();
      const claims = () =>
        stubs.sendMessage.mock.calls.filter(([message]) => message.type === 'review-prompt:check');
      expect(claims()).toHaveLength(1);

      const initial = stubs.sendMessage.getMockImplementation()!;
      stubs.sendMessage.mockImplementation((message: RuntimeMessage) => {
        if (message.type === 'report:get') return Promise.resolve(mkReport({ totalBlocked: 1 }));
        if (message.type === 'review-prompt:check') return Promise.resolve({ show: true });
        return initial(message);
      });
      for (const listener of stubs.listeners) listener({ type: 'blockedEvent:new' });
      await vi.advanceTimersByTimeAsync(0);
      expect(claims()).toHaveLength(1);

      firstClaim.resolve({ show: false });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(claims()).toHaveLength(2);
      expect(container.querySelector('[data-testid="review-prompt"]')).not.toBeNull();
    });

    it('shows valid background eligibility even when today has no confirmed tracker', async () => {
      const stubs = await mount(mkReport({ totalBlocked: 0 }), null, activeSettings(), true, {
        show: true,
      });

      expect(stubs.sendMessage).toHaveBeenCalledWith({ type: 'review-prompt:claim' });
      expect(container.querySelector('[data-testid="review-prompt"]')).not.toBeNull();
    });

    it('renders an eligible prompt only after the base popup is ready', async () => {
      await mount(mkReport(), null, activeSettings(), true, { show: true });
      expect(container.querySelector('[data-testid="review-prompt"]')).not.toBeNull();
      expect(container.textContent).toContain('review_prompt_title');
      expect(container.querySelector('[data-testid="trial-banner"]')).toBeNull();
    });

    it('delegates review opening to background and hides only after success', async () => {
      const stubs = await mount(mkReport(), null, activeSettings(), true, { show: true });
      const button = container.querySelector<HTMLButtonElement>(
        '[data-testid="review-prompt-leave"]',
      )!;
      button.click();

      expect(button.disabled).toBe(true);
      await Promise.resolve();
      await Promise.resolve();

      expect(stubs.sendMessage).toHaveBeenCalledWith({
        type: 'review-prompt:act',
        action: 'review',
      });
      expect(stubs.tabsCreate).not.toHaveBeenCalled();
      expect(container.querySelector('[data-testid="review-prompt"]')).toBeNull();
      expect(document.activeElement).toBe(container.querySelector('[data-testid="popup-heading"]'));
    });

    it('keeps the prompt available when background cannot open the review page', async () => {
      const stubs = await mount(mkReport(), null, activeSettings(), true, { show: true });
      const original = stubs.sendMessage.getMockImplementation()!;
      stubs.sendMessage.mockImplementation((message: RuntimeMessage) => {
        if (message.type === 'review-prompt:act') return Promise.reject(new Error('tabs failed'));
        return original(message);
      });

      const button = container.querySelector<HTMLButtonElement>(
        '[data-testid="review-prompt-leave"]',
      )!;
      button.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(container.querySelector('[data-testid="review-prompt"]')).not.toBeNull();
      expect(button.disabled).toBe(false);
    });

    it.each([
      ['review-prompt-later', 'later'],
      ['review-prompt-never', 'never'],
    ] as const)('records and immediately hides the %s choice', async (testId, action) => {
      const stubs = await mount(mkReport(), null, activeSettings(), true, { show: true });
      container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();

      expect(stubs.sendMessage).toHaveBeenCalledWith({ type: 'review-prompt:act', action });
      expect(container.querySelector('[data-testid="review-prompt"]')).toBeNull();
      expect(document.activeElement).toBe(container.querySelector('[data-testid="popup-heading"]'));
    });

    it('never claims an impression while client setup is incomplete', async () => {
      const settings = { ...DEFAULT_SETTINGS, clients: { ...DEFAULT_SETTINGS.clients } };
      const stubs = await mount(mkReport(), null, settings, false, { show: true });

      expect(
        stubs.sendMessage.mock.calls.filter(([message]) => message.type === 'review-prompt:check'),
      ).toHaveLength(0);
      expect(container.querySelector('[data-testid="review-prompt"]')).toBeNull();
    });

    it('checks at most once for an unchanged report while the fallback polls', async () => {
      const stubs = await mount(mkReport(), null, activeSettings(), true, { show: false });
      await vi.advanceTimersByTimeAsync(5_000);

      expect(
        stubs.sendMessage.mock.calls.filter(([message]) => message.type === 'review-prompt:check'),
      ).toHaveLength(1);
    });

    it('does not lose an in-flight impression during a history-only refresh', async () => {
      const pendingClaim = deferred<{ show: boolean }>();
      const stubs = await mount(mkReport(), null, activeSettings(), true, pendingClaim.promise);

      for (const listener of stubs.listeners) {
        listener({ type: 'data:changed', scope: 'history' });
      }
      pendingClaim.resolve({ show: true });
      for (let i = 0; i < 8; i += 1) await Promise.resolve();

      expect(container.querySelector('[data-testid="review-prompt"]')).not.toBeNull();
    });
  });

  it('re-fetches when a blockedEvent:new broadcast arrives (DoD #3)', async () => {
    const stubs = await mount(mkReport(), null, activeSettings());
    const original = stubs.sendMessage.getMockImplementation()!;
    const callsBefore = stubs.sendMessage.mock.calls.filter(
      (c) => (c[0] as RuntimeMessage).type === 'report:get',
    ).length;
    stubs.sendMessage.mockImplementation((message: RuntimeMessage) => {
      if (message.type === 'report:get') {
        return Promise.resolve(mkReport({ totalBlocked: 13 }));
      }
      return original(message);
    });
    for (const l of stubs.listeners) l({ type: 'blockedEvent:new' });
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    const callsAfter = stubs.sendMessage.mock.calls.filter(
      (c) => (c[0] as RuntimeMessage).type === 'report:get',
    ).length;
    expect(callsAfter).toBeGreaterThan(callsBefore);
    expect(container.querySelector('[data-testid="kpi-value"]')?.textContent).toBe('13');
  });

  it('keeps focused node identity and focus when an unchanged fallback poll resolves', async () => {
    const report = mkReport();
    const stubs = await mount(report, null, activeSettings());
    const original = stubs.sendMessage.getMockImplementation()!;
    stubs.sendMessage.mockImplementation((message: RuntimeMessage) => {
      if (message.type === 'report:get') {
        // Runtime messaging returns a structured clone rather than the same
        // object identity, even when the underlying report did not change.
        return Promise.resolve(JSON.parse(JSON.stringify(report)) as Report);
      }
      return original(message);
    });

    const settingsButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-button"]',
    )!;
    settingsButton.focus();
    expect(document.activeElement).toBe(settingsButton);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(container.querySelector<HTMLButtonElement>('[data-testid="settings-button"]')).toBe(
      settingsButton,
    );
    expect(document.activeElement).toBe(settingsButton);
  });

  it('refreshes report and settings after an all-data clear notification', async () => {
    const stubs = await mount(mkReport(), null, activeSettings());
    const reportCallsBefore = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'report:get',
    ).length;
    const settingsCallsBefore = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'settings:get',
    ).length;

    for (const listener of stubs.listeners) {
      listener({ type: 'data:changed', scope: 'all' });
    }
    for (let i = 0; i < 12; i += 1) await Promise.resolve();

    const reportCallsAfter = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'report:get',
    ).length;
    const settingsCallsAfter = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'settings:get',
    ).length;
    expect(reportCallsAfter).toBe(reportCallsBefore + 1);
    expect(settingsCallsAfter).toBe(settingsCallsBefore + 1);
  });

  it('ignores stale report and settings responses that finish after all-data clear', async () => {
    const oldReport = deferred<Report>();
    const oldSettings = deferred<Settings>();
    const freshReport = mkReport({ totalBlocked: 0, bySender: [], recentActivity: [] });
    const stubs = stubChrome(mkReport(), null, activeSettings());
    let reportRequests = 0;
    let settingsRequests = 0;
    stubs.sendMessage.mockImplementation((message: RuntimeMessage) => {
      if (message.type === 'report:get') {
        reportRequests += 1;
        return reportRequests === 1 ? oldReport.promise : Promise.resolve(freshReport);
      }
      if (message.type === 'settings:get') {
        settingsRequests += 1;
        return settingsRequests === 1 ? oldSettings.promise : Promise.resolve(DEFAULT_SETTINGS);
      }
      if (message.type === 'license:get') return Promise.resolve(null);
      return Promise.resolve(undefined);
    });
    ctrl = mountPopup(container);
    await Promise.resolve();

    for (const listener of stubs.listeners) {
      listener({ type: 'data:changed', scope: 'all' });
    }
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    expect(ctrl.getState().report?.totalBlocked).toBe(0);
    expect(ctrl.getState().settings?.clients).toEqual(DEFAULT_SETTINGS.clients);

    oldReport.resolve(mkReport({ totalBlocked: 999 }));
    oldSettings.resolve(activeSettings());
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(ctrl.getState().report?.totalBlocked).toBe(0);
    expect(ctrl.getState().settings?.clients).toEqual(DEFAULT_SETTINGS.clients);
  });

  it('applies a deleted-license tombstone without calling license:get again', async () => {
    const license: LicenseState = {
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: 'PRO-KEY',
      licenseIsLifetime: true,
    };
    const stubs = await mount(mkReport(), license, activeSettings());
    expect(ctrl?.getState().license).toEqual(license);
    const readsBefore = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'license:get',
    ).length;

    for (const listener of stubs.listeners) {
      listener({ type: 'license:changed', license: null });
    }

    expect(ctrl?.getState().license).toBeNull();
    const readsAfter = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'license:get',
    ).length;
    expect(readsAfter).toBe(readsBefore);
  });

  it('does not let delayed initial hydration overwrite a newer license tombstone', async () => {
    const delayedLicense = deferred<LicenseState | null>();
    const stubs = await mount(mkReport(), delayedLicense.promise, activeSettings());
    for (const listener of stubs.listeners) {
      listener({ type: 'license:changed', license: null });
    }
    delayedLicense.resolve({
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: 'STALE-PRO',
      licenseIsLifetime: true,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(ctrl?.getState().license).toBeNull();
  });

  it('rerenders vanilla popup copy when the runtime locale changes', async () => {
    await mount(mkReport(), null, activeSettings());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return {
          ok: true,
          status: 200,
          json: async () => jaMessages,
        } as Response;
      }),
    );

    await activateLocale('ja');
    expect(container.textContent).toContain(jaMessages.today_label.message);
    expect(container.textContent).toContain(jaMessages.cta_open_full_report.message);
  });

  describe('Setup-incomplete CTA', () => {
    function noClientsSettings(): Settings {
      return { ...DEFAULT_SETTINGS, clients: { ...DEFAULT_SETTINGS.clients } };
    }

    function gmailSettings(): Settings {
      return { ...DEFAULT_SETTINGS, clients: { ...DEFAULT_SETTINGS.clients, gmail: true } };
    }

    it('shows the setup CTA when no client is enabled', async () => {
      await mount(mkReport(), null, noClientsSettings());
      expect(container.querySelector('[data-testid="popup-setup-cta"]')).not.toBeNull();
    });

    it('hides KPI grid when setup CTA is shown', async () => {
      await mount(mkReport(), null, noClientsSettings());
      expect(container.querySelector('[data-testid="kpi-grid"]')).toBeNull();
    });

    it('hides the setup CTA when at least one client is enabled', async () => {
      await mount(mkReport(), null, gmailSettings());
      expect(container.querySelector('[data-testid="popup-setup-cta"]')).toBeNull();
    });

    it('shows setup when synced client intent lacks this profile host grant', async () => {
      await mount(mkReport(), null, gmailSettings(), false);
      expect(container.querySelector('[data-testid="popup-setup-cta"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="kpi-grid"]')).toBeNull();
    });

    it('shows KPI grid when a client is enabled', async () => {
      await mount(mkReport(), null, gmailSettings());
      expect(container.querySelector('[data-testid="kpi-grid"]')).not.toBeNull();
    });

    it('clicking the CTA opens options.html#clients in a new tab', async () => {
      const stubs = await mount(mkReport(), null, noClientsSettings());
      const cta = container.querySelector<HTMLButtonElement>('[data-testid="popup-setup-cta"]');
      expect(cta).not.toBeNull();
      cta!.click();
      expect(stubs.tabsCreate).toHaveBeenCalledWith({
        url: 'chrome-extension://test/options.html#clients',
      });
    });
  });
});
