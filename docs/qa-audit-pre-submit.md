# Pre-submit QA Audit — bug_hunter checklist

This is the project-specific audit the `bug_hunter` agent (per the
`EXTENSIONS_PLAYBOOK` "QA-audit pattern") runs against a candidate build
before Chrome Web Store submission. The agent reads this file; the
harness automates the execution.

Scope: **what the bug-hunter checks**, **how it checks it**, and **what
must hold for the launch tag to be cuttable**. The 6×5 client matrix
(`docs/qa-matrix-results.md`) is the _coverage_ gate; this file is the
_regression_ gate.

Order matters — sections gate each other (a build that fails (a) is not
worth scanning further).

## a. Tracker-blocking smoke (Gmail)

**What to check.** A fresh build of `.output/chrome-mv3/` actually
blocks a known tracker request in Gmail and emits exactly one
`BlockedEvent` row in IndexedDB within 2 s of the inbox loading a
marketing message.

**How.**

1. `pnpm build` → manifest sanity check exits 0 (see `verify-build`
   inline in the worker prompt, §"Browser extension verification" /
   "Manifest sanity check").
2. `pnpm test:e2e -- tests/e2e/extension-load.spec.ts` — loads the
   unpacked build, navigates a fixture page that fetches a known pixel
   from `src/data/pixels.json`, asserts one row in `mailshade.events`.
3. Cross-check the row's `kind === 'pixel'`, `tracker` matches one of
   the bundled rulesets, `at` is within the last 2000 ms of the page
   load.

**Pass criterion.** Exit 0 from `pnpm test:e2e -- extension-load`. The
DNR ruleset list (`src/data/rules/*.json`) is not empty.

**Failure mode to flag.** If the spec passes but no rule matched, the
ruleset registration silently failed at SW boot (check
`background.ts` `enableAllBundledRulesets()` ordering).

## b. DOM-shape regression per adapter

**What to check.** Each of the 5 client adapters (`gmail`, `outlook`,
`superhuman`, `yahoo`, `protonmail`) still parses its representative
fixture. A regression here is the leading indicator of a Gmail / Outlook
UI redesign breaking the eye-icon insertion.

**How.**

1. `pnpm test -- src/content/clients/__tests__/` — runs the 5
   adapter suites against `tests/fixtures/*-inbox.html`.
2. Confirm each adapter exposes the 5-method `ClientAdapter` interface
   (`findEmailRows`, `insertEyeIndicator`, `findOpenedEmail`,
   `insertOpenedBanner`, `resolveSenderFromPoint`).
3. The contextmenu resolver e2e (`tests/e2e/contextmenu-resolver.spec.ts`)
   exercises Gmail's `resolveSenderFromPoint` on a real DOM; the other 4
   clients ship Vitest coverage only and the cell is documented as
   `blocked-by-creds` in `qa-matrix-results.md`.

**Pass criterion.** All adapter suites green.

**Failure mode to flag.** A green adapter test with `findEmailRows()
returning []` on the live client = stale fixture. The fixture must be
regenerated against a fresh inbox capture, NOT the adapter logic
loosened.

## c. Onboarding gating

**What to check.** The first-run flow blocks the popup / report until
the user has gone through `Welcome → Permissions → Clients → Done`.
Skipping is impossible. `firstRunCompletedAt` is durably persisted to
`chrome.storage.local`. Opt-in for at least Gmail records the
`https://mail.google.com/*` permission grant via `chrome.permissions.request`.

**How.**

1. `pnpm test:e2e -- tests/e2e/onboarding-flow.spec.ts` — covers the
   happy path.
2. `pnpm test:e2e -- tests/e2e/install-onboarding-gmail.spec.ts` —
   covers install → Gmail opt-in → content-script eye-icon insertion.
3. Visually confirm the welcome screen renders in `ru` locale by
   booting the persistent context with `--lang=ru-RU`.

**Pass criterion.** Both specs exit 0. The `chrome.permissions.request`
mock recorded exactly `['https://mail.google.com/*']` (no over-request
of `<all_urls>`).

**Failure mode to flag.** Any spec passing without `firstRunCompletedAt`
being written = onboarding can be skipped via deep-link to `popup.html`,
a privacy violation (we'd start collecting before consent).

## d. License-key edge cases

**What to check.** `LicenseKeyInput` handles the full state graph:
`idle → loading → valid / invalid / revoked / network-error`. Revoked
license forces a downgrade UI immediately; `network-error` leaves the
user's existing license intact (no soft-bricking due to a transient
404).

**How.**

1. `pnpm test -- src/ui/components/__tests__/LicenseKeyInput.test.tsx` —
   6+ cases covering each terminal state.
2. `pnpm test:e2e -- tests/e2e/license-key-activation.spec.ts` —
   real Options page, selective intercept on `license:activate`.
3. `pnpm test:e2e -- tests/e2e/checkout-auto-activation.spec.ts` —
   first-party success page passes `checkout_id` through the
   content-script bridge, the extension exchanges it with its pending
   local activation token, and stores Pro in the installed extension.
4. Manual: open Options → Upgrade tab → paste obviously invalid key
   (`xxxx`) → expect "Invalid key" inline error within ~1 s. Paste a
   revoked key → expect downgrade banner. Disconnect network → paste
   any key → expect "Could not reach license server" with retry CTA.

**Pass criterion.** All 4 transition outcomes have a unit test, the
revoked-state writes `license:{revoked:true}` to storage (so the SW
flips Pro features off on next read), and the checkout success page can
activate without asking the buyer to copy a key manually.

**Failure mode to flag.** `network-error` state that _clears_ the
existing license = users with a paid key get logged out by a flaky DNS
lookup. Must keep the prior `LicenseState` on transient errors.

## d2. Checkout route edge smoke

**What to check.** A checkout feature is not shipped until both public
edges are reachable: the static success page on `mailshade.org` and the
auth checkout/activation routes on `auth.mailshade.org`. A healthy
container alone is not enough; nginx can still return 404 for a new
route.

**How.**

1. `bash scripts/post-deploy-smoke.sh --skip-webhook` after deploy.
2. Confirm the smoke includes:
   - `mailshade.org/upgrade-success/?checkout_id=<uuid>` → 200 and the
     page references `/assets/upgrade-success.js`.
   - `mailshade.org/assets/upgrade-success.js` → 200 and contains the
     `mailshade:auto-activate` message contract.
   - `auth.mailshade.org/polar/checkout-license?checkout_id=bad` → 400,
     not nginx 404.
   - `auth.mailshade.org/billing/checkout` with malformed JSON → 400,
     not nginx 404.
   - `auth.mailshade.org/billing/activate` with malformed JSON → 400,
     not nginx 404.
   - `auth.mailshade.org/billing/portal` with malformed license JSON →
     400, not nginx 404.

**Pass criterion.** All six public URLs pass through TLS/nginx with the
expected status/body, and the same deployed build has already passed
`tests/e2e/checkout-auto-activation.spec.ts`.

**Failure mode to flag.** Container-local curl succeeds but public curl
returns 404 or serves a page without `upgrade-success.js`. That means the
nginx/static deploy path, not the Hono app, is the broken layer.

## e. i18n smoke — ru locale renders

**What to check.** The 10-locale set ships at parity. No raw English
literal leaks into the rendered UI in `ru`. (English literals in
non-translated keys _are_ allowed if `useT()` returns the English
fallback — what we hunt is hardcoded `<span>Settings</span>` that
ignores the locale.)

**How.**

1. `pnpm check:i18n` — exits 0; reports zero missing keys, zero unused
   keys, zero placeholder drift across the 10 locales.
2. `pnpm test -- src/__tests__/locale-coverage.test.ts` — 13 cases.
3. Boot the persistent extension context with `--lang=ru-RU` and
   eyeball popup + Options for English leakage (or run a Playwright
   spec that grep-asserts a small set of pinned ru keys on each main
   surface).

**Pass criterion.** `pnpm check:i18n` exit 0 + all 10 locale files have
the same key set as `en`.

**Failure mode to flag.** A new feature ships English strings inline
(react/jsx-no-literals violation at warn-level, gated `error` per
phase1-w4-t1) — bug_hunter must elevate this to a fix task.

## f. Bundle-budget regression

**What to check.** Each per-client content script, the opt-in
`content-unknown-pixels.js` bundle, and `content-scripts/mailshade-success.js`
≤ 80 KB raw. The popup eager bundle (HTML + eager modulepreloads + stylesheet)
≤ 150 KB. The report
eager bundle ≤ 280 KB. Per `docs/bundle-budget.md` and
`scripts/check-bundle-size.mjs`.

**How.**

1. `pnpm build`.
2. `pnpm check:bundle` (alias of `node scripts/check-bundle-size.mjs`) —
   reads `.output/chrome-mv3/` and exits 1 with a diff line per
   over-budget artifact.

**Pass criterion.** Exit 0. Current sizes are well under cap (Gmail
adapter ~5 kB, etc.).

**Failure mode to flag.** A new dep that pulls 50 KB into the content
script. Most of the time this is `import { foo } from "react"` from a
content-script file — content scripts must NOT import React, only the
popup/options/report bundles do.

## g. Privacy / vendor scan — Sentry must be absent

**What to check.** The shipped bundle contains zero references to
Sentry. We use Hawk.so (per `phase0-w1` privacy hardening). A
regression that re-introduces Sentry would invalidate the privacy
policy.

**How.**

```bash
# Must exit 1 — i.e. grep finds nothing in the shipped bundle.
! grep -RIni 'sentry' .output/chrome-mv3/ \
  --include='*.js' --include='*.json' --include='*.html'
```

Run as part of `pnpm qa:checklist` (the script enforces it).

**Pass criterion.** The grep exits non-zero (no matches).

**Failure mode to flag.** Any `sentry` substring in the shipped bundle =
hard-block submit. File a fix task to swap back to `@hawk.so/javascript`.

---

## How bug_hunter consumes this file

The agent runs sections **a → g** in order. The first failure becomes a
fix task in the next eval-pass cycle. A clean pass on a-g means the
build is regression-free for launch; the residual coverage gate is the
human-driven `blocked-by-creds` cells in `docs/qa-matrix-results.md`.

bug_hunter does NOT modify product code; it only reports. Fix tasks are
authored by the replanner from bug_hunter's findings.

## Manual smoke (10 minutes)

After a-g pass, do one more pass by hand:

1. Load unpacked `.output/chrome-mv3/`.
2. Open Gmail with a marketing-laden inbox. Confirm eye icons appear.
3. Click into a marketing email. Confirm the opened-email banner.
4. Click a Mailchimp link. Confirm the modal. Click "Open directly".
5. Open Options → Senders → add a whitelist entry. Reload. Verify
   `chrome.storage.sync` persists.
6. Open popup → confirm KPIs update within 1 s.

No console errors at any step. If yes, file the regression.
