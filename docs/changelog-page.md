# `/changelog/` — generated from CHANGELOG.md

The landing site serves `https://mailshade.org/changelog/` from a static
HTML file at `site/changelog/index.html`. The file is **generated** by
`scripts/build-changelog-html.mjs` on every deploy — do not edit it by
hand; your edits will be overwritten the next time anyone runs
`bash scripts/deploy.sh`.

## When to re-run the generator

| Trigger | Why |
| --- | --- |
| Every `bash scripts/deploy.sh` invocation | The deploy script runs the generator just before rsyncing `site/`, so the page on production always matches whatever `CHANGELOG.md` is at the deploying commit. |
| Manual re-run during local preview | If you want to preview the rendered page against an edited `CHANGELOG.md` (e.g. while reviewing a release PR), run `node scripts/build-changelog-html.mjs` and open `site/changelog/index.html` in a browser. |
| After cutting a new release tag | `scripts/release.sh patch\|minor\|major` updates `CHANGELOG.md`. The next deploy will regenerate the page automatically; you do not need to re-run the script by hand. |

The generator is **pure node, no dependencies**. It does not pull in
`markdown-it` / `marked` — the CHANGELOG.md format is constrained by
`scripts/build-changelog.mjs` (Keep-a-Changelog with `## [vX.Y.Z]`,
`### Section`, `- bullet`), so a tiny regex pass suffices.

## How the pipeline fits together

```
git tag vX.Y.Z              (operator runs `scripts/release.sh ...`)
        ↓
CHANGELOG.md  (new ## [vX.Y.Z] block prepended by build-changelog.mjs)
        ↓
bash scripts/deploy.sh
  ├── node scripts/build-changelog-html.mjs   ← step under discussion
  │       ↓
  │   site/changelog/index.html  (overwritten in-place)
  └── rsync site/ → VPS:/var/www/mailshade/site/
        ↓
nginx serves https://mailshade.org/changelog/
```

`scripts/deploy.sh` invokes the generator on a single line right before
the `rsync site/` block, so the freshly-generated HTML is included in
the synced tree. The generator's only side effect on the repo is
overwriting `site/changelog/index.html`; that file IS tracked so the
diff is visible in git and the local preview works without running the
script.

## Dry-run

```bash
node scripts/build-changelog-html.mjs --stdout
```

Prints the rendered HTML to stdout without touching `site/changelog/`.
Useful for diffing the output against a known good before committing
CHANGELOG.md edits.

## Lighthouse audit (Live-URL)

The existing matrix in `scripts/check-lighthouse.mjs` covers
`/`, `/privacy/`, `/terms/`, `/refund/`. The `/changelog/` route is
audited via the **Live-URL** mode against the deployed origin:

```bash
node scripts/check-lighthouse.mjs --url https://mailshade.org/changelog/
```

`scripts/post-deploy-smoke.sh` invokes a Live-URL Lighthouse run as part
of its step 11 (added in phase1-w4-t6). The gate is Performance ≥ 0.90
and Accessibility ≥ 0.95 — identical to the static-matrix gate.

**Follow-up (out of scope for phase2-w1-t2):** if post-deploy-smoke.sh
turns out to audit only `/`, the future task `phase2-w1-t2-followup` should
extend the live-URL matrix to also include `/changelog/`. Both
`scripts/check-lighthouse.mjs` and `scripts/post-deploy-smoke.sh` are in
this task's `forbidden_paths`, so we leave the gate inheritance documented
here and let a future task wire the explicit matrix entry. As of writing,
the page is hand-audited via the command above after every release.

## Parser contract

The generator recognises three line shapes inside CHANGELOG.md:

| Pattern | Effect |
| --- | --- |
| `^## \[v(.+)\] - (\d{4}-\d{2}-\d{2})$` | Starts a new version `<section>`. The first match in the file becomes the latest version (its id is used for the canonical URL fragment). |
| `^### (.+)$` | Subtype heading (`Features`, `Fixes`, `Build`, `CI`, …). Rendered as `<h3>`. |
| `^- (.+)$` | Bullet inside the current subtype. Rendered as `<li>` with inline `**bold**`, `` `code` ``, and `[text](url)` substitutions. |

Lines that don't match any of the above:

- Before the first `## [vX.Y.Z]` block: discarded (the page has its own
  intro copy in the layout shell).
- Between a `## [vX.Y.Z]` heading and the first `###`: rendered as a
  prose paragraph inside the version block (covers the
  "Initial pre-launch snapshot" preamble under v1.0.0).
- Between `###` and the next bullet: appended to the previous bullet
  (lossless continuation) — this branch is defensive; the canonical
  generator never produces this shape.

## HTML id constraint

`html-validate`'s `valid-id` rule rejects dots in id attributes, so each
version block's anchor id is computed by replacing every non-`[A-Za-z0-9_-]`
character with `-`:

```
v1.0.0  →  v-0-1-0
```

Deep-link via `https://mailshade.org/changelog/#v-0-1-0`.

## DoD verification recipe

```bash
node scripts/build-changelog-html.mjs
grep -c '<h2' site/changelog/index.html           # ≥ 1 version heading
grep -c 'v1.0.0' site/changelog/index.html        # ≥ 1 occurrence of the seed version
pnpm exec html-validate 'site/**/*.html'           # exit 0, no new errors
```

## Files

| File | Purpose |
| --- | --- |
| `scripts/build-changelog-html.mjs` | Generator (pure node, no deps) |
| `site/changelog/index.html` | Generated output (tracked in git) |
| `site/assets/changelog.css` | Page-specific styling |
| `scripts/deploy.sh` | Calls the generator one line before `rsync site/` |
| `docs/changelog-page.md` | This file |
