import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CONTENT_SCRIPT_DEFINITIONS,
  contentScriptRuntimeId,
  desiredContentScripts,
  settingsEnableContentScript,
  syncContentScriptRegistrations,
  unknownPixelContentScriptRuntimeId,
} from '../contentScripts';
import { DEFAULT_SETTINGS } from '../settings';
import type { ClientId, Settings } from '../types';

function makeSettings(clients: Partial<Record<ClientId, boolean>>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    clients: { ...DEFAULT_SETTINGS.clients, ...clients },
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
  };
}

function stubChrome(opts: {
  grantedOrigins?: string[];
  registered?: chrome.scripting.RegisteredContentScript[];
}) {
  const granted = new Set(opts.grantedOrigins ?? []);
  let registered = [...(opts.registered ?? [])];
  const getRegisteredContentScripts = vi.fn(
    async (filter?: chrome.scripting.ContentScriptFilter) => {
      const ids = new Set(filter?.ids ?? registered.map((script) => script.id));
      return registered.filter((script) => ids.has(script.id));
    },
  );
  const unregisterContentScripts = vi.fn(async (filter?: chrome.scripting.ContentScriptFilter) => {
    const ids = new Set(filter?.ids ?? []);
    registered = registered.filter((script) => !ids.has(script.id));
  });
  const registerContentScripts = vi.fn(
    async (scripts: chrome.scripting.RegisteredContentScript[]) => {
      registered = [...registered, ...scripts];
    },
  );
  const contains = vi.fn(async (request: chrome.permissions.Permissions) =>
    (request.origins ?? []).every((origin) => granted.has(origin)),
  );

  vi.stubGlobal('chrome', {
    permissions: { contains },
    scripting: {
      getRegisteredContentScripts,
      registerContentScripts,
      unregisterContentScripts,
    },
  });

  return {
    contains,
    getRegisteredContentScripts,
    registerContentScripts,
    unregisterContentScripts,
    getRegistered: () => [...registered],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CONTENT_SCRIPT_DEFINITIONS', () => {
  it('keeps the six base content definitions and their bundle mapping unchanged', () => {
    const base = CONTENT_SCRIPT_DEFINITIONS.filter(
      (definition) => !definition.requiresUnknownPixelNeutralization,
    );
    expect(base.map((d) => d.client)).toEqual([
      'gmail',
      'outlook',
      'office365',
      'superhuman',
      'yahoo',
      'protonmail',
    ]);
    expect(base.map((d) => d.js)).toEqual([
      'content-gmail.js',
      'content-outlook.js',
      'content-outlook.js',
      'content-superhuman.js',
      'content-yahoo.js',
      'content-protonmail.js',
    ]);
    const framed = base.filter((definition) => definition.allFrames);
    expect(framed.map((definition) => definition.client)).toEqual([
      'outlook',
      'office365',
      'protonmail',
    ]);
    expect(framed.every((definition) => definition.matchOriginAsFallback)).toBe(true);
    expect(contentScriptRuntimeId('outlook')).toBe('mailshade-content-outlook');
    expect(contentScriptRuntimeId('office365')).toBe('mailshade-content-office365');
  });

  it('defines one unique opt-in neutralizer runtime for every supported client', () => {
    const neutralizers = CONTENT_SCRIPT_DEFINITIONS.filter(
      (definition) => definition.requiresUnknownPixelNeutralization,
    );
    expect(neutralizers.map((definition) => definition.client)).toEqual([
      'gmail',
      'outlook',
      'office365',
      'superhuman',
      'yahoo',
      'protonmail',
    ]);
    expect(neutralizers.every((definition) => definition.js === 'content-unknown-pixels.js')).toBe(
      true,
    );
    expect(new Set(CONTENT_SCRIPT_DEFINITIONS.map((definition) => definition.id)).size).toBe(
      CONTENT_SCRIPT_DEFINITIONS.length,
    );
    expect(
      neutralizers.map((definition) => unknownPixelContentScriptRuntimeId(definition.client)),
    ).toEqual(neutralizers.map((definition) => definition.id));
  });

  it('keeps base scripts active in detect-only and gates neutralizers on explicit opt-in', () => {
    const detectOnly = makeSettings({ gmail: true });
    const optIn = { ...detectOnly, unknownPixelAction: 'neutralize-high-confidence' } as Settings;
    const gmailDefinitions = CONTENT_SCRIPT_DEFINITIONS.filter(
      (definition) => definition.client === 'gmail',
    );

    expect(
      gmailDefinitions.map((definition) => settingsEnableContentScript(definition, detectOnly)),
    ).toEqual([true, false]);
    expect(
      gmailDefinitions.map((definition) => settingsEnableContentScript(definition, optIn)),
    ).toEqual([true, true]);
    expect(
      gmailDefinitions.every(
        (definition) => !settingsEnableContentScript(definition, makeSettings({ gmail: false })),
      ),
    ).toBe(true);
  });
});

describe('desiredContentScripts', () => {
  it('keeps enabled clients out until the optional host permission is granted', async () => {
    stubChrome({ grantedOrigins: [] });
    await expect(desiredContentScripts(makeSettings({ gmail: true }))).resolves.toEqual([]);
  });

  it('includes only enabled clients with granted origins', async () => {
    stubChrome({ grantedOrigins: ['https://mail.google.com/*'] });
    const scripts = await desiredContentScripts(makeSettings({ gmail: true, yahoo: true }));
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.id).toBe('mailshade-content-gmail');
    expect(scripts[0]?.matches).toEqual(['https://mail.google.com/*']);
  });

  it('registers all six neutralizers only for explicit opt-in and granted client origins', async () => {
    const allClients = Object.fromEntries(
      CONTENT_SCRIPT_DEFINITIONS.filter(
        (definition) => !definition.requiresUnknownPixelNeutralization,
      ).map((definition) => [definition.client, true]),
    ) as Record<ClientId, boolean>;
    const allOrigins = CONTENT_SCRIPT_DEFINITIONS.flatMap((definition) => definition.matches);
    stubChrome({ grantedOrigins: allOrigins });

    const detectOnly = await desiredContentScripts(makeSettings(allClients));
    expect(detectOnly).toHaveLength(6);
    expect(detectOnly.every((script) => script.id.startsWith('mailshade-content-'))).toBe(true);

    const optInSettings = {
      ...makeSettings(allClients),
      unknownPixelAction: 'neutralize-high-confidence',
    } as Settings;
    const optedIn = await desiredContentScripts(optInSettings);
    const neutralizers = optedIn.filter((script) =>
      script.id.startsWith('mailshade-unknown-pixel-'),
    );
    expect(optedIn).toHaveLength(12);
    expect(neutralizers).toHaveLength(6);
    expect(neutralizers.every((script) => script.js?.[0] === 'content-unknown-pixels.js')).toBe(
      true,
    );
    expect(neutralizers.every((script) => script.runAt === 'document_start')).toBe(true);
  });

  it('requires the matching host grant even when neutralization is opted in', async () => {
    stubChrome({ grantedOrigins: ['https://mail.google.com/*'] });
    const scripts = await desiredContentScripts({
      ...makeSettings({ gmail: true, yahoo: true }),
      unknownPixelAction: 'neutralize-high-confidence',
    });

    expect(scripts.map((script) => script.id)).toEqual([
      'mailshade-content-gmail',
      'mailshade-unknown-pixel-gmail',
    ]);
  });

  it('registers Outlook in matching and origin-related frames only', async () => {
    stubChrome({ grantedOrigins: ['https://outlook.live.com/*'] });
    const scripts = await desiredContentScripts(makeSettings({ outlook: true }));
    expect(scripts).toEqual([
      expect.objectContaining({
        id: 'mailshade-content-outlook',
        runAt: 'document_start',
        allFrames: true,
        matchOriginAsFallback: true,
      }),
    ]);
  });

  it('registers Proton at document_start in matching and origin-related message frames', async () => {
    stubChrome({ grantedOrigins: ['https://mail.proton.me/*'] });
    const scripts = await desiredContentScripts(makeSettings({ protonmail: true }));
    expect(scripts).toEqual([
      expect.objectContaining({
        id: 'mailshade-content-protonmail',
        matches: ['https://mail.proton.me/*'],
        runAt: 'document_start',
        allFrames: true,
        matchOriginAsFallback: true,
      }),
    ]);
  });
});

describe('syncContentScriptRegistrations', () => {
  it('registers missing desired scripts', async () => {
    const chromeStub = stubChrome({ grantedOrigins: ['https://mail.google.com/*'] });
    const ids = await syncContentScriptRegistrations(makeSettings({ gmail: true }));
    expect(ids).toEqual(['mailshade-content-gmail']);
    expect(chromeStub.registerContentScripts).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'mailshade-content-gmail',
        js: ['content-gmail.js'],
        matches: ['https://mail.google.com/*'],
        runAt: 'document_start',
      }),
    ]);
  });

  it('unregisters stale scripts when a client is disabled or permission is gone', async () => {
    const chromeStub = stubChrome({
      grantedOrigins: [],
      registered: [
        {
          id: 'mailshade-content-gmail',
          js: ['content-gmail.js'],
          matches: ['https://mail.google.com/*'],
        },
      ],
    });
    const ids = await syncContentScriptRegistrations(makeSettings({ gmail: false }));
    expect(ids).toEqual([]);
    expect(chromeStub.unregisterContentScripts).toHaveBeenCalledWith({
      ids: ['mailshade-content-gmail'],
    });
    expect(chromeStub.getRegistered()).toEqual([]);
  });

  it('replaces an old document_idle registration with document_start', async () => {
    const chromeStub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      registered: [
        {
          id: 'mailshade-content-gmail',
          js: ['content-gmail.js'],
          matches: ['https://mail.google.com/*'],
          runAt: 'document_idle',
          allFrames: false,
          matchOriginAsFallback: false,
          persistAcrossSessions: true,
        },
      ],
    });

    await syncContentScriptRegistrations(makeSettings({ gmail: true }));

    expect(chromeStub.unregisterContentScripts).toHaveBeenCalledWith({
      ids: ['mailshade-content-gmail'],
    });
    expect(chromeStub.registerContentScripts).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'mailshade-content-gmail',
        runAt: 'document_start',
      }),
    ]);
  });

  it('applies a later disable queued behind an in-flight enable', async () => {
    const chromeStub = stubChrome({ grantedOrigins: ['https://mail.google.com/*'] });
    const enabled = syncContentScriptRegistrations(makeSettings({ gmail: true }));
    const disabled = syncContentScriptRegistrations(makeSettings({ gmail: false }));

    await expect(enabled).resolves.toEqual(['mailshade-content-gmail']);
    await expect(disabled).resolves.toEqual([]);
    expect(chromeStub.getRegistered()).toEqual([]);
  });

  it('removes only the opt-in neutralizer when action returns to detect-only', async () => {
    const chromeStub = stubChrome({ grantedOrigins: ['https://mail.google.com/*'] });
    await syncContentScriptRegistrations({
      ...makeSettings({ gmail: true }),
      unknownPixelAction: 'neutralize-high-confidence',
    });
    expect(chromeStub.getRegistered().map((script) => script.id)).toEqual([
      'mailshade-content-gmail',
      'mailshade-unknown-pixel-gmail',
    ]);

    await syncContentScriptRegistrations(makeSettings({ gmail: true }));
    expect(chromeStub.getRegistered().map((script) => script.id)).toEqual([
      'mailshade-content-gmail',
    ]);
    expect(chromeStub.unregisterContentScripts).toHaveBeenLastCalledWith({
      ids: ['mailshade-unknown-pixel-gmail'],
    });
  });
});
