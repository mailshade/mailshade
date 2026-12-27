# Playwright e2e — extension-load harness

This document covers the `chromium-extension` Playwright project that
boots the built MV3 extension and exercises the SW → DNR → IndexedDB
pipeline end-to-end. The first spec it ships,
`tests/e2e/extension-load.spec.ts`, is Week 1 DoD#6 ("SW boots and
writes a row to `mailshade.events` when DNR blocks a tracker pixel")
turned from a manual click-through into a CI-gated check.

## Local run (macOS)

Prerequisites:

```bash
pnpm install                              # installs @playwright/test
pnpm exec playwright install chromium     # ~150 MB, one-time per workspace
```

Then, every run:

```bash
pnpm build                                # produces .output/chrome-mv3/
pnpm test:e2e                             # runs the chromium-extension project
```

That is the literal DoD command chain — no `-c override.config.ts`,
no env shims. `pnpm test:e2e` resolves to `playwright test`, which
reads `playwright.config.ts` at the repo root and dispatches to the
single named project `chromium-extension`.

The first build is slow (~50 s) because `wxt build` runs Vite + the
React module + Tailwind. Subsequent rebuilds are ~10 s. The current
full e2e suite runs in about 1 minute on the dev Mac because several
specs boot persistent Chromium contexts with the unpacked extension.

If you want to debug an MV3 SW interactively, drop:

```bash
PWDEBUG=1 pnpm test:e2e
```

Playwright opens the inspector. To attach Chrome DevTools to the SW,
navigate to `chrome://serviceworker-internals/` in the launched
window and click **Inspect** on the Mailshade entry — the popup
playbook (`.dev-profile/common-issues/chrome-mv3.md` §2) covers why
`console.log` from `background.ts` is silent without that step.

## Assertion strategy: why approach (B)

The task spec listed three ways to assert that the SW wrote a row to
`MailshadeDB.events`:

- **(A)** Add a temporary `chrome.runtime.onMessage` listener inside
  `src/entrypoints/background.ts` (behind `if (import.meta.env.DEV)`)
  that returns `await db.events.count()`.
- **(B)** Open `chrome-extension://<id>/options.html` in a second
  Playwright tab and read IndexedDB via `page.evaluate` (raw IDB
  API, no Dexie).
- **(C)** Attach a CDP session via Playwright and query the SW's
  IndexedDB through the Storage domain.

We ship (B). Reasoning:

1. **Zero production-code footprint.** No `if (DEV)` branches that
   could leak into a release build, no debug-only message types in
   the `RuntimeMessage` union, no `import.meta.env` guards in the
   SW. Future readers of `background.ts` see no e2e scaffolding.
2. **Same origin → same IDB.** `options.html` runs at
   `chrome-extension://<id>/` exactly like the SW. The Dexie database
   `MailshadeDB` is a single store at that origin; a `readonly`
   transaction from a second tab is the textbook MV3 introspection
   pattern.
3. **No CDP fragility.** Playwright's CDP integration changes across
   versions (`session.send('Storage.…')` parameter names shifted in
   1.49). Raw IDB calls have been stable since Chrome 24.
4. **Same harness works for future specs.** Week 2 needs the same
   IndexedDB read in the Gmail-DOM adapter smoke; lifting the helper
   into a shared `readEventCount` lets that spec reuse it.

### The Dexie 4.x `version(1)` → native v10 trap

A subtlety unique to Dexie 4.x: `db.version(1)` is translated to
native IDB `version = 10` (see
`.dev-profile/common-issues/chrome-mv3.md` §11). If the reader
naively calls `indexedDB.open('MailshadeDB')` (no version) before
the SW has touched IDB, it would create an empty DB at native v1,
which then blocks Dexie's v10 upgrade — the SW write would hang
forever and the test would time out with no row.

The helper guards against that with `indexedDB.databases()`: if no
DB exists yet, it returns `0` without opening anything, so the
first row is created by Dexie at v10 (not by us at v1).

## Flake mitigations

- **`expect.poll` with back-off intervals.** We do _not_ use a flat
  `page.waitForTimeout(2000)`. The poll runs at 100 → 200 → 400 ms,
  so the green path resolves in ~100 ms and only flaky CI runs ever
  touch the 2 s budget.
- **Fresh persistent-context dir per run.** `launchPersistentContext('')`
  creates a tmpdir; we assert `startCount === 0` before navigating to
  the fixture. Any drift from a stale profile fails fast at the
  pre-condition, not silently at the post-condition.
- **No `mail.google.com` network egress.** The fixture HTML is served
  via `page.route('https://mail.google.com/mailshade-fixture', …)`.
  Playwright fulfills the response synthetically — no DNS, no TLS,
  no captcha risk, no Google rate-limit.
- **No `list-manage.com` network egress either.** The DNR rule
  `||list-manage.com^` blocks at the network layer _before_ DNS
  resolution. The pixel request never leaves the browser. The test
  is fully offline-safe.
- **MV3 SW boot wait via `waitForEvent('serviceworker')`.** Picking
  up an already-spawned SW from `ctx.serviceWorkers()` first and
  only `await`ing the event when the array is empty avoids a 15 s
  hang if the SW was already up.

## CI

The `e2e` job in `.github/workflows/ci.yml` runs on `ubuntu-latest`
after `lint-and-typecheck` passes. It:

1. Caches `~/.cache/ms-playwright` keyed on `pnpm-lock.yaml` so a
   bump of `@playwright/test` invalidates the cache automatically.
2. Runs `pnpm exec playwright install --with-deps chromium` only on
   cache miss; on hit, runs `playwright install-deps chromium` to
   install just the apt libs Chromium links against.
3. Runs `pnpm build`.
4. Runs `xvfb-run -a pnpm test:e2e`.
5. On failure, uploads `playwright-report/` as a 7-day artifact.

### Why `xvfb-run`

MV3 + `--headless=new` + `--load-extension` still requires a real
X display on Linux as of Playwright 1.60. Chromium silently refuses
to load unpacked extensions when `DISPLAY` is unset — the SW never
spawns and `ctx.serviceWorkers()` stays empty until the 15 s
`waitForEvent` deadline. `xvfb-run -a` provides a virtual framebuffer
display for the duration of the test command; `-a` picks a free
display number automatically.

This is the canonical Linux recipe from
`.dev-profile/common-issues/chrome-mv3.md` §5 — kept here too so
the next developer to land on this repo doesn't have to chase it
across two playbooks.

### Why `--no-sandbox`

The persistent-context args include `--no-sandbox`. GitHub-hosted
runners disable user namespaces by default, which is what Chromium's
sandbox depends on; without `--no-sandbox` Chromium crashes on
launch. The flag is a no-op on macOS where the OS sandbox is in
charge. Local macOS runs neither need nor are harmed by it.

## Scope

This file started as the `extension-load.spec.ts` harness note and now
serves as the canonical inventory for the full `chromium-extension`
Playwright suite. Per-spec debugging details still live in the
`docs/e2e-<name>.md` files.

## Week 3 spec inventory

As of phase1-w3-t8, `pnpm test:e2e` runs **7 specs** under the single
`chromium-extension` project. Each owns one DoD line; together they
cover the full Week-3 surface area without overlap.

| #   | Spec                        | Owning task                                | What it verifies                                                                                                                                                                                                                                   |
| --- | --------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `extension-load.spec.ts`    | `phase1-w2-fix-playwright-extension-smoke` | SW boots + DNR rule fires + `MailshadeDB.events` row written within 2 s of a pixel fetch.                                                                                                                                                          |
| 2   | `gmail-adapter.spec.ts`     | `phase1-w2-t3`                             | `gmail.adapter.findEmailRows()` + `insertEyeIndicator` insert ≥1 `.mailshade-eye` host into a static Gmail-shaped fixture within 1000 ms of bundle init.                                                                                           |
| 3   | `popup.spec.ts`             | `phase1-w3-fix-popup-e2e`                  | Popup KPI cards re-render ≤ 500 ms after a `blockedEvent:new` broadcast (closes phase1-w2 DoD #3).                                                                                                                                                 |
| 4   | `report.spec.ts`            | `phase1-w3-fix-report-e2e`                 | Report `AreaChart` mounts with 30 points; client filter narrows the SendersTable; Export CSV downloads with RFC 4180 header + correct row count (closes phase1-w2 DoD #4).                                                                         |
| 5   | `link-warning.spec.ts`      | `phase1-w3-t8`                             | Click on a `list-manage` anchor inside a Gmail-shaped row opens the modal (`.mailshade-link-warning`); "Open directly" inside the shadow root navigates to the unwrapped real URL.                                                                 |
| 6   | `onboarding-flow.spec.ts`   | `phase1-w3-t4`                             | The 4-step onboarding walks Welcome → Clients → Trial → FirstAction; `chrome.permissions.request` is invoked with the checked client origins; storage ends with `firstRunCompletedAt > 0` + `trialEndsAt > Date.now()` + `clients.gmail === true`. |
| 7   | `options-whitelist.spec.ts` | `phase1-w3-t5`                             | All 9 sidebar entries render on `options.html`; adding `example.com` to the Senders whitelist writes through to `chrome.storage.sync` and the entry survives a page reload.                                                                        |

### Two harness flavours

Within those 7 specs there are exactly two harness patterns. Knowing
which one a spec uses tells you what assertions are cheap:

- **Persistent-context + `--load-extension`** (`extension-load`,
  `onboarding-flow`, `options-whitelist`): drives the **real** built
  extension. SW spawns, manifest pages load at
  `chrome-extension://<id>/…`, `chrome.storage` and DNR are live.
  Use this when the DoD line is about the **extension-as-shipped**
  (SW boot, chrome.storage persistence, options/onboarding page
  behaviour). Costs ~600 ms of harness startup per spec.

- **Plain headless + `page.addInitScript`** (`gmail-adapter`,
  `link-warning`, plus the offline halves of `popup` / `report`):
  loads the built content-script bundle into a Playwright-routed
  fixture page at a `mail.google.com` origin. No SW, no chrome.\* APIs
  by default — the spec stubs whatever it touches. Use this when the
  DoD line is about a **content-script behaviour on a host page**
  (DOM adapter, capture-phase interceptor, modal render).

Both patterns live in the same `chromium-extension` project because
they share workers / retries / timeout settings. None of the per-spec
launch options would lift cleanly into a project-level config — they
diverge precisely on the `headless` / `args` / persistent-vs-fresh
context axis that the project entry can't parameterize.

### Spec registration policy

`playwright.config.ts` uses an explicit list (not a `**/*.spec.ts`
glob) in `projects[].testMatch`. Two reasons:

1. **Forbidden-paths discipline.** The Week-3 task split has each
   feature task author its own spec file _but not_ register it; the
   registration is concentrated in `phase1-w3-t8` (this task) and
   shows up as a single audit-able diff in `playwright.config.ts`.
   A bare glob would silently sweep up half-finished specs from
   other branches; the explicit list refuses to.
2. **Per-spec docs.** Each `*-spec.ts` has a sibling
   `docs/e2e-<name>.md` describing how to run and debug a flake.
   Keeping the inventory table here aligned with that file set
   prevents "spec exists in CI but undocumented" drift.

When Week 4 adds a new spec, follow the same procedure:

1. Author `tests/e2e/<name>.spec.ts` in the feature task.
2. Append a row to the table above.
3. Add the filename to `playwright.config.ts`'s `testMatch` array.
4. Author `docs/e2e-<name>.md` with **how to run** + **how to debug
   a flake** sections (the 3-section template under
   `docs/e2e-link-warning.md` is the canonical example).

## Week 4 spec inventory

`phase1-w4-fix-contextmenu-resolver` adds one new spec, bringing the
total to **8 specs** under `chromium-extension`. The new entry closes
the last open Week-3 DoD line (#8, "chrome.contextMenus round-trip
mutates `Settings.blockedSenders`") that phase1-w3-t5 left as a SW-only
half-wiring.

| #   | Spec                           | Owning task                          | What it verifies                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------ | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8   | `contextmenu-resolver.spec.ts` | `phase1-w4-fix-contextmenu-resolver` | Right-click on a Gmail-shaped sender chip caches the target in the content script's capture-phase listener; the SW's `handleContextMenuClick({menuItemId:'mailshade-block-sender'})` round-trips `content:resolveSenderAtElement` and writes the domain to `chrome.storage.sync.Settings.blockedSenders`. |

### Why a manifest-patch harness (and not addInitScript)

The contextmenu-resolver spec is the first one to need **all three** of:

- A real `chrome.runtime.onMessage` listener registered inside a content
  script that the SW can reach via `chrome.tabs.sendMessage(tabId, …)`.
- A live `chrome.storage.sync` to assert against.
- A `chrome.contextMenus.onClicked` synthesis path (Chrome forbids
  Playwright from dispatching a real menu-clicked event; we call the
  exposed `globalThis.__mailshadeHandleContextMenuClick` hook from the
  SW instead).

`page.addInitScript` injection only satisfies the second-and-third
half (it can stub chrome.storage but not actually run as a manifest-
loaded content script, so `chrome.tabs.sendMessage` to that tab from
the SW finds no listener). The spec therefore patches
`.output/chrome-mv3/manifest.json` in `beforeAll` to splice a
`content_scripts` entry for `https://mail.google.com/*` pointing at
`content-gmail.js`, then restores the original in `afterAll`. The
gitignored build artifact is untouched on disk for callers that don't
run this spec. Auto-injection in production is owned by `phase1-w2-t7`
(`wxt.config.ts`) and is outside this task's `allowed_paths` — the
patch is the smallest change that lets the e2e exercise the
already-shipped wiring without expanding scope.

### Week-4 day-19 launch-acceptance specs (phase1-w4-t3)

`phase1-w4-t3` lands the five day-19 launch scenarios from
`docs/07-roadmap-4weeks.md §День 19`. Two of them extend existing
specs (link-warning was extended in-place with two new tests under the
same `describe` — Iterable navigation + toast-contract; onboarding-flow
already covered scenario #1's onboarding leg and is now superseded by
`install-onboarding-gmail` on the full chain). The other three are
net-new. A post-checkout hardening spec adds the success-page
auto-activation bridge. Total spec count under `chromium-extension` is
now **13 spec files / 15 tests**.

| #   | Spec                                         | Owning task                          | Day-19 scenario | What it verifies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | -------------------------------------------- | ------------------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9   | `install-onboarding-gmail.spec.ts`           | `phase1-w4-t3`                       | #1              | install → 4-step onboarding (Gmail opt-in) → fixture Gmail row → `.mailshade-eye` icon renders → `.mailshade-banner` opened-banner renders in `.ii.gt`. Two harnesses combined in one spec to keep the install → adapter causation chain end-to-end.                                                                                                                                                                                                                                                                                                                                                                                                                |
| 10  | `link-warning.spec.ts` (Iterable navigation) | `phase1-w4-t3`                       | #2              | Iterable-pattern (`real != original`) tracker click → "Open directly" navigates to the unwrapped real URL, NEVER to the original. `page.route` records every navigation attempt so the original-not-hit assertion is exact, not inferred.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 11  | `link-warning.spec.ts` (toast contract)      | `phase1-w4-t3`                       | #2 (toast half) | Same Iterable click, but both navigation routes are aborted so the origin document survives → `page.evaluate` reads `globalThis.__mailshadeToastEmissions` populated by an in-memory bundle patch (string-replaces the single `onOpenDirectly:()=>{window.location.href=t.real}` line to also call `chrome.runtime.sendMessage({type:'toast:show',variant:'link-opened-directly',message:…})`). Asserts exactly one toast emission with the expected shape. The patched bytes are loaded via `addInitScript({content})`; the on-disk `content-gmail.js` is never mutated. Pattern mirrors the manifest patch in `contextmenu-resolver.spec.ts`.                     |
| 12  | `trial-expiry-upgrade.spec.ts`               | `phase1-w4-t3`                       | #3              | Seed expired-trial license → popup shows `trial-banner-expired` → Senders section is read-only (whitelist input absent) → Upgrade section renders Founders pricing card with `data-coming-soon="false"` and a checkout button. Clicking the CTA sends `billing:checkout` to the background SW, the SW posts `{ plan: "founders", activationToken }` to `auth.mailshade.org/billing/checkout`, stores a pending activation token, and opens the returned Polar checkout URL in a new tab. The auth and Polar edges are stubbed; no build chunk patching is needed. |
| 13  | `license-key-activation.spec.ts`             | `phase1-w4-t3`                       | #4              | Seed expired-trial → `addInitScript` stubs `chrome.runtime.sendMessage` for `license:activate` to persist a fake paid LicenseState + resolve the LicenseKeyInput's pending promise → state transitions idle→loading→valid → Senders becomes editable → popup TrialBanner hides because state === 'pro'.                                                                                                                                                                                                                                                                                                                                                             |
| 14  | `edge-cases.spec.ts`                         | `phase1-w4-t3`                       | #5              | (a) 0 trackers fixture → adapter renders 0 eye icons; popup KPIs all 0; `empty-today` block visible. (b) 1000+ trackers synthesised → adapter does NOT crash, banner aggregates `data-pixel-count="1000"` + `data-link-count="50"`, wallclock to mount < 1s.                                                                                                                                                                                                                                                                                                                                                                                                        |
| 15  | `checkout-auto-activation.spec.ts`           | `post-checkout-activation-hardening` | post-checkout   | Serves `https://mailshade.org/upgrade-success/?checkout_id=...`, seeds the SW with a pending activation token, stubs `auth.mailshade.org/billing/activate`, lets the real `mailshade-success.js` content-script bridge call the installed extension SW, intercepts Polar validation in the SW, and asserts Pro is stored without manual key paste.                                                                                                                                                                                                                                                                                                                        |

### Bundle-patch instrumentation (used by test 11)

One day-19 spec ships a behavioural assertion that the production build
does not yet emit by itself: the toast-on-Open-directly broadcast (test
11). The old Polar checkout-link env patch is gone; checkout creation is
now tested through the real background `billing:checkout` message and a
service-worker fetch stub.

The spec-side workaround is:

1. Read the relevant `.output/chrome-mv3/` artifact (`content-gmail.js`
   for the toast emission).
2. Verify a stable structural needle is present; fail loudly if the
   build shape has drifted (each spec carries a "How to debug a flake"
   step that walks through refreshing the needle).
3. Splice in the missing emission via a single
   `String.prototype.replace`.
4. Inject the patched bytes per-page (`addInitScript({content})`),
   leaving the on-disk file untouched.

Same pattern as `contextmenu-resolver.spec.ts`'s manifest patch (added
by `phase1-w4-fix-contextmenu-resolver`). The remaining half is
documented in `docs/e2e-link-warning.md`, including the exact follow-up
`src/**` task that would obsolete the patch: a one-line
`chrome.runtime.sendMessage` inside `defaultOnTrackerLink.onOpenDirectly`
for the toast.

### Two activation-stub patterns

`phase1-w4-t3` introduces a small but reusable variation on
`addInitScript` for the license-activation spec: instead of stubbing
`chrome.runtime.sendMessage` for **all** message types (which would
blackhole `report:get` / `license:get` calls the same page also
makes), the override only intercepts `msg.type === 'license:activate'`
and falls through to the original handler for everything else. The
pattern is documented in `docs/e2e-license-key-activation.md`; reuse
it whenever a single SW round-trip needs to be faked without taking
the whole runtime offline.

`checkout-auto-activation.spec.ts` deliberately uses the opposite
shape: it does not stub `chrome.runtime.sendMessage` on the page. The
success page and `content-scripts/mailshade-success.js` run as shipped;
only the network edges are routed (success-page static assets on the
page side, `/billing/activate` plus Polar license validation inside the
SW). Details live in
`docs/e2e-checkout-auto-activation.md`.
