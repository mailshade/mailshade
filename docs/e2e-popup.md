# Playwright E2E — production reporting and popup refresh

> Current test contract as of 2026-07-14.

The extension E2E suite loads the built MV3 extension with a persistent
Chromium context. Production event recording does **not** use a debug-only
DNR-match callback or its feedback permission.

## What is verified

`tests/e2e/extension-load.spec.ts` verifies three independent responsibilities:

1. A known tracker image request from the Gmail origin is stopped by the
   enabled client's dynamic copy of the bundled pixel templates before it
   reaches the Playwright network route.
2. A forged `event:report` from an extension page is rejected as an
   unauthorized sender and is not persisted.
3. The built manifest does not contain the debug-only DNR feedback permission.

The split is intentional. Packed production Chrome does not expose a DNR-match
callback that can be used as the report source. Network blocking is proven by
the failed image request; user-facing tracker events are discovered and
attributed by content scripts and sent through `event:report`.

`tests/e2e/popup.spec.ts` verifies:

1. The built popup opens at `chrome-extension://<id>/popup.html` and replaces
   its loading state with exactly three numeric KPI cards.
2. A disposable extension copy has a Gmail host grant, and both events are
   sent from the isolated world of a real Gmail fixture tab through the same
   `event:report` RPC used by content scripts. Chrome therefore supplies the
   genuine `sender.tab` and Gmail URL checked by the service worker.
3. The service worker persists the first event, so the popup renders `1` from
   the real IndexedDB-backed report.
4. A second `event:report` is persisted and the service worker broadcasts
   `blockedEvent:new`; the first KPI changes from `1` to `2` within 500 ms.

The test never writes IndexedDB directly and never fabricates the broadcast.
The 500 ms bound is encoded as:

```ts
await expect(kpiValues.nth(0)).toHaveText('2', { timeout: 500 });
```

Internal names such as `BlockedEvent`, `totalBlocked`, and
`blockedEvent:new` are legacy API identifiers. The records can include DOM
detections as well as resources blocked by a known DNR rule, so public UI copy
describes them as detected trackers.

## Local run

```bash
pnpm install
pnpm exec playwright install chromium
pnpm build
pnpm test:e2e
```

Run one spec:

```bash
pnpm exec playwright test tests/e2e/popup.spec.ts
pnpm exec playwright test tests/e2e/extension-load.spec.ts
```

Use `PWDEBUG=1` before either Playwright command to open the inspector.

## Test bridge and data

`popup.spec.ts` opens `options.html` only as a controller. Its report helper
locates the Gmail fixture tab and calls `chrome.scripting.executeScript` in
that tab's isolated world. The helper does not alter or bypass production
sender validation. It sends a minimal event with:

- an origin-only `url`;
- tracker domain, client, and type;
- a deterministic fixture message/occurrence id; and
- no sender, message body, tab URL, or full tracker query.

The popup spec starts from a fresh disposable profile and checks the database
row count after the first service-worker write. There is no
`tests/fixtures/popup-seed.html`; DNR network behavior is covered separately by
the in-memory route fixture in `extension-load.spec.ts`.
