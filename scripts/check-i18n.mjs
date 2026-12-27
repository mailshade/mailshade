#!/usr/bin/env node
/* global console, process */
/**
 * check-i18n — gate on five i18n invariants:
 *
 *   1. Every `t('key')` / `getMessage('key')` reference in src/ exists
 *      in every locale's messages.json (no missing keys).
 *   2. No locale ships keys that the source no longer references
 *      (no unused keys — dead strings rot translations).
 *   3. Every locale carries the FULL set of keys present in `en`
 *      (10-locale coverage). Placeholders ($N$) preserved byte-for-byte
 *      against the en source.
 *   4. User-selectable theme and report-range values are not left as the
 *      exact English source text in a non-English catalog.
 *
 * Exit 0 on success with a per-locale summary; exit 1 listing every
 * violation otherwise.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const LOCALES_DIR = join(SRC, 'public', '_locales');

const T_RX = /\bt\(\s*['"`]([a-zA-Z0-9_.]+)['"`]\s*[,)]/g;
const GM_RX = /\bgetMessage\(\s*['"`]([a-zA-Z0-9_.]+)['"`]/g;

// Locales required by phase1-w4-t1. Order matches docs/i18n-audit.md.
const REQUIRED_LOCALES = ['en', 'ru', 'es', 'de', 'fr', 'pt_BR', 'ja', 'zh_CN', 'it', 'ko'];
const REQUIRED_TRANSLATED_KEYS = [
  'theme_auto',
  'theme_light',
  'theme_dark',
  'range_last_7_days',
  'range_last_30_days',
  'range_last_90_days',
  'range_all',
];

// Some keys are referenced indirectly (lookup tables that map an enum
// → message id, like CLIENT_LABELS or LEVELS in Blocking.tsx) and would
// look "unused" to a static scan even though they are alive. Keep this
// allowlist tiny and explicit — every entry must point at a real call
// site below.
const DYNAMIC_KEY_PREFIXES = [
  // LEVELS in Blocking.tsx — used by t(lvl.key) where lvl.key is
  // 'settings_agg_strict' | 'settings_agg_balanced' | 'settings_agg_permissive'.
  'settings_agg_',
];
const DYNAMIC_KEY_EXACT = new Set([
  // CLIENT_LABEL_KEYS in ClientName.tsx maps every supported ClientId to one
  // exact message key. Keep this list exact so a stale client_* translation
  // cannot hide behind a broad prefix.
  'client_gmail',
  'client_outlook',
  'client_office365',
  'client_superhuman',
  'client_yahoo',
  'client_protonmail',
  // Manifest-referenced keys (Chromium reads them via __MSG_*__).
  'appName',
  'extName',
  'extDescription',
  'commandOpenPopup',
  'commandOpenReport',
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(p);
  }
  return out;
}

function lineOf(text, idx) {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function collectRefs() {
  const refs = new Map(); // key -> Array<{file,line}>
  for (const file of walk(SRC)) {
    const text = readFileSync(file, 'utf8');
    for (const rx of [T_RX, GM_RX]) {
      rx.lastIndex = 0;
      let m;
      while ((m = rx.exec(text))) {
        const list = refs.get(m[1]) ?? [];
        list.push({ file: relative(ROOT, file), line: lineOf(text, m.index) });
        refs.set(m[1], list);
      }
    }
  }
  return refs;
}

function loadLocale(name) {
  const p = join(LOCALES_DIR, name, 'messages.json');
  if (!existsSync(p)) {
    return { path: p, json: null, error: 'missing file' };
  }
  try {
    const json = JSON.parse(readFileSync(p, 'utf8'));
    return { path: p, json, error: null };
  } catch (err) {
    return { path: p, json: null, error: err.message };
  }
}

function placeholderTokens(entry) {
  // Match $N$ tokens (e.g. $SENDER$, $COUNT$) the Chromium i18n parser
  // routes to chrome.i18n.getMessage substitutions. Per-entry.
  if (!entry || typeof entry.message !== 'string') return new Set();
  const out = new Set();
  const rx = /\$[A-Z0-9_]+\$/g;
  let m;
  while ((m = rx.exec(entry.message))) out.add(m[0]);
  return out;
}

function isDynamic(key) {
  if (DYNAMIC_KEY_EXACT.has(key)) return true;
  return DYNAMIC_KEY_PREFIXES.some((p) => key.startsWith(p));
}

function main() {
  const refs = collectRefs();
  const referencedKeys = new Set(refs.keys());

  // Load every locale.
  const locales = new Map();
  let fatal = false;
  for (const name of REQUIRED_LOCALES) {
    const loaded = loadLocale(name);
    if (loaded.error || !loaded.json) {
      console.error(`check:i18n FAIL — locale ${name}: ${loaded.error}`);
      fatal = true;
      continue;
    }
    locales.set(name, loaded.json);
  }
  if (fatal) {
    process.exit(1);
  }

  const en = locales.get('en');
  const enKeys = new Set(Object.keys(en));

  // 1. Every referenced key must exist in every locale.
  const missing = []; // {locale, key, file, line}
  for (const [key, sites] of refs) {
    for (const [locale, json] of locales) {
      if (!json[key]) {
        for (const s of sites) missing.push({ locale, key, ...s });
      }
    }
  }

  // 2. Every key in en must exist in every other locale (coverage).
  const incomplete = []; // {locale, key}
  for (const key of enKeys) {
    for (const [locale, json] of locales) {
      if (locale === 'en') continue;
      if (!json[key]) incomplete.push({ locale, key });
    }
  }

  // 3. Unused keys — keys present in any locale but referenced nowhere.
  const unused = []; // {locale, key}
  for (const [locale, json] of locales) {
    for (const key of Object.keys(json)) {
      if (!referencedKeys.has(key) && !isDynamic(key)) {
        unused.push({ locale, key });
      }
    }
  }

  // 4. Placeholder integrity — every $N$ in en must appear in the same
  //    key for every other locale.
  const placeholderDrift = []; // {locale, key, missing, extra}
  for (const key of enKeys) {
    const enTokens = placeholderTokens(en[key]);
    if (enTokens.size === 0) continue;
    for (const [locale, json] of locales) {
      if (locale === 'en') continue;
      const entry = json[key];
      if (!entry) continue;
      const got = placeholderTokens(entry);
      const missingTokens = [...enTokens].filter((tok) => !got.has(tok));
      const extra = [...got].filter((tok) => !enTokens.has(tok));
      if (missingTokens.length || extra.length) {
        placeholderDrift.push({ locale, key, missing: missingTokens, extra });
      }
    }
  }

  // 5. These visible choices were the source of localization regressions:
  // parity alone cannot detect a catalog that simply copied the English UI.
  const untranslatedChoices = []; // {locale, key, message}
  for (const key of REQUIRED_TRANSLATED_KEYS) {
    const english = en[key]?.message;
    if (typeof english !== 'string') continue;
    for (const [locale, json] of locales) {
      if (locale === 'en') continue;
      const message = json[key]?.message;
      if (message === english) untranslatedChoices.push({ locale, key, message });
    }
  }

  let failed = false;

  if (missing.length) {
    failed = true;
    const byLocale = new Map();
    for (const m of missing) {
      const list = byLocale.get(m.locale) ?? [];
      list.push(m);
      byLocale.set(m.locale, list);
    }
    for (const [locale, items] of byLocale) {
      console.error(`MISSING [${locale}] ${items.length} reference(s):`);
      for (const item of items.slice(0, 20)) {
        console.error(`  ${item.key}  (${item.file}:${item.line})`);
      }
      if (items.length > 20) console.error(`  …and ${items.length - 20} more.`);
    }
  }

  if (incomplete.length) {
    failed = true;
    const byLocale = new Map();
    for (const i of incomplete) {
      const list = byLocale.get(i.locale) ?? [];
      list.push(i);
      byLocale.set(i.locale, list);
    }
    for (const [locale, items] of byLocale) {
      console.error(`COVERAGE [${locale}] ${items.length} key(s) absent (present in en):`);
      for (const item of items.slice(0, 20)) console.error(`  ${item.key}`);
      if (items.length > 20) console.error(`  …and ${items.length - 20} more.`);
    }
  }

  if (unused.length) {
    failed = true;
    // Collapse — only show the key once (typically present in every locale).
    const keysOnce = new Map();
    for (const u of unused) {
      const set = keysOnce.get(u.key) ?? new Set();
      set.add(u.locale);
      keysOnce.set(u.key, set);
    }
    console.error(
      `UNUSED ${keysOnce.size} key(s) (present in locale files, not referenced in src/):`,
    );
    let n = 0;
    for (const [key, locs] of keysOnce) {
      console.error(`  ${key}  (in ${[...locs].join(',')})`);
      if (++n >= 40) {
        console.error(`  …and ${keysOnce.size - 40} more.`);
        break;
      }
    }
  }

  if (placeholderDrift.length) {
    failed = true;
    console.error(`PLACEHOLDER DRIFT — $N$ tokens differ from en:`);
    for (const d of placeholderDrift.slice(0, 20)) {
      console.error(
        `  [${d.locale}] ${d.key}  missing=${d.missing.join(',') || '-'}  extra=${d.extra.join(',') || '-'}`,
      );
    }
    if (placeholderDrift.length > 20) {
      console.error(`  …and ${placeholderDrift.length - 20} more.`);
    }
  }

  if (untranslatedChoices.length) {
    failed = true;
    console.error('UNTRANSLATED CHOICES — non-English catalog matches en exactly:');
    for (const item of untranslatedChoices) {
      console.error(`  [${item.locale}] ${item.key} = ${JSON.stringify(item.message)}`);
    }
  }

  if (failed) {
    console.error('check:i18n FAIL');
    process.exit(1);
  }

  console.log(
    `check:i18n OK — ${refs.size} referenced keys × ${REQUIRED_LOCALES.length} locales (${enKeys.size} keys per locale)`,
  );
}

main();
