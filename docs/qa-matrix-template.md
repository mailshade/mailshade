# Mailshade Launch QA Matrix — Template

Per [`docs/04-technical-architecture.md` §12](04-technical-architecture.md) and
day-19 of [`docs/07-roadmap-4weeks.md`](07-roadmap-4weeks.md), every Mailshade
launch run must cover **6 mail clients × 5 user-journey scenarios = 30 cells**.

This file is the **empty grid**. Copy it to `docs/qa-matrix-results.md` for
the actual run; the results file is what `scripts/qa-matrix-checklist.mjs`
validates before submit.

## How to fill a row

| Column | Meaning |
|---|---|
| **Status** | exactly one of `pass`, `fail`, `n/a`, `blocked-by-creds`, `pending` |
| **Evidence** | spec filename, vitest file, BLOCKERS.md entry, screenshot path, or `—` |
| **Last verified** | `YYYY-MM-DD` (ISO) or `—` |
| **Notes** | one-line reason; required when status ≠ `pass` |

Status enum (enforced by `scripts/qa-matrix-checklist.mjs`):

- `pass` — observed working on the live client, or a real-path automated
  spec covers it.
- `fail` — observed broken. Must reference an open ACTION line in
  `BLOCKERS.md` (cells with `fail` block submit).
- `n/a` — scenario does not apply to this client by design (e.g. ProtonMail
  pixel events when image-proxy is on).
- `blocked-by-creds` — the worker / CI environment has no account for this
  client; the cell needs a human with credentials. Document the human
  action in `BLOCKERS.md`.
- `pending` — not yet attempted. Cells with `pending` block submit unless a
  matching `BLOCKERS.md` ACTION line names the same `(client, scenario)`
  pair.

Clients (fixed order, do not rename — the checklist greps on these):

1. **Gmail** (`mail.google.com`)
2. **Outlook consumer** (`outlook.live.com`)
3. **Outlook OWA/365** (`outlook.office.com` / `outlook.office365.com`)
4. **Superhuman** (`mail.superhuman.com`)
5. **Yahoo Mail** (`mail.yahoo.com`)
6. **ProtonMail** (`mail.proton.me`)

---

## Scenario 1 — Install → opt-in → eye-icon → opened banner

User flow: fresh install → 4-step onboarding → grants host permission for
the client → opens inbox → sees the eye icon on rows from known trackers →
opens a marketing email → sees the opened-email banner with pixel/link
counts.

| Client | Status | Evidence | Last verified | Notes |
|---|---|---|---|---|
| Gmail | pending | — | — | — |
| Outlook consumer | pending | — | — | — |
| Outlook OWA/365 | pending | — | — | — |
| Superhuman | pending | — | — | — |
| Yahoo Mail | pending | — | — | — |
| ProtonMail | pending | — | — | — |

## Scenario 2 — Link tracker → warning modal → open directly

User flow: in an open marketing email, clicks a link that goes through a
known click-tracker (Mailchimp `list-manage.com`, SendGrid `sendgrid.net`,
Iterable, etc.) → the link-warning modal appears with the unwrapped real
URL → clicks "Open directly" → the real URL opens (not the tracker).

| Client | Status | Evidence | Last verified | Notes |
|---|---|---|---|---|
| Gmail | pending | — | — | — |
| Outlook consumer | pending | — | — | — |
| Outlook OWA/365 | pending | — | — | — |
| Superhuman | pending | — | — | — |
| Yahoo Mail | pending | — | — | — |
| ProtonMail | pending | — | — | — |

## Scenario 3 — Trial → auto-downgrade → upgrade prompt

User flow: trial expired (`trialEndsAt < now()`, no `licenseKey`) → popup
shows expired-trial banner → Pro-gated UI (Senders whitelist, custom
domains) replaced with `UpsellNotice` → Upgrade tab renders the 4 Polar
pricing cards with working Founder CTA.

| Client | Status | Evidence | Last verified | Notes |
|---|---|---|---|---|
| Gmail | pending | — | — | — |
| Outlook consumer | pending | — | — | — |
| Outlook OWA/365 | pending | — | — | — |
| Superhuman | pending | — | — | — |
| Yahoo Mail | pending | — | — | — |
| ProtonMail | pending | — | — | — |

## Scenario 4 — License-key activation → Pro unlock

User flow: expired trial → user pastes a valid Founders license key into
the Options Upgrade tab → `LicenseKeyInput` transitions
`idle → loading → valid` → license state is persisted to `chrome.storage`
→ Senders whitelist becomes editable → popup TrialBanner hides.

| Client | Status | Evidence | Last verified | Notes |
|---|---|---|---|---|
| Gmail | pending | — | — | — |
| Outlook consumer | pending | — | — | — |
| Outlook OWA/365 | pending | — | — | — |
| Superhuman | pending | — | — | — |
| Yahoo Mail | pending | — | — | — |
| ProtonMail | pending | — | — | — |

## Scenario 5 — Edge cases: 0 trackers and 1000+ trackers in one email

Two sub-checks per client:

- **0 trackers**: inbox with no marketing rows → no eye icons render; an
  opened personal email shows no banner. Popup KPIs all `0` with an empty
  state. No console errors.
- **1000+ trackers**: one marketing email containing 1000+ pixels and 50+
  links → opened-email banner still renders with `data-pixel-count` and
  `data-link-count` populated, `elapsedMs < 1000 ms` (loose budget), no
  layout collapse. Banner formats counts (UI-side cap on the human label
  string is acceptable as a follow-up).

| Client | Status | Evidence | Last verified | Notes |
|---|---|---|---|---|
| Gmail | pending | — | — | — |
| Outlook consumer | pending | — | — | — |
| Outlook OWA/365 | pending | — | — | — |
| Superhuman | pending | — | — | — |
| Yahoo Mail | pending | — | — | — |
| ProtonMail | pending | — | — | — |

---

## Filling the grid

1. Copy this file to `docs/qa-matrix-results.md`.
2. Replace every `pending` cell with an actual `pass | fail | n/a |
   blocked-by-creds` after running the scenario, OR keep `pending` and
   add a matching ACTION line in `BLOCKERS.md` citing the same
   `(client, scenario)` pair.
3. Run `pnpm qa:checklist` — it fails CI if any cell is missing or any
   `pending` lacks a BLOCKERS.md ACTION.
4. Before Chrome Web Store submission, every cell must be `pass`,
   `n/a`, or `blocked-by-creds`. No `pending`, no `fail`.
