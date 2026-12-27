# Polar product catalogue — mailshade

Single source of truth for the four products mailshade sells through
Polar. Match this exactly against the Polar dashboard
(`https://polar.sh/dashboard`) before any
release. The env-var column is what `apps/webhook/`, the extension's
license client, and any future server need to consume.

## The 4 products

| Tier              | Slug / name in Polar          | Price (USD) | Billing      | Env var                     | License keys |   Founder counter    | Public checkout link (website/manual fallback)                              |
| ----------------- | ----------------------------- | ----------: | ------------ | --------------------------- | :----------: | :------------------: | --------------------------------------------------------------------------- |
| Founders Lifetime | `mailshade-founders-lifetime` |       `$19` | One-time     | `POLAR_PRODUCT_FOUNDERS_ID` |     yes      | **yes (limit 1000)** | `https://buy.polar.sh/polar_cl_fb4JZNVFoQeO27MpCC2DW1GPv749TSdq7b1CJ15qVgm` |
| Lifetime          | `mailshade-lifetime`          |       `$59` | One-time     | `POLAR_PRODUCT_LIFETIME_ID` |     yes      |          no          | `https://buy.polar.sh/polar_cl_KswtbSjjdLU1GyhD6JLJCVuCbsMMUBHAViGjy1XTr2m` |
| Annual            | `mailshade-annual`            |       `$29` | Recurring/yr | `POLAR_PRODUCT_ANNUAL_ID`   |     yes      |          no          | `https://buy.polar.sh/polar_cl_GEJwmyE8EqjVtLPr66dAalo8i4vF8VNTcLDrg3HR0Ci` |
| Monthly           | `mailshade-monthly`           |     `$3.99` | Recurring/mo | `POLAR_PRODUCT_MONTHLY_ID`  |     yes      |          no          | `https://buy.polar.sh/polar_cl_EpBC3XMlvTYdFecu4t5nb5SGxKJjGCygpvCAW05T248` |

Notes:

- **Founders is a one-time $19 sale capped at 1000 lifetime seats.** The
  hard cap is enforced by the webhook's persistent founder ledger and
  `FOUNDER_LIMIT=1000`. When the counter reaches 1000, the response
  carries `deactivate: true` and the operator must archive the Founders
  product (or set `is_archived: true` via `PATCH /v1/products/<id>`).
  After archiving, the public landing's "founder seats remaining" widget
  should switch to "founder tier closed". Polar's 2026-05-26 sandbox
  product object did not expose a maximum-customer cap field; if the
  dashboard later exposes one, set it too, but do not rely on it alone.
- **Both lifetimes mint a license key** that the extension's license
  client validates against Polar (`POST /v1/license-keys/validate`).
  Subscriptions (Annual, Monthly) also mint keys — Polar revokes them
  automatically on `subscription.revoked`.
- **Monthly is priced at $3.99** (not $2.99) for mailshade — the
  recurring tier has to clear Polar's `4% + $0.40` per-transaction floor
  with margin left over (~17% effective fee on $3.99 ≈ $0.68; net per
  month $3.31).
- **Annual is priced at $29** — equivalent to ~$2.42/mo, a discount on
  Monthly meant to anchor the Lifetime price.
- **Extension checkout is created server-side.** Options → Upgrade calls
  `https://auth.mailshade.org/billing/checkout`; the backend uses the
  product id env vars, creates a Polar Checkout through the API, and
  stores the extension's local one-shot activation token in checkout
  metadata. Do not ship these public `polar_cl_*` links inside the
  extension bundle.
- **Public checkout links are not product slug URLs.** The old
  `https://buy.polar.sh/<slug>` shape redirects to Polar home for these
  products. Public website/manual-fallback CTAs can use the explicit
  `polar_cl_*` Checkout Link URLs above, but those purchases will not
  have an extension-local activation token unless they were started from
  Options → Upgrade.
- The product ids and currency prices (multi-currency, per `polar-billing.md`
  §7b) are provisioned by `scripts/polar/` (added in Phase 1 Week 4).
  All four products MUST carry an explicit price per supported currency
  — Polar does not FX-convert.

## Webhook event behaviour by product

| Event                                                   | Founders                                                                                                    | Lifetime / Annual / Monthly                                   |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `order.created` / `order.paid` / `subscription.created` | `count += 1`; if `count >= 1000` → `deactivate: true` in response                                           | response `founderCounted: false`, license key minted by Polar |
| `order.refunded` / `refund.created`                     | `count -= 1` (clamped at 0); `license: { revoked: true }`                                                   | response `license: { revoked: true }`, no counter touch       |
| `subscription.canceled`                                 | `count -= 1` (only for the Founders product, which is unusual but supported) + `license: { revoked: true }` | response `license: { revoked: true }`, no counter touch       |
| `subscription.revoked`                                  | (same as cancel)                                                                                            | response `license: { revoked: true }`, no counter touch       |
| Any other event type                                    | `200 { ignored: true }`                                                                                     | `200 { ignored: true }`                                       |

> **Reminder:** Polar fires `subscription.canceled` the moment the user
> _schedules_ a cancel — they keep access until the paid period ends.
> The mailshade extension's license client treats `revoked: true` as
> "downgrade to free at the next license re-validation cycle", not as
> "lock out immediately". The real "lock out now" trigger is
> `subscription.revoked`. See `.dev-profile/playbooks/polar-billing.md`
> §6 for the full story.

## Provisioning checklist

When wiring (or rotating) any of these products for a new Polar org,
follow `.dev-profile/playbooks/polar-billing.md` in order. The summary:

1. **Create the org-access-token** with the full scope set listed in §4
   of the playbook (must include `customer_sessions:write` — without it
   the customer portal 502s).
2. **Create the webhook endpoint** via the REST API (not the UI — the
   format combobox is buggy) at
   `https://auth.mailshade.org/polar/webhook`. Subscribe to **all** the
   events the worker handles, explicitly including `refund.created`,
   `subscription.canceled`, and `subscription.revoked`. (See
   playbook §3 — the worker's switch must be a subset of the webhook's
   event set, never the other way around.) Save the webhook `secret` as
   `POLAR_WEBHOOK_SECRET`.
3. **Create the 4 products** (UI is fine here):
   - `Mailshade Founders Lifetime` — one-time, $19. Save id as
     `POLAR_PRODUCT_FOUNDERS_ID`.
   - `Mailshade Lifetime` — one-time, $59. Save id as
     `POLAR_PRODUCT_LIFETIME_ID`.
   - `Mailshade Annual` — recurring yearly, $29. Save id as
     `POLAR_PRODUCT_ANNUAL_ID`.
   - `Mailshade Monthly` — recurring monthly, $3.99. Save id as
     `POLAR_PRODUCT_MONTHLY_ID`.
4. **Attach the license-key benefit** to all four products via
   `PATCH /v1/products/<id>` adding `benefits: [POLAR_BENEFIT_LICENSE_KEYS_ID]`.
5. **Configure checkout creation.** Save all four product ids to the
   deployed auth env (`POLAR_PRODUCT_FOUNDERS_ID`,
   `POLAR_PRODUCT_LIFETIME_ID`, `POLAR_PRODUCT_ANNUAL_ID`,
   `POLAR_PRODUCT_MONTHLY_ID`) and keep
   `POLAR_CHECKOUT_SUCCESS_URL=https://mailshade.org/upgrade-success/`.
   The backend appends `checkout_id={CHECKOUT_ID}` automatically when it
   creates a checkout. The extension-generated activation token lives in
   Polar checkout metadata and is required by `/billing/activate` before
   any license key is returned.
6. **Optional public Checkout Links** for the marketing site. If keeping
   `site/index.html` purchase CTAs, create Checkout Links for all four
   products with:
   - Success URL: `https://mailshade.org/upgrade-success/?checkout_id={CHECKOUT_ID}`
   - Return URL: `https://mailshade.org/#pricing`
   - Billing address required: false
   - Discount codes allowed: true

   Save the resulting `https://buy.polar.sh/polar_cl_*` URLs only in
   this document and `site/index.html`. They are a website/manual
   fallback path; automatic in-extension activation is guaranteed only
   for checkouts started from Options → Upgrade.
7. **Populate multi-currency prices** for every product via
   `scripts/polar/sync-currencies.mjs` (`.dev-profile/playbooks/polar-billing.md`
   §7b). Remember zero-decimal currencies (JPY, KRW, IDR-NOT) — IDR is
   ×100 despite being commonly assumed zero-decimal.
8. **Verify** by hitting `/healthz` and `/polar/founder-quota` on the
   deployed receiver, then triggering the live test checkout from
   `docs/operator-runbooks/polar-setup.md` step 10.

If you're decommissioning, follow playbook §8 — DELETE the OAT and
webhook endpoint, and `PATCH is_archived: true` on each product (never
delete — Polar uses it to preserve history).

## Sandbox

`POLAR_TEST_PRODUCT_*_ID`, `POLAR_TEST_WEBHOOK_SECRET`, and
`POLAR_TEST_ACCESS_TOKEN` mirror the production set against
`https://sandbox-api.polar.sh/v1`. The current sandbox fixture was
created on 2026-05-26 under org `mailshade`
(`7bfd42f9-ccb6-4cf2-8de2-fe81835b194a`) with benefit
`f29ad886-22a5-42a2-8a9b-9597647896bc` and products:

| Tier     | Sandbox product id |
| -------- | ------------------ |
| Founders | `dce11c48-905e-4dc1-b3cc-78955730c933` |
| Lifetime | `24a98862-577c-429d-a59f-a391a14ebd8d` |
| Annual   | `debe32d8-96ed-4b0c-8210-8b6c680b33a3` |
| Monthly  | `cff60e9c-8eb5-483f-bd6e-86d3a24c7312` |

The webhook receiver does NOT distinguish between sandbox and prod -
point it at whichever secret + product id set you want to test against
by changing the env file. Do not point sandbox Polar webhooks at the
production `auth.mailshade.org` endpoint unless the deployed service has
been explicitly configured with the sandbox secret and sandbox product
ids.

For extension E2E, also set `VITE_POLAR_API_BASE` and
`VITE_BILLING_API_BASE` before building. That makes the sandbox build
validate license keys against sandbox Polar and call the local sandbox
auth proxy, while the production build keeps only the production
`api.polar.sh` + `auth.mailshade.org` host permissions. The full matrix
lives in `docs/operator-runbooks/polar-sandbox-matrix.md`.

Automated sandbox verification uses:

```sh
MAILSHADE_POLAR_ENV=test \
pnpm polar:sandbox-roundtrip -- --execute --plans=founders,lifetime,annual,monthly
```

For subscriptions, the cleanup order matters: revoke/end the
subscription first, then refund the order without `revoke_benefits`.
Polar rejects subscription-order refunds that try to revoke benefits via
the refund itself.

## See also

- `.dev-profile/playbooks/polar-billing.md` — full per-project setup recipe.
- `apps/webhook/README.md` — the receiver service that consumes these ids.
- Polar webhook reference: <https://polar.sh/docs/api/webhooks>.
