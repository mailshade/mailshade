# Historical blockers and QA log

## Archived state — 2026-09-04

This dated section and its action items record historical development. The public distribution mirrored here is Chrome 1.2.16. See [README.md](README.md) for the current mirror and official source links. The candidate discussed below was the
[1.2.3 QA follow-up candidate](docs/release-1.2.3-qa-polish-20260904.md), prepared
locally from public 1.2.2. At the 2026-09-04 checkpoint it had not been uploaded
or published. At that time public source was
`2f5bbeb7947df602157346d8f93157722d35c616`.

- An accepted independent QA report covers selected authenticated Gmail,
  Outlook.com and Proton scenarios on public 1.2.2: tracking links, ordinary
  message workflows, CSV and retention, plus opt-in Shield in Gmail. The
  report's eleven defect entries concern Trocker, not Mailshade. This is not
  live acceptance of the new candidate.
- At that checkpoint, still unverified: Yahoo and separate Microsoft 365/OWA; Shield in
  Outlook/Proton; independent Proton pixel blocking when the provider already
  blocks images. Some image controls returned 404, so they do not establish
  successful image rendering.
- At that checkpoint, candidate paid purchase, connected activation/restore/portal and
  persisted post-payment entitlement remain unverified. The dated sandbox and
  May production purchase/refund records below are historical evidence, not a
  current billing PASS or authorization for another purchase.
- Candidate implementation, local verification and exact ZIP/source hashes
  follow the dated plan. Source publication and Store submission are separate
  later steps; this preparation does not perform them. Old Edge, monitoring
  and campaign actions below are historical.

At that checkpoint, deployment build 1 and its nine public checks covered the
Mailshade webhook only. Extension distribution and billing were separate checks.
Deployment work was managed outside the public source snapshot.

## Historical blocker log — not a current action list

The dated records below preserve the evidence and instructions as they were
written. Their version numbers, test totals, credential assumptions, release
recipes and suggested human actions must not be treated as current state.
Each line: week → what → suggested action at that time.

## phase0-w1 (logged 2026-05-21T09:58:46.893380+00:00)

## phase0-w1 (logged 2026-05-21T10:32:22.239409+00:00)

## phase0-w1 (logged 2026-05-21T11:11:00.211470+00:00)

## phase1-w1 (logged 2026-05-21T12:39:58.594952+00:00)

- RESOLVED 2026-05-23: `package.json` now has `pnpm typecheck`
  as a `tsc --noEmit` alias. Verified locally with `pnpm lint`,
  `pnpm compile`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and
  `pnpm test:e2e`.
- RESOLVED 2026-05-23: extension-load smoke is machine-gated by
  `tests/e2e/extension-load.spec.ts`. The full Playwright suite is
  14/14 green and includes the SW -> DNR -> IndexedDB row assertion.
- RESOLVED 2026-05-23: `src/core/reportEngine.ts` has focused Vitest
  coverage in `src/core/__tests__/reportEngine.test.ts` for
  `recordEvent`, sender-stat updates, duplicate handling, `groupByDay`,
  top-N senders, client filtering, and `recentActivity`.
- RESOLVED 2026-05-23: `react/jsx-no-literals` is enforced as an
  error for production UI files; test fixtures intentionally disable it.
- RESOLVED 2026-05-23: `src/content/clients/` exists with the Gmail,
  Outlook, Superhuman, Yahoo, and ProtonMail adapters plus fixture tests.

## phase1-w1 (logged 2026-05-21T12:47:53.565990+00:00)

- RESOLVED 2026-05-23: duplicate of the phase1-w1 machine-gate
  items above. `pnpm typecheck`, extension-load Playwright smoke, and
  `reportEngine` unit coverage are present and passing.
- RESOLVED 2026-05-23: duplicate of the i18n guard and
  `src/content/clients/` scaffold items above. `src/utils/i18n.ts`
  exports `pluralize`.

## phase1-w2 (logged 2026-05-21T17:03:00 — phase1-w2-t4)

- Manual QA on a real Outlook account (outlook.live.com + outlook.office.com + outlook.office365.com) NOT performed by worker.
  evidence: Automated DoD complete — vitest 125/125 green, 13 outlook adapter cases passing against fixtures that mimic both consumer (data-testid="sender-name") and OWA (span[title]) shapes, plus `tests/fixtures/outlook-inbox.html` carries both shapes side-by-side. Built `.output/chrome-mv3/content-outlook.js` = 8 KB (cap 80 KB). Manifest sanity check passes. The roadmap line "verified on a real Outlook test account" requires Microsoft account credentials the worker environment does not hold (no Microsoft account in `.dev-profile/developer.md` — only Google [operator email withheld]).
- ACTION (human): sign in to a real Outlook inbox (consumer + OWA both), load the unpacked `.output/chrome-mv3/` via chrome://extensions, open the inbox, confirm the eye-icon appears on rows whose sender domain matches a recent BlockedEvent and that the opened-email banner renders with correct pixel/link counts. Log selector quirks discovered (especially for the OWA `[role=document]` fallback path) back to this BLOCKERS.md so a follow-up worker can patch `src/content/clients/outlook.adapter.ts` host-branching logic.

## phase1-w2 (logged 2026-05-21T17:15:00+00:00, phase1-w2-t5)

- Manual QA against the real Superhuman / Yahoo Mail / ProtonMail web clients
  evidence: Worker env has no Superhuman account (invite-only paid product),
  no Yahoo Mail cookies, no ProtonMail account. Adapters ship with selectors
  derived from public sources (Superhuman demo videos, the open-source
  protonmail-web repo, Yahoo Capri public DOM dumps). Vitest covers the
  fixture HTML; bundle sizes 7.09/6.62/6.91 kB raw ≤ 80 KB DoD.
- ACTION: Pre-eval manual QA — load .output/chrome-mv3 via chrome://extensions
  → Load unpacked, then sign into each of mail.superhuman.com, mail.yahoo.com,
  mail.proton.me with a marketing-newsletter-laden inbox, and confirm:
  (a) eye icons render next to sender chips on rows with known trackers;
  (b) opened-email banner appears on a marketing message;
  (c) no console errors on the first 30s of inbox interaction.
- ACTION: If real-DOM selectors diverge from the fixture (especially likely
  for Superhuman whose data-testid is recon-only), Eval should file a fix
  task for phase1-w2 to update the adapter constants — the structural
  shape (5-method ClientAdapter + per-client fallback chain) is correct.
- ACTION: ProtonMail-specific: confirm whether the user's Settings → Email →
  Privacy & Tracking image proxy is on; if so, the eye/banner will reflect
  link-tracker events only (no pixel events), as documented in the adapter
  header. Decide if the UX should warn the user that the proxy hides pixel
  attribution from Mailshade.

## phase1-w2 (logged 2026-05-21T15:23:53.349274+00:00)

- All 6 adapters loaded under their respective hosts in manual QA produce at least one eye icon next to a tracker-bearing email and an opened-email banner with the correct tracker count
  evidence: Behavioral DoD — requires loading the unpacked extension into Chrome and signing into mail.google.com, outlook.live.com/office.com/office365.com, mail.superhuman.com, mail.yahoo.com, mail.proton.me. Not done in worker env (no creds). BLOCKERS.md phase1-w2 entries (2026-05-21T17:03 + 17:15) flag Outl
- RESOLVED 2026-05-23: popup KPI behaviour is covered by
  `tests/e2e/popup.spec.ts`; it opens the built popup, reads
  Dexie-backed values, and asserts re-render within 500 ms after a
  `blockedEvent:new` broadcast.
- RESOLVED 2026-05-23: report behaviour is covered by
  `tests/e2e/report.spec.ts`; it seeds 30 days of events, checks the
  Recharts surface, narrows by client, and validates CSV export.
- RESOLVED 2026-05-23: format drift/pre-commit and nested dist lint
  issues are closed; `pnpm lint` exits 0 with warnings tolerated by the
  current gate.

## phase1-w3 (logged 2026-05-21T18:56:38.499807+00:00)

- Right-click on a sender row in a supported client shows both context-menu items and selecting them mutates the corresponding Dexie row
  evidence: RESOLVED 2026-05-23. All five content entrypoints register
  `chrome.runtime.onMessage` for `content:resolveSenderAtElement`, the
  Gmail round-trip is covered by `tests/e2e/contextmenu-resolver.spec.ts`,
  and the full `pnpm test:e2e` run is 14/14 green.
- RESOLVED 2026-05-23: eslint nested dist ignore and unused
  eslint-disable drift were fixed; `pnpm lint` exits 0.

## phase1-w3 (logged 2026-05-21T19:02:59.407135+00:00)

- Right-click on a sender row in a supported client shows both context-menu items and selecting them mutates the corresponding Dexie row
  evidence: RESOLVED 2026-05-23; duplicate of the phase1-w3 entry
  above.

## phase1-w4-t4 (logged 2026-05-22T03:40:59+00:00 — QA matrix creds-blocked cells)

The launch QA matrix (`docs/qa-matrix-results.md`) carries 14
`blocked-by-creds` cells across scenarios 1, 2 and 5. Each cell needs
a human with a real account to flip from `blocked-by-creds → pass`
(or `fail` + a separate fix task) before the submit gate goes green.
All four creds-blocked clients ship full adapter-level Vitest coverage
on representative fixtures, so the residual risk is live-DOM drift,
not adapter logic.

- ACTION (Outlook consumer, scenario 1 + scenario 2 + scenario 5):
  Sign into a Microsoft consumer account at outlook.live.com, load
  `.output/chrome-mv3/` via chrome://extensions → Load unpacked,
  confirm (a) eye icons appear on tracker-bearing rows, (b) opened-
  email banner renders, (c) link-tracker modal renders + Open
  directly navigates to the real URL, (d) inbox with 0 trackers shows
  no eye icons and popup empty-state, (e) a marketing email with ≥
  1000 pixels renders the banner without layout collapse. Log any
  selector drift back here so a follow-up worker can patch
  `src/content/clients/outlook.adapter.ts`. Creds needed: Microsoft
  consumer account with at least one marketing newsletter in inbox.
  2026-05-27 partial progress: consumer Outlook account was reachable and
  a privacy-preserving bare-DOM probe found 6 live inbox rows matching
  `[role="listbox"] [role="option"][aria-label]`; all 6 had a parseable
  sender through the existing `span[title]` fallback. Still not a full pass:
  the unpacked extension must be loaded with a seeded tracker event before
  `.mailshade-eye`, `.mailshade-banner`, and the link-warning modal can be
  verified on live Outlook.

- ACTION (Outlook OWA/365, scenario 1 + scenario 2 + scenario 5):
  Same as above but against `outlook.office.com` or
  `outlook.office365.com` (the OWA branch of `outlook.adapter.ts`
  uses a different DOM shape — `span[title]` for the sender). Creds
  needed: Office 365 tenant account.

- ACTION (Superhuman, scenario 1 + scenario 2 + scenario 5):
  Same procedure at `mail.superhuman.com`. Selectors in
  `superhuman.adapter.ts` were derived from public videos /
  screenshots — likely candidate for live-DOM drift. Creds needed:
  paid Superhuman seat (invite-only).

- ACTION (Yahoo Mail, scenario 1 + scenario 2 + scenario 5):
  Same procedure at `mail.yahoo.com`. Yahoo "Capri" DOM is reasonably
  stable but `r.yahoo.com` link redirector should be exercised
  end-to-end for scenario 2. Creds needed: Yahoo Mail account.

- ACTION (ProtonMail, scenario 1 + scenario 5):
  Same procedure at `mail.proton.me`. **Important:** confirm whether
  the user has Settings → Email → Privacy & Tracking → image proxy
  ON. With proxy on, the eye/banner will surface link-tracker events
  only (no pixel events) — documented in the adapter header. Decide
  whether the popup needs to warn the user that proxy mode hides
  pixel attribution. Creds needed: ProtonMail account. Scenario 2 is
  `n/a` for ProtonMail by design (server-side strip of outgoing
  tracker redirectors).

## phase1-w4 (logged 2026-05-22T04:08:00+00:00, phase1-w4-t6)

The final Week-4 deploy + DoD-endpoint smoke is GREEN as of 2026-05-23
local time: `bash scripts/deploy.sh` exits 0, container
`mailshade-webhook` is `Up … (healthy)`, `bash scripts/post-deploy-smoke.sh`
exits 0 (11 pass / 0 fail / 0 skip), `pnpm build && pnpm zip` produces
`.output/mailshade-0.1.0-chrome.zip` (340.39 kB) under the bundle
budget, `node scripts/check-bundle-size.mjs` exits 0. The items below
are NOT machine-verifiable and require a human at a keyboard with
payment creds and/or a Polar dashboard login.

- RESOLVED 2026-05-25: clean deploy + production smoke re-run after
  checkout auto-activation and logo refresh. `bash scripts/deploy.sh`
  exits 0; nginx config test passes; `mailshade-webhook` is healthy;
  `bash scripts/post-deploy-smoke.sh` reports 17 pass / 0 fail / 0 skip.
  Live Lighthouse: desktop perf 0.990 / a11y 1.000, mobile perf 0.990 /
  a11y 1.000.

- RESOLVED 2026-08-02: **Chrome Web Store release handoff.** The developer
  account is registered under `[operator email withheld]`, the $5 fee is paid,
  and the fixed item `opdjbaphkkfkngiaafcdaommanebfamn` is publicly
  `Published` at version `1.0.3`. Immutable `v1.0.5` was uploaded once by
  release run `30750924497` and submitted by receipt-bound publish run
  `30751332759`; the dashboard reports `Pending review`. The next action is
  monitoring only until the CWS decision.
- ACTION (human): **Edge Add-ons submission.** Analogous, on
  https://partner.microsoft.com/dashboard/microsoftedge/. No fee.
  Re-upload the same zip + listing copy + screenshots. Owning DoD:
  roadmap day-21 "Submit в Edge Add-ons".
- RESOLVED (policy): **GitHub visibility is not a launch gate.** Corresponding
  source is published as versioned archives with checksums at
  `https://mailshade.org/source/`; repository visibility remains an operator
  decision.
- RESOLVED 2026-05-23: Polar has the four Mailshade products configured
  with the Mailshade Pro license-key benefit, public checkout links for
  all four tiers, and the production webhook endpoint at
  `https://auth.mailshade.org/polar/webhook`. The webhook event list now
  includes `refund.created`.
- RESOLVED 2026-05-26: **Polar sandbox purchase matrix.** Created the
  sandbox `mailshade` org products + Mailshade Pro license-key benefit,
  saved the `POLAR_TEST_*` values locally, and verified all four tiers
  with the automated runner:
  `MAILSHADE_POLAR_ENV=test pnpm polar:sandbox-roundtrip -- --execute --plans=founders,lifetime,annual,monthly --headless --timeout-ms=240000`.
  The passing run covered checkout creation, Stripe test-card payment,
  auto-activation, customer portal, order resolution, local signed
  purchase/refund webhook fixtures, refund/subscription revoke cleanup,
  and loss of Pro access after revoke. Follow-up 2026-05-26: the runner
  gained `--clean-profile`, and the Founders pass verified the
  Tabwell/Kliplet restore pattern: fresh profile starts Free, manual
  license activation grants Pro, Manage purchase opens, and the key input
  disappears after grant.
- RESOLVED 2026-05-27: **Polar live purchase + refund test.** A real
  Founders checkout started from the extension Upgrade tab completed in
  production checkout `72a00154-b399-41df-bb1d-c3d43bcf462c`, order
  `b49dd767-c4e5-4a33-9050-f289a138919b`, amount `EUR 16.00`, product
  `Mailshade Founders Lifetime`; Polar issued a granted license key and
  the clean Chrome profile stored an active lifetime license through the
  success-page auto-activation bridge. The live run exposed that Polar's
  license validation response can omit product metadata, so the extension
  initially stored `licenseIsFounder=false`; fixed in
  `src/core/checkoutLicensePatch.ts` so future auto-activations preserve
  the checkout plan. The same order was refunded in Polar Dashboard with
  `Revoke Benefits` enabled; Polar API confirmed status `refunded`,
  refunded net `EUR 13.22` plus `EUR 2.78` tax, the issued license key
  status `revoked`, customer-portal validation returned `404`, and
  founder quota returned `used: 0`. Owning DoD: roadmap day-21
  "Активировать Founder $19 lifetime в Polar" plus the live
  purchase/refund round-trip.
- RESOLVED 2026-05-22T09:28:00+00:00 (phase1-w4-t2 follow-up commit
  01f945b): `scripts/check-lighthouse.mjs --url <origin>` is live. The
  post-deploy-smoke step 11 now actually invokes lighthouse against
  https://mailshade.org/ for both desktop and mobile presets. Verified
  on this VPS deployment: desktop perf 0.980-0.990 / a11y 1.000;
  mobile perf 1.000 / a11y 1.000 — both above the DoD floor
  (Perf ≥ 0.9, A11y ≥ 0.95). Owning DoD CLOSED: phase1-w4-t6 DoD #5.

## phase2-w1 (logged 2026-05-22T12:27:06.319194+00:00)

- Submitting the newsletter form with a fixture email returns success and the address appears in the provider dashboard (manual verification documented in runbook)
  evidence: EmailOctopus form `b7f0cf70-5664-11f1-8b3d-17d5ba80fa8e`
  is deployed on `https://mailshade.org/#newsletter`. Production probe
  confirms lazy load only after scrolling, no first-load EmailOctopus
  request, form action points at `https://eocampaign1.com/form/...`,
  and no browser console errors.
- RESOLVED 2026-05-23: real-browser submission of
  `test+mailshade-live-20260523@mailshade.org` returned
  "Thanks for subscribing!" and the EmailOctopus Contacts dashboard
  shows `1 subscribed contact` with that fixture email.
- ACTION (campaign send): Disable open/click tracking on each
  release-note campaign before sending.
- RESOLVED 2026-05-23: `docs/metrics/**/*.mjs` now shares the Node ESLint globals block in `eslint.config.js`.
- RESOLVED 2026-05-23: `docs/metrics-runbook.md` §Worked example now counts the refunded paid order as a conversion (`4 / 30 = 13.3%`) and excludes only the cancelled no-payment order.

## phase3-w1 (logged 2026-05-22T14:27:36.022638+00:00)

- operator-action: Every bullet above is checked off by the operator in a launch tracker (e.g. a checklist issue in the repo) before the punch-list is marked done
  evidence: Tracker TEMPLATE exists (.github/ISSUE_TEMPLATE/launch-tracker.md, 19 `- [ ]` checkboxes, 7 H2 sections) but no filled launch-tracker ISSUE found via `gh issue list --label phase3-launch` (empty). Operator has not yet opened the tracker issue and ticked any bullet — by construction nothing in the op
- operator-action: Polar dashboard shows ≥ 1 successful live purchase + ≥ 1 successful refund test, and the webhook handler log on the VPS shows both events processed without errors
  evidence: Polar products, license benefit, public checkout links, and the production webhook endpoint are configured as of 2026-05-23. As of 2026-05-26, `docs/operator-runbooks/polar-sandbox-matrix.md` is green for all four sandbox tiers. As of 2026-05-27, the live Founders purchase + refund/revoke round-trip is complete (`EUR 16.00`, checkout `72a00154-b399-41df-bb1d-c3d43bcf462c`, order `b49dd767-c4e5-4a33-9050-f289a138919b`): auto-activation stored an active license, then refund with `Revoke Benefits` changed the order to `refunded`, revoked the license, and restored founder quota to `used: 0`.
- operator-action: Chrome Web Store dashboard shows status Published (or In review with timestamp) and Edge Add-ons shows Submitted
  evidence: CWS fee is paid and the fixed item `opdjbaphkkfkngiaafcdaommanebfamn` is publicly `Published` at version `1.0.2` (verified 2026-07-26). The next package update uses tag-triggered receipt-bound upload-only → Dashboard review with no package upload → manual **CWS publish** dispatch → `PENDING_REVIEW`. Edge Add-ons submission remains operator-unverified. `docs/operator-runbooks/{chrome-web-store-submit,edge-add-ons-submit}.md` provide the current playbooks.
- ~~operator-action: Discord #beta-testing has ≥ 20 unique members who confirmed install~~
  NOTE 2026-05-27: De-scoped from submit gate per operator decision. Beta
  cohort is now an opt-in, post-launch community-ops item. Replacement DoD
  in `.lead/roadmap.json` line 247 reads "≥ 5 beta-tester install
  confirmations through any community channel (CWS reviews / GitHub
  Discussions / Discord) within 14 days of going live". Discord server
  itself is **deferred** — operator chooses the channel after CWS approval.
  `marketing/launch/*` and `docs/community.md` Discord placeholders remain
  in case the operator picks Discord later.
- operator-action: Hawk.so dashboard shows 0 unique critical errors for the 7 days following launch
  evidence: Launch has not happened, so the 7-day post-launch window does not exist yet. hawk-check.mjs is wired (--dry-run prints `Hawk: 0 unique events / 0 critical in last 24h`, env -u HAWK_GARAGE_TOKEN exits 2 with the documented stderr) and ready for the daily cron, but no real Hawk workspace + token has b
