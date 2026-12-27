# Playwright e2e — install-onboarding-gmail (day-19 scenario #1)

Covers `tests/e2e/install-onboarding-gmail.spec.ts`, owned by
`phase1-w4-t3`. The spec walks the full Day-19 launch acceptance line
end-to-end:

1. Real MV3 build boots under `launchPersistentContext` (same harness
   shape as `extension-load.spec.ts` and `onboarding-flow.spec.ts`).
2. The 4-step onboarding flow renders, the Gmail checkbox is checked,
   `chrome.permissions.request(['https://mail.google.com/*'])` fires
   exactly once.
3. `chrome.storage.sync.mailshade.settings.clients.gmail === true` and
   `chrome.storage.local.mailshade.onboarding.firstRunCompletedAt > 0`
   are durably persisted across page close.
4. A Gmail-shaped fixture page is loaded at
   `https://mail.google.com/mailshade-w4-gmail` (route-stubbed from
   `tests/fixtures/gmail-tracker-row.html`).
5. The built `content-gmail.js` bundle is injected via
   `page.addInitScript`. The adapter is driven through its production
   `findEmailRows + insertEyeIndicator + findOpenedEmail +
   insertOpenedBanner` methods.
6. At least one `.mailshade-eye` icon appears inside the row.
7. At least one `.mailshade-banner` opened-banner appears inside the
   opened-message body container `.ii.gt`.

## What it asserts

- The onboarding step-1 → step-4 walk renders each `[data-testid="onboarding-step-*"]` panel.
- Permission request stub records exactly one call with
  `['https://mail.google.com/*']`.
- After onboarding finishes the durable storage writes survive page close.
- The Gmail adapter renders the eye icon AND the opened banner on a
  fixture row driven by the production `__mailshade.adapter` test hook.

## How to run

Prerequisites (one-time per workspace):

```bash
pnpm install
pnpm exec playwright install chromium    # ~150 MB
```

Per run:

```bash
pnpm build                                       # produces .output/chrome-mv3/
pnpm exec playwright test install-onboarding-gmail
# or
pnpm test:e2e                                    # all 14 tests across 12 files
```

Expected wall-time: ~45 s for the install-onboarding leg (persistent
context boot + 4-step onboarding render + 2 chrome.storage reads),
plus ~250 ms for the addInitScript fork that exercises the adapter on
the fixture row. `pnpm test:e2e` finishes in ~1 min 10 s on macOS.

## Harness

Two harnesses combined in **one spec** on purpose. Splitting them
would lose the "install set Gmail opt-in true → adapter then
activated on a real Gmail visit" causation chain that day-19 #1 is
checking.

1. **Step A — onboarding leg.** `launchPersistentContext('')` boots
   the real MV3 build. `addInitScript` monkey-patches
   `chrome.permissions.request` to record-and-resolve-true (same
   trick `onboarding-flow.spec.ts` already uses). The extension id
   is discovered from the service-worker URL once.
2. **Step B — adapter leg.** A plain headless `chromium.launch()`
   fork (NOT the persistent context) opens a new page at the
   synthetic `https://mail.google.com/mailshade-w4-gmail` URL,
   `page.route` fulfils the fixture HTML, and the built
   `content-gmail.js` is injected via `page.addInitScript({path:
   ...})`. The adapter then exposes itself on `window.__mailshade`
   because `__MAILSHADE_TEST__` is set during init — same hook
   `gmail-adapter.spec.ts` uses.

The fork is necessary because the MV3 persistent context cannot
auto-inject `content-gmail.js` on `mail.google.com` in this task's
scope — WXT classifies `content-gmail.ts` as an unlisted-script, so
the production manifest carries no `content_scripts` entry for the
file. Manifest wiring is owned by `phase1-w2-t7` (`wxt.config.ts`)
which is outside `phase1-w4-t3`'s `allowed_paths`. The fork keeps the
adapter assertion runnable end-to-end without expanding scope.

`chrome.i18n` is stubbed with a copy table for the gmail_banner_* and
link_warning_* keys so the asserted strings stay deterministic and
the harness does not depend on locale files.

## How to debug a flake

The single most likely failure mode is the eye icon or banner not
appearing. Walk the chain:

1. **Onboarding leg slow.** The persistent-context fork takes ~30 s
   to settle on a cold cache; expect 5-10 s once `~/.cache/ms-playwright`
   is warm. If `expect.toBeVisible({timeout: 5_000})` on
   `[data-testid="onboarding-step-clients"]` trips, your build is
   probably stale — re-run `pnpm build` and look at the WXT output
   for compile errors on `src/entrypoints/onboarding/**`.
2. **Permission stub miss.** If the assertion
   `expect(calls.length).toBe(1)` fails with `0`, the addInitScript
   override didn't take. This usually happens when the
   `chrome.permissions` shim is undefined at script-init time;
   confirm `window.chrome?.permissions` exists in the inspector
   (`PWDEBUG=1`) before the click handler fires.
3. **Adapter not exposed on window.** `waitForFunction(() =>
   window.__mailshade)` is the bundle-loaded sentinel. If it times
   out, either (a) the bundle path is wrong (`pnpm build` updates
   `.output/chrome-mv3/content-gmail.js` — check the file exists and
   is newer than your last edit), or (b) `__MAILSHADE_TEST__` was
   not set before init — see `tests/e2e/gmail-adapter.spec.ts` for
   the canonical i18n+test-hook stub.
4. **Eye icon never lands.** The adapter early-returns from
   `insertEyeIndicator` when the row already contains
   `.mailshade-eye`. With a fresh fixture that should never trip,
   but if you re-use the same `page` across iterations the cache
   bites — always open a fresh page per scenario.
5. **Banner missing.** `findOpenedEmail()` selects `.ii.gt`. The
   stress fixture (`gmail-edge-1000-trackers.html`) carries an `.ii
   gt` container — confirm the one you're loading does too. Run
   `await page.locator('.ii.gt').count()` in the inspector to verify.

Run with the Playwright inspector for an interactive walk-through:

```bash
PWDEBUG=1 pnpm exec playwright test install-onboarding-gmail
```

`PWDEBUG=1` overrides `headless: true` on the adapter fork so you can
watch both the onboarding leg AND the fixture interaction visually.
