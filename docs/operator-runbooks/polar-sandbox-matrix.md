<!-- markdownlint-disable MD013 MD034 -->

# Polar sandbox purchase matrix

Use this before any live-card purchase. Polar sandbox is a separate
environment, not a mode on the production account:

- Dashboard: https://sandbox.polar.sh
- API base: `https://sandbox-api.polar.sh/v1`
- Test card: `4242 4242 4242 4242`, any future expiry, any CVC
- Customer emails are only delivered to members of the sandbox
  organization. Add the operator mailbox under Settings -> Members if
  receipt/license email delivery is part of the check.

Sources checked 2026-05-26:

- https://polar.sh/docs/integrate/sandbox
- https://polar.sh/docs/api-reference/introduction
- https://polar.sh/docs/integrate/webhooks/endpoints
- https://polar.sh/docs/features/checkout/links
- https://polar.sh/docs/features/refunds
- https://polar.sh/docs/features/subscriptions/manage

## Goal

Prove that every Mailshade paid tier can be bought through the extension
checkout bridge, auto-activate after redirect, and then lose access on
refund/cancel/revoke without touching production Polar data or charging
a real card.

## Current sandbox fixture

Configured and verified on 2026-05-26:

- Organization: `mailshade` (`7bfd42f9-ccb6-4cf2-8de2-fe81835b194a`).
- License-key benefit: `Mailshade Pro license`
  (`f29ad886-22a5-42a2-8a9b-9597647896bc`), prefix `MS`.
- Products:
  - `founders`: `dce11c48-905e-4dc1-b3cc-78955730c933`
    (`Mailshade Founders Lifetime`, $19 one-time)
  - `lifetime`: `24a98862-577c-429d-a59f-a391a14ebd8d`
    (`Mailshade Lifetime`, $59 one-time)
  - `annual`: `debe32d8-96ed-4b0c-8210-8b6c680b33a3`
    (`Mailshade Annual`, $29/year)
  - `monthly`: `cff60e9c-8eb5-483f-bd6e-86d3a24c7312`
    (`Mailshade Monthly`, $3.99/month)
- `.env.local` has the matching `POLAR_TEST_*` values and an
  Organization Access Token with the read/write scopes needed by the
  runner. Do not copy the token into docs or terminal output.
- No sandbox webhook endpoint is pointed at the production
  `auth.mailshade.org` receiver. The automated runner starts the
  webhook service locally and posts signed fixtures with
  `POLAR_TEST_WEBHOOK_SECRET`, which avoids mixing sandbox and live
  webhook secrets.
- The full automated runner passed in headless Chrome on 2026-05-26:
  `MAILSHADE_POLAR_ENV=test pnpm polar:sandbox-roundtrip -- --execute --plans=founders,lifetime,annual,monthly --headless --timeout-ms=240000`.

Founder-seat note: the sandbox product object currently exposes no
first-class maximum-customer cap field. Mailshade's hard stop is the
webhook ledger plus `FOUNDER_LIMIT=1000`; if Polar later exposes a
dashboard-level product cap, configure it as an extra guard, not as the
only guard.

## Preconditions

- A sandbox Polar organization exists and has the same four products as
  `docs/polar-products.md`.
- The sandbox products have the Mailshade Pro license-key benefit
  attached.
- `.env.local` has all `POLAR_TEST_*` values filled:
  `POLAR_TEST_ORG_ID`, `POLAR_TEST_ACCESS_TOKEN`,
  `POLAR_TEST_BENEFIT_LICENSE_KEYS_ID`,
  `POLAR_TEST_PRODUCT_FOUNDERS_ID`, `POLAR_TEST_PRODUCT_LIFETIME_ID`,
  `POLAR_TEST_PRODUCT_ANNUAL_ID`, `POLAR_TEST_PRODUCT_MONTHLY_ID`, and
  `POLAR_TEST_WEBHOOK_SECRET`.
- The local sandbox backend is started with the sandbox values copied
  into the live env names that `apps/webhook` reads.
- The extension sandbox build is started with
  `VITE_POLAR_API_BASE=https://sandbox-api.polar.sh/v1` and
  `VITE_BILLING_API_BASE=http://127.0.0.1:3001` and
  `VITE_POLAR_ORG_ID=$POLAR_TEST_ORG_ID`. This makes the manifest request
  `https://sandbox-api.polar.sh/*` and the local auth proxy permission
  instead of the production Polar/API permissions.

## Local sandbox backend

The preferred path is the executable runner:

```sh
MAILSHADE_POLAR_ENV=test \
pnpm polar:sandbox-roundtrip -- --execute --plans=founders,lifetime,annual,monthly --clean-profile
```

The runner starts `apps/webhook` locally with `POLAR_TEST_*` copied into
the runtime `POLAR_*` names, creates real sandbox checkouts, pays with
Stripe's test card, verifies `/billing/activate` and `/billing/portal`,
verifies a fresh extension profile can restore with the Polar license key
and open Manage purchase, refunds/cancels, and posts signed local webhook
fixtures so the Founders counter path is exercised without exposing the
local server to the internet.

Use the manual backend command below only when debugging a single step.

Start a local backend against sandbox Polar:

```sh
set -a
. ./.env.local
set +a

POLAR_API_BASE="$POLAR_TEST_API_BASE" \
POLAR_ACCESS_TOKEN="$POLAR_TEST_ACCESS_TOKEN" \
POLAR_ORG_ID="$POLAR_TEST_ORG_ID" \
POLAR_BENEFIT_LICENSE_KEYS_ID="$POLAR_TEST_BENEFIT_LICENSE_KEYS_ID" \
POLAR_WEBHOOK_SECRET="$POLAR_TEST_WEBHOOK_SECRET" \
POLAR_PRODUCT_FOUNDERS_ID="$POLAR_TEST_PRODUCT_FOUNDERS_ID" \
POLAR_PRODUCT_LIFETIME_ID="$POLAR_TEST_PRODUCT_LIFETIME_ID" \
POLAR_PRODUCT_ANNUAL_ID="$POLAR_TEST_PRODUCT_ANNUAL_ID" \
POLAR_PRODUCT_MONTHLY_ID="$POLAR_TEST_PRODUCT_MONTHLY_ID" \
POLAR_CHECKOUT_SUCCESS_URL="https://mailshade.org/upgrade-success/" \
pnpm --dir apps/webhook dev
```

The success page can stay on `mailshade.org`: the page only posts a
message to the extension content script. The extension's background
worker then calls `VITE_BILLING_API_BASE`, so the sandbox build will
activate against the local backend.

## Extension sandbox build

Build or run the extension with:

```sh
VITE_POLAR_API_BASE="https://sandbox-api.polar.sh/v1" \
VITE_BILLING_API_BASE="http://127.0.0.1:3001" \
VITE_POLAR_ORG_ID="$POLAR_TEST_ORG_ID" \
pnpm build
```

Then load `.output/chrome-mv3` into a clean Chromium profile and open
Options -> Upgrade.

## Matrix

| Tier              | Plan id    | Expected checkout                          | Expected license state                                       | Negative path                                         |
| ----------------- | ---------- | ------------------------------------------ | ------------------------------------------------------------ | ----------------------------------------------------- |
| Founders Lifetime | `founders` | one-time test payment succeeds             | `licenseIsFounder=true`, `licenseIsLifetime=true`, no expiry | refund revokes license and decrements founder counter |
| Lifetime          | `lifetime` | one-time test payment succeeds             | `licenseIsLifetime=true`, no expiry                          | refund revokes license; founder counter unchanged     |
| Annual            | `annual`   | yearly subscription test payment succeeds  | active Pro with future expiry                                | revoke subscription, then refund order without `revoke_benefits` |
| Monthly           | `monthly`  | monthly subscription test payment succeeds | active Pro with future expiry                                | revoke subscription, then refund order without `revoke_benefits` |

## Per-tier steps

For each row:

1. Clear `chrome.storage.local["mailshade.license"]` and any pending
   checkout activation state from the test profile.
2. Open Options -> Upgrade and click the target tier. Do not use a
   direct `buy.polar.sh` link for this check; the extension path is what
   creates the one-shot activation token.
3. Complete sandbox checkout with card `4242 4242 4242 4242`.
4. Wait for the redirect to `/upgrade-success/?checkout_id=...`.
5. Verify the page says Pro is active in this browser.
6. Verify Options -> Settings -> License shows the expected plan.
7. Verify sandbox Polar Orders shows the order and a license key.
8. Open a clean Chrome profile or use the runner's `--clean-profile`
   branch. It must start Free/expired, show no-account restore copy,
   let the customer select Polar and enter its license key, hide the
   key input after Pro, and open Manage purchase.
9. Trigger the negative path:
   - one-time products: refund the order;
   - recurring products: revoke/end the subscription, then refund the
     order. Refund alone does not revoke subscription benefits.
10. Click Re-validate in the extension or wait for the next validation
   tick.
11. Verify the extension no longer reports active Pro.

## Failure signatures

- Checkout opens, but activation stays pending: the sandbox product does
  not have the license-key benefit yet, or Polar has not issued the key.
- Success page cannot activate: checkout was started outside Options ->
  Upgrade, so the local token is missing.
- License key validates as revoked/not found immediately after payment:
  the extension was built against production `api.polar.sh` while the
  key was issued by sandbox.
- Backend calls `.../v1/v1/...`: `POLAR_API_BASE` includes `/v1` but the
  server did not normalize it. This is covered by
  `apps/webhook/src/__tests__/server.test.ts`.
- Sandbox receipt email missing: sandbox only delivers customer-facing
  emails to members of the sandbox organization.
- Subscription refund returns `422`: do not send `revoke_benefits` for
  orders associated with subscriptions. Revoke the subscription first,
  then create the refund without benefit revocation.

## Done when

- All four rows have a checkout id, order id, license key, and recorded
  positive/negative result.
- The Founders counter increments for Founders only and returns to its
  prior value after refund.
- Annual/Monthly cancel/revoke behavior is explicitly recorded so we do
  not accidentally revoke at scheduled-cancel time in production.
- The clean-profile restore branch has passed at least once before a
  live-card smoke, matching the Tabwell/Kliplet payment QA pattern.
- Production runbook `docs/operator-runbooks/polar-setup.md` is allowed
  to proceed to the one real $19 live purchase/refund smoke.
