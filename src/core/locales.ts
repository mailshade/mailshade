/**
 * Locales with complete message catalogs bundled in the extension.
 *
 * Keep this list as the single source of truth for Settings.locale, the
 * runtime locale loader, and the language picker.
 */
export const SUPPORTED_LOCALES = [
  'en',
  'ru',
  'es',
  'de',
  'fr',
  'pt_BR',
  'ja',
  'zh_CN',
  'it',
  'ko',
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type LocalePreference = SupportedLocale | 'auto';

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === 'auto' || isSupportedLocale(value);
}
