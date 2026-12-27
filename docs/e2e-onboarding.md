# Playwright e2e — onboarding flow

Covers `tests/e2e/onboarding-flow.spec.ts`, owned by `phase1-w3-t4`.
The spec walks the four-step onboarding (Welcome → ClientsPicker →
TrialActivated → FirstAction) against the **real** built extension
and asserts the storage write-through.

## What the spec proves

1. `chrome-extension://<id>/onboarding.html` mounts on Welcome
   (step 0).
2. Checking Gmail in the ClientsPicker and clicking **Continue**
   triggers `chrome.permissions.request({ origins: ['https://mail
.google.com/*'] })`. We record the call origin from a
   monkey-patched `chrome.permissions.request` so the assertion is
   robust against Chromium's auto-grant heuristic for
   `--load-extension`.
3. The selection writes through to
   `chrome.storage.sync["mailshade.settings"].clients.gmail = true`.
4. **View dashboard** on FirstAction calls `markFirstRunComplete`
   plus `getLicense`. After the flow:
   - `chrome.storage.local["mailshade.onboarding"].firstRunCompletedAt > 0`,
   - `chrome.storage.local["mailshade.license"].trialEndsAt > Date.now()`
     (proving `createDefaultLicense` seeded the trial).

## How to run

```bash
pnpm install
pnpm exec playwright install chromium

pnpm build
pnpm exec playwright test onboarding-flow      # this spec only
# or
pnpm test:e2e                                  # full chromium-extension suite
```

Expected wall-time: ~1.1 s on macOS; the dominant cost is the
launchPersistentContext startup and the four React renders.

## Harness

`launchPersistentContext('')` with `--load-extension=.output/chrome-mv3`
and `--headless=new` (MV3 cannot run under plain `--headless`). The
extension id is read from `ctx.serviceWorkers()[0].url()`.

A context-level `addInitScript` monkey-patches
`chrome.permissions.request` in every page so the spec can:

- assert the **exact** origins passed by the ClientsPicker
  (`['https://mail.google.com/*']`),
- bypass Chromium's "auto-grant every `optional_host_permission` for
  unpacked extensions" heuristic, in case a future Chromium changes
  it.

Storage assertions read `chrome.storage` from a fresh `onboarding.html`
tab opened **after** the flow finishes — this proves the data is
durable across page lifetimes, not just stashed in the tab that just
closed.

## How to debug a flake

1. **Step ordering off.** Every step has a `data-testid`:
   - `onboarding-step-welcome`, `-clients`, `-trial`, `-first-action`,
   - `onboarding-root[data-step="0"]` ... `[data-step="3"]`.
     If the spec fails on `toBeVisible`, the React tree is on a
     different step than expected — check whether the Continue handler
     actually fired (the button may be disabled if the form is
     invalid).
2. **Permission patch not applied.** Open the launched browser via
   `PWDEBUG=1` and run `chrome.permissions.request.toString()` in
   the page console. If you see the native code, the
   `addInitScript` patch didn't run — most likely because the page
   was navigated to _before_ the script was attached. Re-check the
   `beforeAll` ordering: the patch must be attached before
   `goto(onboarding.html)`.
3. **`firstRunCompletedAt === 0` after the flow.** The 4th step's
   `View dashboard` button calls into the SW. If the SW crashed
   (check `chrome://serviceworker-internals/` in the headed browser),
   the IPC times out and the storage write never happens. The most
   common cause is a TypeScript error in `background.ts` that
   `pnpm build` accepted but Chromium rejected at runtime — search
   the launched window's DevTools console for the SW crash trace.
4. **`trialEndsAt` not seeded.** `getLicense` should call
   `createDefaultLicense` on first read; the seed lives in
   `src/core/license.ts`. If the spec sees `trialEndsAt === 0`,
   confirm the SW called `chrome.storage.local.set` with the
   `mailshade.license` key (drop a `console.log` in the SW and
   inspect via the headed `chrome://serviceworker-internals/`).
5. **Auto-grant didn't fire AND the patch wasn't applied.** Headless
   MV3 sometimes refuses to grant `optional_host_permission` without
   a prompt; that's why we patch instead of relying on it. A
   `chrome.permissions.request` returning `false` will trip an
   assertion that the storage write happened. If you've intentionally
   removed the patch, expect this to flake; restore the patch.

Headed-mode debug, identical to other persistent-context specs:

```bash
PWDEBUG=1 pnpm exec playwright test onboarding-flow
```
