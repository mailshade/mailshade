# Bundle budgets — phase1-w2 DoD #5

`pnpm check:bundle` (`scripts/check-bundle-size.mjs`) enforces hard raw-byte
caps on every user-visible surface so the extension stays cheap to download
and fast to first paint. It runs in CI after `pnpm build` and before
`pnpm zip`; a single overrun fails the build.

## Budgets

| Surface          | Cap (raw bytes) | Cap (KB) | Why                                                  |
| ---------------- | --------------- | -------- | ---------------------------------------------------- |
| `content-*.js`   | 81 920          | 80 KB    | Injected into every supported webmail tab. Per‑file. |
| popup raw total  | 153 600         | 150 KB   | Toolbar popup — opens-on-click; must feel instant.   |
| report raw total | 286 720         | 280 KB   | Full report page; slightly larger budget for charts. |

The client and opt-in content scripts checked individually: `content-gmail.js`,
`content-outlook.js`, `content-superhuman.js`, `content-yahoo.js`,
`content-protonmail.js`, `content-unknown-pixels.js`, and
`content-scripts/mailshade-success.js`.

## Per-surface resolution algorithm

A surface's "raw total" is the sum of every file the surface HTML pulls in
**eagerly** — the bytes the browser must fetch before first paint:

1. Start with `<surface>.html` itself (`.output/chrome-mv3/popup.html` or
   `report.html`).
2. Parse the HTML and collect URLs from:
   - `<script type="module" src="…">` — the main bundle entry,
   - every `<link rel="modulepreload" href="…">` — chunks the bundler
     promises to fetch _immediately_ in parallel,
   - every `<link rel="stylesheet" href="…">` — render-blocking CSS.
3. Strip the leading `/`, resolve each URL against `.output/chrome-mv3/`,
   `statSync` for the byte size.
4. Sum all of the above.

What is intentionally **excluded**:

- async/lazy chunks imported via `import()` or `React.lazy()`. They appear
  in `.output/chrome-mv3/chunks/` but are NOT named by `popup.html` or
  `report.html`, so the browser only fetches them after the user does
  something that needs them. phase1-w2-t6 deliberately split the report's
  Recharts dependency and the shared Hawk SDK behind dynamic imports for
  exactly this reason — counting them again here would re-impose the cap
  that the lazy split was supposed to relieve.
- the service worker (`background.js`), the options page, the onboarding
  page — they have their own surfaces and their own implicit caps via the
  general "don't ship multi-megabyte chrome extensions" rule; the t7 DoD
  does not gate them yet.

For content scripts the algorithm collapses to step 1: WXT emits each
`content-*.js` as a self-contained bundle with no `<script>` host page, so
the raw size of the `.js` file _is_ the raw total.

## Running locally

```sh
pnpm build           # produces .output/chrome-mv3/
pnpm check:bundle    # parses + sums; exits 0 within budget, 1 with details on FAIL
```

Sample output (current main, all within budget):

```
surface                raw B   raw KB  cap KB  pct    status
content-gmail.js       6028    5.89    80      7.4%   PASS
content-outlook.js     6812    6.65    80      8.3%   PASS
…
popup                  31127   30.40   150     20.3%  PASS
report                 177773  173.61  280     62.0%  PASS
```

On overrun the script also prints the per-surface eager breakdown so the
offending chunk is obvious without digging through WXT's analyzer.

## Resolving a regression

When `pnpm check:bundle` fails:

1. **Read the breakdown.** The largest line in the failing surface's
   "eager breakdown" is almost always the culprit chunk.
2. **`pnpm build` then `du -k .output/chrome-mv3/chunks/*.js`** sorted
   desc. Diff against the previous build (or the sample sizes above) to
   find the chunk that grew.
3. **Most common cause: a heavy dep slipped into the eager graph.**
   Suspects:
   - **Recharts** in the popup — must stay behind `React.lazy()` (see
     `src/ui/components/ActivityChart.tsx` + `ActivityChartRecharts.tsx`).
   - **`@hawk.so/javascript`** at module top-level — must stay behind a
     dynamic `import('@hawk.so/javascript')` in `popup/main.tsx` and
     `report/main.tsx`.
   - **lodash / dayjs / moment** — almost never needed; use native
     `Intl.*` and small helpers.
4. **Trace the import.** `grep -rn 'recharts\|@hawk.so' src/entrypoints/`
   shows which entrypoint pulled it in. If a static import has appeared,
   wrap the caller in `React.lazy(() => import('./Heavy'))` or
   `await import('@hawk.so/javascript')` from inside a handler.
5. **Confirm tree-shaking.** Named imports (`import { LineChart } from
'recharts'`) tree-shake; default/star imports often do not. Check
   `wxt.config.ts`'s vite/esbuild settings if a known-tree-shakable lib
   is dragging the world along.
6. **Last resort: split the surface.** If a feature genuinely needs more
   code than the cap allows, push the optional portion into a lazy
   chunk fed by a feature flag or user gesture — do not raise the cap
   without team review.

## Why the algorithm is parser-based, not WXT-report-based

WXT's build report (`pnpm build` final summary) lists chunk sizes but
double-counts shared chunks and uses gzipped byte counts. The DoD
specifies _raw_ bytes (what Chrome pays to download + parse) and demands
per-surface totals, which requires walking the HTML — so the script reads
`.output/chrome-mv3/*.html` directly and uses `fs.statSync` on the
referenced chunks. No dependency on WXT internals; only `node:fs` and
`node:path` from Node 20 stdlib.
