# i18n audit — phase1-w4-t1

## Scope

This pass elevates `react/jsx-no-literals` to `error`, routes every JSX
text literal through `t('key')`, and extends the locale set from 2 →
**10** locales:

`en, ru, es, de, fr, pt_BR, ja, zh_CN, it, ko`

(per EXTENSIONS_PLAYBOOK §7).

## Status

- `pnpm lint` — exits 0 with `react/jsx-no-literals: error` (no warn
  escape hatch in `eslint.config.js`). Test files are excluded with an
  override block since they intentionally render literal fixtures.
- `node scripts/check-i18n.mjs` — exits 0. 195 referenced keys × 10
  locales × 204 keys per locale. Three integrity checks:
  1. every `t(key)` / `getMessage(key)` reference in `src/` exists in
     every locale,
  2. every key in any locale is referenced from `src/` (no dead
     translations; allowlist limited to `client_*`, `settings_agg_*`,
     `appName` — all reached via dynamic lookup),
  3. every `$N$` placeholder in `en` is preserved byte-for-byte in
     every other locale.
- `vitest src/utils/__tests__/i18n.test.ts` — 13 cases, including a
  per-locale rendering check that stubs `chrome.i18n.getMessage` with
  each locale's `messages.json` and asserts a representative popup
  string ships in the target language (not the `en` fallback) and
  contains no `{{key}}` debug marker.

## Translation method

Run on **2026-05-22** with Claude Opus 4.7 (`claude-opus-4-7` / 1M ctx
— the model running this worker). Each non-en `_locales/<lang>/messages.json`
was authored in a single pass off the canonical `en/messages.json`,
preserving every `$N$` / `$VAR$` placeholder block byte-for-byte.

The locale files are the source of truth; updates are made directly
against `src/public/_locales/<lang>/messages.json` and verified with
`node scripts/check-i18n.mjs` (the canonical CI gate — see Status
above for the three integrity checks).

### Reproducible prompt template

To regenerate or revise a translation for one key, use the following
prompt against Claude Opus 4.7 (`claude-opus-4-7` / 1M ctx):

```
You are translating Chromium MV3 `_locales/<lang>/messages.json` for
the Mailshade extension (a tracker-blocker for Gmail / Outlook /
Superhuman / Yahoo / ProtonMail).

Source key:  <key>
Source en:   "<en.message>"
Placeholders to preserve byte-for-byte (do NOT translate, do NOT
reorder, do NOT add spaces around `$…$`): <list e.g. $N$, $L$, $VENDOR$>

Target locale: <ru|es|de|fr|pt_BR|ja|zh_CN|it|ko>

Constraints:
- Match the tone of a privacy-focused product (calm, informative).
- Keep the same length envelope (UI is tight — popup is 360px wide).
- Honour capitalisation conventions of the target locale (German nouns
  cap'd; Japanese / Chinese / Korean lowercase by default; Romance
  languages sentence case).
- Output JUST the translated string, no quotes, no commentary.
```

Apply the returned string directly into the relevant key under
`src/public/_locales/<locale>/messages.json`, then:

```
node scripts/check-i18n.mjs
pnpm test src/utils/__tests__/i18n.test.ts
```

## git diff summary (from `git diff --stat`)

```
 eslint.config.js                               |  14 +
 scripts/check-i18n.mjs                         | 217 +++++-
 src/entrypoints/onboarding/App.tsx             |  45 +-
 src/entrypoints/options/App.tsx                | 127 ++--
 src/entrypoints/options/__tests__/App.test.tsx |  11 +-
 src/entrypoints/options/sections/Privacy.tsx   |  35 +-
 src/entrypoints/options/sections/Senders.tsx   |  78 ++-
 src/entrypoints/report/App.tsx                 |  99 ++-
 src/public/_locales/en/messages.json           |  76 +-
 src/public/_locales/ru/messages.json           | 920 ++++++++++++++++++-------
 8 new locale dirs: src/public/_locales/{es,de,fr,pt_BR,ja,zh_CN,it,ko}/messages.json
```

Per-locale byte weight (built artifact, `pnpm build`):

| locale | bytes (messages.json) |
| ------ | --------------------- |
| en     | 16.72 kB              |
| ru     | 23.84 kB              |
| es     | 19.49 kB              |
| de     | 19.38 kB              |
| fr     | 19.89 kB              |
| pt_BR  | 19.51 kB              |
| it     | 19.19 kB              |
| ja     | 21.33 kB              |
| zh_CN  | 18.50 kB              |
| ko     | 20.29 kB              |

Chrome reads `_locales/<lang>/messages.json` from disk at runtime, so
the popup / report / content bundles are **not** affected by the extra
nine locale files — they sit alongside the unpacked extension, not
inside any Vite chunk.

## Removed unused keys (cleanup in this pass)

Pre-audit `en` had 22 keys with no `t()` / `getMessage()` reference.
Deleted in this pass (kept ones reachable via dynamic lookup, namely
`client_*` and `settings_agg_*`, which the check script allowlists):

```
appDescription, popupTitle, free_tier_limit_notice, last_detection,
license_active, license_expired, license_grace_period_expired,
license_offline_fallback, license_revalidating, onboarding_finish_cta,
senders_empty_blocked, senders_empty_whitelist, trial_days_left
```

Re-running `node scripts/check-i18n.mjs` after deletion confirmed
0 unused keys.

## Added keys (new UI surfaces)

24 keys covering UI primitives wired in this task — see
`docs/ui-primitives.md` for the call sites.

```
empty_no_events_7d_title, empty_no_events_7d_body,
empty_no_senders_title, empty_no_senders_whitelist_body,
empty_no_senders_blocked_body,
tooltip_kpi_blocked, tooltip_kpi_senders,
tooltip_kpi_link_trackers, tooltip_kpi_vs_prev,
skeleton_kpi_loading, skeleton_chart_loading, skeleton_table_loading,
toast_dismiss_label, toast_wipe_success, toast_wipe_error,
toast_sender_whitelisted, toast_sender_blocked,
toast_onboarding_clients_enabled, toast_onboarding_finish_error,
confirm_wipe_title, confirm_wipe_body,
confirm_sender_remove_title, confirm_sender_remove_body,
confirm_cancel_label
```
