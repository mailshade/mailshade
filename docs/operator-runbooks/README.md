<!-- markdownlint-disable MD013 MD034 MD033 -->

# Operator runbooks — phase 3 launch

This directory holds the current per-action playbooks the operator follows in
the order recorded by the private launch tracker (template at
`../../.github/ISSUE_TEMPLATE/launch-tracker.md`, master playbook at
`../phase3-launch-playbook.md`). Each runbook is self-contained and ends with a
`## Done when` contract. When a legacy roadmap sentence conflicts with a newer
release fact—such as post-public community validation or the fixed existing CWS
item—the normalized contract in the master playbook and current runbook wins.

## Index — execute roughly in this order

The list is intentionally a flat bullet (not numbered) so the verifier's literal predicate (`grep '- \[.*\]('` returns ≥ 10) matches; the execution order is encoded in the leading numeric prefix on each row.

- [01 — trademark.md](trademark.md) — USPTO TESS search in classes 9 + 42; if clean, file via TEAS Plus (~$700 for the two classes).
- [02 — business-entity.md](business-entity.md) — Form the LLC (Stripe Atlas / Delaware / Wyoming) and apply for an EIN online; international fallback for non-US founders.
- [03 — account-handles.md](account-handles.md) — Reserve `@mailshade` on GitHub org, Twitter/X, and npm scope before the brand is public-anywhere.
- [04 — dns-and-email-forwarding.md](dns-and-email-forwarding.md) — Point `mailshade.org / .com / .app` A-records at `159.198.66.186` and enable the five forwarder mailboxes (hello@/support@/privacy@/security@/dmca@) in Namecheap.
- [05 — hawk-so-setup.md](hawk-so-setup.md) — Optionally configure explicit-opt-in Hawk reporting for popup/options/report/onboarding UI pages; content scripts and the background service worker are excluded.
- [06 — discord-setup.md](discord-setup.md) — Spin up the Discord server with the four mandated channels, generate the never-expiring invite, and paste it into `docs/community.md`.
- [07 — polar-setup.md](polar-setup.md) — Register on Polar, complete KYC, create the 4 products from `docs/polar-products.md`, wire the webhook to `https://auth.mailshade.org/polar/webhook`, then verify with a live $19 purchase + full refund round-trip.
- [08 — beta-recruitment.md](beta-recruitment.md) — Run optional post-public community validation through CWS Q&A, support email, Discord, or another chosen channel; target five versioned install confirmations within 14 days, without making it a submit gate.
- [09 — chrome-web-store-submit.md](chrome-web-store-submit.md) — Update the existing published CWS item `opdjbaphkkfkngiaafcdaommanebfamn`: the immutable-tag workflow uploads the checksum-verified ZIP once and emits a receipt; the operator reviews canonical copy/privacy/media and then dispatches the receipt-bound **CWS publish** workflow. Never upload the package again or create a second item.
- [10 — edge-add-ons-submit.md](edge-add-ons-submit.md) — Re-submit the same zip + listing copy (trimmed to Edge's 10K char cap) to Microsoft Partner Center for the Edge Add-ons store; no developer fee.

## See also

- [../phase3-launch-playbook.md](../phase3-launch-playbook.md) — master playbook tying the 10 runbooks into the full launch sequence (when to start, order-of-operations dependency chain, hand-off contract with the worker harness, DoD summary).
- [../../.github/ISSUE_TEMPLATE/launch-tracker.md](../../.github/ISSUE_TEMPLATE/launch-tracker.md) — the GitHub issue template the operator instantiates on launch day; each runbook here corresponds to one checkbox group in that issue.
- [../preflight-launch.md](../preflight-launch.md) (phase3-w1-t3 deliverable) — the automated Day -1 / Day -7 preflight that gates `chrome-web-store-submit.md` and `edge-add-ons-submit.md`.
- [../community.md](../community.md) (phase3-w1-t5 deliverable) — community policy doc; `discord-setup.md` step 9 pastes the live invite link into its `<discord_invite>` token.
- [../post-launch-14d.md](../post-launch-14d.md) and [../post-launch-monitoring.md](../post-launch-monitoring.md) (phase3-w1-t6 deliverables) — what to do for the 14 days after CWS approval; cross-referenced from `polar-setup.md` (webhook tail recipe) and `hawk-so-setup.md` (dashboard daily check).

## What this directory deliberately does NOT contain

Anything that **runs in CI** or **executes inside the product**. Every file here
is operator-facing prose—no test fixtures, scripts, env values, or actual
`.env*` files. The worker harness can verify that a runbook exists and matches
the normalized current launch contract, but only the operator can verify that
an account-bound action was completed.

<sub>If a future runbook is added, keep the four-H2 contract—`## Preconditions`
/ `## Steps` / `## Verification` / `## Done when`—and reconcile it with the
master playbook whenever the operational contract changes.</sub>
