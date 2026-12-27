<!-- markdownlint-disable MD013 MD034 -->

# Phase 3 release-operator playbook — Mailshade

> **Current handoff (2026-08-19):** `1.1.0` is current-public on the existing
> Chrome Web Store item. Mailshade Shield is an unreleased source candidate;
> its future package must use a greater version and pass its own exact-package,
> listing, authenticated-client, and publication gates. Legal, domain, and
> commercial review is operator-confirmed. See
> [launch-status.md](launch-status.md).

The sections below preserve the original operator sequence. Current release
automation can verify, upload, and submit a receipt-bound package to the fixed
CWS item after explicit operator review; external account creation, legal
filings, and human marketing engagement remain operator-owned.

This playbook is the **order of operations** for that human work. The
[`.github/ISSUE_TEMPLATE/launch-tracker.md`](../.github/ISSUE_TEMPLATE/launch-tracker.md)
template is the _tracker_; this document is the _manual_.

## When to start this playbook

Start phase3-w1 ONLY when all of the following are true:

- phase2-w1 is closed and the week-evaluator has returned `pass` on both
  phase1-w4 (release/changelog/hotfix infrastructure) and phase2-w1
  (release pipeline, changelog page, newsletter, metrics runbook,
  hotfix gate). Check `.lead/results/` for `phase1-w4` and `phase2-w1`
  week-evaluator outcomes.
- The `mailshade-vX.Y.Z-chrome` workflow artifact has been downloaded, its
  `.output/SHA256SUMS` verified, and `.output/mailshade-X.Y.Z-chrome.zip` is
  the exact ZIP produced by the immutable tag-driven release pipeline. It is
  **byte-identical** to the ZIP that `release.yml` uploaded once to the fixed
  Chrome Web Store item and to the ZIP you will upload separately to Edge
  Add-ons. Do not use the CWS Dashboard package uploader and do not rebuild
  between stores — both stores must get the same SHA-256. Never rebuild an
  identically versioned ZIP from a later `HEAD`.
- The preflight checklist in [`docs/preflight-launch.md`](preflight-launch.md)
  (authored by phase3-w1-t3) passes end-to-end. The preflight runs the
  bundle-size gate, the manifest sanity check, the Playwright smoke
  suite, the bundle UTF-8 scan, and the i18n audit one final time
  against the to-be-uploaded zip.

If any of those is `no`, fix it in phase1 / phase2 / preflight FIRST —
don't paper over a failing gate with an "I'll come back to it" note in
the tracker.

## Order of operations

The phase3-w1 punch-list looks parallelisable but it isn't. Each
operator action has a dependency on the ones above it; skipping ahead
risks an irreversible mistake (wrong company name on the trademark,
DNS pointing at the wrong VPS, Polar products created before KYC).
Follow this order:

1. **USPTO trademark search (class 9 + class 42) BEFORE filing the
   trademark application.** A clean search is also the green light for
   step 2 — if the name is taken, you re-name now, not after LLC
   formation, store listings, and marketing assets are already locked
   to the old name.
2. **LLC + EIN (or local equivalent) BEFORE any commercial account
   registration.** Polar KYC, the Chrome Web Store developer payout
   profile, and the bank account that receives Polar payouts all need
   a legal entity. Registering them under a personal name and migrating
   later is painful.
3. **Account-handle reservation (GitHub @mailshade, Twitter/X
   @mailshade, npm @mailshade) immediately after step 1 returns
   clean.** Trademark search is the gate; entity formation is the
   gate for commercial accounts; handle squatting only requires a
   clean name. Reserve handles the same day to prevent squatters from
   noticing the USPTO filing and grabbing the name.
4. **Record the defensive-domain decision.** Counsel/operator decides whether
   `.com` or `.app` should be acquired or waived. Only `mailshade.org` is a
   production launch requirement; do not repoint unrelated domains by rote.
5. **DNS + email forwarding BEFORE optional Hawk / Polar setup.** Polar's KYC verification
   emails (and later the real refund-policy URL on `mailshade.org`) go
   to `hello@`/`support@`/`privacy@` forwarders. A-records `@`, `www`,
   `auth` must resolve to `159.198.66.186` before you continue.
6. **Hawk.so extension-UI crash reporting (optional); community channel
   (optional).** If enabled, Hawk is default-off until explicit user opt-in and
   covers popup/options/report/onboarding UI pages only; content scripts and
   the background service worker do not start the SDK. A beta-tester feedback
   channel — Discord, support email, or CWS Q&A — is
   operator's choice and **not** a submit gate (de-scoped 2026-05-27);
   the Discord runbook in `docs/operator-runbooks/discord-setup.md`
   stays available if Discord is picked.
7. **Polar KYC → products → webhook → live sandbox purchase.** KYC
   first (no products visible until KYC passes); then create the four
   products (Founders Lifetime $19, Lifetime $59, Annual $29, Monthly
   $3.99); then wire the webhook to `https://auth.mailshade.org/polar/webhook`;
   then run a **real live purchase with a real card** against the
   deployed webhook handler to prove license-key emission, activation,
   and refund-deactivation work. The Founders Lifetime $19 tier stays
   **draft / unpublished** until approval day — see step 12.
8. **Beta recruitment window (7–14 days post-launch, not pre-submit).**
   Post the launch-checklist §3 template to /r/privacy, /r/selfhosted,
   /r/degoogle, /r/chrome **after CWS approval** (so install links are
   live). Collect confirmations through whichever channel was picked in
   step 6 — CWS support/Q&A / support email / Discord. Target ≥ 5 install
   confirmations within 14 days. **Not a submit gate** (de-scoped 2026-05-27).
9. **Promo .mp4 + native-speaker review (DE / JA / ES).** Both have lead
   time and belong before a listing/package update. Schedule them independently
   of the post-public confirmation target; that target is not a submit gate.
10. **Preflight (final).** Re-run [`docs/preflight-launch.md`](preflight-launch.md)
    against the exact ZIP the immutable-tag workflow will upload. No more code
    changes after this gate — if preflight fails, fix in a hotfix tag
    (`scripts/release.sh patch`), re-run preflight, do NOT manually
    re-zip.
11. **Chrome Web Store + Edge Add-ons submission.** CWS developer
    account is already registered under `[operator email withheld]`
    (Developer Group ID `d3e667ee-7e8b-4f06-a66f-5a27f4ab96cc`,
    $5 paid once — see `~/.autonomous-dev/profile/developer.md`);
    skip the registration step. Push the immutable tag and let
    `release.yml` upload the verified ZIP exactly once to the fixed CWS item;
    it emits a receipt and stops before submission. Fill out and review all
    permission justifications, privacy-practices declarations, screenshots,
    and video in the Dashboard without using its package uploader. Then
    dispatch the receipt-bound **CWS publish** workflow with the tag, successful
    release run ID, visible dashboard version, and confirmation phrase; confirm
    `PENDING_REVIEW`. Upload the same verified ZIP separately to Edge Add-ons.
    After submission, do nothing in the CWS dashboard for 1–7 days — Google may
    reject for a permission-justification ambiguity, which is the only
    legitimate reason to re-submit.
12. **Wait for CWS approval (1–7 days, sometimes 14+).** This is the
    "human approval event" that gates step 13.
13. **On approval day, in this exact order:** verify the release-matched source
    archive and checksum at `https://mailshade.org/source/`; publish the
    Founders Lifetime $19 tier in Polar; execute the launch marketing burst
    (00:01 PST Show HN, +1h Twitter/X thread, +2h Reddit cross-posts). The
    campaign does not promise a public GitHub repository.
14. **First 14 days community ops.** If Hawk is enabled and has opt-in users,
    check its UI-page events daily; this establishes neither content-script
    nor service-worker health. Reply to every Chrome Web Store review; triage
    the private operator bug tracker within 24h; engage on Reddit / HN replies;
    ship the week-2 transparency-metrics post.

## How to use the launch tracker issue

The mechanical workflow:

```sh
# Open the tracker once (do NOT use --title; the template provides the default title)
gh issue create --template launch-tracker.md

# (or, in the GitHub UI: Issues → New issue → "Launch tracker — phase3-w1")
```

Then:

1. Tick checkboxes only after the action is **verifiably done** — e.g.
   "USPTO application filed" is ticked only when you have the USPTO
   filing receipt + serial number pasted into the checkbox comment.
2. If an action reveals a blocker (trademark conflict, KYC bounce,
   webhook handler bug), DO NOT untick — leave the box unticked, comment
   on the issue with the blocker, fix in the matching phase1/2 surface
   if it is a code bug, then proceed.
3. Close the issue only when the current remaining gates in
   [`launch-status.md`](launch-status.md) are complete. Historical `.lead`
   evaluator files and optional program checkboxes are not live closure gates.

## Hand-off contract with the worker harness

phase3-w1 worker tasks (t1–t6 — see `.lead/tasks/phase3-w1-*.json`) DO
produce:

- This tracker template (`.github/ISSUE_TEMPLATE/launch-tracker.md`) and
  this playbook (phase3-w1-t1).
- The `docs/operator-runbooks/` directory — one runbook per operator
  action listed in the tracker, with step-by-step instructions and
  links to the relevant external dashboard (phase3-w1-t2).
- [`docs/preflight-launch.md`](preflight-launch.md) — the final preflight
  gate against the to-be-uploaded zip (phase3-w1-t3).
- [`marketing/launch/launch-day-schedule.md`](../marketing/launch/launch-day-schedule.md)
  plus the Show HN / Twitter / Reddit copy drafts under
  `marketing/launch/` (phase3-w1-t4).
- [`docs/post-launch-monitoring.md`](post-launch-monitoring.md) plus
  monitoring scripts that watch Hawk.so, Polar webhook logs, and
  CWS reviews and report digestable summaries (phase3-w1-t5).
- [`docs/post-launch-14d.md`](post-launch-14d.md) + the week-2
  transparency-metrics post template (phase3-w1-t6).
- [`docs/community.md`](community.md) — Discord setup notes, channel
  layout, invite-link placeholder (phase3-w1-t2 / t6 split).

Automation and worker tasks EXPLICITLY DO NOT produce:

- Legal filings, external account creation, ownership decisions, or human
  marketing engagement. Configured release credentials and an authenticated
  store session may automate work inside the existing CWS item, but they do
  not authorize creating accounts or identities.
- A CWS approval decision. Once the receipt-bound **CWS publish** workflow
  reports `PENDING_REVIEW`, the approval timeline is on Google's side;
  automation is limited to monitoring and decision-specific follow-up.
- Marketing engagement. The harness drafts copy and a schedule; the
  human owns posting, replies, and tone.

If a worker task ships an `outcome: "success"` while leaving an
operator-action bullet "implemented" as a mock or a stub, that is a
DoD violation — replanner should reject and re-issue.

## Current definition of done

Use these operator-verified outcomes together with
[`launch-status.md`](launch-status.md); historical `.lead` evaluator files are
not live release gates:

- `operator-action: Every bullet above is checked off by the operator in a launch tracker (e.g. a checklist issue in the repo) before the punch-list is marked done` — operator-verified
- `operator-action: Polar dashboard shows ≥ 1 successful live purchase + ≥ 1 successful refund test, and the webhook handler log on the VPS shows both events processed without errors` — operator-verified (Polar dashboard + `journalctl -u webhook-handler` on the VPS)
- `operator-action: Chrome Web Store dashboard shows status Published (or In review with timestamp) and Edge Add-ons shows Submitted` — operator-verified (CWS + Edge dashboards)
- `operator-action: At least 5 beta-tester install confirmations recorded through any available community channel within 14 days of going live` — operator-verified (CWS review/support, support email, Discord, or direct outreach); the previous "Discord ≥ 20" gate was de-scoped 2026-05-27, and Discord is optional
- If Hawk.so is enabled, its dashboard shows no unresolved unique critical UI
  errors during the first seven days. Without Hawk.so, use local diagnostics,
  support reports, and CWS reviews; optional telemetry is not a closure gate.

Phase3-w1 is closed when ALL FIVE lines pass — not four, not "mostly".
Critical Hawk UI-page errors are a signal that the launch needs a hotfix tag
before phase3 can be marked done; separately observed content-script or
service-worker failures require the same triage outside Hawk. The gate should
not be relaxed.

## See also

- [`docs/preflight-launch.md`](preflight-launch.md) — final pre-submit gate (phase3-w1-t3)
- [`docs/community.md`](community.md) — Discord setup + invite link
- [`docs/post-launch-14d.md`](post-launch-14d.md) — daily ops for the first 14 days
- [`docs/post-launch-monitoring.md`](post-launch-monitoring.md) — Hawk / Polar / CWS monitoring digest
- [`marketing/launch/launch-day-schedule.md`](../marketing/launch/launch-day-schedule.md) — minute-by-minute launch-day schedule
- [`docs/operator-runbooks/`](operator-runbooks/) — per-action step-by-step runbooks
- [`.github/ISSUE_TEMPLATE/launch-tracker.md`](../.github/ISSUE_TEMPLATE/launch-tracker.md) — the tracker template this playbook narrates
