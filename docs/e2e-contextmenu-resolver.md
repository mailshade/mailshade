# Playwright e2e — chrome.contextMenus resolver round-trip

Covers `tests/e2e/contextmenu-resolver.spec.ts`, owned by
`phase1-w4-fix-contextmenu-resolver`. The spec closes the open Week-3
DoD line #8 — phase1-w3-t5 wired the SW side of `chrome.contextMenus`
but no content script registered `chrome.runtime.onMessage` for
`content:resolveSenderAtElement`, so a right-click on a real sender row
(not a `mailto:` anchor) was a silent no-op. This e2e exercises the
full chain:

1. The content script's capture-phase `contextmenu` document listener
   caches the right-clicked element (`lastTarget` + `lastAt` with a 5 s
   staleness window).
2. The SW's `handleContextMenuClick({menuItemId:'mailshade-block-sender'})`
   sends `{type:'content:resolveSenderAtElement'}` to the active tab
   via `chrome.tabs.sendMessage`.
3. The content script's `chrome.runtime.onMessage` listener walks the
   cached target up to the nearest inbox row via the per-client adapter
   (`gmailAdapter.resolveSenderFromPoint`) and replies with
   `{ok:true, emailDomain:'news.list-manage.com'}`.
4. The SW lower-cases / trims the domain and pushes it through
   `updateSettings` into `chrome.storage.sync.Settings.blockedSenders`.

The DoD assertion polls `chrome.storage.sync` from the SW evaluate
context and waits for `blockedSenders` to contain the fixture domain.

## How to run

Prerequisites (one-time per workspace):

```bash
pnpm install
pnpm exec playwright install chromium   # ~150 MB
```

Per run:

```bash
pnpm build                                      # produces .output/chrome-mv3/
pnpm exec playwright test contextmenu-resolver  # this spec only
# or
pnpm test:e2e                                   # full chromium-extension suite
```

Expected wall-time: ~2 s on macOS once Chromium is warm (most of which
is the persistent-context boot + waiting for the service worker to
spawn).

## Harness

Persistent context with `--load-extension` — the same shape
`extension-load.spec.ts` and `onboarding-flow.spec.ts` use. Three
non-standard moves are required and worth knowing about:

1. **Manifest patch in `beforeAll`.** WXT 0.19.x classifies
   `content-gmail.ts` as an unlisted-script (filename does not match
   `*.content.[jt]s?(x)`), so the production manifest has no
   `content_scripts` entry. The Week-2 task `phase1-w2-t7` owns the
   auto-injection in `wxt.config.ts` and is **outside this task's
   `allowed_paths`**. So the spec reads
   `.output/chrome-mv3/manifest.json`, splices in a single
   `content_scripts` entry for `https://mail.google.com/*` pointing at
   `content-gmail.js`, and writes the patched manifest back. `afterAll`
   restores the original (the build artifact is gitignored — local
   developers who never run this spec see no diff).

2. **`page.route` for the fixture origin.** Like every other spec in
   this project, the fixture HTML is served from a synthetic
   `https://mail.google.com/mailshade-contextmenu-fixture` URL via
   `page.route(url, r => r.fulfill({…}))`. No real Google endpoint is
   touched; the gmail adapter's `match` regex (`/mail\.google\.com/`)
   accepts the synthetic origin and `chrome.tabs.sendMessage` routes
   to it because the patched manifest auto-injects on
   `https://mail.google.com/*`.

3. **Synthesise `chrome.contextMenus.onClicked` via the SW test hook.**
   Chrome forbids Playwright from dispatching a real menu-clicked event
   (no `Page.dispatchContextMenuEvent` CDP equivalent). The SW's
   `attachContextMenuListener` deliberately exposes
   `handleContextMenuClick` on `globalThis.__mailshadeHandleContextMenuClick`
   precisely so this spec can call it from a `serviceWorker.evaluate`
   block with `{menuItemId:'mailshade-block-sender', frameId:0}`. That
   global is the **only** test-only assignment in
   `src/core/contextMenus.ts`; production callers never reference it.

After the hook returns the resolved domain, the spec polls
`chrome.storage.sync.get(null)` from the SW until
`mailshade.settings.blockedSenders` contains `news.list-manage.com`.
Backed-off intervals 100 / 200 / 400 / 800 ms keep the green path
under ~100 ms and only flaky CI runs ever touch the 5 s budget.

## How to debug a flake

### §0. Cold-start `--repeat-each` flake (phase2-w1-fix-contextmenu-flake)

**Symptom.** `pnpm exec playwright test --project=chromium-extension
--repeat-each=3 contextmenu-resolver` was historically green on the
1st repeat and failed with `expect.poll` → `blockedSenders === []` on
repeats 2 and 3. The diagnostic `console.info` lines showed:

```
[spec] pre-click probe: {"ok":false,"reason":"no-target"}   ← 1st repeat: OK
[spec] pre-click probe: {"err":"Could not establish connection. Receiving end does not exist."}   ← 2nd repeat
```

Repeats also flaked sporadically when the spec was scheduled as part of
a cold full-suite run (`pnpm test:e2e`), depending on which prior spec
last released its persistent context.

**Root causes (two, compounding).**

1. **Stale-tab targeting.** The original
   `chrome.tabs.query({active:true, lastFocusedWindow:true})` lookup
   resolved to the persistent context's residual `about:blank` tab on
   the 2nd+ `launchPersistentContext` of a worker — `page.close()`
   between repeats stole focus, and the new `ctx.newPage()` did NOT
   reliably re-take "lastFocusedWindow" status in headless-new mode.
   Sending `chrome.tabs.sendMessage` to the wrong tab fails with
   "Receiving end does not exist." because that tab never had
   `content-gmail.js` injected.

2. **Content-script injection latency.** Chromium's MV3 content-script
   auto-injection is asynchronous and is **not** gated on
   `document.readyState === 'complete'`. On a cold-start (2nd+
   persistent context recycling the same `--load-extension=<path>`),
   the gap between page-ready and `chrome.runtime.onMessage` listener
   registration has been observed at 800-1500 ms. The original
   `page.waitForTimeout(500)` was tuned for the warm 1st-launch path.
   Occasionally the bundle did not inject at all until a page reload.

**Mitigation chosen — strategy (b) variant ("fresh context + tab probe").**
Three changes, all confined to
`tests/e2e/contextmenu-resolver.spec.ts`:

1. `test.describe.configure({ mode: 'serial' })` + the `beforeAll` /
   `afterAll` hooks were converted to `beforeEach` / `afterEach`. Each
   test invocation — including each `--repeat-each` iteration AND any
   future sibling test in this describe — now starts from a fresh
   `chromium.launchPersistentContext('')` with the manifest re-patched.
   This re-bootstraps the SW lifecycle from scratch, sidestepping any
   inter-iteration state leakage (Strategy (a),
   `mode: 'serial'` alone with a single test, was insufficient because
   the spec already had `workers: 1` + `fullyParallel: false`).

2. `await page.bringToFront()` after `page.goto(FIXTURE_URL)`. On the
   happy path this makes the fixture tab the active tab in the
   last-focused window, so the very first tab the discovery loop
   probes is already the right one.

3. **Iterative tab probe + reload fallback.** Instead of trusting
   `chrome.tabs.query({active:true,lastFocusedWindow:true})`, the
   spec sends a probe `{type:'content:resolveSenderAtElement'}`
   message to every tab returned by `chrome.tabs.query({})` and keeps
   the one that replies without `Receiving end does not exist`. If
   no tab responds within 5 s, the spec issues one `page.reload({
   waitUntil: 'load' })` to force Chromium to re-evaluate
   `content_scripts`. The 30 s overall deadline is well above the
   worst observed end-to-end resolution time (~3 s including reload)
   and below the 60 s Playwright test timeout.

**Reproducer (run BEFORE editing this spec to confirm any new flake
also fails on the unmodified code, then re-run AFTER editing to
confirm it's green):**

```bash
pnpm build
pnpm exec playwright test --project=chromium-extension --repeat-each=3 contextmenu-resolver
# Expected: 3 passed (~10 s)

for i in 1 2 3; do pnpm exec playwright test --project=chromium-extension || break; done
# Expected: all three full-suite runs exit 0 with 14/14 specs passing
```

**Why NOT strategy (a) (`mode: 'serial'` only).** `mode: 'serial'`
controls within-describe test ordering; with a single test it is a
no-op. The flake source was not sibling-test interaction — it was
Chromium/Playwright cold-start state between persistent-context
launches, which `mode: 'serial'` does not address. The serial-mode
configure call is retained anyway because it formalizes the
sequential contract for any future sibling test this describe gains,
and it documents intent.

### §1. Other failure modes

The single most likely failure mode below §0 is `expect.poll` timing
out with `blockedSenders === []`. Walk the chain — diagnostic
`console.info` lines emit at each rung so the first failure surfaces
at the inspector:

1. **Bundle missing or stale.** `ls .output/chrome-mv3/content-gmail.js`
   must be present and newer than your last edit to
   `src/entrypoints/content-gmail.ts` or `src/content/clients/gmail.adapter.ts`.
   Re-run `pnpm build`.
2. **Manifest patch did not take effect.** If `[spec] pre-click probe`
   prints `{"err":"Could not establish connection. Receiving end does
   not exist."}`, the content script wasn't auto-injected. Check that
   the spec's `beforeAll` actually wrote `content_scripts` into the
   manifest (e.g. `cat .output/chrome-mv3/manifest.json | jq
   .content_scripts` mid-spec via `PWDEBUG=1`). The patch is restored
   in `afterAll`, so the diff is only visible while the spec is
   running.
3. **Right-click never reaches the capture-phase listener.** If
   `[spec] post-click probe` prints `{"ok":false,"reason":"no-target"}`
   even after `page.locator('#spec-chip').click({button:'right'})`,
   the capture-phase `contextmenu` listener inside
   `installContextMenuResolver` is missing or broken. Confirm the
   bundle still calls `installContextMenuResolver()` from `bootstrap()`
   in `src/entrypoints/content-gmail.ts`.
4. **Adapter walk fails.** If the post-click probe prints
   `{"ok":false,"reason":"no-row"}`, the `el.closest('tr.zA')` returned
   null — the fixture `#spec-chip` must live inside `tr.zA`. If it
   prints `{"ok":false,"reason":"no-sender"}`, the
   `extractSender(row)` call returned null — confirm
   `.yX.xY .zF[name][email]` still matches the fixture shape.
5. **SW hook missing.** If `[spec] hook result` prints
   `{"err":"hook missing","has":false}`, `attachContextMenuListener()`
   was not called inside `src/entrypoints/background.ts`. The
   assignment is gated by `attachContextMenuListener`; if the SW
   restarted between the manifest patch and the hook call, re-run
   with `PWDEBUG=1` so the SW stays warm.
6. **Settings did not write through.** If `[spec] sync storage` shows
   a `mailshade.settings` object but `blockedSenders` is `[]`, the
   round-trip succeeded but `updateSettings` was a no-op. The most
   common cause is a stale `chrome.storage.sync` from a previous
   persistent-context dir — `launchPersistentContext('')` should
   create a fresh tmpdir, but if you accidentally hard-coded a path
   in the args, that's the culprit.

Run with the Playwright inspector for an interactive walk-through:

```bash
PWDEBUG=1 pnpm exec playwright test contextmenu-resolver
```

`PWDEBUG=1` overrides `headless: 'new'` (the persistent-context
launch arg) so you can watch the right-click and the SW evaluate
visually. To attach Chrome DevTools to the SW, navigate to
`chrome://serviceworker-internals/` in the launched window and click
**Inspect** on the Mailshade entry — the chrome-mv3 playbook
(`.dev-profile/common-issues/chrome-mv3.md` §2) covers why
`console.log` from `background.ts` is silent without that step.

## Why only Gmail and not all five clients

The spec exercises the **gmail** entrypoint as the canary because:

- All five content entrypoints
  (`content-{gmail,outlook,superhuman,yahoo,protonmail}.ts`) share
  the same `installContextMenuResolver` shape — capture-phase cache +
  `chrome.runtime.onMessage` listener — so a single client-grade e2e
  proves the wiring pattern. Vitest covers each adapter's
  `resolveSenderFromPoint` against the four other DOM shapes
  (`src/content/clients/__tests__/*.adapter.test.ts`).
- The manifest-patch harness is per-host; adding the other four
  hosts to the patched `content_scripts.matches` would not add a new
  failure mode that the per-adapter Vitest suite doesn't already
  catch.
- Cross-client e2e coverage is owned by the wider DOM-adapter suite
  (Week 2). The contextmenu round-trip is wiring, not adapter
  selection — one client suffices.

If a future task needs to assert per-client behaviour
(e.g. Outlook's `[role="option"][aria-label]` row shape), copy this
spec, swap the fixture HTML and the `content-*.js` filename in the
manifest patch, and add a row to the Week-4 inventory table in
`docs/e2e-playwright.md`. The harness stays the same.
