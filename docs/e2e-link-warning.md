# Playwright e2e — link-warning modal

Covers `tests/e2e/link-warning.spec.ts`, owned by `phase1-w3-t8`. The
spec verifies the wiring put in place by `phase1-w3-t2` end-to-end:

1. A click on a `list-manage` anchor inside a Gmail-shaped row is
   intercepted by the capture-phase listener in
   `src/content/linkInterceptor.ts`.
2. The modal renders to the light DOM under the host class
   `.mailshade-link-warning` (with `role="dialog"`, `aria-modal="true"`).
3. Clicking **Open directly** inside the modal's open shadow root
   triggers `window.location.href = unwrapped.real`, and the page
   navigates to the unwrapped destination.
4. **(phase2-w1-fix-link-toast-bridge)** Immediately after the
   navigation is queued, `defaultOnTrackerLink.onOpenDirectly` emits
   `chrome.runtime.sendMessage({type:'toast:show', variant:
   'link-opened-directly', payload:{originalHost, unwrappedHost}})` as a
   best-effort notification. The spec proves the producer side: each of
   the 2 cases asserts that the runtime message was sent with the
   correct `variant` + `payload` (host pair).

## How to run

Prerequisites (one-time per workspace):

```bash
pnpm install
pnpm exec playwright install chromium    # ~150 MB
```

Per run:

```bash
pnpm build                                # produces .output/chrome-mv3/
pnpm exec playwright test link-warning    # this spec only
# or
pnpm test:e2e                             # full chromium-extension suite
```

Expected wall-time: ~200 ms once Chromium is warm.

## Harness

Plain headless `chromium.launch()` + `page.addInitScript`, the same
shape `gmail-adapter.spec.ts` uses. **Not** a persistent-context with
`--load-extension`. The content-script bundle (`content-gmail.js`) is
classified as an unlisted-script by WXT so it does not get a
`content_scripts` manifest entry — the spec loads it manually.

`page.route` fulfils:

- `https://mail.google.com/mailshade-link-fixture` → the static HTML
  from `tests/fixtures/link-warning-host.html`. Synthetic origin so the
  click handler treats it like a Gmail host page; no real Google
  endpoint is touched.
- `https://example.us2.list-manage.com/**` → a 200 OK "unwrapped"
  page. The Mailchimp `list-manage` URL is a **pass-through** unwrap
  (`real === original`), so the modal's "Open directly" navigates to
  the tracker URL itself; fulfilling it keeps the test offline-safe.

`chrome.i18n` is stubbed with a copy table for the 9 `link_warning_*`
keys. `chrome.runtime.sendMessage` is stubbed to resolve `{ recentActivity:
[] }` so the content-script's 5 s polling tick no-ops instead of
throwing.

The same `chrome.runtime.sendMessage` stub doubles as a **toast-emit
recorder**. When it receives a message whose `type === 'toast:show'`
it `console.log`s `__MAILSHADE_TOAST_EMIT__:<JSON>`; the spec attaches
a `page.on('console')` listener (`collectToastEmits()`) that pushes
parsed emits into an array the assertions can inspect. The shim runs
inside `page.addInitScript` so it survives the navigation triggered by
**Open directly** — window globals would be wiped by the navigation
and a Playwright `evaluate` after `waitForURL` would land in the
*destination* page's context, with no access to the source-page chrome
stub. Console events are page-level (not window-level), so the recorder
sees emits regardless of which document is loaded when the assertion
polls.

## How to debug a flake

The single most likely failure mode is the modal not appearing. Walk
the chain:

1. **Bundle missing or stale.** `ls .output/chrome-mv3/content-gmail.js`
   should be present and newer than your last edit to
   `src/content/linkInterceptor.ts` / `linkWarningModal.ts`. Re-run
   `pnpm build`.
2. **Interceptor not installed.** The bundle's `main()` calls
   `bootstrap()` which calls `installLinkInterceptor`. If `globalThis
.__MAILSHADE_TEST__` is somehow falsy at evaluation time the hook
   wiring still happens (the test-hook only exposes the adapter, it
   does not gate bootstrap). To confirm, add a temporary
   `await page.evaluate(() => console.log('listeners:', document
))` and inspect with `--debug`.
3. **`isTrackerRedirect` rejects the URL.** If you renamed the fixture
   anchor to a non-`list-manage.com` host the interceptor will let
   the click through and the page will navigate without showing the
   modal. The DoD spec deliberately uses `example.us2.list-manage.com`
   which matches `^https?:\/\/[^/]+\.list-manage\.com\/track\/click`
   in `src/core/linkUnwrapper.ts` §1.
4. **Modal not in the document yet when the assertion runs.**
   `expect.toBeAttached` uses a poll; if the modal _never_ attaches,
   add `await page.screenshot({ path: 'flake.png', fullPage: true })`
   after the click to see what the page actually looked like.
5. **`waitForURL(TRACKER_URL)` times out.** That means the navigation
   never started. Confirm the **Open directly** button's
   `data-action` attribute is still `"open-directly"` and that the
   shadow root is `mode: 'open'` (closed shadow would make
   `host.shadowRoot` return `null` — the spec asserts on this with
   `if (!btn) throw …`).

Run with the Playwright inspector for an interactive walk-through:

```bash
PWDEBUG=1 pnpm exec playwright test link-warning
```

`PWDEBUG=1` overrides `headless: true` so you can watch the click and
the navigation visually.

## Why list-manage and not a base64-decoded vendor

The task hint mentioned a "param-unwrap → known real URL" target;
that would be true of e.g. SendGrid `wf/click?upn=<base64>`. We use
list-manage anyway because:

- It is the most-referenced tracker pattern across the codebase
  (linkUnwrapper.ts §1 is `mailchimp-list-manage`); choosing it as
  the canary maximises feedback when something in the unwrap chain
  drifts.
- Its pass-through mode means `real === original` — so the assertion
  "Open directly navigates to the unwrapped URL" is checked with a
  literal compare instead of a base64-decoded target whose
  computation lives in the test file. The spec is the easier read.
- The page.route stub fulfils the tracker URL directly, so there is
  no real network egress to `list-manage.com` regardless of whether
  the navigation happens.

If a future task needs to assert real != original in the same flow,
swap the anchor for a SendGrid-style URL (`?upn=<base64>`) plus a
`page.route` rule for the decoded target. The harness stays the same.
