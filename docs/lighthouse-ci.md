# Lighthouse CI gate — `landing-lighthouse`

The `landing-lighthouse` job in `.github/workflows/ci.yml` is a
**required check** that gates `site/` on:

- `categories.performance.score >= 0.9`
- `categories.accessibility.score >= 0.95`

on `/` (the home route) for **both** desktop and mobile presets. Other
routes (`/privacy/`, `/terms/`, `/refund/`) are audited and reported,
but only the home route is strict — see the `strictRoutes` field in
`scripts/lighthouse-budget.json`.

## Runner contract

`scripts/check-lighthouse.mjs`:

1. Boots a tiny Node `http.createServer` on a free port serving the
   `site/` directory (no Express, no `http-server` — keeps the runner
   self-contained).
2. Launches headless Chrome via `chrome-launcher`. On local dev it
   discovers the system Chrome (macOS:
   `/Applications/Google Chrome.app/...`); in CI we set
   `CHROME_PATH=<playwright chromium binary>` so it reuses the
   Playwright cache already paid for by the e2e job.
3. For every route in `routes`, runs Lighthouse with
   `formFactor: desktop` and again with `formFactor: mobile`, with
   throttling presets baked into `presetConfig()` (matches the
   official `lighthouse:default` mobile preset + the bundled
   desktop-config throttling).
4. Asserts `categories.performance.score >= 0.9` and
   `categories.accessibility.score >= 0.95` on every entry in
   `strictRoutes`. Non-strict routes still get reported (`warn` tag)
   but do not fail the build — gives us headroom while we iterate
   copy on legal pages.
5. On failure, prints one `FAIL: route=... preset=... category=...
   score=... minScore=... diff=...` line per violated tuple and
   exits 1. Set `LHCI_REPORT_DIR=./lh-out` to capture the full
   Lighthouse JSON for each (route, preset) pair — CI uploads
   `lh-out/` as an artefact named `lighthouse-reports` on every run.

## Budget file

`scripts/lighthouse-budget.json` is the single tunable. Edit it to:

- Lower the floor (requires roadmap sign-off — DoD is 0.9 / 0.95).
- Add a strict route (move it from `routes` into `strictRoutes`).
- Audit a new category (push into `assertions[]`).

The runner re-reads it on every invocation; no code change is needed.

## Local invocation

```bash
pnpm lighthouse:ci                                   # audit all routes, fail on strict-route miss
LHCI_ROUTES=/ pnpm lighthouse:ci                     # only audit / (faster)
LHCI_PRESETS=desktop pnpm lighthouse:ci              # only desktop (faster, weaker signal)
LHCI_REPORT_DIR=./lh-out pnpm lighthouse:ci          # keep the per-run JSON for triage
```

## Live-URL mode (`--url`)

```bash
node scripts/check-lighthouse.mjs --url https://mailshade.org/
```

In live mode the runner skips the static server and audits the supplied
URL directly. The full `assertions[]` block is applied (Perf ≥ 0.9 /
A11y ≥ 0.95 by default), once per `presets[]` entry (desktop + mobile),
and **every** assertion is strict — there is no non-strict-route relief
in live mode. Exit code: 0 = all assertions pass, 1 = at least one
violation, 2 = malformed `--url`.

Used by `scripts/post-deploy-smoke.sh` step 11 to gate the live
deployment at `https://mailshade.org/` against the same thresholds the
CI gates the static `site/` build with. To audit a sub-route, pass the
full URL (`--url https://mailshade.org/privacy/`) — only the supplied
URL is audited, not the budget's `routes[]` list.

## How CI wires it

```yaml
landing-lighthouse:
  runs-on: ubuntu-latest
  needs: lint-and-typecheck
  steps:
    - actions/checkout, pnpm/action-setup, setup-node 22
    - pnpm install --frozen-lockfile
    - actions/cache @ ~/.cache/ms-playwright (key: pnpm-lock.yaml hash)
    - pnpm exec playwright install chromium (cache-miss only)
    - resolve CHROME_PATH from the cache
    - npx html-validate "site/**/*.html"
    - npx markdownlint "site/legal/*.md"
    - pnpm lighthouse:ci   (LHCI_REPORT_DIR=./lh-out)
    - actions/upload-artifact lh-out/   (always, retention 7d)
```

The Chromium cache is shared with the `e2e` job — same key, same
restore-keys — so on warm runners this job typically completes under
two minutes.

## Regression playbook

When `landing-lighthouse` goes red, the artefact `lighthouse-reports`
contains the full Lighthouse JSON per (route, preset). The failure
log line points you at which (route, preset, category) regressed.

### Performance regression

If `categories.performance.score < 0.9`:

1. Download the artefact, open the failing JSON.
2. Look at `lhr.audits.diagnostics.details` and the failed Opportunity
   audits (anything with `score < 1` under `performance` category).
3. The most likely cause for the static `site/` is:
   - Adding a heavy hero asset (the SVG demo). The cap is 1.5 MB but
     "compressed" — re-export with `svgo` or re-encode the GIF with
     gifski at lower fps.
   - Inlining a large JS bundle. The Founders-quota fetch is < 1.5 KB
     by design; if you exceed 2 KB, split into a deferred
     `<script src=".../founders.js" defer>`.
   - Pulling in a web font. We use the system stack on purpose.

### Accessibility regression

If `categories.accessibility.score < 0.95`:

1. Two audits have weight=7 each (highest weight in the category):
   - `color-contrast` — common failure: a muted-grey caption against
     the dark background. Fix: bump the colour up. We treat
     `#9097a3` on `#0f1115` (≈ 5.96:1) as the floor; never go darker.
   - `link-in-text-block` — body-copy `<a>` without an underline.
     `assets/style.css` has a generic rule that auto-underlines `<a>`
     inside `main p`, `main li`, `figcaption`, and `article.legal`;
     keep new inline links inside those containers.
2. Most failures are caught by the html-validate step that runs
   immediately before Lighthouse — a missing `alt`, an empty
   `aria-label`, or a heading-order skip will surface there first
   without burning the Chromium boot.

## Why not `@lhci/cli`?

We considered it. It's heavier (~80 MB extra in node_modules),
introduces a second config file (`lighthouserc.json`), and our budget
is one line per category. Calling `lighthouse` directly through
`chrome-launcher` is ~5 MB of new deps and the runner stays under
350 lines of plain Node. If we later need GitHub-status integration
or upstream-server uploads, we can swap to `@lhci/cli` without
changing the budget file.
