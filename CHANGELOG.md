# Changelog

All notable changes to Mailshade are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [v1.2.16]

### Usability

- count the optional review invitation when its heading comes into view
- return keyboard focus to the popup heading after closing the invitation
- clarify in the English Chrome listing that protection applies to supported webmail

## [v1.2.12] - 2026-12-01

### Billing

- show available regional prices when paying with Polar
- ask before continuing in USD if the regional price becomes unavailable

## [v1.2.11] - 2026-11-30

### Fixes

- resume the same checkout after an interrupted request and focus its open tab in the current browser session
- keep the original payment provider with each checkout so purchases can be activated after a provider change

## [v1.2.6] - 2026-10-28

### Usability

- use language-aware hyphenation for long popup KPI labels
- use consistent formal German in onboarding and the optional review request
- restore localized inbox-marker and link-warning examples to all ten Store galleries, alongside the connected popup, report and onboarding
- clarify the rolling seven-day report in Spanish and Italian Store descriptions

### Release status

- supersedes the unsubmitted 1.2.5 Store draft after independent SEO/ASO and SMM review; the already published 1.2.5 source archive remains immutable

## [v1.2.5] - 2026-10-27

### Usability

- explain when inbox protection is still inactive after a permission denial and let the user return directly to client selection
- show three practical first-use steps after inbox access is granted
- use neutral, optional review requests without assuming a positive experience, in all ten interface languages
- provide localized Chrome Web Store screenshots of the real popup, reports and client-selection interface in all ten supported languages

## [v1.2.3] - 2026-09-04

### Fixes

- include the verified public Polar organization in reproducible production builds so Pro license activation, restore and revalidation can reach Polar
- reject production builds with missing organization configuration or non-production billing endpoints
- exercise licensing in the extracted release ZIP without overriding its organization or activation handler
- preserve verified Founders display metadata when the same active license is revalidated without optional product metadata; never inherit an old expiry or lifetime entitlement

### Usability

- show Mailshade Shield's ad-blocking state in the popup, separately from tracker protection, with a shortcut to its settings
- verify the current inbox's permission and enabled browser rules before reporting Shield enabled; distinguish unavailable or inactive states
- translate the new status and controls into all ten supported interface languages
- wrap long localized KPI labels and trial text without clipping cards or overlapping the upgrade button

### Release quality

- carry forward accepted external QA with explicit untested client and paid-provider scenarios
- align the documented Node.js minimum with the existing frozen tooling and mark obsolete deployment instructions historical

## [v1.2.2] - 2026-08-27

### Privacy and compliance

- disclose the fixed 14-day local recovery/export grace to fresh installs before inbox access and once to existing profiles upgraded from 1.2.0 or earlier
- keep the Free report visibly limited to seven days, state that retained recovery history is not sent to Mailshade, and persist acknowledgement locally
- use direct-200 canonical privacy, terms, and refund URLs in Store listing copy

## [v1.2.1] - 2026-08-27

### Fixes

- harden retention and extension UI (47db1f5)

## [v1.2.0] - 2026-08-24

### Features

- add Mailshade Shield as an opt-in, network-only webmail ad blocker that is independent from email tracking protection
- scope a pinned tracker-excluded ad-server list to the six explicitly enabled and locally permitted mail clients without requesting access to other sites
- add a separate default-off action that DOM-neutralizes only high-confidence, directly delivered unknown pixels in an opened message while keeping provider proxies detection-only
- expose suspected-pixel delivery and detected-versus-DOM-neutralized outcomes in local activity and append-only CSV export fields

### Quality

- keep every Shield ruleset disabled by default, exclude main-frame navigation, and fail open for advertising without changing tracker protection
- verify source provenance, six symmetric packaged rulesets, settings migration, permission changes, UI accessibility, and the exact packed extension
- keep unknown-pixel action independent from detection sensitivity and ad blocking, preserve sender/domain allowlists, retain original resource URLs only in an isolated-world WeakMap, and make no claim that MutationObserver prevented an already-started request

## [v1.1.0] - 2026-08-17

### Features

- protect direct and Gmail-proxied tracking pixels with the same source-backed, path-aware rule catalog while preserving ordinary and same-vendor images
- detect and attribute trackers independently across multiple expanded messages in Gmail, Outlook, Microsoft 365, Yahoo Mail, Proton Mail, and Superhuman
- intercept supported tracking-link gestures at document start, including modified and middle clicks in message frames, without opening duplicate warnings
- record evidence kind, confidence, and actual outcome separately so reports and exports distinguish blocked, detected, suspected, and user-continued events

### Fixes

- replace broad domain and raw-prefix blocking with 87 sourced endpoint rules, strict path boundaries, scoped initiators, and adversarial benign controls
- remove false-positive redirect matches, recursively unwrap supported nested links, and fail closed on ambiguous MailerLite and malformed encoded destinations
- make enabled-client runtime repair reload at most once after durable authorization, navigation, document-generation, and tab-state checks
- keep dismissed message banners dismissed for the current occurrence and preserve per-message sender, thread, and tracker attribution
- neutralize spreadsheet-formula payloads in CSV exports and separate heuristic pixel suspicions from confirmed tracker totals
- remove the no-longer-needed optional `webNavigation` permission

### Quality

- add real-Chrome coverage for Gmail proxy filtering, early Proton iframe interception, runtime registration repair, link gestures, and the exact packed extension
- add an independently sourced, hash-bound comparison methodology with fail-closed package, artifact, privacy, reporting, and superiority-claim gates

## [v1.0.8] - 2026-08-17

### Release status

- superseded by v1.1.0 before publication; no v1.0.8 package became the current-public Chrome Web Store release

## [v1.0.7] - 2026-08-12

### Features

- recognize previously unknown opaque email redirects with a conservative local structural classifier instead of adding one brand-specific rule at a time
- show a privacy-preserving active-inbox connection status and perform one guarded self-repair for an enabled, persistently permitted mail tab

### Fixes

- distinguish decoded, known opaque, and possible opaque redirects so the warning never invents a direct destination or counts a heuristic result as a confirmed tracker
- replace the misleading green zero-result state with neutral wording and explain Proton image-proxy limitations when its inbox is active
- clarify that the report client filter selects historical event sources

### Quality

- add adversarial redirect-shape, modal-mode, event-accounting, content-runtime probe, tab-repair, popup-state, and ten-locale coverage

## [v1.0.6] - 2026-08-08

### Features

- ship tester fixes and localized review prompt (b439b90)

### Documentation

- reconcile launch status and runbooks (#22) (9ec4999)

### Chores

- bump chrome-launcher from 1.2.0 to 1.2.1 (#9) (3c934cf)

## [v1.0.5] - 2026-08-02

### Tests

- normalize document locale assertion (e108409)

## [v1.0.4] - 2026-08-02

### Features

- refresh Chrome Web Store listing (3ea080b)

### Fixes

- remove client brands from metadata (2ad37d9)
- add canonical URLs to hub pages (1f1d02c)
- keep deploy gate compatible before store refresh (b4127c5)
- match Yahoo legacy inbox message ids (d5a273e)
- harden mail client adapters and locale handling (c329afd)

### Documentation

- record Chrome Web Store operating authority (a737eb0)

## [v1.0.3] - 2026-07-27

### Features

- add a persistent runtime language picker for all ten bundled locales across Options, Report, Onboarding, Popup, and in-page mail-client UI
- add production MV3 fixture coverage for Outlook consumer, Microsoft 365, Superhuman, Yahoo Mail, and Proton Mail

### Fixes

- render translated theme and report-period choices as regular accessible DOM controls and apply theme changes immediately
- preserve official mail-client product names across locales, page translation, and bidirectional layouts
- serialize settings mutations and prevent stale async writes or locale loads from overwriting newer user choices
- keep mail-client controls synchronized with profile-local Chrome permission changes without a page reload
- make history/all-data deletion wait for earlier event, settings, onboarding, and license writes while bounding billing and license network calls
- serialize license and checkout intents so late network responses cannot restore a deactivated key or delete a newer pending checkout
- preserve the current trial or paid entitlement when a manually entered key is rejected, and require an exact active paid key before completing checkout
- keep license removal and natural entitlement expiry synchronized across already-open extension and mail-client surfaces
- refresh open popup and report views immediately after new blocked events, history deletion, or full privacy deletion
- keep passive license reads non-initializing so privacy deletion cannot silently recreate a trial
- synchronize document language metadata with the catalog actually bundled and selected by Mailshade
- split Chrome Web Store upload and publish into receipt-bound phases with an explicit manual Dashboard review gate

### Quality

- add runtime-i18n race, placeholder, storage, React, vanilla-popup, persistence, and cross-surface tests
- validate the repository manifest-to-Dashboard permission, host, privacy, certification, and distribution contract before release

## [v1.0.2] - 2026-07-15

### Fixes

- avoid tracker load wait in onboarding e2e (c58a6eb)

## [v1.0.1] - 2026-07-14

### Features

- harden privacy attribution and release pipeline (c39e450)

### Fixes

- accept pnpm source archive separator (a88fb4e)
- tab-onUpdated fallback + boot catch-up injection (7e246c3)

### Documentation

- paste-ready CWS dashboard fill guide for v1.0 submit (727936c)

### Other

- debug: verbose injectIntoOpenTabs logging for live Chrome 148 debugging (ef797dc)

## [v1.0.0] - 2026-06-01

First public launch.

### Features (since v0.1.0)

- **Stable content-script teardown across five content bundles and six supported clients** — `setupAdapter()` / `teardownAdapter()` helper in `src/content/clients/base.ts` retains MutationObserver + interval handles and disconnects them as one lifecycle, eliminating handle accumulation on SPA navigations (especially Superhuman's grid observer).
- **Setup-incomplete UX hints** — toolbar action shows an amber `!` badge + "Setup incomplete" title, popup renders a "Set up Mailshade →" CTA, and Options → Mail clients shows an inline warning banner whenever no email client is enabled. All three surfaces share `hasAnyClientEnabled(settings)` and recompute on `chrome.storage.onChanged`.
- **Options page opens in a full tab** — `options_ui.open_in_tab: true` (re-attached after WXT manifest generation via the `build:manifestGenerated` hook) so the 9-section settings UI is no longer cramped into the `chrome://extensions` modal.
- **Onboarding rebrand: "Open Gmail" → "Open inbox"** — last onboarding step now opens whichever inbox the user just granted permission for (Gmail / Outlook / Office 365 / Superhuman / Yahoo / ProtonMail).

### Fixes (since v0.1.0)

- **Webhook hardening** — `applyBillingCors` now echoes back only `https://mailshade.org` and `chrome-extension://<id>` (instead of `*`), in-memory sliding-window rate limiter (10 req/min/IP) gates `/billing/checkout`, `/billing/activate`, `/billing/portal`, `console.error` logs only `err.message` (no Polar response bodies), and `normalizeCheckoutId` validates against `UUID_RE`.
- **Extension messaging** — `billing:checkout`/`billing:portal` reject messages from non-`chrome-extension://` senders; `billing:activate` accepts only from the `https://mailshade.org/upgrade-success` content script bridge; `validateLicense` guarded by `if (!result.key) return { ok: false, error: 'missing-key' }` to prevent SW crash on edge case.
- **Hawk license-key scrubber** — `maskString` now also masks Polar license keys in the `XXXX-XXXX-XXXX-XXXX` format → `[REDACTED:license]` while leaving plain UUIDs untouched.
- **CI hardening** — `ci.yml` sets `permissions: contents: read` and pins `pnpm/action-setup@v4` to `version: 9.15.0`; Dependabot config added for `github-actions` + `npm` ecosystems; `scripts/preflight-launch.sh` reads version from `package.json` instead of the hard-coded `0.1.0` zip name; `scripts/deploy.sh` rsync loop uses an argv array instead of `eval`.
- **i18n: 13 new keys × 10 locales** — `onboarding_step_waiting_permission`, `onboarding_clients_permission_waiting`, `onboarding_open_inbox_cta` (rebrand), `badge_setup_incomplete_title`, `clients_setup_incomplete_hint`, `popup_setup_incomplete_cta`, etc.

### Operator decisions (since v0.1.0)

- Discord de-scoped from submit gate. The replacement DoD is "≥ 5 install confirmations through any community channel (CWS reviews / GitHub Discussions / Discord) within 14 days of going live" — phase3-w1 no longer blocks on Discord server creation or member count.
- CWS developer account ($5) confirmed already paid under `[operator email withheld]` (Developer Group ID `d3e667ee-…`); skip the registration step in `phase3-launch-playbook.md` step 11.

### Dead code removed (since v0.1.0)

- Duplicate `ClientAdapter` interface in `src/core/types.ts` (the live copy lives in `src/content/injector.ts`).
- `upsertSenderStat` + `DAY_MS` from `src/core/db.ts` — exported but never called in production; the real write path is `reportEngine.ts:recordEvent` inside a Dexie transaction.

## [v0.1.0] - 2026-05-22

Initial pre-launch snapshot. Phase 0 + Phase 1 deliverables landed across phases `phase0-w1`, `phase1-w1`, `phase1-w2`, `phase1-w3`, `phase1-w4`. The version tag itself will be created by `scripts/release.sh` on first release.

### Features

- **Landing site, infra, legal pages, and Hawk error masker** (`phase0-w1`) — `scripts/deploy.sh` ships `apps/webhook/` to `auth.mailshade.org` (Docker image build → load on VPS → docker compose), nginx configs for `mailshade.org` + `auth.mailshade.org` with certbot-managed TLS, privacy / terms / impressum pages, and a Hawk transport wrapper that strips PII (emails, hostnames, message subjects) before any error report leaves the extension.
- **WXT scaffold + Declarative Net Request + tracker database** (`phase1-w1`) — Manifest V3 extension built with WXT (Chrome / Edge / Firefox channels), `rules/pixels.json` + `rules/links.json` DNR rules, IndexedDB-backed tracker store (Dexie) with `BlockedRequest` schema, popup + report React surfaces.
- **Six supported mail clients + popup + report dashboard** (`phase1-w2`) — Content scripts for Gmail / Outlook Web / Office 365 / Superhuman / Yahoo / ProtonMail with sender extraction + pixel attribution, popup showing "today / 7d / 30d" counts, full report page with Recharts time-series + per-sender breakdown + CSV export.
- **Link unwrapper, onboarding, Polar webhook, licensing, options page** (`phase1-w3`) — `linkUnwrapper.ts` with 35 tracker patterns + click-interceptor link-warning modal across all 5 hosts; 4-step onboarding flow with per-client `chrome.permissions.request`; `apps/webhook/` Polar HMAC webhook receiver with file-locked founder counter (cap 1000 @ $19) at `/polar/webhook` and `/polar/founder-quota`; Polar `/v1` license validate client + 7-day grace cache + feature gate (`isPro` / `reportHistoryDays` / `topSendersLimit` / sender + domain whitelists); 9-section options page (General / Clients / Blocking / Senders[Pro] / Domains[Pro] / Reports / Privacy / Upgrade / About).
- **i18n (10 locales), production landing polish, Playwright e2e, store assets, deploy gate** (`phase1-w4`) — `check-i18n.mjs` enforces parity across en/ru/de/es/fr/it/ja/ko/pt-BR/zh-CN; site/ landing rewritten for production with Lighthouse CI gate (Perf ≥ 0.90, A11y ≥ 0.95) via `scripts/check-lighthouse.mjs --url`; Playwright e2e suite (14 specs — popup, report, link-warning, contextmenu-resolver, options-whitelist, onboarding, …); store-listing artefacts (5 PNG @ 1280×800 + `marketing/store-listing.md` + `marketing/privacy-practices.md`) gated by `scripts/check-store-listing.mjs`; live `scripts/post-deploy-smoke.sh` smoke runner with 11 PASS / 0 SKIP steps including live-URL Lighthouse check.

### Fixes

- ESLint v9 flat config now covers `scripts/**/*.{mjs,js}` with Node globals (root cause: `--ext` is a no-op under flat config). `pnpm lint` restored to exit 0.
- `tests/e2e/contextmenu-resolver.spec.ts` de-flaked: fresh `launchPersistentContext` per test + iterative `chrome.tabs.query` + probe loop replacing the single-tab race. `--repeat-each=3` and 3 consecutive full-suite runs all 14/14 green.
- `linkInterceptor.onOpenDirectly` now emits `chrome.runtime.sendMessage({type:'toast:show', variant:'link-opened-directly', payload:{originalHost, unwrappedHost}})` after navigating; producer side wired so the toast asserted in the Playwright spec has a real source.

### Build

- WXT auto-syncs `manifest.version` from `package.json` (verified `pnpm build` → `.output/chrome-mv3/manifest.json` .version equals package.json .version).
- `vite.esbuild.charset = 'ascii'` in `wxt.config.ts` to keep the Dexie `"￿"` range sentinel out of the bundle (Chromium's `IsStringUTF8` rejects non-character code points even when bytes are valid UTF-8).

### CI

- `.github/workflows/ci.yml` runs lint + typecheck + unit + e2e + build + store-assets gate + landing Lighthouse on every PR. Tag-triggered release pipeline (this version) lives in `.github/workflows/release.yml`.
