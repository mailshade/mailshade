# Landing site — `site/`

The public landing at `https://mailshade.org` is a **pure-static**
deployable rooted at `site/`. No SPA, no build step beyond what is
already present. `scripts/deploy.sh` rsyncs `site/` unchanged to
production.

## File map

```
site/
├── index.html              # Hero + comparison table + pricing + GitHub link + Founders-quota urgency element
├── assets/
│   ├── style.css           # All styling for landing AND legal pages. Plain CSS, no preprocessor.
│   └── demo-block.svg      # Animated demo (inbox row → red eye icon reveals blocked tracker domain)
├── legal/
│   ├── privacy.md          # Markdown source for the privacy page
│   ├── terms.md            # Markdown source for the terms page
│   ├── refund.md           # Markdown source for the refund page
│   └── .markdownlint.json  # MD013/MD041/MD033 relaxations scoped to legal/
├── privacy/index.html      # Rendered privacy page (manually kept in sync with legal/privacy.md)
├── terms/index.html        # Rendered terms page
└── refund/index.html       # Rendered refund page
```

## Hero demo asset

`site/assets/demo-block.svg` is the eye-icon-reveal animation referenced
from the hero. It is shipped as a **5 KB animated SVG** because the
worker environment that produced the launch artefact could not capture
a Playwright + ffmpeg recording deterministically. The SVG mimics:

1. A tracking pixel request flies in from the left.
2. The Mailshade shield catches it with a pulse.
3. A red eye icon fades in on the affected row.
4. A "Blocked tracker — `px.list-manage.com`" tooltip appears.

The cap from the task spec is **1.5 MB** — the SVG ships well under.

### Production-capture protocol (if/when we replace it with a real recording)

Use either flow and overwrite `site/assets/demo-block.svg` (or save a
sibling `demo-block.gif` and update the `<img src=...>` attribute on
`site/index.html`):

**Option A — Playwright + ffmpeg + gifski**

```bash
# 1. Record a 6-second Chromium session of Gmail receiving a tracker-bearing
#    message and Mailshade blocking it. Record to .webm via Playwright's
#    `video: { mode: 'on' }` recording option.
pnpm exec playwright codegen --output tmp/landing-demo.spec.ts \
  https://mail.google.com

# 2. Re-encode to a 480x320 GIF, palette-optimised.
ffmpeg -i tmp/playwright-artifacts/*.webm \
  -vf "fps=24,scale=480:-1:flags=lanczos,palettegen" tmp/palette.png
ffmpeg -i tmp/playwright-artifacts/*.webm -i tmp/palette.png \
  -filter_complex "fps=24,scale=480:-1:flags=lanczos[x];[x][1:v]paletteuse" \
  -loop 0 tmp/demo-block.gif

# 3. (Optional, smaller) Re-encode with gifski for cleaner palette dithering.
gifski --fps 24 --width 480 --quality 80 -o site/assets/demo-block.gif \
  tmp/frames/*.png
```

**Option B — QuickTime + gifski**

1. Record the screen with QuickTime (Cmd+Shift+5 → Record selected portion).
2. Crop to 480×320 in QuickTime → Trim.
3. Export frames with `ffmpeg -i src.mov -vf fps=24 out_%04d.png`.
4. `gifski --fps 24 --width 480 --quality 80 -o site/assets/demo-block.gif out_*.png`.
5. Verify size ≤ 1.5 MB.

Update the `<img src>` and `width`/`height` on `site/index.html` if the
format changes from SVG.

## Founders-quota urgency element

`site/index.html` contains a tiny inline `<script type="module">` that
fetches `https://auth.mailshade.org/polar/founder-quota` with an 800 ms
timeout and renders one of three strings inside the `.pricing-card.founder`:

| State                                              | Visible text                |
|----------------------------------------------------|-----------------------------|
| Fetch resolved within 800 ms, `remaining > 0`       | `<N> of 1000 licenses left` |
| Fetch resolved within 800 ms, `remaining = 0`       | `Founder tier closed`       |
| Fetch errored OR timed out OR aborted (offline)     | `1000-license launch cap`   |
| Pre-fetch (page just loaded)                        | element hidden (`[hidden]`) |

Prerender hides the element until at least one path resolves so we
never flash inaccurate "X of 1000" copy from a stale build. The script
is < 1.5 KB minified; we inline it rather than splitting a separate
`.js` to keep the LCP path single-request.

## Comparison table — citation discipline

Every row that is NOT Mailshade carries an inline `<a class="ref" ...>[N]`
citation that resolves to the source link inside `<p class="citations">`
below the table. Cells we can't confirm carry `<span class="unconfirmed">†</span>`
with a tooltip "unconfirmed as of 2026-05-21" — we never substitute a
green check for a cell we have not actually verified.

Source last-verified-on date: **2026-05-21** (footer of the table).
When you re-verify, update both the date and any cells whose state has
changed in the linked listing.

## Pricing — single source of truth

Pricing tier copy MUST match `docs/polar-products.md` byte-for-byte
for the four tiers (Founders Lifetime $19 cap 1000, Lifetime $59,
Annual $29, Monthly $3.99). When `docs/polar-products.md` changes,
`site/index.html` is the second file to update in the same commit.

## Legal pages — Markdown + rendered HTML

Each of `site/{privacy,terms,refund}/index.html` is a polished render
of the corresponding `site/legal/*.md` source. We keep both for two
reasons:

1. The rendered HTML carries `<header>`/`<footer>` chrome that the
   markdown does not, and we want exact control over the heading
   hierarchy, back-to-home link, and skip-link.
2. The markdown remains the canonical "source" for legal review —
   easier to diff in PRs, easier for legal counsel to redline.

If you change a markdown source, update the corresponding `index.html`
in the same commit. `npx markdownlint site/legal/*.md` and
`npx html-validate site/**/*.html` both gate this in CI.

## Lighthouse budget

`site/` is gated in CI on Performance ≥ 0.9 AND Accessibility ≥ 0.95
on `/` for both desktop and mobile presets. See `docs/lighthouse-ci.md`
for the runner contract, the budget JSON, and the regression playbook.

The most common regressions:

- Adding an inline link without underline (Lighthouse fails
  `link-in-text-block` because we use a green link on a near-white body).
  Fix: any `<a>` in body text needs the inherited underline from the
  `main p a, main li a, article.legal a` rule in `assets/style.css`.
- Lifting a muted-grey caption below ~4.5:1 contrast against the dark
  background. Fix: use `--color-fg-muted` (≥ 4.5:1) and never go below
  `#9097a3` on `#0f1115`.

## Deploy

`scripts/deploy.sh` (owned by `phase1-w3-t7`) rsyncs `site/` unchanged.
This task does NOT push to the VPS — `phase1-w4-t6` is the deploy
task. We only land the artefact + the CI gate here.
