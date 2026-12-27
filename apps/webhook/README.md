# `@mailshade/webhook` — Mailshade billing service

## Lemon Squeezy migration

The existing service also supports Lemon Squeezy through the official
[`@lemonsqueezy/lemonsqueezy.js`](https://github.com/lmsqueezy/lemonsqueezy.js)
4.0.0 SDK. Its checkout, order, subscription, invoice and native license APIs
fit the current activation flow; a custom payment or license issuer is unnecessary.
Polar remains configured for existing customers.

Configure the optional `LEMON_*` variables in `.env.example`, with product and
variant IDs from the same store and mode. Enable `LEMON_CHECKOUT_ENABLED` only
when that store can accept live payments. The production build now selects
`VITE_BILLING_PROVIDER=lemonsqueezy`; builds without that setting keep Polar.
Old extensions omit the provider and continue using Polar checkout.

`POST /lemonsqueezy/webhook` accepts signed `order_created` and `order_refunded`
events. The server re-reads the canonical order and verifies its store, mode and
plan before binding it to a checkout. `/billing/activate` exchanges the local
activation token for the native license key. A request with `provider` set to
`lemonsqueezy` or `polar` stays on that provider, including when its checkout
record has expired. Older clients that omit `provider` keep the existing lookup
through the local Lemon binding and the legacy Polar route.
`POST /billing/license/validate` and `/billing/portal` verify the current order,
license and subscription before granting Pro or opening the provider portal.
Expired, refunded, foreign-store and foreign-product purchases cannot grant Pro.
Subscriptions retain access until their paid period ends after cancellation.

Checkout bindings contain only a token hash, plan, creation time and order ID in
the existing data directory, expire after 48 hours, and use the founder counter's
existing lock. They contain no card information. The SDK calls have a 15-second
application response deadline. API and webhook credentials stay on the server.

Mailshade store 493219 was activated on 2026-10-13. Four live products and the
order-created/refunded webhook are configured. The existing Jenkins command
accepts the private `billing.env` alongside its image/source artifact and uses
standard Compose `env_file` layering; the host Polar environment remains intact.
It captures the predecessor Lemon configuration for the existing image rollback,
keeps credentials outside images/source archives, and removes staged payloads.
The existing host retention keeps five release directories plus active Compose
paths and needed predecessors. A first real sale/provider delivery and an actual
PayPal payout are separate from TEST purchases and local validation.

---

Small Node 22 / hono service that receives Polar billing webhooks for the
mailshade extension. It does seven things and nothing else:

1. **Verifies the Polar webhook signature** (HMAC-SHA256 against
   `POLAR_WEBHOOK_SECRET`, with replay protection).
2. **Maintains the founder-quota counter** — a file-backed, file-locked,
   atomic JSON counter that tracks how many of the 1000 Founders Lifetime
   seats have been sold. The 1001st purchase response carries
   `deactivate: true` so the operator UI can flip the founder tier off
   in Polar.
3. **Exposes a public `GET /polar/founder-quota`** for the marketing
   landing's "X founder seats left" widget.
4. **Exposes `POST /billing/checkout`** so checkout creation happens
   server-side with product ids and Polar OAT kept out of the extension.
5. **Exposes `POST /billing/activate`** so the installed extension can
   exchange `checkout_id` + its local one-shot activation token for the
   issued license key.
6. **Keeps `GET /polar/checkout-license` as a legacy smoke route** but no
   longer exposes keys by public checkout URL alone.
7. **Exposes `POST /billing/portal`** for paid users to open Polar's
   customer portal from the license key stored in the extension.

This is a **standalone** subpackage. It is intentionally NOT part of the
extension's pnpm workspace — the extension must never depend on Node-only
packages (we'd ship them into the Chrome bundle). Build and deploy this
service independently.

---

## One-service-per-app pattern

`apps/webhook/` is its own pnpm project with its own `package.json` and
its own `pnpm-lock.yaml`. The root extension package's `package.json`
does NOT reference it. The deploy target (Phase 1 Week 4) is a Docker
container per VPS, not a monolith.

Any future server-side surface (e.g. a license-key minter, a stats
ingestion endpoint) gets its own sibling: `apps/<name>/` with the same
shape (own `package.json`, own `Dockerfile`, own `docker-compose.yml`,
deployed independently).

---

## Endpoints

| Method | Path                                         | Purpose                                                        | Auth                                   |
| -----: | -------------------------------------------- | -------------------------------------------------------------- | -------------------------------------- |
|    GET | `/healthz`                                   | Liveness probe, returns `200 {status:"ok"}`                    | none                                   |
|    GET | `/polar/founder-quota`                       | `{ used, limit:1000, remaining }` for the landing              | none (public counter, CORS `*`)        |
|   POST | `/billing/checkout`                          | Creates Polar checkout with one-shot activation-token metadata | bearer-by-extension runtime            |
|   POST | `/billing/activate`                          | Returns the issued key only after checkout + token match       | `checkout_id` + local activation token |
|    GET | `/polar/checkout-license?checkout_id=<uuid>` | Legacy route, validates shape then returns `410`               | none                                   |
|   POST | `/billing/portal`                            | Creates a Polar customer-portal session from a license key     | bearer-by-license-key; no email lookup |
|   POST | `/polar/webhook`                             | Polar webhook deliveries                                       | HMAC signature header                  |

### `POST /billing/checkout` response shape

```jsonc
// Request:
{
  "plan": "annual",
  "activationToken": "extension-generated-token"
}

// Response:
{
  "ok": true,
  "url": "https://buy.polar.sh/...",
  "checkoutId": "33333333-3333-4333-8333-333333333333"
}
```

The server creates the Polar checkout with `success_url` set to
`https://mailshade.org/upgrade-success/?checkout_id={CHECKOUT_ID}` and
metadata `{ mailshade_activation_token, mailshade_plan }`.

### `POST /billing/activate` response shape

```jsonc
// Request:
{
  "checkoutId": "33333333-3333-4333-8333-333333333333",
  "activationToken": "same-extension-generated-token"
}

// Checkout paid, activation token matches, and Polar license key ready:
{
  "ok": true,
  "checkoutId": "33333333-3333-4333-8333-333333333333",
  "orderId": "44444444-4444-4444-8444-444444444444",
  "productId": "d795af95-9cf6-4cd6-9bcb-ea9ba59238de",
  "productName": "Mailshade Founders Lifetime",
  "key": "MS-XXXX-XXXX-XXXX",
  "displayKey": "MS-****-XXXX",
  "expiresAt": null
}

// Checkout exists but Polar has not attached the paid order/license yet:
{ "ok": false, "state": "pending", "reason": "license-not-ready", "checkoutStatus": "succeeded" }
```

The public success page never receives the license key. It posts only the
`checkout_id` to the installed extension; the extension reads its local
activation token from `chrome.storage.local` and calls `/billing/activate`.

### `POST /billing/portal` response shape

```jsonc
// Session created:
{
  "ok": true,
  "portalUrl": "https://polar.sh/customer-portal/...",
  "fallbackUrl": "https://polar.sh/mailshade/portal"
}

// License cannot create a private session; extension opens fallbackUrl:
{
  "ok": false,
  "error": "license-not-found",
  "fallbackUrl": "https://polar.sh/mailshade/portal"
}
```

The request body is `{ "licenseKey": "MS-..." }`. Do not add email-only
restore routes: a `?email=` endpoint would let attackers probe whether
an address is a paying customer.

### `POST /polar/webhook` response shape

```jsonc
// Founders-product purchase (success):
{ "ok": true, "eventType": "order.created", "founderCount": 42, "founderApplied": true }

// Founders-product purchase crossing the 1000 limit:
{ "ok": true, "eventType": "order.created", "founderCount": 1000, "founderApplied": true, "deactivate": true }

// Refund / cancel of a Founders order:
{ "ok": true, "eventType": "refund.created", "founderCount": 41, "founderApplied": true, "license": { "revoked": true } }

// Non-Founders purchase (e.g. Lifetime $59, Monthly $3.99):
{ "ok": true, "eventType": "order.created", "founderCounted": false }

// Unknown event type (Polar still got a 200 so it won't retry):
{ "ok": true, "ignored": true, "eventType": "checkout.created" }
```

---

## Security model

- **HMAC-SHA256** of the raw body, keyed by `POLAR_WEBHOOK_SECRET`, in
  constant time via `crypto.timingSafeEqual`. Missing or mismatched
  signature → `401`. We accept both Polar's standard-webhooks header
  (`v1,base64`) and the legacy Stripe-style (`t=...,v1=hex`) for
  resilience.
- **Replay window** of 5 minutes (configurable via
  `WEBHOOK_REPLAY_WINDOW_SECONDS`). A delivery whose `webhook-timestamp`
  is too old → `401`.
- **Container runs as non-root** (`node` uid 1000). The data dir is the
  only writable volume.
- **Checkout auto-activation is bound to a local one-shot token.**
  `checkout_id` is public because it appears in the success URL; it is
  not enough to unlock Pro. The extension generates
  `mailshade_activation_token`, stores it locally, and the server writes
  the same token into Polar checkout metadata. `/billing/activate` returns
  the license key only when both values match.
- **Legacy checkout-license lookup is disabled.** It still validates
  malformed ids for edge smoke, but valid-looking ids return `410` instead
  of a license key.
- **Bind on loopback only** in production; nginx reverse-proxies
  `https://auth.mailshade.org/polar/webhook` → `127.0.0.1:3010`
  (deploy override; local dev still uses 3001). The receiver is never
  directly reachable from the internet.

---

## Founder counter data dir

The counter lives at `${DATA_DIR}/founder-counter.json`:

```jsonc
{
  "count": 247,
  "lastUpdated": 1700123456,
  "ledger": [
    { "ts": ..., "orderId": "ord_abc", "productId": "prod_founders_...", "delta": 1, "eventType": "order.created" },
    ...
  ]
}
```

- **Atomic writes**: write to `…json.tmp` → `fsync()` → `rename()`. An
  unclean container stop cannot leave a half-written JSON.
- **File lock**: `proper-lockfile` serialises concurrent webhook
  deliveries — two simultaneous purchases will not both read `count=99`
  and both write `count=100`.
- **Idempotent on `(orderId, delta)`**: a Polar redelivery of the same
  event is a no-op, not a double-count. `refund.created` deliveries that
  carry only `order_id` resolve the original founder product from this
  ledger before decrementing.
- **Lifecycle**: in Docker this is a bind-mount (`./data:/app/data`). On
  the VPS the host directory must persist across `docker compose down /
up` — verify by checking that `./data/founder-counter.json` exists on
  the host filesystem after the container is removed.

---

## Local development

```bash
cd apps/webhook
pnpm install
cp .env.example .env.local
# fill in POLAR_WEBHOOK_SECRET, POLAR_PRODUCT_*_ID, POLAR_ACCESS_TOKEN,
# POLAR_ORG_ID, POLAR_BENEFIT_LICENSE_KEYS_ID, and optionally
# POLAR_API_BASE=https://sandbox-api.polar.sh/v1 for sandbox

pnpm test           # vitest, in-process
pnpm test:coverage  # ≥90% line/function/statement coverage gate
pnpm build          # → dist/server.js
pnpm start          # node dist/server.js, binds 127.0.0.1:3001
```

Smoke check the running server:

```bash
curl -i http://127.0.0.1:3001/healthz
# → 200 {"status":"ok"}

curl -i http://127.0.0.1:3001/polar/founder-quota
# → 200 {"used":0,"limit":1000,"remaining":1000}

curl -i 'http://127.0.0.1:3001/polar/checkout-license?checkout_id=bad'
# → 400 {"ok":false,"error":"invalid-checkout-id"}

curl -i -X POST 'http://127.0.0.1:3001/billing/checkout' \
  -H 'content-type: application/json' \
  -d '{"plan":"bad","activationToken":"short"}'
# → 400 {"ok":false,"error":"invalid-plan"}

curl -i -X POST 'http://127.0.0.1:3001/billing/activate' \
  -H 'content-type: application/json' \
  -d '{"checkoutId":"","activationToken":"short"}'
# → 400 {"ok":false,"error":"invalid-checkout-id"}

curl -i -X POST 'http://127.0.0.1:3001/billing/portal' \
  -H 'content-type: application/json' \
  -d '{"licenseKey":"bad key"}'
# → 400 {"ok":false,"error":"invalid-license-key",...}
```

To exercise the webhook path manually, use `scripts/sign-test-event.mjs`
or the test helper `signForTesting()` exported from `src/signature.ts`.

---

## Environment variables

| Name                            | Required                | Default     | Notes                                                               |
| ------------------------------- | ----------------------- | ----------- | ------------------------------------------------------------------- |
| `POLAR_WEBHOOK_SECRET`          | yes                     | —           | Shown ONCE at Polar webhook creation; see polar-billing playbook.   |
| `POLAR_PRODUCT_FOUNDERS_ID`     | yes                     | —           | Only this product id increments the founder counter.                |
| `POLAR_PRODUCT_LIFETIME_ID`     | yes for checkout        | —           | Product id for the regular Lifetime checkout.                       |
| `POLAR_PRODUCT_ANNUAL_ID`       | yes for checkout        | —           | Product id for the Annual checkout.                                 |
| `POLAR_PRODUCT_MONTHLY_ID`      | yes for checkout        | —           | Product id for the Monthly checkout.                                |
| `POLAR_ACCESS_TOKEN`            | yes for auto-activation | —           | Server-side Polar OAT used to resolve checkout/order/license.       |
| `POLAR_API_BASE`                | no                      | Production  | Use `https://sandbox-api.polar.sh/v1` for sandbox runs.             |
| `POLAR_ORG_ID`                  | yes for auto-activation | —           | Polar organization id used in license-key lookup.                   |
| `POLAR_BENEFIT_LICENSE_KEYS_ID` | yes for auto-activation | —           | Mailshade Pro license-key benefit id.                               |
| `POLAR_CHECKOUT_SUCCESS_URL`    | no                      | Mailshade   | Success URL. `{CHECKOUT_ID}` is appended if missing.                |
| `POLAR_PUBLIC_PORTAL_URL`       | no                      | Polar URL   | Public fallback portal when private sessions fail.                  |
| `PORT`                          | no                      | `3001`      | Loopback bind port.                                                 |
| `HOST`                          | no                      | `127.0.0.1` | Bind host. Override only if you know what you're doing.             |
| `DATA_DIR`                      | no                      | `./data`    | Where `founder-counter.json` lives; must be on a persistent volume. |
| `WEBHOOK_REPLAY_WINDOW_SECONDS` | no                      | `300`       | Max acceptable skew on `webhook-timestamp` header.                  |
| `FOUNDER_LIMIT`                 | no                      | `1000`      | Don't change without product sign-off.                              |

`.env.production` is gitignored; commit only `.env.example`.

---

## Deploy (Phase 1 Week 4)

See `phase1-w3-t7` (VPS deploy task) for the production wiring. The image
this `Dockerfile` produces is what the deploy script ships. Verification
on the box:

```bash
docker compose up -d
docker compose logs -f mailshade-webhook
curl -i http://127.0.0.1:3001/healthz
```

---

## Reference

- Polar billing playbook: `.dev-profile/playbooks/polar-billing.md`
- 4-product Polar catalogue: `docs/polar-products.md`
- Polar webhook spec: <https://polar.sh/docs/api/webhooks>
- standard-webhooks (signature format): <https://www.standardwebhooks.com>
