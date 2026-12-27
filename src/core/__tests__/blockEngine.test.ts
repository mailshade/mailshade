import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLED_RULESET_IDS,
  DEFAULT_ENABLED_RULESET_IDS,
  DNRUnavailableError,
  _resetBlockEngineForTests,
  buildDynamicPixelRules,
  disableBundledRulesets,
  gmailProxyRegexForTemplateUrlFilter,
  getActiveRuleCount,
  getEnabledRulesetIds,
  setRulesetEnabled,
  syncBlockingRules,
  type DynamicPixelRule,
} from '../blockEngine';
import { DEFAULT_SETTINGS } from '../settings';
import type { Settings } from '../types';

function settings(patch: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...patch,
    clients: { ...DEFAULT_SETTINGS.clients, ...(patch.clients ?? {}) },
  };
}

function template(id = 1) {
  return {
    id,
    priority: 1,
    action: { type: 'block' },
    condition: { urlFilter: '||tracker.example^', resourceTypes: ['image', 'ping'] },
  };
}

function stubDNR(
  enabledInitially: string[] = [],
  dynamicInitially: DynamicPixelRule[] = [],
  grantedOrigins: string[] = [
    'https://mail.google.com/*',
    'https://outlook.live.com/*',
    'https://outlook.office.com/*',
    'https://outlook.office365.com/*',
    'https://mail.superhuman.com/*',
    'https://mail.yahoo.com/*',
    'https://mail.proton.me/*',
  ],
) {
  let enabled = [...enabledInitially];
  let dynamic = [...dynamicInitially];
  const getEnabledRulesets = vi.fn(async () => [...enabled]);
  const updateEnabledRulesets = vi.fn(
    async (options: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }) => {
      const next = new Set(enabled);
      for (const id of options.disableRulesetIds ?? []) next.delete(id);
      for (const id of options.enableRulesetIds ?? []) next.add(id);
      enabled = [...next];
    },
  );
  const getDynamicRules = vi.fn(async () => [...dynamic]);
  const updateDynamicRules = vi.fn(
    async (options: { removeRuleIds: number[]; addRules: DynamicPixelRule[] }) => {
      const removed = new Set(options.removeRuleIds);
      dynamic = dynamic.filter((rule) => !removed.has(rule.id)).concat(options.addRules);
    },
  );
  vi.stubGlobal('chrome', {
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
    permissions: {
      contains: vi.fn(async ({ origins }: chrome.permissions.Permissions) =>
        (origins ?? []).every((origin) => grantedOrigins.includes(origin)),
      ),
    },
    declarativeNetRequest: {
      getEnabledRulesets,
      updateEnabledRulesets,
      getDynamicRules,
      updateDynamicRules,
    },
  });
  return {
    getEnabledRulesets,
    updateEnabledRulesets,
    getDynamicRules,
    updateDynamicRules,
    dynamic: () => [...dynamic],
  };
}

beforeEach(() => {
  _resetBlockEngineForTests();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify([template()]), { status: 200 })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  _resetBlockEngineForTests();
});

describe('static ruleset contract', () => {
  it('keeps both packaged rulesets disabled templates', () => {
    expect(BUNDLED_RULESET_IDS).toEqual(['pixels', 'links']);
    expect(DEFAULT_ENABLED_RULESET_IDS).toEqual([]);
  });

  it('disables stale static rules from an older build', async () => {
    const dnr = stubDNR(['pixels', 'links']);
    await disableBundledRulesets();
    expect(dnr.updateEnabledRulesets).toHaveBeenCalledWith({
      disableRulesetIds: ['pixels', 'links'],
    });
    expect(await getEnabledRulesetIds()).toEqual([]);
  });
});

describe('dynamic client-scoped rules', () => {
  it('builds no rules before a client is enabled', () => {
    expect(buildDynamicPixelRules([template()], settings())).toEqual([]);
  });

  it('limits block rules to exactly the enabled client origins', () => {
    const rules = buildDynamicPixelRules(
      [template()],
      settings({ clients: { office365: true } as Settings['clients'] }),
    );
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      id: 10001,
      action: { type: 'block' },
      condition: {
        initiatorDomains: ['outlook.office.com', 'outlook.office365.com'],
      },
    });
  });

  it('adds a Gmail-only proxy rule that matches the embedded known endpoint', () => {
    const rules = buildDynamicPixelRules(
      [template()],
      settings({ clients: { gmail: true } as Settings['clients'] }),
    );

    expect(rules).toHaveLength(2);
    expect(rules[1]).toMatchObject({
      id: 15001,
      action: { type: 'block' },
      condition: {
        requestDomains: ['googleusercontent.com'],
        resourceTypes: ['image'],
        initiatorDomains: ['mail.google.com'],
      },
    });
    const regex = new RegExp(rules[1]?.condition.regexFilter ?? '');
    expect(
      regex.test(
        'https://ci5.googleusercontent.com/proxy/cache-token=s0-d-e1-ft#https://a.tracker.example/open.gif?id=recipient',
      ),
    ).toBe(true);
    expect(
      regex.test(
        'https://ci5.googleusercontent.com/meips/cache-token=s0-d-e1-ft#http://tracker.example/open.gif',
      ),
    ).toBe(true);
    expect(
      regex.test(
        'https://ci5.googleusercontent.com/proxy/cache-token=s0-d-e1-ft#https://cdn.example/logo.png',
      ),
    ).toBe(false);
    expect(
      regex.test(
        'https://ci5.googleusercontent.com/proxy/cache-token=s0-d-e1-ft#https://tracker.example.evil.test/open.gif',
      ),
    ).toBe(false);
    expect(
      regex.test(
        'https://ci5.googleusercontent.com/proxy/cache-token=s0-d-e1-ft#https://tracker.example@cdn.example.test/open.gif',
      ),
    ).toBe(false);
  });

  it('requires a real URL-authority boundary after host-only proxy filters', () => {
    const regex = gmailProxyRegexForTemplateUrlFilter('||track.getsidekick.com^');
    expect(regex).not.toBeNull();
    const matcher = new RegExp(regex!);
    const proxy = 'https://ci3.googleusercontent.com/proxy/cache#';
    expect(matcher.test(`${proxy}https://track.getsidekick.com/e1t/o/5/token`)).toBe(true);
    expect(matcher.test(`${proxy}https://track.getsidekick.com?recipient=1`)).toBe(true);
    expect(matcher.test(`${proxy}https://track.getsidekick.com@cdn.example.test/logo.png`)).toBe(
      false,
    );
    expect(
      matcher.test(`${proxy}https://track.getsidekick.com:secret@cdn.example.test/logo.png`),
    ).toBe(false);
  });

  it('keeps path-boundary semantics inside Gmail proxy fragments', () => {
    const regex = gmailProxyRegexForTemplateUrlFilter('||tracker.example/open^');
    expect(regex).not.toBeNull();
    const matcher = new RegExp(regex!);
    const proxy = 'https://ci3.googleusercontent.com/proxy/cache#https://tracker.example';
    expect(matcher.test(`${proxy}/open?recipient=1`)).toBe(true);
    expect(matcher.test(`${proxy}/opening-hours.png`)).toBe(false);
  });

  it('does not synthesize proxy matches from an unsupported broad filter', () => {
    expect(gmailProxyRegexForTemplateUrlFilter('tracker.example')).toBeNull();
    expect(gmailProxyRegexForTemplateUrlFilter('||tracker.example')).toBeNull();
  });

  it('adds higher-priority allow rules for whitelisted tracker domains', () => {
    const rules = buildDynamicPixelRules(
      [template()],
      settings({
        clients: { gmail: true } as Settings['clients'],
        whitelistedDomains: ['safe.tracker.example'],
      }),
    );
    expect(rules[2]).toMatchObject({
      priority: 2,
      action: { type: 'allow' },
      condition: {
        requestDomains: ['safe.tracker.example'],
        initiatorDomains: ['mail.google.com'],
      },
    });
    expect(rules[3]).toMatchObject({
      priority: 2,
      action: { type: 'allow' },
      condition: {
        requestDomains: ['googleusercontent.com'],
        resourceTypes: ['image'],
        initiatorDomains: ['mail.google.com'],
      },
    });
    const proxyAllow = new RegExp(rules[3]?.condition.regexFilter ?? '', 'i');
    expect(
      proxyAllow.test(
        'https://ci2.googleusercontent.com/proxy/cache#https://sub.safe.tracker.example/open.gif',
      ),
    ).toBe(true);
    expect(
      proxyAllow.test(
        'https://ci2.googleusercontent.com/proxy/cache#https://safe.tracker.example.evil.test/open.gif',
      ),
    ).toBe(false);
  });

  it('replaces owned rules and preserves unrelated dynamic rules', async () => {
    const unrelated: DynamicPixelRule = {
      id: 99,
      priority: 1,
      action: { type: 'allow' },
      condition: { requestDomains: ['other.test'], resourceTypes: ['image'], initiatorDomains: [] },
    };
    const dnr = stubDNR(['pixels'], [unrelated]);
    await syncBlockingRules(settings({ clients: { gmail: true } as Settings['clients'] }));
    expect(dnr.updateEnabledRulesets).toHaveBeenCalledWith({ disableRulesetIds: ['pixels'] });
    expect(dnr.dynamic()).toEqual(
      expect.arrayContaining([
        unrelated,
        expect.objectContaining({ id: 10001, action: { type: 'block' } }),
      ]),
    );
  });

  it('installs no rules when a synced client setting lacks the local host grant', async () => {
    const dnr = stubDNR([], [], []);
    await syncBlockingRules(settings({ clients: { gmail: true } as Settings['clients'] }));
    expect(dnr.dynamic()).toEqual([]);
  });

  it('is idempotent when the desired dynamic rules already match', async () => {
    const desired = buildDynamicPixelRules(
      [template()],
      settings({ clients: { gmail: true } as Settings['clients'] }),
    );
    const dnr = stubDNR([], desired);
    await syncBlockingRules(settings({ clients: { gmail: true } as Settings['clients'] }));
    expect(dnr.updateDynamicRules).not.toHaveBeenCalled();
  });
});

describe('utilities and failures', () => {
  it('toggles an explicitly requested static ruleset idempotently', async () => {
    const dnr = stubDNR(['links']);
    await setRulesetEnabled('links', false);
    await setRulesetEnabled('links', false);
    expect(dnr.updateEnabledRulesets).toHaveBeenCalledTimes(1);
  });

  it('counts active dynamic and static rules', async () => {
    stubDNR(
      ['legacy'],
      [
        {
          id: 10001,
          priority: 1,
          action: { type: 'block' },
          condition: { urlFilter: '||x.test^', resourceTypes: ['image'], initiatorDomains: [] },
        },
      ],
    );
    await expect(getActiveRuleCount()).resolves.toBe(2);
  });

  it('throws a specific error when DNR is unavailable', async () => {
    vi.stubGlobal('chrome', undefined);
    await expect(disableBundledRulesets()).rejects.toBeInstanceOf(DNRUnavailableError);
  });
});
