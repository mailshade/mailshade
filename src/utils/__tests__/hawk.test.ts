import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { HawkCatcherMock, sendMock } = vi.hoisted(() => {
  const sendMock = vi.fn();
  const HawkCatcherMock = vi.fn(() => ({ send: sendMock }));
  return { HawkCatcherMock, sendMock };
});

vi.mock('@hawk.so/javascript', () => ({
  default: HawkCatcherMock,
}));

type HawkSettings = {
  token: string;
  release?: string;
  context?: { scope?: string };
  user?: { id?: string };
  consoleTracking?: boolean;
  breadcrumbs?: false;
  beforeSend: (event: { context?: Record<string, unknown> }) => unknown;
};

async function loadHawk() {
  vi.resetModules();
  return await import('../hawk');
}

function getSettings(): HawkSettings {
  const calls = HawkCatcherMock.mock.calls as unknown as unknown[][];
  const first = calls[0];
  if (!first) throw new Error('HawkCatcher constructor was not called');
  return first[0] as HawkSettings;
}

type OptInValue = boolean | undefined;

function stubChromeStorage(value: OptInValue): ReturnType<typeof vi.fn> {
  const get = vi.fn(async (key: string) => {
    if (value === undefined) return {};
    return { [key]: value };
  });
  vi.stubGlobal('chrome', { storage: { local: { get } } });
  return get;
}

function stubTelemetrySetting(value: boolean): ReturnType<typeof vi.fn> {
  const syncGet = vi.fn(async () => ({
    'mailshade.settings': { telemetryEnabled: value },
  }));
  const localGet = vi.fn(async () => ({ crashReportsOptIn: true }));
  vi.stubGlobal('chrome', { storage: { sync: { get: syncGet }, local: { get: localGet } } });
  return syncGet;
}

beforeEach(() => {
  HawkCatcherMock.mockClear();
  sendMock.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('initHawk gating', () => {
  it('does not instantiate the browser-only SDK in the service worker scope', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('MODE', 'production');
    stubChromeStorage(true);
    const { initHawk } = await loadHawk();
    await initHawk('background');
    expect(HawkCatcherMock).not.toHaveBeenCalled();
  });

  it('does not construct HawkCatcher when VITE_HAWK_TOKEN is unset', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', '');
    vi.stubEnv('MODE', 'production');
    stubChromeStorage(true);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(0);
  });

  it('does not construct HawkCatcher when MODE is not production', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('MODE', 'development');
    stubChromeStorage(true);
    const { initHawk } = await loadHawk();
    await initHawk('popup');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(0);
  });

  it('constructs HawkCatcher exactly once with token/release/scope in production', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    stubChromeStorage(true);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(1);
    const settings = getSettings();
    expect(settings.token).toBe('eyJ.fake.token');
    expect(settings.release).toBe('mailshade@0.1.0');
    expect(settings.context).toEqual({ scope: 'options' });
    expect(settings.user).toEqual({ id: 'mailshade-crash-report' });
    expect(settings.consoleTracking).toBe(false);
    expect(settings.breadcrumbs).toBe(false);
    expect(typeof settings.beforeSend).toBe('function');
  });

  it('constructs after the synced opt-in is enabled without a reload', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    let listener: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null =
      null;
    vi.stubGlobal('chrome', {
      storage: {
        sync: {
          get: vi.fn(async () => ({
            'mailshade.settings': { telemetryEnabled: false },
          })),
        },
        local: { get: vi.fn(async () => ({})) },
        onChanged: {
          addListener: vi.fn((next) => {
            listener = next;
          }),
        },
      },
    });
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(HawkCatcherMock).not.toHaveBeenCalled();

    const notify = listener as unknown as (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => void;
    notify({ 'mailshade.settings': { newValue: { telemetryEnabled: true } } }, 'sync');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(1);
  });

  it('drops reports immediately after the synced opt-in is disabled', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    let listener: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null =
      null;
    vi.stubGlobal('chrome', {
      storage: {
        sync: {
          get: vi.fn(async () => ({
            'mailshade.settings': { telemetryEnabled: true },
          })),
        },
        local: { get: vi.fn(async () => ({})) },
        onChanged: {
          addListener: vi.fn((next) => {
            listener = next;
          }),
        },
      },
    });
    const { initHawk, reportError } = await loadHawk();
    await initHawk('options');
    reportError(new Error('before'));
    expect(sendMock).toHaveBeenCalledTimes(1);

    const notify = listener as unknown as (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => void;
    notify({ 'mailshade.settings': { newValue: { telemetryEnabled: false } } }, 'sync');
    reportError(new Error('after'));
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(getSettings().beforeSend({ context: {} })).toBe(false);
  });

  it('drops reports immediately when Clear all deletes the synced settings key', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    let listener: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null =
      null;
    vi.stubGlobal('chrome', {
      storage: {
        sync: {
          get: vi.fn(async () => ({
            'mailshade.settings': { telemetryEnabled: true },
          })),
        },
        local: { get: vi.fn(async () => ({})) },
        onChanged: {
          addListener: vi.fn((next) => {
            listener = next;
          }),
        },
      },
    });
    const { initHawk, reportError } = await loadHawk();
    await initHawk('options');
    reportError(new Error('before-clear'));
    expect(sendMock).toHaveBeenCalledTimes(1);

    const notify = listener as unknown as (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => void;
    notify({ 'mailshade.settings': { newValue: undefined } }, 'sync');
    reportError(new Error('after-clear'));
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});

describe('initHawk crashReportsOptIn gate', () => {
  it('does NOT construct HawkCatcher when crashReportsOptIn is false (even in production with token)', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    const get = stubChromeStorage(false);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(get).toHaveBeenCalledWith('crashReportsOptIn');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(0);
  });

  it('does NOT construct HawkCatcher when crashReportsOptIn is unset (default off)', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    const get = stubChromeStorage(undefined);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(get).toHaveBeenCalledWith('crashReportsOptIn');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(0);
  });

  it('constructs HawkCatcher when crashReportsOptIn is true', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    stubChromeStorage(true);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(1);
  });

  it('uses settings.telemetryEnabled from chrome.storage.sync as the primary opt-in', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    const syncGet = stubTelemetrySetting(true);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(syncGet).toHaveBeenCalledWith('mailshade.settings');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(1);
  });

  it('does not fall back to legacy crashReportsOptIn when telemetryEnabled is explicitly false', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    stubTelemetrySetting(false);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(0);
  });

  it('does not revive a legacy opt-in when the primary synced read fails', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    vi.stubGlobal('chrome', {
      storage: {
        sync: { get: vi.fn(async () => Promise.reject(new Error('sync unavailable'))) },
        local: { get: vi.fn(async () => ({ crashReportsOptIn: true })) },
      },
    });
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(HawkCatcherMock).not.toHaveBeenCalled();
  });

  it('keeps a newer storage opt-out that races the initial synced read', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    let resolveRead: ((value: Record<string, unknown>) => void) | undefined;
    const initialRead = new Promise<Record<string, unknown>>((resolve) => {
      resolveRead = resolve;
    });
    let listener: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null =
      null;
    vi.stubGlobal('chrome', {
      storage: {
        sync: { get: vi.fn(() => initialRead) },
        local: { get: vi.fn(async () => ({})) },
        onChanged: {
          addListener: vi.fn((next) => {
            listener = next;
          }),
        },
      },
    });
    const { initHawk } = await loadHawk();
    const initialization = initHawk('options');
    const notify = listener as unknown as (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => void;
    notify({ 'mailshade.settings': { newValue: { telemetryEnabled: false } } }, 'sync');
    resolveRead?.({ 'mailshade.settings': { telemetryEnabled: true } });
    await initialization;
    expect(HawkCatcherMock).not.toHaveBeenCalled();
  });

  it('does NOT construct HawkCatcher when chrome.storage is unavailable', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    vi.stubGlobal('chrome', undefined);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    expect(HawkCatcherMock).toHaveBeenCalledTimes(0);
  });
});

describe('beforeSend masking', () => {
  it('masks url, email, and polar token while keeping the 6-char polar prefix', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    stubChromeStorage(true);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    const settings = getSettings();

    const event = {
      context: {
        url: 'https://example.com/a?b=1',
        user: 'alice@example.com',
        token: 'polar_abcdef1234567890',
        scope: 'background',
      },
    };
    const result = settings.beforeSend(event) as { context: Record<string, string> };

    expect(result.context.url).toBe('<url>');
    expect(result.context.user).toBe('<email>');
    expect(result.context.token).toBe('polar_abcdef***');
    expect(result.context.scope).toBe('background');
  });

  it('leaves non-string context values untouched', async () => {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    stubChromeStorage(true);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    const settings = getSettings();

    const event = {
      context: {
        count: 42,
        flag: true,
        nested: { keep: 'as-is' },
      } as Record<string, unknown>,
    };
    const result = settings.beforeSend(event) as { context: Record<string, unknown> };

    expect(result.context.count).toBe(42);
    expect(result.context.flag).toBe(true);
    expect(result.context.nested).toEqual({ keep: 'as-is' });
  });
});

describe('beforeSend deep masking', () => {
  async function loadInitialised() {
    vi.stubEnv('VITE_HAWK_TOKEN', 'eyJ.fake.token');
    vi.stubEnv('VITE_APP_VERSION', '0.1.0');
    vi.stubEnv('MODE', 'production');
    stubChromeStorage(true);
    const { initHawk } = await loadHawk();
    await initHawk('options');
    return getSettings();
  }

  it('recursively masks URL/email/polar token in deeply nested context', async () => {
    const settings = await loadInitialised();
    const event = {
      context: {
        request: {
          url: 'https://leak.example.com/path?q=1',
          user: 'leak@example.com',
          token: 'polar_abcdef1234567890',
        },
      },
    };
    const result = settings.beforeSend(event) as {
      context: { request: { url: string; user: string; token: string } };
    };
    const json = JSON.stringify(result);
    expect(json).not.toContain('leak.example.com');
    expect(json).not.toContain('leak@example.com');
    expect(json).not.toContain('polar_abcdef1234567890');
    expect(result.context.request.url).toBe('<url>');
    expect(result.context.request.user).toBe('<email>');
    expect(result.context.request.token).toBe('polar_abcdef***');
  });

  it('masks URL leaking through event.title (outside context)', async () => {
    const settings = await loadInitialised();
    const event = {
      title: 'Fetch failed: https://leak.example.com/u?email=leak@example.com',
      context: {},
    };
    const result = settings.beforeSend(event) as { title: string };
    expect(result.title).not.toContain('leak.example.com');
    expect(result.title).not.toContain('leak@example.com');
    expect(result.title).toContain('<url>');
  });

  it('masks chrome-extension:// URLs (extended scheme set)', async () => {
    const settings = await loadInitialised();
    const event = {
      context: {
        src: 'chrome-extension://abcdefghijklmnop/popup.html',
      },
    };
    const result = settings.beforeSend(event) as { context: { src: string } };
    expect(result.context.src).toBe('<url>');
  });

  it('masks URL embedded in JSON string without consuming following fields', async () => {
    const settings = await loadInitialised();
    const input = '{"url":"https://example.com/a?b=1","next":"v"}';
    const event = { title: input, context: {} };
    const result = settings.beforeSend(event) as { title: string };
    expect(result.title).toBe('{"url":"<url>","next":"v"}');
  });

  it('terminator class stops URL at JSON/HTML delimiters: , ; ) } ] when no quote follows', async () => {
    const settings = await loadInitialised();
    const event = {
      title: 'URLs: https://a.example/x,https://b.example/y;https://c.example/z)trailing',
      context: {},
    };
    const result = settings.beforeSend(event) as { title: string };
    expect(result.title).toBe('URLs: <url>,<url>;<url>)trailing');
  });

  it('masks Unicode-aware email addresses (Cyrillic, Greek, German umlaut, Punycode IDN)', async () => {
    const settings = await loadInitialised();
    const event = {
      context: {
        cyrillic: 'алиса@пример.рф',
        greek: 'γιαννης@παράδειγμα.gr',
        umlaut: 'user@münchen.de',
        punycode: 'user@xn--mnchen-3ya.de',
      },
    };
    const result = settings.beforeSend(event) as {
      context: { cyrillic: string; greek: string; umlaut: string; punycode: string };
    };
    expect(result.context.cyrillic).toBe('<email>');
    expect(result.context.greek).toBe('<email>');
    expect(result.context.umlaut).toBe('<email>');
    expect(result.context.punycode).toBe('<email>');
  });

  it('masks emails with Punycode TLDs (.xn--p1ai = .рф, .xn--80akhbyknj4f = .москва) without trailing leak', async () => {
    const settings = await loadInitialised();
    const event = {
      context: {
        rf: 'user@example.xn--p1ai',
        moscow: 'user@example.xn--80akhbyknj4f',
        yandexRf: 'admin@yandex.xn--p1ai',
      },
    };
    const result = settings.beforeSend(event) as {
      context: { rf: string; moscow: string; yandexRf: string };
    };
    expect(result.context.rf).toBe('<email>');
    expect(result.context.moscow).toBe('<email>');
    expect(result.context.yandexRf).toBe('<email>');
    const json = JSON.stringify(result);
    expect(json).not.toContain('--p1ai');
    expect(json).not.toContain('--80akhbyknj4f');
  });

  it('preserves :line:col suffix on stack-frame strings (getReport@File.js:42:5)', async () => {
    const settings = await loadInitialised();
    const event = { title: 'getReport@File.js:42:5', context: {} };
    const result = settings.beforeSend(event) as { title: string };
    expect(result.title).toMatch(/:42:5$/);
    expect(result.title.endsWith(':42:5')).toBe(true);
  });

  it('masks Polar license keys (XXXX-XXXX-XXXX-XXXX format)', async () => {
    const settings = await loadInitialised();
    const event = {
      context: {
        key: 'ABCD-1234-EF56-7890',
        msg: 'activated with key ABCD-1234-EF56-7890 on device',
      },
    };
    const result = settings.beforeSend(event) as { context: { key: string; msg: string } };
    expect(result.context.key).toBe('[REDACTED:license]');
    expect(result.context.msg).toBe('activated with key [REDACTED:license] on device');
  });

  it('does NOT mask UUID-formatted strings (8-4-4-4-12 segments)', async () => {
    const settings = await loadInitialised();
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    const event = { context: { id: uuid }, title: `request id: ${uuid}` };
    const result = settings.beforeSend(event) as { context: { id: string }; title: string };
    expect(result.context.id).toBe(uuid);
    expect(result.title).toBe(`request id: ${uuid}`);
  });

  it('masks URLs inside error backtrace strings (event.payload.backtrace)', async () => {
    const settings = await loadInitialised();
    const event = {
      payload: {
        backtrace: [
          {
            file: 'chrome-extension://abcdefghijklmnop/assets/popup.js',
            function: 'fetchMail',
            line: 42,
            sourceCode: 'await fetch("https://api.mailshade.org/v1/inbox?u=alice@example.com")',
          },
        ],
      },
      context: {},
    };
    const result = settings.beforeSend(event) as {
      payload: { backtrace: { file: string; sourceCode: string; line: number }[] };
    };
    const frame = result.payload.backtrace[0]!;
    expect(frame.file).toBe('<url>');
    expect(frame.sourceCode).not.toContain('mailshade.org');
    expect(frame.sourceCode).not.toContain('alice@example.com');
    expect(frame.sourceCode).toContain('<url>');
    expect(frame.line).toBe(42);
  });
});
