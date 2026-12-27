import { useMemo } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetI18nForTests,
  activateLocale,
  getActiveLocale,
  getI18nRevision,
  getLocale,
  initializeI18n,
  resolveSupportedLocale,
  t,
} from '../i18n';
import { useT } from '../i18n-react';
import { DEFAULT_SETTINGS } from '../../core/settings';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface TestCatalogEntry {
  message: string;
  placeholders?: Record<string, { content: string }>;
}

type TestCatalog = Record<string, TestCatalogEntry>;
type StorageListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
) => void;

const catalogs: Record<'en' | 'ja' | 'ru', TestCatalog> = {
  en: {
    probe: { message: 'English' },
    numeric: { message: 'Hello $1', placeholders: { 1: { content: '$1' } } },
    named: {
      message: '$N$ pixels from $VENDOR$',
      placeholders: { N: { content: '$1' }, VENDOR: { content: '$2' } },
    },
  },
  ja: {
    probe: { message: '日本語' },
    numeric: { message: 'こんにちは $1', placeholders: { 1: { content: '$1' } } },
    named: {
      message: '$VENDOR$ から $N$ 個',
      placeholders: { N: { content: '$1' }, VENDOR: { content: '$2' } },
    },
  },
  ru: {
    probe: { message: 'Русский' },
    numeric: { message: 'Привет, $1', placeholders: { 1: { content: '$1' } } },
    named: {
      message: '$N$ пикселей от $VENDOR$',
      placeholders: { N: { content: '$1' }, VENDOR: { content: '$2' } },
    },
  },
};

// Keep fixture-only keys dynamic so the production i18n static scanner does
// not mistake them for shipped message references.
const PROBE_KEY = 'probe';
const NUMERIC_KEY = 'numeric';
const NAMED_KEY = 'named';

function response(catalog: TestCatalog): Response {
  return {
    ok: true,
    status: 200,
    json: async () => catalog,
  } as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let browserLanguage = 'en-US';
let browserMessageLocale = 'en';
let storedLocale: typeof DEFAULT_SETTINGS.locale = 'auto';
let storageListeners: Set<StorageListener>;
let fetchMock: ReturnType<typeof vi.fn>;

function localeFromUrl(input: string): keyof typeof catalogs {
  const match = /_locales\/([^/]+)\/messages\.json$/.exec(input);
  const locale = match?.[1];
  if (locale === 'en' || locale === 'ja' || locale === 'ru') return locale;
  throw new Error(`unexpected test locale URL: ${input}`);
}

beforeEach(() => {
  storageListeners = new Set();
  fetchMock = vi.fn(async (input: string) => response(catalogs[localeFromUrl(input)]));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('chrome', {
    i18n: {
      getUILanguage: () => browserLanguage,
      getMessage: (key: string) => (key === '@@ui_locale' ? browserMessageLocale : `chrome:${key}`),
    },
    runtime: {
      getURL: (path: string) => `chrome-extension://test/${path}`,
    },
    storage: {
      sync: {
        get: vi.fn(async () => ({
          'mailshade.settings': { ...DEFAULT_SETTINGS, locale: storedLocale },
        })),
      },
      onChanged: {
        addListener: (listener: StorageListener) => storageListeners.add(listener),
        removeListener: (listener: StorageListener) => storageListeners.delete(listener),
      },
    },
  });
});

afterEach(() => {
  __resetI18nForTests();
  document.documentElement.lang = 'en';
  document.documentElement.dir = 'ltr';
  vi.unstubAllGlobals();
  browserLanguage = 'en-US';
  browserMessageLocale = 'en';
  storedLocale = 'auto';
});

describe('runtime i18n', () => {
  it('resolves only catalogs actually bundled by Mailshade', () => {
    expect(resolveSupportedLocale('pt-BR')).toBe('pt_BR');
    expect(resolveSupportedLocale('zh-Hans-CN')).toBe('zh_CN');
    expect(resolveSupportedLocale('ja-JP')).toBe('ja');
    expect(resolveSupportedLocale('he-IL')).toBe('en');
    expect(resolveSupportedLocale('hi-IN')).toBe('en');
  });

  it('preserves a supported browser region for Intl formatting in Auto mode', async () => {
    browserLanguage = 'en-GB';

    await initializeI18n({ syncDocument: true });

    expect(getActiveLocale()).toBe('en');
    expect(getLocale()).toBe('en-GB');
    expect(document.documentElement.lang).toBe('en');

    browserLanguage = 'hi-IN';
    expect(getLocale()).toBe('en');
  });

  it('uses Chrome’s effective message catalog when it differs from the browser UI language', async () => {
    browserLanguage = 'en-US';
    browserMessageLocale = 'ru';

    await initializeI18n({ syncDocument: true });

    expect(getActiveLocale()).toBe('ru');
    expect(getLocale()).toBe('ru');
    expect(t(PROBE_KEY)).toBe('Русский');
    expect(document.documentElement.lang).toBe('ru');
  });

  it.each(['he-IL', 'hi-IN'])(
    'marks Auto-mode UI as the effective English catalog for unsupported %s',
    async (unsupportedLanguage) => {
      browserLanguage = unsupportedLanguage;

      await initializeI18n({ syncDocument: true });

      expect(getActiveLocale()).toBe('en');
      expect(getLocale()).toBe('en');
      expect(t(PROBE_KEY)).toBe('English');
      expect(document.documentElement.lang).toBe('en');
      expect(document.documentElement.dir).toBe('ltr');
    },
  );

  it('loads a selected catalog, caches it, and substitutes numeric and named placeholders', async () => {
    await activateLocale('ja');
    expect(t(PROBE_KEY)).toBe('日本語');
    expect(t(NUMERIC_KEY, 'Danila')).toBe('こんにちは Danila');
    expect(t(NAMED_KEY, ['3', 'Mailchimp'])).toBe('Mailchimp から 3 個');

    await activateLocale('ja');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the latest locale when an older fetch resolves last', async () => {
    const ja = deferred<Response>();
    const ru = deferred<Response>();
    fetchMock.mockImplementation((input: string) => {
      const locale = localeFromUrl(input);
      if (locale === 'ja') return ja.promise;
      if (locale === 'ru') return ru.promise;
      return Promise.resolve(response(catalogs.en));
    });

    const first = activateLocale('ja');
    const second = activateLocale('ru');
    ru.resolve(response(catalogs.ru));
    await second;
    ja.resolve(response(catalogs.ja));
    await first;

    expect(getActiveLocale()).toBe('ru');
    expect(t(PROBE_KEY)).toBe('Русский');
  });

  it('does not replace a working catalog when a new catalog fails to load', async () => {
    await activateLocale('en');
    const before = getI18nRevision();
    fetchMock.mockImplementation(async (input: string) => {
      if (localeFromUrl(input) === 'ja') throw new Error('temporary fetch failure');
      return response(catalogs.en);
    });

    await expect(activateLocale('ja')).rejects.toThrow('temporary fetch failure');
    expect(getActiveLocale()).toBe('en');
    expect(getI18nRevision()).toBe(before);
    expect(t(PROBE_KEY)).toBe('English');
  });

  it('initializes from Settings.locale and follows storage changes and reset', async () => {
    storedLocale = 'ja';
    await initializeI18n({ syncDocument: true });
    expect(t(PROBE_KEY)).toBe('日本語');
    expect(document.documentElement.lang).toBe('ja');

    for (const listener of storageListeners) {
      listener(
        {
          'mailshade.settings': {
            newValue: { ...DEFAULT_SETTINGS, locale: 'ru' },
          },
        },
        'sync',
      );
    }
    await vi.waitFor(() => expect(t(PROBE_KEY)).toBe('Русский'));
    expect(document.documentElement.lang).toBe('ru');

    browserLanguage = 'en-US';
    for (const listener of storageListeners) {
      listener({ 'mailshade.settings': { newValue: undefined } }, 'sync');
    }
    await vi.waitFor(() => expect(t(PROBE_KEY)).toBe('English'));
    expect(document.documentElement.lang).toBe('en');
  });

  it('does not let an older initial storage read overwrite a newer storage event', async () => {
    const settingsRead = deferred<Record<string, unknown>>();
    const ruCatalog = deferred<Response>();
    vi.mocked(chrome.storage.sync.get).mockImplementation(async () => settingsRead.promise);
    fetchMock.mockImplementation((input: string) => {
      const locale = localeFromUrl(input);
      if (locale === 'ru') return ruCatalog.promise;
      return Promise.resolve(response(catalogs[locale]));
    });

    const initialization = initializeI18n({ syncDocument: true });
    for (const listener of storageListeners) {
      listener(
        {
          'mailshade.settings': {
            newValue: { ...DEFAULT_SETTINGS, locale: 'ru' },
          },
        },
        'sync',
      );
    }
    settingsRead.resolve({
      'mailshade.settings': { ...DEFAULT_SETTINGS, locale: 'ja' },
    });
    ruCatalog.resolve(response(catalogs.ru));

    await initialization;
    expect(getActiveLocale()).toBe('ru');
    expect(t(PROBE_KEY)).toBe('Русский');
  });

  it('follows a newer storage event while the initial catalog request is pending', async () => {
    storedLocale = 'ja';
    const jaCatalog = deferred<Response>();
    const ruCatalog = deferred<Response>();
    fetchMock.mockImplementation((input: string) => {
      const locale = localeFromUrl(input);
      if (locale === 'ja') return jaCatalog.promise;
      if (locale === 'ru') return ruCatalog.promise;
      return Promise.resolve(response(catalogs.en));
    });

    const initialization = initializeI18n({ syncDocument: true });
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/_locales/ja/')),
    );
    for (const listener of storageListeners) {
      listener(
        {
          'mailshade.settings': {
            newValue: { ...DEFAULT_SETTINGS, locale: 'ru' },
          },
        },
        'sync',
      );
    }

    jaCatalog.reject(new Error('stale ja request failed'));
    ruCatalog.resolve(response(catalogs.ru));
    await initialization;

    expect(getActiveLocale()).toBe('ru');
    expect(t(PROBE_KEY)).toBe('Русский');
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/_locales/en/'));
  });

  it('allows initialization to be retried after selected and fallback catalogs both fail', async () => {
    storedLocale = 'ja';
    fetchMock.mockRejectedValueOnce(new Error('ja unavailable'));
    fetchMock.mockRejectedValueOnce(new Error('en unavailable'));

    await expect(initializeI18n()).rejects.toThrow('en unavailable');
    await expect(initializeI18n()).resolves.toBe('ja');
    expect(t(PROBE_KEY)).toBe('日本語');
  });

  it('rerenders React memoized copy when the runtime locale changes', async () => {
    await activateLocale('en');
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root: Root;

    function Probe() {
      const translate = useT();
      const copy = useMemo(() => translate('probe'), [translate]);
      return <span>{copy}</span>;
    }

    await act(async () => {
      root = createRoot(container);
      root.render(<Probe />);
    });
    expect(container.textContent).toBe('English');

    await act(async () => {
      await activateLocale('ru');
    });
    expect(container.textContent).toBe('Русский');

    act(() => root!.unmount());
    container.remove();
  });
});
