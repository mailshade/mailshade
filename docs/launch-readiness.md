# Launch-readiness checklist — Week 4 final DoD

Last updated: 2026-08-02 (`v1.0.5` release pipeline green and CWS submission
confirmed `Pending review`; see [launch-status.md](launch-status.md))

This is the historical Week-4 evidence checklist for "is Mailshade ready to
submit to the Chrome Web Store?" Current operational state lives in
[launch-status.md](launch-status.md), and the immutable release gate is
`pnpm verify:release`. Every Week-4 acceptance gate from
`docs/07-roadmap-4weeks.md` is enumerated below with the literal command
that proves it, the expected exit code, and the owning roadmap line.

The checklist is grouped by surface. A green line means the gate is
**machine-verified** by the named command. Cells that depend on creds
the worker environment does not hold (Chrome Web Store $5 dev fee,
Microsoft / Yahoo / Superhuman / ProtonMail accounts, the Polar
"Activate" button) are deferred to `BLOCKERS.md` under `## phase1-w4`.

> **How to use.** Run the commands in order from the repo root. If any
> step exits non-zero, fix it BEFORE moving on — the chain of gates is
> intentional (you can't ship a Chrome zip that fails bundle-size, you
> can't run post-deploy smoke against a webhook that didn't deploy).

---

## 0. Pre-flight (one-time per machine)

```bash
node -v                            # ≥ 20.x
pnpm -v                            # 10.x
docker --version                   # Desktop running, buildx available
git status -sb                     # clean working tree (or expected delta)
cat .env.local | wc -l             # VPS_* + POLAR_* + MAILSHADE_AUTH_DOMAIN populated
ssh-add -l | grep autodev_mailshade_rsa  # deploy key loaded
```

Expected: all five lines produce a value; `.env.local` exists and the
SSH agent has the mailshade key.

---

## 1. Extension build + bundle budget

| #    | Command                                                                                             | Expected                                                        | Owning DoD                                  |
| ---- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------- |
| 1.1  | `pnpm install --frozen-lockfile`                                                                    | exit 0                                                          | phase0-w1 DoD                               |
| 1.2  | `pnpm lint`                                                                                         | exit 0 (0 errors; warnings tolerated)                           | phase1-w1 DoD #1                            |
| 1.3  | `pnpm compile`                                                                                      | exit 0 (tsc --noEmit)                                           | phase1-w1 DoD #1                            |
| 1.4  | `pnpm test`                                                                                         | exit 0 (Vitest all green)                                       | phase1-w1 DoD #1, phase1-w2 DoD per-adapter |
| 1.5  | `pnpm build`                                                                                        | exit 0; `.output/chrome-mv3/` populated                         | phase1-w1 DoD #2                            |
| 1.6  | manifest+UTF-8 sanity (`scripts/verify-build.sh` if present, otherwise the role-prompt one-liner)   | "build OK / manifest OK"                                        | EXTENSIONS_PLAYBOOK                         |
| 1.7  | `pnpm check:bundle`                                                                                 | exit 0; content ≤ 80 KB ea, popup ≤ 150 KB, report ≤ 280 KB     | phase1-w2-t6 DoD                            |
| 1.8  | `pnpm check:i18n`                                                                                   | exit 0; 10 locales complete                                     | phase1-w4-t1 DoD #2                         |
| 1.9  | `pnpm zip`                                                                                          | exit 0; `.output/mailshade-<package-version>-chrome.zip` exists | phase1-w4-t6 DoD #6                         |
| 1.10 | `unzip -l ".output/mailshade-$(node -p "require('./package.json').version")-chrome.zip" \| tail -3` | shows the manifest, content bundles, UI pages, and locales      | phase1-w4-t6 DoD #6                         |

Last verified bytes (2026-05-25): zip = **384.16 kB**; content scripts
max = 27.85 kB; popup eager = 46.43 kB; report eager = 187.46 kB.

---

## 2. Landing site (`site/` → mailshade.org)

| #   | Command                                | Expected                                                                       | Owning DoD       |
| --- | -------------------------------------- | ------------------------------------------------------------------------------ | ---------------- |
| 2.1 | `node scripts/check-store-listing.mjs` | exit 0 (title/short/long descriptions present, character caps respected)       | phase1-w4 day-20 |
| 2.2 | `pnpm lighthouse:ci`                   | exit 0; Performance ≥ 0.90, Accessibility ≥ 0.95 on desktop AND mobile presets | phase1-w4-t2 DoD |

The lighthouse:ci script boots a local node server against `site/` and
runs the budget defined in `scripts/lighthouse-budget.json`. The
production-URL variant is covered by `post-deploy-smoke.sh` step 11,
which invokes `node scripts/check-lighthouse.mjs --url https://mailshade.org/`
against the live deployment (both desktop and mobile presets, ~20 s).
Both variants assert the same budget (Perf ≥ 0.90, A11y ≥ 0.95).

---

## 3. Webhook (`apps/webhook/` → auth.mailshade.org)

| #   | Command                                | Expected                                                           | Owning DoD          |
| --- | -------------------------------------- | ------------------------------------------------------------------ | ------------------- |
| 3.1 | `pnpm -C apps/webhook test`            | exit 0                                                             | phase1-w3-t6 DoD    |
| 3.2 | `pnpm -C apps/webhook build`           | exit 0; `dist/` produced                                           | phase1-w3-t6        |
| 3.3 | `bash scripts/deploy.sh --dry-run`     | exit 0 (no remote side effects)                                    | phase1-w3-t7 DoD    |
| 3.4 | `bash scripts/deploy.sh`               | exit 0; container `mailshade-webhook` reports `Up … (healthy)`     | phase1-w4-t6 DoD #1 |
| 3.5 | `bash scripts/test-webhook-fixture.sh` | exit 0; signed fixture → 200 + `{ok:true}` on both create + cancel | phase1-w3-t7 DoD    |

---

## 4. End-to-end (Playwright)

| #   | Command                                                    | Expected                                                  | Owning DoD                                 |
| --- | ---------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------ |
| 4.1 | `pnpm exec playwright install chromium` (once per machine) | exit 0                                                    | infra                                      |
| 4.2 | `pnpm test:e2e`                                            | exit 0; all Playwright tests green                        | phase1-w4-t3 DoD + post-checkout hardening |

Spec inventory: `docs/e2e-playwright.md` Week-4 day-19 table.

---

## 5. QA matrix (manual + machine-runnable)

| #   | Command             | Expected                                                                  | Owning DoD       |
| --- | ------------------- | ------------------------------------------------------------------------- | ---------------- |
| 5.1 | `pnpm qa:checklist` | exit 0; 15 pass / 14 blocked-by-creds / 1 n/a / 0 pending / 0 fail        | phase1-w4-t4 DoD |
| 5.2 | Human follow-up     | BLOCKERS.md phase1-w2-t4 + phase1-w2-t5 + phase1-w4 ACTION items resolved | manual QA pass   |

The 14 `blocked-by-creds` cells are NOT a launch blocker by themselves —
each cell has an adapter-level Vitest proving the DOM contract on a
fixture. They become blockers only if the human QA owner cannot sign
into the corresponding client. See `docs/qa-matrix-results.md` and
`docs/qa-audit-pre-submit.md` for the run sheet.

---

## 6. Post-deploy smoke (production)

Runs after every successful `scripts/deploy.sh`. Re-runnable from any
machine that has `.env.local` (or with `--skip-webhook` from a machine
without the deploy key).

| #   | Command                             | Expected                                          | Owning DoD                  |
| --- | ----------------------------------- | ------------------------------------------------- | --------------------------- |
| 6.1 | `bash scripts/post-deploy-smoke.sh` | exit 0; all live endpoints respond per Week-4 DoD | phase1-w4-t6 DoD #2, #3, #5 |

Step-by-step assertions (see header comment in the script):

1. `GET https://mailshade.org/` → 200
2. `GET https://mailshade.org/privacy` (-L follow) → 200
3. `GET https://mailshade.org/terms` (-L follow) → 200
4. `GET https://mailshade.org/refund` (-L follow) → 200
5. `GET https://mailshade.org/upgrade-success/?checkout_id=<uuid>` → 200 + `upgrade-success.js` reference
6. `GET https://mailshade.org/assets/upgrade-success.js` → 200 + `mailshade:auto-activate` contract
7. `GET https://auth.mailshade.org/healthz` → 200 + `{"status":"ok"}`
8. `GET https://auth.mailshade.org/polar/founder-quota` → 200 + integer `used`, `limit`, `remaining`
9. `GET https://auth.mailshade.org/polar/checkout-license?checkout_id=bad` → 400 validation response
10. `POST https://auth.mailshade.org/billing/checkout` with malformed checkout JSON → 400 validation response
11. `POST https://auth.mailshade.org/billing/activate` with malformed activation JSON → 400 validation response
12. `POST https://auth.mailshade.org/billing/portal` with bad license JSON → 400 validation response
13. signed Polar fixture POST (via `scripts/test-webhook-fixture.sh`) → 200 + `{ok:true}` create AND cancel (net-zero ledger delta)
14. container `mailshade-webhook` reports `Up … (healthy)` via SSH `docker ps`
15. `node scripts/check-lighthouse.mjs --url https://mailshade.org/` → exit 0; Perf ≥ 0.90, A11y ≥ 0.95 on both desktop AND mobile presets

Last verified live full run (2026-05-25T16:06Z):
`bash scripts/post-deploy-smoke.sh` reported **17 pass / 0 fail / 0 skip
/ 17 total** after the token-bound checkout and logo-refresh deploy.
Lighthouse scores: desktop Perf 0.990 / A11y 1.000; mobile Perf 0.990 /
A11y 1.000. A follow-up live checkout-create probe against
`POST https://auth.mailshade.org/billing/checkout` returned `ok:true`
and a Polar `checkoutId`, confirming the deployed product ids and OAT
scopes can create real checkouts. The legacy
`/polar/checkout-license?checkout_id=<uuid>` route returned `410`
`checkout-license-replaced-by-billing-activate`, confirming public
`checkout_id` alone no longer exposes a license key.

---

## 7. Immutable release verification

Use the release gate instead of the historical deploy-inclusive command chain:

```bash
pnpm verify:release
```

Expected: exit 0. Deployment and production smoke remain explicit operator
steps; release verification must not deploy as a side effect.

---

## 8. Human actions before store submission

These cannot be done by the worker — they require a human at a keyboard
with payment credentials and/or a Polar dashboard login. Each is logged
under `BLOCKERS.md` → `## phase1-w4` with the verbatim steps. Summary:

1. **Chrome Web Store update** — open the existing Mailshade item
   `opdjbaphkkfkngiaafcdaommanebfamn`, verify its public identity with
   `node scripts/check-cws-publication.mjs --identity-only`. The immutable-tag
   `release.yml` workflow uploads the checksum-verified
   `.output/mailshade-X.Y.Z-chrome.zip` exactly once and emits a receipt; do not
   upload it again in the Dashboard. Paste `marketing/store/store-listing.md`,
   retain or upload the 5 × 1280×800 screenshots from
   `marketing/store/screenshots/`, and use
   `marketing/store/privacy-practices.md` plus
   `docs/permissions-justification.md`. Verify the visible package version and
   all Dashboard fields, then dispatch the receipt-bound **CWS publish**
   workflow with the tag, successful release run ID, dashboard version, and
   confirmation phrase. Confirm `PENDING_REVIEW`. Never create a second CWS
   item or use the Dashboard package uploader for this flow.
2. **Edge Add-ons submission** — analogous, on
   https://partner.microsoft.com/dashboard/microsoftedge/. No fee, but
   re-upload the same zip + listing copy.
3. **Corresponding-source publication audit** — run the canonical
   value-shaped secret and ignore audit with
   `bash scripts/launch/repo-public-preflight.sh` and require all three passes
   to report `PASS`, then verify the immutable `vX.Y.Z` archive and checksum at
   `https://mailshade.org/source/`. A public GitHub repository is not part of
   the user-facing release contract.
4. **Polar sandbox matrix** — currently green as of 2026-05-26 against
   `sandbox.polar.sh`. The four rows are Founders, Lifetime, Annual,
   Monthly; each proved checkout, auto-activation, customer portal, and
   refund/cancel/revoke behavior. The Founders clean-profile restore
   branch also passed on 2026-05-26 with `--clean-profile`. Rerun before
   any real-card smoke if a sandbox product id, benefit, token, webhook
   secret, or billing route changes:
   `MAILSHADE_POLAR_ENV=test pnpm polar:sandbox-roundtrip -- --execute --plans=founders,lifetime,annual,monthly --headless --clean-profile --timeout-ms=240000`.
5. **Polar live purchase + refund test** — products, license-key
   benefit, backend checkout creation, success-page auto-activation,
   multi-currency product prices, buyer-IP forwarding, and the webhook
   endpoint are configured. A live checkout-create probe with a Spain IP
   returned `currency: eur` / `amount: 1600` on 2026-05-26. On
   2026-05-27, a real Founders checkout started from the extension
   Upgrade tab completed in production (`EUR 16.00`, checkout
   `72a00154-b399-41df-bb1d-c3d43bcf462c`, order
   `b49dd767-c4e5-4a33-9050-f289a138919b`) and auto-activation stored
   an active lifetime license in the clean Chrome profile. The live run
   exposed a Founder-flag gap when Polar validation omits product
   metadata; `src/core/checkoutLicensePatch.ts` now preserves the local
   checkout plan after activation. The same order was fully refunded on
   2026-05-27 with benefits revoked: Polar order status `refunded`, net
   refund `EUR 13.22` plus `EUR 2.78` tax, license key status `revoked`,
   and `https://auth.mailshade.org/polar/founder-quota` returned
   `used: 0`.

After step 5, the urgency widget on `mailshade.org` should count the
real checkout and return to its prior value after the refund;
`bash scripts/post-deploy-smoke.sh` will still pass either way (the
smoke counts the integer shape, not a specific value).

---

## 9. Rollback (if a deploy regresses)

Documented in `docs/deploy.md` → "Rollback". Tl;dr:

```bash
ssh -i ~/.ssh/autodev_mailshade_rsa mailshade@159.198.66.186 \
  'cd /opt/mailshade/apps/webhook \
   && docker compose -p mailshade -f docker-compose.deploy.yml down'
git checkout <good-sha> -- apps/webhook/ infra/nginx/ scripts/
bash scripts/deploy.sh
bash scripts/post-deploy-smoke.sh
```

`data/founder-counter.json` survives a `down` (host bind mount). Never
wipe it in production.
