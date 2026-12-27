# Store-listing assets — operator runbook

How to (re)build the Chrome Web Store / Edge Add-ons launch assets for
Mailshade and how the CI gate keeps them honest. The paste-ready source files
are `marketing/store/store-listing.md` and
`marketing/store/privacy-practices.md`; the single operator-facing submission
guide is [`docs/CWS-LISTING-PASTE.md`](./CWS-LISTING-PASTE.md). Do not copy
listing or privacy answers from historical launch plans.

## Files at a glance

| Path                                              | Purpose                                             | Sized / Limited by      |
| ------------------------------------------------- | --------------------------------------------------- | ----------------------- |
| `marketing/store/screenshots/eye-icons-gmail.png` | Open message with real banner + one matching eye    | 1280×800, < 1 MB        |
| `marketing/store/screenshots/link-warning.png`    | Real warning with distinct tracking/direct URLs     | 1280×800, < 1 MB        |
| `marketing/store/screenshots/report.png`          | Populated production 30-day report                  | 1280×800, < 1 MB        |
| `marketing/store/screenshots/popup.png`           | Populated production popup, centred and readable    | 1280×800, < 1 MB        |
| `marketing/store/screenshots/onboarding.png`      | Real opt-in picker with all six webmail clients     | 1280×800, < 1 MB        |
| `marketing/store/promo-small.png`                 | Small Chrome Web Store promotional tile             | 440×280, < 1 MB         |
| `marketing/store/promo-marquee.png`               | Marquee Chrome Web Store promotional tile           | 1400×560, < 1 MB        |
| `marketing/store/promo.mp4`                       | Optional caption-led YouTube upload candidate       | 1280×720, 25 seconds    |
| `marketing/store/store-listing.md`                | Canonical manifest Title/Short + paste-ready Full   | 75 / 132 / 16 000 chars |
| `marketing/store/privacy-practices.md`            | Paste-ready privacy declaration                     | 9 canonical row labels  |
| `scripts/capture-store-screenshots.mjs`           | Deterministic Playwright capture + promo compositor | —                       |
| `scripts/check-store-listing.mjs`                 | CI gate (`pnpm store:check`)                        | —                       |

## Run locally

```bash
pnpm build                  # required — capture loads .output/chrome-mv3
pnpm store:capture          # writes 5 screenshots + 2 promo PNGs in-place
pnpm store:video            # optional; requires ffmpeg or FFMPEG_BIN
pnpm store:check            # dimensions, limits, pricing, locales, metadata
```

`pnpm store:capture` boots two Chromium contexts:

1. `chromium.launchPersistentContext` with a disposable copy of
   `.output/chrome-mv3` for the popup, report, and client-picker shots. The
   copy grants Gmail only inside the disposable profile so the popup exercises
   the production active-client gate. The current Dexie database version is
   discovered and seeded through an extension page, so KPI tiles, the chart,
   and the senders table contain meaningful data rather than placeholders.
2. A plain-headless `chromium.launch({ headless: true })` for the
   `eye-icons-gmail` and `link-warning` shots. `content-gmail.js` is a
   WXT unlisted script and is loaded into deterministic Gmail-shaped fixture
   pages. The i18n stub is built from the production English catalog. The
   warning fixture uses an encoded Iterable redirect whose original URL and
   decoded destination are intentionally different.

The runner then composes both promo tiles from the captured production popup
and Gmail surfaces. Chromium uses `--headless=new` for MV3 extension pages
(see `.dev-profile/common-issues/chrome-mv3.md` §5).

The capture clock is pinned by `CAPTURE_NOW_ISO` in the runner and installed
for both extension pages and the service worker. This keeps chart dates,
relative-time copy, trial state, and PNG hashes reproducible. Advance that
constant deliberately when preparing a genuinely new store refresh, then run
the capture twice and compare SHA-256 hashes for all seven PNGs.

`pnpm store:video` turns the reviewed PNG pack into the optional 1280×720
YouTube-upload candidate. It has no audio track: the captions in the visuals
carry the story. Set `FFMPEG_BIN=/absolute/path/to/ffmpeg` if ffmpeg is not on
`PATH`.

## Char-limit accounting

`pnpm store:check` parses `store-listing.md` by top-level `## Heading`
sections (case-insensitive), then strips markdown for character counts:

- `[text](url)` → `text`
- `**bold**` / `*italic*` / `` `code` `` → unwrapped
- Leading list markers (`- `, `* `, `1. `), blockquotes (`> `), and
  `### Subheading` markers are removed but their text is kept.
- HTML comments and ` ``` ` code-fence lines are removed.
- Multiple consecutive blank lines collapse to one.

Pass `--verbose` in your editor by reading the script — there is no flag,
the algorithm is small enough to inline-debug. The intent mirrors what
the Chrome Web Store Developer Dashboard textarea actually counts.

Editing tips:

- Bullet lists count fewer chars than prose because `- ` is stripped.
  If you want a denser short paragraph, prefer prose.
- The `### Pricing` and `### Support and links` subsections inside Full
  description are part of the Full description count — keep edits there
  in mind when approaching the 16 000-char ceiling.

## Screenshot regression playbook

| Symptom                                               | First thing to check                                                                                                                                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm store:capture` exits 1 with "build dir missing" | Run `pnpm build` first.                                                                                                                                                                         |
| Capture produces a 1280×799 PNG                       | Chromium's window decorations are stealing a row on macOS. Confirm `--window-size=1280,800` is in args and `viewport: { width:1280, height:800 }` matches.                                      |
| `popup.png` shows only the loading/setup state        | Confirm the disposable build promoted Gmail to `host_permissions`, `clients.gmail` is enabled, and the Dexie seed landed before navigation. The runner must still wait for KPI values `18,4,6`. |
| Popup is squeezed into a 360×540 corner               | Keep the explicit 1280×800 `body.popup-root` override and body-rect assertion. The popup UI itself remains 360 px wide but must be centred on a full branded canvas.                            |
| `report.png` has an empty chart                       | Recharts hasn't mounted. The runner waits for any of `[data-testid="activity-chart"]`, `.recharts-area`, or `[data-points]` — if all three selectors changed, update the wait.                  |
| `eye-icons-gmail.png` has 0 or several eye markers    | Confirm `content-gmail.js` is built and the fixture inserts exactly one production `.mailshade-eye` for the opened tracked message.                                                             |
| `link-warning.png` shows the fixture, no modal        | Confirm the fixture URL still matches the Iterable redirect decoder and that the real destination differs from the original tracker URL.                                                        |
| `onboarding.png` is stuck on the welcome step         | Confirm the current onboarding test IDs still expose `onboarding-cta-get-started`, `onboarding-step-clients`, and six client checkboxes.                                                        |
| A promo tile is blank or stale                        | Promo tiles are derived from popup/Gmail buffers captured in the same run. Fix the upstream surface or compositor; do not hand-edit the PNG.                                                    |

## CI wiring

`.github/workflows/ci.yml` runs `pnpm store:check` on every PR via a
`store-assets` job. The job intentionally does NOT run `store:capture` —
the screenshots are committed artifacts, so the check is a drift gate.
The capture step runs only when a launch tag (`v*`) is pushed, so
launch-prep PRs can replace assets and the gate catches dimension /
char-limit regressions before the listing is submitted.

## When to re-capture

Re-run `pnpm store:capture` whenever:

- the popup, report, or onboarding/client-picker UI changes — the seeded fixtures show
  the production code path; a layout shift means stale screenshots.
- the Gmail adapter `.mailshade-eye` insertion changes selector / shape.
- the link-warning modal layout changes (shadow-DOM template, button
  copy, palette, anything that could land mid-flow on a marketing shot).
- the extension icon, brand palette, headline, or promo compositor changes.
- the seeded data thresholds change — the runner currently produces 18
  events today, 151 tracker events in the selected 30-day report window, and
  a lower non-zero preceding window for the comparison KPI; if those numbers
  should change to better tell the story, edit `buildSeedEvents` in the runner.
- `CAPTURE_NOW_ISO` is intentionally advanced for a new listing refresh.

After re-capture, commit the regenerated PNGs together with the script
edit that produced them.

## Manual paste workflow at submit time

There are two separate publication surfaces:

- A listing-only update can change the Full description, localized detailed
  descriptions, screenshots, promotional tiles, category, privacy, and
  distribution without uploading a package.
- Title and Short description, including their localizations, resolve from
  `manifest.json` placeholders and packaged `src/public/_locales/`. They do not
  change in a listing-only submission. The refreshed values are packaged in
  the next approved package version. See `docs/launch-status.md` for the live
  public, submitted, and local-candidate versions.

For the Dashboard-managed fields, use this order:

1. Drag the 5 PNGs from `marketing/store/screenshots/` into the "Store
   listing → Screenshots" section in order: eye-icons-gmail → link-warning →
   report → popup → onboarding.
2. Copy the body of `## Full description` into Full description. Verify
   the "Pricing" subsection survived the paste (the dashboard textarea
   sometimes strips trailing whitespace; the gate already asserts the
   four tier prices, but eyeball it once after paste).
3. Switch to the "Privacy practices" tab and copy answers from
   `marketing/store/privacy-practices.md` into the matching dashboard
   questions. The data-type table maps one-to-one with the dashboard's
   questions. Chrome treats local processing/storage as collection, so use
   the explicit YES/NO value in each row; only Health is NO in the current
   canonical declaration.
4. Upload `marketing/store/promo-small.png` and
   `marketing/store/promo-marquee.png` into their matching promotional-image
   fields.
5. Set category to `Make Chrome Yours` → `Privacy & Security`.
6. Add all nine translated listings, pasting only the detailed descriptions
   from `marketing/store/store-locales/_locales/`. Localized names and short
   descriptions come from the packaged `src/public/_locales/` and arrive with
   the next package update.
7. In "Permissions justification" paste from
   `docs/permissions-justification.md` (verbatim — that file is the
   launch-checklist §1.3 canonical source).

Before a package update, run the metadata-contract check against the exact ZIP.
It verifies that `__MSG_extName__` and `__MSG_extDescription__` resolve to the
canonical Title and Short description in the packaged English locale; do not
manually duplicate those values in a listing-only submission.

See [`docs/CWS-LISTING-PASTE.md`](./CWS-LISTING-PASTE.md) for the complete
field-by-field submission workflow and [`docs/release-pipeline.md`](./release-pipeline.md)
for the immutable release-artifact handoff.

## When NOT to bypass the gate

Tempting workarounds and why each is wrong:

- "Add a placeholder PNG that's exactly 1280×800 even if it's a blank
  black square." — defeats the marketing purpose; reviewers might
  reject the listing for "uninformative" screenshots. Re-capture
  instead.
- "Bump the gate's limit to 16 100 chars." — the dashboard rejects at
  16 000, the gate's number is set to match the platform, not our
  copy-flow.
- "Skip `pnpm store:check` on the launch PR." — that's the one PR where
  the assets are most likely to drift; the gate is required on every
  PR for exactly that reason.

If a behavioral change in `.output/chrome-mv3` legitimately breaks the
runner (e.g. WXT renames the popup bundle path), fix the runner — not
the gate.
