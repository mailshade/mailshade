/**
 * i18n — locale-coverage smoke test.
 *
 * For each locale shipped under src/public/_locales/ we:
 *   1. Mock chrome.i18n.getMessage with the locale's messages.json so
 *      the t() wrapper picks the target translation instead of the en
 *      fallback.
 *   2. Render a representative popup string (`empty_today_message`).
 *   3. Assert the rendered string is non-empty and contains no
 *      `{{key}}` debug fallback marker (which t() emits when a key is
 *      missing).
 *
 * If a translator drops a key from a locale, this test fails before
 * the surface degrades to gibberish in QA.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyDocumentLocale, formatRelativeDays, t, getLocale } from '../i18n';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const LOCALES_DIR = join(ROOT, 'src', 'public', '_locales');

interface MessageEntry {
  message: string;
  placeholders?: Record<string, { content: string; example?: string }>;
}
type LocaleData = Record<string, MessageEntry>;

const CANONICAL_CLIENT_BRANDS = {
  client_gmail: 'Gmail',
  client_outlook: 'Outlook',
  client_office365: 'Microsoft 365',
  client_superhuman: 'Superhuman Mail',
  client_yahoo: 'Yahoo Mail',
  client_protonmail: 'Proton Mail',
} as const;

function loadLocale(locale: string): LocaleData {
  return JSON.parse(readFileSync(join(LOCALES_DIR, locale, 'messages.json'), 'utf8')) as LocaleData;
}

function listLocales(): string[] {
  return readdirSync(LOCALES_DIR).filter((name) => statSync(join(LOCALES_DIR, name)).isDirectory());
}

// Mimic Chromium's substitution behaviour for $1/$N$ placeholders so the
// smoke test asserts on the real path through chrome.i18n.getMessage.
function applyPlaceholders(entry: MessageEntry, subs: string[]): string {
  let out = entry.message;
  if (entry.placeholders) {
    for (const [name, def] of Object.entries(entry.placeholders)) {
      const idxMatch = /^\$(\d+)$/.exec(def.content);
      if (!idxMatch || !idxMatch[1]) continue;
      const idx = parseInt(idxMatch[1], 10) - 1;
      const value = subs[idx] ?? '';
      // Replace $NAME$ token (e.g. $VENDOR$, $1$, $N$) globally.
      out = out.split(`$${name}$`).join(value);
    }
  }
  // Numeric $1, $2 substitutions for entries without explicit placeholders.
  for (let i = 0; i < subs.length; i++) {
    out = out.split(`$${i + 1}`).join(subs[i]);
  }
  return out;
}

function stubChromeForLocale(locale: string, data: LocaleData) {
  vi.stubGlobal('chrome', {
    i18n: {
      getMessage(key: string, subs?: string | string[]): string {
        const entry = data[key];
        if (!entry) return '';
        const arr = Array.isArray(subs) ? subs : subs ? [subs] : [];
        return applyPlaceholders(entry, arr);
      },
      getUILanguage: () => locale.replace('_', '-'),
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.lang = 'en';
  document.documentElement.dir = 'ltr';
});

describe('i18n locale-coverage', () => {
  const locales = listLocales();

  it('ships all 10 required locales', () => {
    const required = ['en', 'ru', 'es', 'de', 'fr', 'pt_BR', 'ja', 'zh_CN', 'it', 'ko'];
    for (const loc of required) {
      expect(locales).toContain(loc);
    }
  });

  it.each(['en', 'ru', 'es', 'de', 'fr', 'pt_BR', 'ja', 'zh_CN', 'it', 'ko'])(
    'renders representative popup strings in %s without the {{key}} fallback',
    (locale) => {
      const data = loadLocale(locale);
      stubChromeForLocale(locale, data);
      const PROBE_KEYS = [
        'empty_today_message',
        'kpi_trackers_blocked',
        'settings_label',
        'review_prompt_title',
        'review_prompt_body',
        'review_prompt_leave',
        'review_prompt_later',
        'review_prompt_never',
      ];
      for (const key of PROBE_KEYS) {
        const rendered = t(key);
        expect(rendered, `${locale}:${key} must render`).not.toBe('');
        expect(rendered, `${locale}:${key} must not be missing-key fallback`).not.toMatch(
          /^\{\{[a-zA-Z0-9_.]+\}\}$/,
        );
        expect(rendered.length).toBeGreaterThan(0);
      }
      // Non-en locales must NOT all collapse to the en string.
      if (locale !== 'en') {
        const enData = loadLocale('en');
        const localeProbe = data['empty_today_message']?.message;
        const enProbe = enData['empty_today_message']?.message;
        expect(localeProbe, `${locale} must have empty_today_message`).toBeDefined();
        expect(
          localeProbe,
          `${locale} should ship a translated empty_today_message, not the en fallback`,
        ).not.toBe(enProbe);
      }
    },
  );

  it('preserves $N$ placeholders byte-for-byte across all locales', () => {
    const en = loadLocale('en');
    const placeholderKeys = Object.entries(en)
      .filter(([, v]) => /\$[A-Z0-9_]+\$/.test(v.message))
      .map(([k]) => k);
    expect(placeholderKeys.length).toBeGreaterThan(0);
    for (const locale of ['ru', 'es', 'de', 'fr', 'pt_BR', 'ja', 'zh_CN', 'it', 'ko']) {
      const data = loadLocale(locale);
      for (const key of placeholderKeys) {
        const enMsg = en[key]?.message ?? '';
        const locMsg = data[key]?.message ?? '';
        const enTokens = new Set(enMsg.match(/\$[A-Z0-9_]+\$/g) ?? []);
        const locTokens = new Set(locMsg.match(/\$[A-Z0-9_]+\$/g) ?? []);
        expect(locTokens, `${locale}:${key} placeholder set must match en`).toEqual(enTokens);
      }
    }
  });

  it.each(['en', 'ru', 'es', 'de', 'fr', 'pt_BR', 'ja', 'zh_CN', 'it', 'ko'])(
    'keeps official mail-client product names canonical in %s',
    (locale) => {
      const data = loadLocale(locale);
      for (const [key, expected] of Object.entries(CANONICAL_CLIENT_BRANDS)) {
        expect(data[key]?.message, `${locale}:${key}`).toBe(expected);
      }
    },
  );

  it('getLocale() returns the stubbed UI language', () => {
    stubChromeForLocale('ja', loadLocale('ja'));
    expect(getLocale()).toBe('ja');
  });

  it.each([
    ['en', 1, 'in 1 day'],
    ['en', 2, 'in 2 days'],
    ['ru', 1, 'через 1 день'],
    ['ru', 2, 'через 2 дня'],
    ['ru', 5, 'через 5 дней'],
  ] as const)(
    'formats remaining days with locale plural rules: %s %s',
    (locale, days, expected) => {
      stubChromeForLocale(locale, loadLocale(locale));
      expect(formatRelativeDays(days)).toBe(expected);
    },
  );

  it('uses the polite form consistently in Russian billing and license copy', () => {
    const ru = loadLocale('ru');

    expect(ru['pricing_checkout_error']?.message).toContain('Попробуйте');
    expect(ru['upgrade_paid_account_note']?.message).toContain('вы указали');
    expect(ru['billing_manage_fallback']?.message).toContain('Используйте');
    expect(ru['upgrade_restore_body']?.message).toContain('Используйте');

    for (const key of [
      'pricing_checkout_error',
      'upgrade_paid_account_note',
      'billing_manage_fallback',
      'upgrade_restore_body',
    ]) {
      expect(ru[key]?.message, key).not.toMatch(
        /(?:^|\s)(?:ты|попробуй|используй)(?=$|[\s,.!?])/iu,
      );
    }
  });

  it('applies a bundled language and falls back to English for unsupported locales', () => {
    applyDocumentLocale('pt_BR');
    expect(document.documentElement.lang).toBe('pt-BR');
    expect(document.documentElement.dir).toBe('ltr');

    applyDocumentLocale('zh-Hans-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.documentElement.dir).toBe('ltr');

    applyDocumentLocale('he-IL');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');

    applyDocumentLocale('hi-IN');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
  });
});
