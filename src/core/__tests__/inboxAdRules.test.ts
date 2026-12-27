import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INBOX_AD_RULESET_BY_CLIENT,
  INBOX_AD_RULESET_IDS,
  _resetInboxAdRulesForTests,
  desiredInboxAdRulesetIds,
  syncInboxAdRules,
} from '../inboxAdRules';
import { DEFAULT_SETTINGS } from '../settings';
import type { Settings } from '../types';

function settings(
  clients: Partial<Settings['clients']> = {},
  adBlockingMode: Settings['adBlockingMode'] = 'webmail',
): Settings {
  return {
    ...DEFAULT_SETTINGS,
    adBlockingMode,
    clients: { ...DEFAULT_SETTINGS.clients, ...clients },
  };
}

function stubChrome(enabledInitially: string[] = [], grantedOrigins?: readonly string[]) {
  let enabled = [...enabledInitially];
  const granted = new Set(
    grantedOrigins ?? [
      'https://mail.google.com/*',
      'https://outlook.live.com/*',
      'https://outlook.office.com/*',
      'https://outlook.office365.com/*',
      'https://mail.superhuman.com/*',
      'https://mail.yahoo.com/*',
      'https://mail.proton.me/*',
    ],
  );
  const getEnabledRulesets = vi.fn(async () => [...enabled]);
  const updateEnabledRulesets = vi.fn(
    async (options: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }) => {
      const next = new Set(enabled);
      for (const id of options.disableRulesetIds ?? []) next.delete(id);
      for (const id of options.enableRulesetIds ?? []) next.add(id);
      enabled = [...next];
    },
  );
  const contains = vi.fn(async ({ origins }: chrome.permissions.Permissions) =>
    (origins ?? []).every((origin) => granted.has(origin)),
  );

  vi.stubGlobal('chrome', {
    permissions: { contains },
    declarativeNetRequest: { getEnabledRulesets, updateEnabledRulesets },
  });

  return {
    contains,
    getEnabledRulesets,
    updateEnabledRulesets,
    enabled: () => [...enabled],
  };
}

beforeEach(() => {
  _resetInboxAdRulesForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  _resetInboxAdRulesForTests();
});

describe('desiredInboxAdRulesetIds', () => {
  it('owns one stable packaged ruleset id per supported client', () => {
    expect(INBOX_AD_RULESET_BY_CLIENT).toEqual({
      gmail: 'inbox-ads-gmail',
      outlook: 'inbox-ads-outlook',
      office365: 'inbox-ads-office365',
      superhuman: 'inbox-ads-superhuman',
      yahoo: 'inbox-ads-yahoo',
      protonmail: 'inbox-ads-protonmail',
    });
    expect(INBOX_AD_RULESET_IDS).toEqual([
      'inbox-ads-gmail',
      'inbox-ads-outlook',
      'inbox-ads-office365',
      'inbox-ads-superhuman',
      'inbox-ads-yahoo',
      'inbox-ads-protonmail',
    ]);
  });

  it('selects no ad rulesets while Shield is off', () => {
    expect(desiredInboxAdRulesetIds(settings({ gmail: true, yahoo: true }, 'off'))).toEqual([]);
  });

  it('selects exactly the enabled webmail clients', () => {
    expect(
      desiredInboxAdRulesetIds(settings({ outlook: true, office365: true, protonmail: true })),
    ).toEqual(['inbox-ads-outlook', 'inbox-ads-office365', 'inbox-ads-protonmail']);
  });
});

describe('syncInboxAdRules', () => {
  it('enables desired granted rulesets, disables stale owned ones, and preserves unrelated ids', async () => {
    const dnr = stubChrome(['unrelated-ruleset', 'inbox-ads-yahoo']);

    await syncInboxAdRules(settings({ gmail: true, office365: true }));

    expect(dnr.updateEnabledRulesets).toHaveBeenCalledWith({
      enableRulesetIds: ['inbox-ads-gmail', 'inbox-ads-office365'],
      disableRulesetIds: ['inbox-ads-yahoo'],
    });
    expect(dnr.enabled()).toEqual(
      expect.arrayContaining(['unrelated-ruleset', 'inbox-ads-gmail', 'inbox-ads-office365']),
    );
    expect(dnr.enabled()).not.toContain('inbox-ads-yahoo');
  });

  it('disables all owned rulesets when the mode is switched off', async () => {
    const dnr = stubChrome(['unrelated-ruleset', 'inbox-ads-gmail', 'inbox-ads-office365']);

    await syncInboxAdRules(settings({ gmail: true, office365: true }, 'off'));

    expect(dnr.updateEnabledRulesets).toHaveBeenCalledWith({
      enableRulesetIds: [],
      disableRulesetIds: ['inbox-ads-gmail', 'inbox-ads-office365'],
    });
    expect(dnr.enabled()).toEqual(['unrelated-ruleset']);
  });

  it('fails open when a selected client lacks its live optional host grant', async () => {
    const dnr = stubChrome(['inbox-ads-gmail'], []);

    await syncInboxAdRules(settings({ gmail: true }));

    expect(dnr.updateEnabledRulesets).toHaveBeenCalledWith({
      enableRulesetIds: [],
      disableRulesetIds: ['inbox-ads-gmail'],
    });
    expect(dnr.enabled()).toEqual([]);
  });

  it('fails open when a permission lookup rejects', async () => {
    const dnr = stubChrome(['unrelated-ruleset', 'inbox-ads-yahoo']);
    dnr.contains.mockRejectedValueOnce(new Error('permission service unavailable'));

    await syncInboxAdRules(settings({ yahoo: true }));

    expect(dnr.updateEnabledRulesets).toHaveBeenCalledWith({
      enableRulesetIds: [],
      disableRulesetIds: ['inbox-ads-yahoo'],
    });
    expect(dnr.enabled()).toEqual(['unrelated-ruleset']);
  });

  it('best-effort disables every owned ruleset when enabled-state inspection fails', async () => {
    const dnr = stubChrome(['unrelated-ruleset', 'inbox-ads-gmail']);
    dnr.getEnabledRulesets.mockRejectedValueOnce(new Error('ruleset state unavailable'));

    await expect(syncInboxAdRules(settings({ gmail: true }, 'off'))).rejects.toThrow(
      'ruleset state unavailable',
    );

    expect(dnr.updateEnabledRulesets).toHaveBeenCalledWith({
      disableRulesetIds: [...INBOX_AD_RULESET_IDS],
    });
    expect(dnr.enabled()).toEqual(['unrelated-ruleset']);
  });

  it('is idempotent when the enabled owned rulesets already match', async () => {
    const dnr = stubChrome(['unrelated-ruleset', 'inbox-ads-gmail']);

    await syncInboxAdRules(settings({ gmail: true }));

    expect(dnr.updateEnabledRulesets).not.toHaveBeenCalled();
  });

  it('best-effort disables every possibly active owned ruleset after an update failure', async () => {
    const dnr = stubChrome(['unrelated-ruleset', 'inbox-ads-gmail']);
    dnr.updateEnabledRulesets
      .mockRejectedValueOnce(new Error('ruleset update rejected'))
      .mockResolvedValueOnce(undefined);

    await expect(syncInboxAdRules(settings({ yahoo: true }))).rejects.toThrow(
      'ruleset update rejected',
    );

    expect(dnr.updateEnabledRulesets).toHaveBeenNthCalledWith(1, {
      enableRulesetIds: ['inbox-ads-yahoo'],
      disableRulesetIds: ['inbox-ads-gmail'],
    });
    expect(dnr.updateEnabledRulesets).toHaveBeenNthCalledWith(2, {
      disableRulesetIds: ['inbox-ads-gmail', 'inbox-ads-yahoo'],
    });
  });

  it('serializes rapid changes and applies the latest desired state last', async () => {
    let enabled: string[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const getEnabledRulesets = vi.fn(async () => [...enabled]);
    let updates = 0;
    const updateEnabledRulesets = vi.fn(
      async (options: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }) => {
        updates += 1;
        if (updates === 1) {
          markFirstStarted();
          await firstGate;
        }
        const next = new Set(enabled);
        for (const id of options.disableRulesetIds ?? []) next.delete(id);
        for (const id of options.enableRulesetIds ?? []) next.add(id);
        enabled = [...next];
      },
    );
    vi.stubGlobal('chrome', {
      permissions: { contains: vi.fn(async () => true) },
      declarativeNetRequest: { getEnabledRulesets, updateEnabledRulesets },
    });

    const first = syncInboxAdRules(settings({ gmail: true }));
    await firstStarted;
    const second = syncInboxAdRules(settings({ yahoo: true }));
    await Promise.resolve();

    expect(getEnabledRulesets).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([first, second]);

    expect(updateEnabledRulesets).toHaveBeenNthCalledWith(1, {
      enableRulesetIds: ['inbox-ads-gmail'],
      disableRulesetIds: [],
    });
    expect(updateEnabledRulesets).toHaveBeenNthCalledWith(2, {
      enableRulesetIds: ['inbox-ads-yahoo'],
      disableRulesetIds: ['inbox-ads-gmail'],
    });
    expect(enabled).toEqual(['inbox-ads-yahoo']);
  });
});
