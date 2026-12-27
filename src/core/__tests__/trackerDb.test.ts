import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import vendorsFixture from './fixtures/vendors-fixture.json';

import type { TrackerVendor } from '../types';

const FIXTURE = vendorsFixture as TrackerVendor[];

beforeEach(async () => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function loadModuleHydrated() {
  const mod = await import('../trackerDb');
  mod.__setTrackerDbForTests(FIXTURE);
  return mod;
}

describe('lookupVendor — required DoD cases', () => {
  it('returns Mailchimp on exact match for list-manage.com', async () => {
    const { lookupVendor } = await loadModuleHydrated();
    const hit = lookupVendor('list-manage.com');
    expect(hit?.vendor).toBe('Mailchimp');
    expect(hit?.category).toBe('marketing');
  });

  it('returns undefined for an unknown domain', async () => {
    const { lookupVendor } = await loadModuleHydrated();
    expect(lookupVendor('nope.example.com')).toBeUndefined();
  });

  it('falls back from subdomain mc.us3.list-manage.com to list-manage.com', async () => {
    const { lookupVendor } = await loadModuleHydrated();
    const hit = lookupVendor('mc.us3.list-manage.com');
    expect(hit?.vendor).toBe('Mailchimp');
  });

  it('lookupVendorByUrl resolves a Mailchimp click-tracking URL', async () => {
    const { lookupVendorByUrl } = await loadModuleHydrated();
    const hit = lookupVendorByUrl('https://mc.us3.list-manage.com/track/click?id=abc');
    expect(hit?.vendor).toBe('Mailchimp');
  });

  it('is case-insensitive: LIST-MANAGE.COM matches list-manage.com', async () => {
    const { lookupVendor } = await loadModuleHydrated();
    expect(lookupVendor('LIST-MANAGE.COM')?.vendor).toBe('Mailchimp');
  });
});

describe('lookupVendor — fixture round-trip', () => {
  it('resolves every fixture vendor exactly by its domain', async () => {
    const { lookupVendor } = await loadModuleHydrated();
    for (const v of FIXTURE) {
      const hit = lookupVendor(v.domain);
      expect(hit).toBeDefined();
      expect(hit?.vendor).toBe(v.vendor);
      expect(hit?.category).toBe(v.category);
    }
  });

  it('resolves a HubSpot subdomain via label-strip fallback', async () => {
    const { lookupVendor } = await loadModuleHydrated();
    expect(lookupVendor('forms.eu1.hubspot.com')?.vendor).toBe('HubSpot');
  });

  it('resolves SendGrid via lookupVendorByUrl with a deep path + query', async () => {
    const { lookupVendorByUrl } = await loadModuleHydrated();
    const hit = lookupVendorByUrl('https://u123.ct.sendgrid.net/ls/click?upn=xyz');
    expect(hit?.vendor).toBe('SendGrid');
  });

  it('uses path-scoped mappings only for the audited tracker endpoint', async () => {
    const { __setTrackerDbForTests, lookupVendor, lookupVendorByUrl } = await loadModuleHydrated();
    __setTrackerDbForTests([
      {
        domain: 'mailtrack.io',
        pathPrefix: '/trace/',
        vendor: 'Mailtrack',
        category: 'sales',
      },
    ]);

    expect(lookupVendorByUrl('https://mailtrack.io/trace/mail/token.png')?.vendor).toBe(
      'Mailtrack',
    );
    expect(lookupVendorByUrl('https://mailtrack.io/en/assets/logo.png')).toBeUndefined();
    expect(lookupVendor('mailtrack.io')).toBeUndefined();
  });

  it('honours separator boundaries for endpoint roots such as Postmark /open', async () => {
    const { __setTrackerDbForTests, lookupVendorByUrl } = await loadModuleHydrated();
    __setTrackerDbForTests([
      {
        domain: 'pstmrk.it',
        pathPrefix: '/open',
        pathBoundary: true,
        vendor: 'Postmark',
        category: 'other',
      },
    ]);

    expect(lookupVendorByUrl('https://pstmrk.it/open/token.png')?.vendor).toBe('Postmark');
    expect(lookupVendorByUrl('https://pstmrk.it/open?token=abc')?.vendor).toBe('Postmark');
    expect(lookupVendorByUrl('https://pstmrk.it/opening-hours')).toBeUndefined();
  });
});

describe('lookupVendor — edge inputs', () => {
  it('returns undefined for empty / whitespace / non-string input', async () => {
    const { lookupVendor } = await loadModuleHydrated();
    expect(lookupVendor('')).toBeUndefined();
    expect(lookupVendor('   ')).toBeUndefined();
    expect(lookupVendor(undefined as unknown as string)).toBeUndefined();
  });

  it('handles a trailing-dot FQDN (list-manage.com.) as the bare domain', async () => {
    const { lookupVendor } = await loadModuleHydrated();
    expect(lookupVendor('list-manage.com.')?.vendor).toBe('Mailchimp');
  });

  it('stops the label-strip fallback at 2 labels (does not match a 1-label TLD)', async () => {
    const { __setTrackerDbForTests, lookupVendor } = await loadModuleHydrated();
    __setTrackerDbForTests([{ domain: 'com', vendor: 'Bogus', category: 'other' }]);
    expect(lookupVendor('mc.list-manage.com')).toBeUndefined();
  });
});

describe('lookupVendorByUrl — edge inputs', () => {
  it('returns undefined for an invalid URL', async () => {
    const { lookupVendorByUrl } = await loadModuleHydrated();
    expect(lookupVendorByUrl('not a url')).toBeUndefined();
    expect(lookupVendorByUrl('')).toBeUndefined();
  });

  it('returns undefined for a URL whose hostname is unknown', async () => {
    const { lookupVendorByUrl } = await loadModuleHydrated();
    expect(lookupVendorByUrl('https://example.org/foo')).toBeUndefined();
  });
});

describe('loadTrackerDb — runtime branches', () => {
  it('logs a warn and stays empty when chrome.runtime.getURL is unavailable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mod = await import('../trackerDb');
    await mod.loadTrackerDb();
    expect(warn).toHaveBeenCalled();
    expect(mod.lookupVendor('list-manage.com')).toBeUndefined();
  });

  it('hydrates from chrome.runtime.getURL + fetch on the happy path', async () => {
    vi.stubGlobal('chrome', {
      runtime: { getURL: (p: string) => `chrome-extension://abc/${p}` },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => FIXTURE,
      })) as unknown as typeof fetch,
    );
    const mod = await import('../trackerDb');
    await mod.loadTrackerDb();
    expect(mod.lookupVendor('hubspot.com')?.vendor).toBe('HubSpot');
    expect(mod.lookupVendor('mc.list-manage.com')?.vendor).toBe('Mailchimp');
  });

  it('is idempotent: a second loadTrackerDb call does not refetch', async () => {
    vi.stubGlobal('chrome', {
      runtime: { getURL: (p: string) => `chrome-extension://abc/${p}` },
    });
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => FIXTURE,
    }));
    vi.stubGlobal('fetch', fetchSpy as unknown as typeof fetch);
    const mod = await import('../trackerDb');
    await mod.loadTrackerDb();
    await mod.loadTrackerDb();
    await mod.loadTrackerDb();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('warns and stays empty on a non-OK HTTP response', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('chrome', {
      runtime: { getURL: (p: string) => `chrome-extension://abc/${p}` },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 404,
        json: async () => [],
      })) as unknown as typeof fetch,
    );
    const mod = await import('../trackerDb');
    await mod.loadTrackerDb();
    expect(warn).toHaveBeenCalled();
    expect(mod.lookupVendor('list-manage.com')).toBeUndefined();
  });

  it('warns and stays empty when vendors.json is not an array', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('chrome', {
      runtime: { getURL: (p: string) => `chrome-extension://abc/${p}` },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ not: 'an array' }),
      })) as unknown as typeof fetch,
    );
    const mod = await import('../trackerDb');
    await mod.loadTrackerDb();
    expect(warn).toHaveBeenCalled();
    expect(mod.lookupVendor('list-manage.com')).toBeUndefined();
  });

  it('warns and stays empty when fetch throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('chrome', {
      runtime: { getURL: (p: string) => `chrome-extension://abc/${p}` },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network kaboom');
      }) as unknown as typeof fetch,
    );
    const mod = await import('../trackerDb');
    await mod.loadTrackerDb();
    expect(warn).toHaveBeenCalled();
    expect(mod.lookupVendor('list-manage.com')).toBeUndefined();
  });
});

describe('__setTrackerDbForTests', () => {
  it('skips malformed entries (missing domain) silently', async () => {
    const mod = await import('../trackerDb');
    mod.__setTrackerDbForTests([
      ...FIXTURE,
      { domain: '', vendor: 'Empty', category: 'other' } as TrackerVendor,
      undefined as unknown as TrackerVendor,
    ]);
    expect(mod.lookupVendor('list-manage.com')?.vendor).toBe('Mailchimp');
    expect(mod.lookupVendor('')).toBeUndefined();
  });
});
