import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLIENT_INITIATOR_DOMAINS,
  enabledInitiatorDomains,
  scopeClientsToGrantedHosts,
} from '../clientScope';
import { DEFAULT_SETTINGS } from '../settings';
import type { Settings } from '../types';

function settings(clients: Partial<Settings['clients']>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    clients: { ...DEFAULT_SETTINGS.clients, ...clients },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('client initiator mapping', () => {
  it('maps all six supported clients to their exact webmail initiators', () => {
    expect(CLIENT_INITIATOR_DOMAINS).toEqual({
      gmail: ['mail.google.com'],
      outlook: ['outlook.live.com'],
      office365: ['outlook.office.com', 'outlook.office365.com'],
      superhuman: ['mail.superhuman.com'],
      yahoo: ['mail.yahoo.com'],
      protonmail: ['mail.proton.me'],
    });
  });

  it('returns initiators only for explicitly enabled clients', () => {
    expect(
      enabledInitiatorDomains(settings({ gmail: true, office365: true, protonmail: true })),
    ).toEqual(['mail.google.com', 'outlook.office.com', 'outlook.office365.com', 'mail.proton.me']);
  });
});

describe('scopeClientsToGrantedHosts', () => {
  it('keeps enabled clients only when every origin for that client is granted', async () => {
    const granted = new Set([
      'https://mail.google.com/*',
      'https://outlook.office.com/*',
      'https://outlook.office365.com/*',
    ]);
    const contains = vi.fn(async ({ origins }: chrome.permissions.Permissions) =>
      (origins ?? []).every((origin) => granted.has(origin)),
    );
    vi.stubGlobal('chrome', { permissions: { contains } });

    const scoped = await scopeClientsToGrantedHosts(
      settings({ gmail: true, office365: true, yahoo: true }),
    );

    expect(scoped.clients).toEqual({
      ...DEFAULT_SETTINGS.clients,
      gmail: true,
      office365: true,
      yahoo: false,
    });
    expect(contains).toHaveBeenCalledWith({ origins: ['https://mail.google.com/*'] });
    expect(contains).toHaveBeenCalledWith({
      origins: ['https://outlook.office.com/*', 'https://outlook.office365.com/*'],
    });
    expect(contains).toHaveBeenCalledWith({ origins: ['https://mail.yahoo.com/*'] });
    expect(contains).toHaveBeenCalledTimes(3);
  });

  it('disables Office 365 when either half of its atomic permission is missing', async () => {
    const contains = vi.fn(async ({ origins }: chrome.permissions.Permissions) =>
      (origins ?? []).every((origin) => origin === 'https://outlook.office.com/*'),
    );
    vi.stubGlobal('chrome', { permissions: { contains } });

    const scoped = await scopeClientsToGrantedHosts(settings({ office365: true }));

    expect(scoped.clients.office365).toBe(false);
    expect(contains).toHaveBeenCalledWith({
      origins: ['https://outlook.office.com/*', 'https://outlook.office365.com/*'],
    });
  });

  it('fails open by disabling a client whose permission check rejects', async () => {
    const contains = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error('permissions unavailable'));
    vi.stubGlobal('chrome', { permissions: { contains } });

    const scoped = await scopeClientsToGrantedHosts(settings({ gmail: true, yahoo: true }));

    expect(scoped.clients.gmail).toBe(true);
    expect(scoped.clients.yahoo).toBe(false);
  });

  it('fails open for every client when the permissions API is unavailable', async () => {
    vi.stubGlobal('chrome', {});

    const scoped = await scopeClientsToGrantedHosts(
      settings({ gmail: true, outlook: true, office365: true }),
    );

    expect(enabledInitiatorDomains(scoped)).toEqual([]);
  });
});
