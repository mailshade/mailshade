# Playwright e2e — edge-cases (day-19 scenario #5)

Covers `tests/e2e/edge-cases.spec.ts`, owned by `phase1-w4-t3`. Two
sub-cases per the day-19 acceptance checklist:

- **(a)** 0 trackers — adapter renders zero eye icons, popup KPI tiles
  all show 0, the EmptyToday block is visible.
- **(b)** 1000+ trackers in a single opened message — adapter does not
  crash, the banner aggregates the count correctly, the wall-clock
  to mount stays under 1 s.

## What it asserts

**Sub-case (a) — clean inbox.**

- After loading `tests/fixtures/gmail-edge-0-trackers.html` and giving
  the adapter polling tick 300 ms to run, `.mailshade-eye` count is 0
  and `.mailshade-banner` count is 0.
- In a fresh persistent context (no events ever in Dexie), the popup
  KPI tiles all read `0` and `[data-testid="empty-today"]` is
  visible.

**Sub-case (b) — 1000+ tracker stress.**

- The spec synthesises 1000 pixel `BlockedEvent` records + 50 link
  `BlockedEvent` records and passes them through the production
  `insertOpenedBanner` method via the `__mailshade.adapter` test
  hook.
- `insertOpenedBanner` runs in < 1000 ms wall-time (loose budget;
  the local machine sees < 50 ms).
- The single rendered `.mailshade-banner` host element carries
  `data-pixel-count="1000"` and `data-link-count="50"` — the
  banner widget exposes these as `host.dataset.*` so adapters AND
  tests can assert idempotency / aggregation without piercing the
  shadow root.

## How to run

```bash
pnpm build                            # produces .output/chrome-mv3/
pnpm exec playwright test edge-cases
# or
pnpm test:e2e                         # full suite
```

Expected wall-time: ~2 s for sub-case (a) (mostly the persistent
context boot), ~250 ms for sub-case (b).

## Harness

Both sub-cases use the **plain-headless + addInitScript** pattern
already established by `gmail-adapter.spec.ts`:

- A `chromium.launch({ headless: true })` browser opens a page at
  the synthetic `https://mail.google.com/mailshade-w4-edge-*` URL
  (`page.route` fulfils the fixture HTML).
- The built `content-gmail.js` is injected via
  `page.addInitScript({path: ...})` with `__MAILSHADE_TEST__` set
  and `chrome.i18n` stubbed.
- The adapter exposes itself on `window.__mailshade` for the spec
  to drive.

Sub-case (a) ALSO opens a persistent context to read the real
popup KPI render, since the popup mounts an `EmptyToday` block based
on `report.totalBlocked === 0` from a live Dexie query.

## Why no 1000 DOM nodes in the stress fixture

The fixture file (`gmail-edge-1000-trackers.html`) contains a single
inbox row + a single `.ii.gt` opened-message body. The 1000+ tracker
events are synthesised in `page.evaluate(...)` as `BlockedEvent[]`
records, not as 1000 `<img>` DOM nodes. Reasons:

1. The DoD is about the **adapter + banner aggregation** under load,
   not about Chromium's HTML parser. Rendering 1000 `<img>` tags
   would add multi-second parse time to every spec run and prove
   nothing about the adapter.
2. The production path is identical — `insertOpenedBanner` receives
   `BlockedEvent[]` from the SW's `report:get` aggregation, not from
   DOM walking. Synthesising 1000 events in JS is the most direct
   simulation of "production SW emitted 1000 events for this email".

## "1000+" formatting nuance

The production banner today renders `String(pixelCount)` — so a 1000
event email shows literally `1000`, not the DoD-aspirational `1000+`
cap. The spec asserts the **aggregated count is correct** via the
`data-pixel-count` attribute (which is the underlying correctness
property), not the human-readable rendering.

The "1000+" cap belongs to a follow-up task with `src/content/`
write access — `phase1-w4-t3`'s `forbidden_paths` excludes that
directory, so the formatting change cannot land in this spec's
scope. When that task lands, replace the regex with the new
formatter; the `data-*` attributes shouldn't need to change.

## How to debug a flake

1. **Sub-case (a) eye-icon count > 0.** The clean fixture has NO
   `list-manage.com` URLs and no row should be tagged. If you see
   icons, the adapter cached a row from a sibling test — but each
   spec uses a fresh `chromium.launch` browser, so this should
   never happen. Confirm by inspecting `await
   page.locator('.mailshade-eye').evaluateAll(els =>
   els.map(e => e.outerHTML))`.
2. **Sub-case (a) popup KPI != 0.** The persistent-context dir is
   created per `launchPersistentContext('')`. Fresh = empty Dexie.
   If KPIs show > 0, you have stale `.output/` state — re-run
   `pnpm build` and `rm -rf test-results/`.
3. **Sub-case (b) elapsedMs > 1000.** CI is slow; bump the budget
   to 2000 if you see persistent flakes on Ubuntu runners. Local
   macOS will see < 50 ms.
4. **Sub-case (b) `data-pixel-count` not 1000.** The
   `gmail.adapter.ts insertOpenedBanner` filters
   `events.filter(e => e.type === 'pixel').length` — if the test
   synthesises events with the wrong type the count is off.
   Confirm `events[0].type === 'pixel'` in the inspector.

Run with the inspector:

```bash
PWDEBUG=1 pnpm exec playwright test edge-cases
```
