import { afterEach, describe, expect, it, vi } from 'vitest';
import { readShieldStatus } from '../shieldStatus';
import { DEFAULT_SETTINGS } from '../../../core/settings';
import { INBOX_AD_RULESET_BY_CLIENT } from '../../../core/inboxAdRules';
import { hostPatternsForClient } from '../../../core/onboarding';
import type { ClientId, Settings } from '../../../core/types';

const enabled: Settings = {
  ...DEFAULT_SETTINGS,
  adBlockingMode: 'webmail',
  clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
};

function stub(granted = true, rules = ['inbox-ads-gmail']) {
  const contains = vi.fn(async () => granted);
  const getEnabledRulesets = vi.fn(async () => rules);
  vi.stubGlobal('chrome', {
    permissions: { contains },
    declarativeNetRequest: { getEnabledRulesets },
  });
  return { contains, getEnabledRulesets };
}

afterEach(() => vi.unstubAllGlobals());

describe('read-only popup Shield status', () => {
  it('keeps off separate from inbox health and makes no permission changes', async () => {
    const api = stub(true, []);
    expect(await readShieldStatus(DEFAULT_SETTINGS, { state: 'unsupported' })).toBe('off');
    expect(api.contains).not.toHaveBeenCalled();
    expect(api.getEnabledRulesets).toHaveBeenCalledOnce();
  });

  it('waits for settings and active-tab health', async () => {
    stub();
    expect(await readShieldStatus(null, null)).toBe('checking');
    expect(await readShieldStatus(enabled, null)).toBe('checking');
  });

  it('does not claim protection on an unrelated or unavailable tab', async () => {
    stub();
    expect(await readShieldStatus(enabled, { state: 'unsupported' })).toBe('other-tab');
    expect(await readShieldStatus(enabled, { state: 'unavailable' })).toBe('unavailable');
    expect(await readShieldStatus(enabled, { state: 'unavailable', client: 'gmail' })).toBe(
      'unavailable',
    );
  });

  it.each(['disabled', 'permission-required'] as const)(
    'reports %s client as inactive',
    async (state) => {
      stub(true, []);
      expect(await readShieldStatus(enabled, { state, client: 'gmail' })).toBe('inactive');
    },
  );

  it('requires user intent even if Chrome still has a ruleset enabled', async () => {
    stub();
    expect(
      await readShieldStatus(
        { ...enabled, clients: { ...enabled.clients, gmail: false } },
        { state: 'ready', client: 'gmail' },
      ),
    ).toBe('unavailable');
  });

  it.each(Object.keys(INBOX_AD_RULESET_BY_CLIENT) as ClientId[])(
    'requires the exact %s grant and enabled ruleset',
    async (client) => {
      const api = stub(true, [INBOX_AD_RULESET_BY_CLIENT[client]]);
      const settings = { ...enabled, clients: { ...enabled.clients, [client]: true } };
      expect(await readShieldStatus(settings, { state: 'ready', client })).toBe('enabled');
      expect(api.contains).toHaveBeenCalledWith({ origins: hostPatternsForClient(client) });
      api.getEnabledRulesets.mockResolvedValue(['pixels', 'links']);
      expect(await readShieldStatus(settings, { state: 'ready', client })).toBe('inactive');
    },
  );

  it('does not trust a stale grant implied by a healthy content script', async () => {
    stub(false);
    expect(await readShieldStatus(enabled, { state: 'ready', client: 'gmail' })).toBe(
      'unavailable',
    );
  });

  it('accepts a repaired connection only with verified browser state', async () => {
    stub();
    expect(await readShieldStatus(enabled, { state: 'repaired', client: 'gmail' })).toBe('enabled');
  });

  it.each(['contains', 'getEnabledRulesets'] as const)(
    'does not turn a failed %s read into an enabled status',
    async (method) => {
      const api = stub();
      api[method].mockRejectedValue(new Error('Browser unavailable'));
      expect(await readShieldStatus(enabled, { state: 'ready', client: 'gmail' })).toBe(
        'unavailable',
      );
    },
  );

  it('handles unavailable browser APIs without breaking the popup', async () => {
    vi.stubGlobal('chrome', {});
    expect(await readShieldStatus(enabled, { state: 'ready', client: 'gmail' })).toBe(
      'unavailable',
    );
  });

  it('never reports off while any Shield ruleset survives an off toggle', async () => {
    const api = stub(true, ['inbox-ads-yahoo']);
    expect(await readShieldStatus(DEFAULT_SETTINGS, { state: 'unsupported' })).toBe('unavailable');
    api.getEnabledRulesets.mockResolvedValue(['pixels']);
    expect(await readShieldStatus(DEFAULT_SETTINGS, { state: 'unsupported' })).toBe('off');
  });

  it('never reports a disabled client inactive while its rules are still enabled', async () => {
    stub();
    expect(await readShieldStatus(enabled, { state: 'disabled', client: 'gmail' })).toBe(
      'unavailable',
    );
  });

  it('does not infer off from an unreadable rule state', async () => {
    const api = stub();
    api.getEnabledRulesets.mockRejectedValue(new Error('Browser unavailable'));
    expect(await readShieldStatus(DEFAULT_SETTINGS, null)).toBe('unavailable');
  });
});
