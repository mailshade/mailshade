# E2E spec — `tests/e2e/report.spec.ts`

Closes **phase1-w2 DoD #4** (the gap the report unit test
`src/entrypoints/report/__tests__/App.test.tsx` cannot close because
happy-dom reports zero size for `ResponsiveContainer`, so Recharts
never paints under jsdom-class DOMs).

## What the spec proves end-to-end

1. **Recharts AreaChart actually mounts in real Chromium.**
   - Selector `[data-testid="activity-chart"][data-points="30"]`
     guarantees the React wrapper saw 30 samples.
   - Selector `.recharts-area path` guarantees Recharts measured a
     non-zero size *and* painted the area curve. The unit test mocks
     `ResponsiveContainer` for exactly this reason — this e2e is the
     production proof.
   - The path's `d` attribute is parsed and required to encode
     ≥ 30 coordinate pairs. Area paths emit
     `M x₀,y₀ L x₁,y₁ … L x₂₉,y₂₉ L x₂₉,baseline L x₀,baseline Z`,
     so the literal coordinate-pair count is well above 30 — the
     lower bound is robust to minor Recharts refactors (e.g. step
     interpolation, dot-rendering tweaks).
2. **Client filter narrows the SendersTable.** Starting state shows 8
   unique seeded senders (4 gmail × 4 outlook, both under the free
   tier's 10-row limit). Clicking `[data-testid="filter-client-gmail"]`
   adds `gmail` to an otherwise-empty client list — narrowing the
   visible `[data-testid="senders-row"]` count from 8 → 4. The test
   asserts both the exact `4` and `after < before` so an off-by-one
   regression in either direction trips.
3. **Export CSV download.** Captured via Playwright's
   `page.waitForEvent('download')`, saved to a tmp dir, and read back.
   - First physical line **must** equal the RFC 4180 header from
     `src/utils/csv.ts` (kept as `CSV_HEADER` in the spec).
   - Lines are split on `\r\n` (RFC 4180 record terminator), trailing
     empty entry stripped — `lines.length - 1` is the data-row count.
   - Data-row count must equal the visible `[data-testid="activity-row"]`
     count (both come from `filteredActivity` in
     `src/entrypoints/report/App.tsx`).
   - Sanity: every CSV row's last column (`client`) is `gmail`.

## How seeding works

`tests/fixtures/report-30day-seed.ts` exports `buildSeedEvents(nowMs)`
returning a deterministic 30-event list (one per day for the previous
29 days through "now − 5 s"). The 5-second backstop is required —
an earlier draft used `+1 s` and the report's
`to = Date.now()` evaluated **before** event #0's timestamp, so the
report-engine returned 29 events and the chart showed `data-points=29`.

The seed is written directly into `MailshadeDB.events` from the
`chrome-extension://<id>/options.html` page (same origin as the SW →
same IndexedDB). Before the raw IDB write, the spec sends a no-op
`report:get` to force the SW to call into Dexie — which is what
creates `MailshadeDB v1` with the `events` object store. Without that
kick, opening MailshadeDB raw would create a schemaless v1 and the
write transaction would reject (`events store missing`).

The production read path
(`reportEngine.getReport → db.events.where('timestamp').between(...)`)
runs verbatim — it's the *write* side that's short-circuited, and the
shape of what's written matches `BlockedEvent` in `src/core/types.ts`.

## Filter quirk worth knowing

`FilterBar.toggleClient` treats an empty `clients` array as "all":
every checkbox shows `checked={true}`. Clicking a checkbox while the
array is empty therefore *appends* that client (because
`[].includes('gmail') === false`), narrowing the filter rather than
toggling that one off.

Consequence for the spec: `locator.check()` is a **no-op** here
because Playwright considers an already-checked box checked enough.
We use `locator.click()` to force the toggle. An earlier failing run
landed on this exact trap — the click is intentional, do not "fix"
it to `.check()`.

## Debugging a flake

1. **`data-points="30"` selector times out.**
   - First, run the spec with `--headed --debug` and check that
     `Date.now() - nowMs` (the latency between seed and fetch) is well
     under `DAY_MS - 5_000`. If it isn't, the `range='30d'` window is
     missing the oldest event — bump the 5 s anchor in
     `buildSeedEvents` upward.
   - If the data is fine but the wrapper shows `data-points=7`, the
     `selectOption('30d')` didn't reach React. The 200 ms debounce in
     `report/App.tsx` is the usual suspect; `expect.poll` would mask
     it but we use a hard `waitForSelector` because the debounce + IDB
     read is reliably well under 5 s.

2. **`.recharts-area path` selector times out, but `data-points="30"`
   succeeds.**
   - The Suspense fallback is still showing. The lazy
     `ActivityChartRecharts-*.js` chunk (look for it in
     `.output/chrome-mv3/chunks/`) hasn't loaded. Check that the
     build actually emitted the chunk (`pnpm build && ls
     .output/chrome-mv3/chunks/ActivityChartRecharts*.js`).
   - On flaky CI, `--headless=new` sometimes paints `width: 0` for
     `ResponsiveContainer` for a few frames. Bumping the timeout to
     10 s is fine; switching to non-headless is not (CI doesn't have
     a display).

3. **Senders count doesn't narrow from 8 → 4.**
   - The click on `filter-client-gmail` landed on a `.check()` instead
     of `.click()` — see the filter-quirk note above.
   - Or: license metadata flipped Free → Pro (`SendersTable` shows
     up to 30 rows under Pro, so 8 → 4 still narrows but other size
     assumptions break). The SW currently has no `license:get`
     handler so the App falls back to Free; if a future task wires
     license, re-tune the seeded sender count.

4. **CSV row count ≠ activity-row count.**
   - The CSV is generated from `filteredActivity` in App.tsx —
     `report.recentActivity` filtered by `filter.clients`. If those
     diverge, look for a change in
     `src/entrypoints/report/App.tsx` (`filteredActivity` memo) or
     in `reportEngine.getReport` (the `events.slice(-50).reverse()`
     trailing edge).

5. **Header drift.**
   - `CSV_HEADER` in the spec is a literal copy of `HEADER_FIELDS` in
     `src/utils/csv.ts`. If `csv.ts` reorders columns or adds one,
     update both. The byte-for-byte equality assertion (`expect.toBe`)
     will tell you immediately.

## Running locally

```bash
pnpm build                 # produces .output/chrome-mv3
pnpm exec playwright test report.spec.ts
pnpm test:e2e              # runs the full chromium-extension suite
```

`pnpm test:e2e` is the gate CI runs (`projects[].testMatch` in
`playwright.config.ts` now includes `report.spec.ts`).
