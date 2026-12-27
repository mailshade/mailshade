/**
 * Onboarding App — step navigation + completion side-effects.
 *
 * Drives the real component tree via React's act(). chrome.* is stubbed
 * in-process (i18n, storage.local, storage.sync, permissions.request,
 * tabs.create). The flow we walk:
 *
 *   Welcome → ClientsPicker (check gmail, grant) → TrialActivated → FirstAction (Open inbox)
 *
 * At the end we assert chrome.storage.local has
 * `mailshade.onboarding.firstRunCompletedAt > 0` and a license record
 * with trialEndsAt > Date.now() — proving step 4 wired markFirstRunComplete
 * + getLicense's createDefaultLicense seed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import App from '../App';
import type { Settings } from '../../../core/types';

type StorageAreaLike = chrome.storage.StorageArea;

function makeStorage(): { area: StorageAreaLike; backing: Map<string, unknown> } {
  const backing = new Map<string, unknown>();
  const area = {
    get: vi.fn((keys: unknown) => {
      if (keys === null || keys === undefined) return Promise.resolve(Object.fromEntries(backing));
      if (typeof keys === 'string')
        return Promise.resolve(backing.has(keys) ? { [keys]: backing.get(keys) } : {});
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (backing.has(k)) out[k] = backing.get(k);
        return Promise.resolve(out);
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(keys as Record<string, unknown>)) {
        out[k] = backing.has(k) ? backing.get(k) : v;
      }
      return Promise.resolve(out);
    }),
    set: vi.fn((items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) backing.set(k, v);
      return Promise.resolve();
    }),
  } as unknown as StorageAreaLike;
  return { area, backing };
}

function stubChrome({
  grant,
  initiallyGrantedOrigins = [],
}: {
  grant: (origins: string[]) => boolean | Promise<boolean>;
  initiallyGrantedOrigins?: string[];
}): {
  local: ReturnType<typeof makeStorage>;
  sync: ReturnType<typeof makeStorage>;
  tabsCreate: ReturnType<typeof vi.fn>;
  permissionsRequest: ReturnType<typeof vi.fn>;
  permissionsContains: ReturnType<typeof vi.fn>;
  permissionsRemove: ReturnType<typeof vi.fn>;
  grantedOrigins: Set<string>;
} {
  const local = makeStorage();
  const sync = makeStorage();
  const tabsCreate = vi.fn();
  const grantedOrigins = new Set(initiallyGrantedOrigins);
  const grantedApiPermissions = new Set<string>();
  const commitGrantedPermission = (opts: { origins: string[]; permissions?: string[] }) => {
    for (const origin of opts.origins) grantedOrigins.add(origin);
    for (const permission of opts.permissions ?? []) grantedApiPermissions.add(permission);
  };
  const permissionsRequest = vi.fn(
    (opts: { origins: string[]; permissions?: string[] }, cb: (granted: boolean) => void) => {
      const result = grant(opts.origins);
      if (result && typeof (result as Promise<boolean>).then === 'function') {
        return (result as Promise<boolean>).then((granted) => {
          if (granted) commitGrantedPermission(opts);
          cb(granted);
          return granted;
        });
      }
      if (result) commitGrantedPermission(opts);
      cb(result as boolean);
      return undefined;
    },
  );
  const permissionsContains = vi.fn(
    (opts: { origins?: string[]; permissions?: string[] }, cb: (granted: boolean) => void) => {
      const containsOrigins = (opts.origins ?? []).every((origin) => grantedOrigins.has(origin));
      const containsApiPermissions = (opts.permissions ?? []).every((permission) =>
        grantedApiPermissions.has(permission),
      );
      cb(containsOrigins && containsApiPermissions);
    },
  );
  const permissionsRemove = vi.fn(
    (opts: { origins?: string[]; permissions?: string[] }, cb: (removed: boolean) => void) => {
      for (const origin of opts.origins ?? []) grantedOrigins.delete(origin);
      for (const permission of opts.permissions ?? []) grantedApiPermissions.delete(permission);
      cb(true);
    },
  );
  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: string) => key,
      getUILanguage: () => 'en',
    },
    runtime: { getURL: (p: string) => `chrome-extension://test${p}` },
    tabs: { create: tabsCreate },
    permissions: {
      request: permissionsRequest,
      contains: permissionsContains,
      remove: permissionsRemove,
    },
    storage: { local: local.area, sync: sync.area },
  });
  return {
    local,
    sync,
    tabsCreate,
    permissionsRequest,
    permissionsContains,
    permissionsRemove,
    grantedOrigins,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render() {
  act(() => {
    root = createRoot(container);
    root.render(React.createElement(App));
  });
}

async function flushAsync() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Onboarding App', () => {
  it('starts on the Welcome step with the StepIndicator pointing at dot 0', () => {
    stubChrome({ grant: () => true });
    render();
    expect(container.querySelector('[data-testid="onboarding-step-welcome"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="onboarding-root"]')?.getAttribute('data-step'),
    ).toBe('0');
    const dots = container.querySelectorAll('[data-testid="step-dot"]');
    expect(dots.length).toBe(4);
    expect(dots[0]?.getAttribute('data-active')).toBe('true');
  });

  it('advances Welcome → ClientsPicker on Get started', () => {
    stubChrome({ grant: () => true });
    render();
    const cta = container.querySelector<HTMLButtonElement>(
      '[data-testid="onboarding-cta-get-started"]',
    );
    expect(cta).not.toBeNull();
    act(() => cta!.click());
    expect(container.querySelector('[data-testid="onboarding-step-clients"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="onboarding-root"]')?.getAttribute('data-step'),
    ).toBe('1');
  });

  it('disables Continue on ClientsPicker until at least one client is checked', () => {
    stubChrome({ grant: () => true });
    render();
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    const continueBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="onboarding-continue"]',
    );
    expect(continueBtn!.disabled).toBe(true);
    const gmailBox = container.querySelector<HTMLInputElement>(
      '[data-testid="onboarding-client-checkbox-gmail"]',
    );
    act(() => gmailBox!.click());
    expect(continueBtn!.disabled).toBe(false);
  });

  it('shows explicit waiting copy while Chrome permission is pending', async () => {
    let resolveGrant: ((granted: boolean) => void) | undefined;
    stubChrome({
      grant: () =>
        new Promise<boolean>((resolve) => {
          resolveGrant = resolve;
        }),
    });
    render();

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-outlook"]')!
        .click(),
    );
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();

    const continueBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="onboarding-continue"]',
    )!;
    const backBtn = container.querySelector<HTMLButtonElement>('[data-testid="onboarding-back"]')!;
    expect(continueBtn.disabled).toBe(true);
    expect(backBtn.disabled).toBe(true);
    expect(continueBtn.textContent).toBe('onboarding_step_waiting_permission');
    expect(
      container.querySelector('[data-testid="onboarding-permission-status"]')?.textContent,
    ).toBe('onboarding_clients_permission_waiting');

    await act(async () => {
      resolveGrant?.(true);
      await Promise.resolve();
    });
    await flushAsync();
    expect(container.querySelector('[data-testid="onboarding-step-trial"]')).not.toBeNull();
  });

  it('dispatches the combined permission request before snapshot callbacks resolve', async () => {
    const stubs = stubChrome({ grant: () => true });
    render();
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-gmail"]')!
        .click(),
    );

    const snapshotCallbacks: Array<(granted: boolean) => void> = [];
    stubs.permissionsContains.mockImplementation(
      (_opts: unknown, callback: (granted: boolean) => void) => {
        snapshotCallbacks.push(callback);
      },
    );
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });

    expect(stubs.permissionsRequest).toHaveBeenCalledOnce();
    expect(snapshotCallbacks).toHaveLength(1);
    expect(container.querySelector('[data-testid="onboarding-step-clients"]')).not.toBeNull();

    await act(async () => {
      snapshotCallbacks.forEach((callback) => callback(false));
      await Promise.resolve();
      await Promise.resolve();
    });
    await flushAsync();
    expect(container.querySelector('[data-testid="onboarding-step-trial"]')).not.toBeNull();
  });

  it('freezes client selection until granted intent finishes saving', async () => {
    const stubs = stubChrome({ grant: () => true });
    const syncSet = stubs.sync.area.set as unknown as ReturnType<typeof vi.fn>;
    let releaseSettingsWrite!: () => void;
    syncSet.mockImplementationOnce(
      (items: Record<string, unknown>) =>
        new Promise<void>((resolve) => {
          releaseSettingsWrite = () => {
            for (const [key, value] of Object.entries(items)) {
              stubs.sync.backing.set(key, value);
            }
            resolve();
          };
        }),
    );
    render();
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );

    const gmail = container.querySelector<HTMLInputElement>(
      '[data-testid="onboarding-client-checkbox-gmail"]',
    )!;
    const outlook = container.querySelector<HTMLInputElement>(
      '[data-testid="onboarding-client-checkbox-outlook"]',
    )!;
    const continueButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="onboarding-continue"]',
    )!;
    act(() => gmail.click());

    // Deliver follow-up input in the same React batch to cover the small
    // window before disabled attributes are painted.
    act(() => {
      continueButton.click();
      gmail.click();
      outlook.click();
      continueButton.click();
    });
    await flushAsync();

    expect(stubs.permissionsRequest).toHaveBeenCalledTimes(1);
    expect(syncSet).toHaveBeenCalledTimes(1);
    expect(gmail.checked).toBe(true);
    expect(outlook.checked).toBe(false);
    expect(gmail.disabled).toBe(true);
    expect(outlook.disabled).toBe(true);
    expect(container.querySelector('[data-testid="onboarding-step-clients"]')).not.toBeNull();

    await act(async () => {
      releaseSettingsWrite();
      await Promise.resolve();
      await Promise.resolve();
    });
    await flushAsync();

    expect(container.querySelector('[data-testid="onboarding-step-trial"]')).not.toBeNull();
    const stored = stubs.sync.backing.get('mailshade.settings') as Settings;
    expect(stored.clients.gmail).toBe(true);
    expect(stored.clients.outlook).toBe(false);
  });

  it('walks all 4 steps, requests gmail permission, persists firstRunCompletedAt, seeds trial, opens Gmail', async () => {
    const stubs = stubChrome({ grant: () => true });
    render();

    // Step 1 → 2
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    expect(container.querySelector('[data-testid="onboarding-step-clients"]')).not.toBeNull();

    // Check gmail + continue (permission granted)
    const gmailBox = container.querySelector<HTMLInputElement>(
      '[data-testid="onboarding-client-checkbox-gmail"]',
    );
    act(() => gmailBox!.click());
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();

    expect(stubs.permissionsRequest).toHaveBeenCalledWith(
      { origins: ['https://mail.google.com/*'] },
      expect.any(Function),
    );
    expect(container.querySelector('[data-testid="onboarding-step-trial"]')).not.toBeNull();

    // Step 3 → 4
    act(() =>
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click(),
    );
    expect(container.querySelector('[data-testid="onboarding-step-first-action"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid="onboarding-first-steps"] li')).toHaveLength(3);

    // Finish → Open inbox
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-open-inbox"]')!
        .click();
    });
    await flushAsync();

    const onboarding = stubs.local.backing.get('mailshade.onboarding') as {
      firstRunCompletedAt: number;
      selectedClients: string[];
    };
    expect(onboarding.firstRunCompletedAt).toBeGreaterThan(0);
    expect(onboarding.selectedClients).toEqual(['gmail']);

    const license = stubs.local.backing.get('mailshade.license') as {
      installedAt: number;
      trialEndsAt: number;
    };
    expect(license.trialEndsAt).toBeGreaterThan(Date.now());

    expect(stubs.tabsCreate).toHaveBeenCalledWith({ url: 'https://mail.google.com/' });

    const sync = stubs.sync.backing.get('mailshade.settings') as {
      clients: Record<string, boolean>;
    };
    expect(sync.clients.gmail).toBe(true);
    expect(sync.clients.outlook).toBe(false);
  });

  it('opens the selected Outlook inbox instead of hard-coding Gmail', async () => {
    const stubs = stubChrome({ grant: () => true });
    render();

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-outlook"]')!
        .click(),
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();

    act(() =>
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click(),
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-open-inbox"]')!
        .click();
    });
    await flushAsync();

    expect(stubs.tabsCreate).toHaveBeenCalledWith({ url: 'https://outlook.live.com/mail/' });
  });

  it('finishes once and blocks Back while completion persistence is pending', async () => {
    const stubs = stubChrome({ grant: () => true });
    const localSet = stubs.local.area.set as unknown as ReturnType<typeof vi.fn>;
    let releaseFirstWrite!: () => void;
    localSet.mockImplementationOnce(
      (items: Record<string, unknown>) =>
        new Promise<void>((resolve) => {
          releaseFirstWrite = () => {
            for (const [key, value] of Object.entries(items)) {
              stubs.local.backing.set(key, value);
            }
            resolve();
          };
        }),
    );
    render();

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-gmail"]')!
        .click(),
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();
    act(() =>
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click(),
    );

    const openInbox = container.querySelector<HTMLButtonElement>(
      '[data-testid="onboarding-cta-open-inbox"]',
    )!;
    const viewDashboard = container.querySelector<HTMLButtonElement>(
      '[data-testid="onboarding-cta-view-dashboard"]',
    )!;
    const back = container.querySelector<HTMLButtonElement>('[data-testid="onboarding-back"]')!;

    // Exercise the pre-render race explicitly: all three events are delivered
    // in one React batch, before the disabled attributes can be painted.
    act(() => {
      openInbox.click();
      openInbox.click();
      back.click();
    });
    await flushAsync();

    expect(localSet).toHaveBeenCalledTimes(1);
    expect(stubs.tabsCreate).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-testid="onboarding-root"]')?.getAttribute('data-step'),
    ).toBe('3');
    expect(openInbox.disabled).toBe(true);
    expect(viewDashboard.disabled).toBe(true);
    expect(back.disabled).toBe(true);

    await act(async () => {
      releaseFirstWrite();
      await Promise.resolve();
      await Promise.resolve();
    });
    await flushAsync();

    expect(stubs.tabsCreate).toHaveBeenCalledTimes(1);
    expect(stubs.tabsCreate).toHaveBeenCalledWith({ url: 'https://mail.google.com/' });
  });

  it('persists no clients when Chrome denies the combined atomic request', async () => {
    const stubs = stubChrome({
      grant: (origins) => !origins.includes('https://outlook.live.com/*'),
    });
    render();

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-gmail"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-outlook"]')!
        .click(),
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();

    expect(container.querySelector('[data-testid="onboarding-permission-warning"]')).not.toBeNull();

    expect(stubs.permissionsRequest).toHaveBeenCalledTimes(1);
    expect(stubs.permissionsRequest).toHaveBeenCalledWith(
      {
        origins: ['https://mail.google.com/*', 'https://outlook.live.com/*'],
      },
      expect.any(Function),
    );

    // Click Continue again to proceed without inbox access.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();
    expect(container.querySelector('[data-testid="onboarding-step-trial"]')).not.toBeNull();

    // Walk to the end and finish via View dashboard.
    act(() =>
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click(),
    );
    expect(container.textContent).toContain('onboarding_first_action_inactive_title');
    expect(container.textContent).toContain('onboarding_first_action_inactive_body');
    expect(container.querySelector('[data-testid="onboarding-cta-open-inbox"]')).toBeNull();
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-choose-clients"]')!
        .click(),
    );
    expect(container.querySelector('[data-testid="onboarding-step-clients"]')).not.toBeNull();
    expect(stubs.tabsCreate).not.toHaveBeenCalled();
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-outlook"]')!
        .click(),
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();
    expect(container.querySelector('[data-testid="onboarding-permission-warning"]')).not.toBeNull();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();
    act(() =>
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click(),
    );
    expect(container.textContent).toContain('onboarding_first_action_inactive_title');
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-view-dashboard"]')!
        .click();
    });
    await flushAsync();

    const sync = stubs.sync.backing.get('mailshade.settings') as
      | { clients: Record<string, boolean> }
      | undefined;
    expect(sync?.clients.gmail ?? false).toBe(false);
    expect(sync?.clients.outlook ?? false).toBe(false);

    const onboarding = stubs.local.backing.get('mailshade.onboarding') as {
      selectedClients: string[];
    };
    expect(onboarding.selectedClients).toEqual([]);

    expect(stubs.tabsCreate).toHaveBeenCalledWith({
      url: 'chrome-extension://test/report.html',
    });
  });

  it('keeps a selected pre-existing grant when another requested client is denied', async () => {
    const gmailOrigin = 'https://mail.google.com/*';
    const stubs = stubChrome({
      grant: () => false,
      initiallyGrantedOrigins: [gmailOrigin],
    });
    render();

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    for (const client of ['gmail', 'yahoo'] as const) {
      act(() =>
        container
          .querySelector<HTMLInputElement>(`[data-testid="onboarding-client-checkbox-${client}"]`)!
          .click(),
      );
    }
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();

    expect(container.querySelector('[data-testid="onboarding-permission-warning"]')).not.toBeNull();
    const sync = stubs.sync.backing.get('mailshade.settings') as {
      clients: Record<string, boolean>;
    };
    expect(sync.clients.gmail).toBe(true);
    expect(sync.clients.yahoo).toBe(false);
    expect(stubs.grantedOrigins.has(gmailOrigin)).toBe(true);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();
    expect(container.querySelector('[data-testid="onboarding-step-trial"]')).not.toBeNull();
  });

  it('rolls back a new grant when settings persistence rejects and allows a retry', async () => {
    const stubs = stubChrome({ grant: () => true });
    vi.mocked(stubs.sync.area.set).mockRejectedValueOnce(new Error('sync unavailable'));
    render();

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-yahoo"]')!
        .click(),
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();

    const continueButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="onboarding-continue"]',
    )!;
    expect(container.querySelector('[data-testid="onboarding-step-clients"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="onboarding-permission-warning"]')).not.toBeNull();
    expect(continueButton.disabled).toBe(false);
    expect(stubs.permissionsRemove).toHaveBeenCalledWith(
      { origins: ['https://mail.yahoo.com/*'] },
      expect.any(Function),
    );
    expect(stubs.grantedOrigins.has('https://mail.yahoo.com/*')).toBe(false);

    await act(async () => {
      continueButton.click();
    });
    await flushAsync();

    expect(stubs.permissionsRequest).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="onboarding-step-trial"]')).not.toBeNull();
    const sync = stubs.sync.backing.get('mailshade.settings') as {
      clients: Record<string, boolean>;
    };
    expect(sync.clients.yahoo).toBe(true);
  });

  it('keeps a new grant when intent persisted before background runtime sync rejected', async () => {
    const gmailOrigin = 'https://mail.google.com/*';
    const stubs = stubChrome({ grant: () => true });
    Object.assign(chrome.runtime, {
      sendMessage: vi.fn((message: { type?: string }) => {
        if (message.type === 'settings:update') {
          stubs.sync.backing.set('mailshade.settings', {
            clients: { gmail: true },
          });
          return Promise.reject(new Error('runtime sync failed after persistence'));
        }
        return Promise.resolve(undefined);
      }),
    });
    render();

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-gmail"]')!
        .click(),
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();

    expect(container.querySelector('[data-testid="onboarding-step-clients"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="onboarding-permission-warning"]')).not.toBeNull();
    expect(stubs.permissionsRemove).not.toHaveBeenCalled();
    expect(stubs.grantedOrigins.has(gmailOrigin)).toBe(true);
    const persisted = stubs.sync.backing.get('mailshade.settings') as {
      clients: Record<string, boolean>;
    };
    expect(persisted.clients.gmail).toBe(true);
  });

  it('preserves a pre-existing grant while rolling back only the newly granted subset', async () => {
    const gmailOrigin = 'https://mail.google.com/*';
    const yahooOrigin = 'https://mail.yahoo.com/*';
    const stubs = stubChrome({
      grant: () => true,
      initiallyGrantedOrigins: [gmailOrigin],
    });
    vi.mocked(stubs.sync.area.set).mockRejectedValueOnce(new Error('sync unavailable'));
    render();

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-gmail"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-testid="onboarding-client-checkbox-yahoo"]')!
        .click(),
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click();
    });
    await flushAsync();

    expect(stubs.grantedOrigins.has(gmailOrigin)).toBe(true);
    expect(stubs.grantedOrigins.has(yahooOrigin)).toBe(false);
    expect(stubs.permissionsRemove).toHaveBeenCalledTimes(1);
    expect(stubs.permissionsRemove).toHaveBeenCalledWith(
      { origins: [yahooOrigin] },
      expect.any(Function),
    );
    expect(container.querySelector('[data-testid="onboarding-step-clients"]')).not.toBeNull();
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.disabled,
    ).toBe(false);
  });

  it('Back navigates from ClientsPicker to Welcome', () => {
    stubChrome({ grant: () => true });
    render();
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="onboarding-cta-get-started"]')!
        .click(),
    );
    act(() =>
      container.querySelector<HTMLButtonElement>('[data-testid="onboarding-back"]')!.click(),
    );
    expect(container.querySelector('[data-testid="onboarding-step-welcome"]')).not.toBeNull();
  });
});
