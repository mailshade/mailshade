/**
 * Runtime i18n engine.
 *
 * chrome.i18n only follows Chrome's UI language. Mailshade also exposes an
 * explicit language preference, so selected catalogs are loaded from the
 * packaged `_locales` directory and rendered locally. This module must stay
 * React-free: it is shared by the vanilla popup and every content script.
 */

import {
  isLocalePreference,
  isSupportedLocale,
  type LocalePreference,
  type SupportedLocale,
} from '../core/locales';
import { DEFAULT_SETTINGS, getSettings, SETTINGS_STORAGE_KEY } from '../core/settings';

interface MessagePlaceholder {
  content: string;
}

interface MessageEntry {
  message: string;
  placeholders?: Record<string, MessagePlaceholder>;
}

type MessageCatalog = Record<string, MessageEntry>;
type I18nListener = () => void;

export interface InitializeI18nOptions {
  /**
   * Owned extension pages should synchronize html[lang]/html[dir]. Content
   * scripts must leave the host page's document metadata untouched.
   */
  syncDocument?: boolean;
  /**
   * Listen directly to sync-storage locale changes. Options disables this
   * because its React settings controller coordinates storage events with
   * optimistic locale writes; every other surface uses the default live mode.
   */
  live?: boolean;
}

const listeners = new Set<I18nListener>();
const catalogCache = new Map<SupportedLocale, Promise<MessageCatalog>>();

let activeCatalog: MessageCatalog | null = null;
let activeLocale: SupportedLocale = 'en';
let activePreference: LocalePreference = 'auto';
let initialized = false;
let syncOwnedDocument = false;
let revision = 0;
let activationRequest = 0;
let latestActivationPromise: Promise<SupportedLocale> | null = null;
let initializationPromise: Promise<SupportedLocale> | null = null;
let storageListenerInstalled = false;
let storageListener:
  | ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
  | null = null;

function browserUiLanguage(): string {
  try {
    return chrome.i18n.getUILanguage();
  } catch {
    return 'en';
  }
}

/**
 * Locale Chrome actually selected for this extension's packaged messages.
 *
 * getUILanguage() is the browser UI preference, but it is not guaranteed to
 * equal the catalog used by chrome.i18n.getMessage(). Headless Chromium, for
 * example, can report en-US there while resolving this extension's messages
 * from ru. Auto mode must follow the effective message catalog so Mailshade's
 * runtime-loaded copy never disagrees with Chrome-owned extension strings.
 */
function browserMessageLocale(): string {
  try {
    return chrome.i18n.getMessage('@@ui_locale') || browserUiLanguage();
  } catch {
    return browserUiLanguage();
  }
}

/**
 * Resolve a browser language or stored preference to a catalog that is
 * actually bundled by Mailshade. Unsupported languages use English.
 */
export function resolveSupportedLocale(locale: string): SupportedLocale {
  if (isSupportedLocale(locale)) return locale;

  const normalized = locale.replaceAll('_', '-').toLowerCase();
  if (normalized === 'pt-br') return 'pt_BR';
  if (
    normalized === 'zh-cn' ||
    normalized === 'zh-sg' ||
    normalized === 'zh-hans' ||
    normalized.startsWith('zh-hans-')
  ) {
    return 'zh_CN';
  }

  const base = normalized.split('-')[0];
  return isSupportedLocale(base) ? base : 'en';
}

function localeForPreference(preference: LocalePreference): SupportedLocale {
  return preference === 'auto' ? resolveSupportedLocale(browserMessageLocale()) : preference;
}

export function localeToLanguageTag(locale: SupportedLocale): string {
  if (locale === 'pt_BR') return 'pt-BR';
  if (locale === 'zh_CN') return 'zh-CN';
  return locale;
}

export function getActiveLocale(): SupportedLocale {
  return initialized ? activeLocale : resolveSupportedLocale(browserMessageLocale());
}

function canonicalLanguageTag(locale: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(locale.replaceAll('_', '-'))[0];
  } catch {
    return undefined;
  }
}

function browserLocaleMatchesCatalog(
  browserLocale: string,
  catalogLocale: SupportedLocale,
): boolean {
  if (resolveSupportedLocale(browserLocale) !== catalogLocale) return false;
  // resolveSupportedLocale intentionally uses English as the fallback for
  // every unsupported browser language. Only preserve an English region when
  // the browser language itself is actually English.
  if (catalogLocale !== 'en') return true;
  return browserLocale.toLowerCase().split('-')[0] === 'en';
}

/**
 * Current locale for Intl constructors. In Auto mode, retain a supported
 * browser region such as en-GB or es-MX even though both use the base catalog.
 * If that browser language fell back to the English catalog (for example
 * zh-TW), format with the selected catalog instead of mixing languages.
 */
export function getLocale(): string {
  const catalogLocale = getActiveLocale();
  if (!initialized || activePreference === 'auto') {
    const browserLocale = canonicalLanguageTag(browserUiLanguage());
    if (browserLocale && browserLocaleMatchesCatalog(browserLocale, catalogLocale)) {
      return browserLocale;
    }
  }
  return localeToLanguageTag(catalogLocale);
}

function runtimeUrl(path: string): string {
  try {
    return chrome.runtime.getURL(path);
  } catch {
    return `/${path.replace(/^\/+/, '')}`;
  }
}

function isMessageCatalog(value: unknown): value is MessageCatalog {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every(
    (entry) =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      typeof (entry as Partial<MessageEntry>).message === 'string',
  );
}

function loadCatalog(locale: SupportedLocale): Promise<MessageCatalog> {
  const cached = catalogCache.get(locale);
  if (cached) return cached;

  const pending = fetch(runtimeUrl(`_locales/${locale}/messages.json`))
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`catalog ${locale} returned HTTP ${response.status}`);
      }
      const catalog: unknown = await response.json();
      if (!isMessageCatalog(catalog)) {
        throw new Error(`catalog ${locale} has an invalid shape`);
      }
      return catalog;
    })
    .catch((error: unknown) => {
      // A transient extension-resource failure must be retryable.
      catalogCache.delete(locale);
      throw error;
    });

  catalogCache.set(locale, pending);
  return pending;
}

function notifyListeners(): void {
  for (const listener of [...listeners]) listener();
}

export function subscribeI18n(listener: I18nListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getI18nRevision(): number {
  return revision;
}

/**
 * Activate a stored or optimistic locale preference.
 *
 * Catalog loading completes before shared state changes. The request counter
 * prevents a slow earlier fetch (for example ja) from repainting over a later
 * selection (for example ru).
 */
export function activateLocale(preference: LocalePreference): Promise<SupportedLocale> {
  const request = ++activationRequest;
  const locale = localeForPreference(preference);
  const pending = loadCatalog(locale).then((catalog) => {
    if (request !== activationRequest) return activeLocale;

    const changed =
      !initialized ||
      activeLocale !== locale ||
      activePreference !== preference ||
      activeCatalog !== catalog;
    activeCatalog = catalog;
    activeLocale = locale;
    activePreference = preference;
    initialized = true;

    if (syncOwnedDocument && typeof document !== 'undefined') {
      applyDocumentLocale(locale);
    }
    if (changed) {
      revision += 1;
      notifyListeners();
    }
    return locale;
  });
  latestActivationPromise = pending;
  return pending;
}

async function waitForLatestActivation(
  initial: Promise<SupportedLocale>,
): Promise<SupportedLocale> {
  let pending = initial;
  while (true) {
    try {
      const locale = await pending;
      if (latestActivationPromise !== pending && latestActivationPromise) {
        pending = latestActivationPromise;
        continue;
      }
      return locale;
    } catch (error) {
      if (latestActivationPromise !== pending && latestActivationPromise) {
        pending = latestActivationPromise;
        continue;
      }
      throw error;
    }
  }
}

function installStorageListener(): void {
  if (storageListenerInstalled) return;
  if (typeof chrome === 'undefined') return;
  const onChanged = chrome.storage?.onChanged;
  if (!onChanged?.addListener) return;

  storageListener = (changes, areaName) => {
    if (areaName !== 'sync') return;
    const change = changes[SETTINGS_STORAGE_KEY];
    if (!change) return;

    const nextSettings = change.newValue as { locale?: unknown } | undefined;
    const nextPreference = nextSettings?.locale ?? DEFAULT_SETTINGS.locale;
    if (!isLocalePreference(nextPreference)) return;
    void activateLocale(nextPreference).catch((error: unknown) => {
      console.warn('[i18n] Failed to apply changed locale', error);
    });
  };
  onChanged.addListener(storageListener);
  storageListenerInstalled = true;
}

/**
 * Initialize the selected catalog before a surface's first render.
 */
export function initializeI18n(options: InitializeI18nOptions = {}): Promise<SupportedLocale> {
  syncOwnedDocument ||= options.syncDocument === true;
  if (options.live !== false) installStorageListener();

  if (!initializationPromise) {
    const requestAtStart = activationRequest;
    const attempt = getSettings()
      .catch(() => DEFAULT_SETTINGS)
      .then((settings) => {
        // A storage event or optimistic selection that landed while the
        // initial read was pending is newer and must win.
        if (activationRequest !== requestAtStart) {
          return latestActivationPromise
            ? waitForLatestActivation(latestActivationPromise)
            : activeLocale;
        }
        return waitForLatestActivation(activateLocale(settings.locale));
      })
      .catch(async (error: unknown) => {
        console.warn('[i18n] Failed to initialize selected locale', error);
        if (initialized) return activeLocale;
        // English is the manifest default and the safest packaged fallback.
        return waitForLatestActivation(activateLocale('en'));
      });
    initializationPromise = attempt.catch((error: unknown) => {
      // Keep a completely failed initialization retryable. Individual failed
      // catalog requests are already removed from catalogCache.
      initializationPromise = null;
      throw error;
    });
  }
  return initializationPromise;
}

function substitutionArray(substitutions?: string | string[]): string[] {
  if (substitutions === undefined) return [];
  return Array.isArray(substitutions) ? substitutions : [substitutions];
}

function replaceAllCaseInsensitive(source: string, token: string, value: string): string {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return source.replace(new RegExp(escaped, 'gi'), () => value);
}

function renderCatalogMessage(entry: MessageEntry, substitutions?: string | string[]): string {
  const values = substitutionArray(substitutions);
  let message = entry.message;

  for (const [name, placeholder] of Object.entries(entry.placeholders ?? {})) {
    const content = placeholder.content.replace(/\$(\d+)/g, (_match, index: string) => {
      return values[Number(index) - 1] ?? '';
    });
    message = replaceAllCaseInsensitive(message, `$${name}$`, content);
  }

  message = message.replace(/\$(\d+)/g, (_match, index: string) => {
    return values[Number(index) - 1] ?? '';
  });
  return message.replace(/\$\$/g, '$');
}

/**
 * Get a localized message. Once a runtime catalog is active, missing keys are
 * deliberately visible instead of silently mixing in Chrome's UI language.
 */
export function t(key: string, substitutions?: string | string[]): string {
  const entry = activeCatalog?.[key];
  const message = entry
    ? renderCatalogMessage(entry, substitutions)
    : activeCatalog
      ? ''
      : chrome.i18n.getMessage(key, substitutions);

  if (!message) {
    if (import.meta.env.DEV) {
      console.warn(`[i18n] Missing key: ${key}`);
    }
    return `{{${key}}}`;
  }
  return message;
}

export interface LocaleAttributes {
  lang: string;
  dir: 'ltr' | 'rtl';
}

/**
 * All currently bundled catalogs are LTR. Unsupported locales resolve to the
 * English manifest fallback instead of falsely marking the document.
 */
function documentLocale(locale: string): LocaleAttributes {
  return { lang: localeToLanguageTag(resolveSupportedLocale(locale)), dir: 'ltr' };
}

/**
 * Language metadata for extension-owned copy embedded in a host page.
 *
 * Unlike `applyDocumentLocale`, this is read-only so content-script widgets
 * can mark their own host without mutating the mail provider's document.
 */
export function getLocaleAttributes(locale: string = getActiveLocale()): LocaleAttributes {
  return documentLocale(locale);
}

export function applyDocumentLocale(locale: string = getActiveLocale()): void {
  const resolved = getLocaleAttributes(locale);
  document.documentElement.lang = resolved.lang;
  document.documentElement.dir = resolved.dir;
}

/**
 * Locale endonym for the language picker, generated by the platform rather
 * than duplicated as hard-coded UI copy.
 */
export function formatLocaleDisplayName(locale: SupportedLocale): string {
  const tag = localeToLanguageTag(locale);
  try {
    return new Intl.DisplayNames([tag], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/**
 * Keep an owned page's tab title in sync with runtime locale changes.
 */
export function bindDocumentTitle(resolveTitle: () => string): () => void {
  const apply = () => {
    if (typeof document !== 'undefined') document.title = resolveTitle();
  };
  apply();
  return subscribeI18n(apply);
}

export function pluralize(
  count: number,
  keys: { zero?: string; one: string; two?: string; few?: string; many?: string; other: string },
): string {
  const rule = new Intl.PluralRules(getLocale()).select(count);
  const key = keys[rule] ?? keys.other;
  return t(key, [String(count)]);
}

export function formatDate(
  date: number | Date,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
): string {
  return new Intl.DateTimeFormat(getLocale(), options).format(date);
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(getLocale(), options).format(value);
}

export function formatList(
  items: string[],
  type: 'conjunction' | 'disjunction' = 'conjunction',
): string {
  return new Intl.ListFormat(getLocale(), { style: 'long', type }).format(items);
}

export function formatRelativeTime(date: number | Date): string {
  const now = Date.now();
  const target = typeof date === 'number' ? date : date.getTime();
  const diffSec = Math.round((target - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' });
  const ranges: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 60 * 60 * 24 * 365],
    ['month', 60 * 60 * 24 * 30],
    ['week', 60 * 60 * 24 * 7],
    ['day', 60 * 60 * 24],
    ['hour', 60 * 60],
    ['minute', 60],
    ['second', 1],
  ];

  for (const [unit, secondsPerUnit] of ranges) {
    if (Math.abs(diffSec) >= secondsPerUnit || unit === 'second') {
      return rtf.format(Math.round(diffSec / secondsPerUnit), unit);
    }
  }
  return rtf.format(0, 'second');
}

/**
 * Localized future day phrase (for example, "in 1 day" / "через 2 дня").
 * Keeping the unit inside Intl.RelativeTimeFormat avoids hand-built
 * "day(s)" copy and applies each locale's plural categories automatically.
 */
export function formatRelativeDays(days: number): string {
  const wholeDays = Math.max(0, Math.ceil(days));
  return new Intl.RelativeTimeFormat(getLocale(), { numeric: 'always' }).format(wholeDays, 'day');
}

/**
 * Test-only state reset. Production callers never need to tear down a locale
 * engine because each extension page/content world owns its module instance.
 */
export function __resetI18nForTests(): void {
  if (storageListenerInstalled && storageListener) {
    try {
      chrome.storage?.onChanged?.removeListener(storageListener);
    } catch {
      // Test harness may already have removed chrome.
    }
  }
  listeners.clear();
  catalogCache.clear();
  activeCatalog = null;
  activeLocale = 'en';
  activePreference = 'auto';
  initialized = false;
  syncOwnedDocument = false;
  revision = 0;
  activationRequest = 0;
  latestActivationPromise = null;
  initializationPromise = null;
  storageListenerInstalled = false;
  storageListener = null;
}
