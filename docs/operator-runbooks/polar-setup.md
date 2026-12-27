<!-- markdownlint-disable MD013 MD034 -->

# Polar account + KYC + 4-product configuration + purchase smoke

Operator-facing runbook. Run this **once**, then complete steps 6-15 **a second time** on approval day if the operator deliberately keeps the Founders Lifetime tier hidden until the moment the CWS listing flips to **Published** (this is the recommended ordering — see `docs/phase3-launch-playbook.md` § Order of operations). The output is (a) a Polar account with KYC cleared, (b) four products live in the dashboard matching `docs/polar-products.md`, (c) a working webhook at `https://auth.mailshade.org/polar/webhook`, (d) a verified sandbox purchase matrix, and (e) one final real-money purchase + refund smoke.

## Preconditions

- `business-entity.md` is complete — Polar KYC requires legal entity name + registration number + beneficial-owner ID.
- `dns-and-email-forwarding.md` is complete and `auth.mailshade.org` resolves to `159.198.66.186` (Polar will not save the webhook URL if it is unreachable).
- The VPS at `159.198.66.186` is running the production webhook handler from `apps/webhook/` and TLS terminates at `https://auth.mailshade.org` with a non-expired cert. Verify by `curl -fsS https://auth.mailshade.org/polar/webhook -X POST -d '{}'` and expecting a 4xx (NOT a 502 / connection refused).
- `.env.local` already contains `POLAR_WEBHOOK_SECRET` (a 32+ char random string the operator generated — `openssl rand -hex 32` is fine). If missing, generate and add now; the value will be pasted into Polar in step 4.
- The operator has gov-issued ID (passport or driver's license) ready to photograph for KYC, plus a phone with a working camera for the selfie liveness step. Cross-border-KYC turnaround is **24-48h**; do not start this on the day you want to publish products.
- A Polar sandbox organization exists at `https://sandbox.polar.sh` for the no-money matrix. Polar sandbox uses `https://sandbox-api.polar.sh/v1`, separate tokens/products/webhooks, and Stripe test cards. The current Mailshade sandbox org is `mailshade` and its four-product matrix was verified on 2026-05-26; rerun it after any sandbox token/product/benefit rotation.
- The live and sandbox products carry explicit multi-currency price rows. Polar does not FX-convert a USD-only product; it will localize tax/address but still show USD. Mailshade's live + sandbox products were synced on 2026-05-26 via `pnpm polar:sync-currencies -- --prod` and `pnpm polar:sync-currencies`.
- The operator has a personal card on file willing to be charged the Founders live-smoke amount (base **$19**, or the synced local-currency equivalent) and refunded after verification. The live smoke is still required after sandbox because production KYC, production OAT scopes, production product ids, and production webhook delivery are separate from sandbox.
- 30 minutes active work + 24-48h passive wait for KYC.

## Steps

1. Register at <https://polar.sh> using `[operator email withheld]` per `.dev-profile/developer.md`. Confirm email link within 60s. Land on the dashboard.
2. Create the **organization**. Polar prompts on first login: name `Mailshade` (slug auto-generates to `mailshade`). Pick **For my own products** (not an agency). Country: pick the LLC's state of formation (e.g. `Delaware, US`) — this drives the tax form Polar issues at year-end (1099-K for US-domiciled).
3. **Complete KYC.** Settings → Organization → Verification. Upload: (a) gov ID front + back, (b) selfie (Polar's in-browser webcam capture; iOS Safari works, Chrome desktop works), (c) business registration document — the stamped Certificate of Formation / Articles of Organization from `business-entity.md` step 5. Submit. The dashboard banner switches to **Verification pending**. Wait 24-48h. **Do not proceed past step 3 until the banner clears to "Verified".** Polar will email when complete.
4. **Configure the webhook endpoint** as soon as KYC clears (you do not need products created first; products can be added behind a working endpoint). Settings → Developers → Webhooks → **+ Add endpoint**.
   - URL: `https://auth.mailshade.org/polar/webhook`
   - Secret: paste the value of `POLAR_WEBHOOK_SECRET` from `.env.local`.
   - Events to subscribe to (tick all purchase/refund/subscription events the handler in `apps/webhook/` switches on): `order.created`, `order.paid`, `order.refunded`, `refund.created`, `subscription.created`, `subscription.canceled`, `subscription.revoked`.
   - Save. Polar emits a `webhook.test` event immediately — verify it lands in your VPS webhook log (`ssh vps "tail -F /var/log/mailshade-webhook.log"` should show a 200 response).
5. **Create the four products** from `docs/polar-products.md` (single source of truth — match it exactly; the env-var column drives the extension's license client). Dashboard → Products → **+ New product**, four times:
   - **Founders Lifetime** — name `Mailshade Founders Lifetime`, price **$19 one-time**, **enable license-key generation**. Mailshade enforces the 1000-seat cap through the webhook founder ledger and `FOUNDER_LIMIT=1000`; if Polar exposes a dashboard product/customer cap, set it as an extra guard. Mark as **hidden / unpublished** until approval day (Settings → Visibility → Hidden).
   - **Lifetime** — name `Mailshade Lifetime`, price **$59 one-time**, enable license-key generation.
   - **Annual** — name `Mailshade Annual`, price **$29/year recurring**, enable license-key generation.
   - **Monthly** — name `Mailshade Monthly`, price **$3.99/month recurring**, enable license-key generation.
6. **Set the global refund-policy URL.** Settings → Organization → Policies → Refund policy URL: `https://mailshade.org/refund`. Save. Polar surfaces this link on every checkout page; the URL itself is served by the landing site (deliverable from phase2-w1).
7. **Configure extension checkout.** Copy the four product ids from the
   Polar dashboard into the deployed auth env:
   `POLAR_PRODUCT_FOUNDERS_ID`, `POLAR_PRODUCT_LIFETIME_ID`,
   `POLAR_PRODUCT_ANNUAL_ID`, and `POLAR_PRODUCT_MONTHLY_ID`. Set
   `POLAR_CHECKOUT_SUCCESS_URL=https://mailshade.org/upgrade-success/`.
   The extension Upgrade tab must create checkout sessions only through
   `https://auth.mailshade.org/billing/checkout`; the backend appends
   `checkout_id={CHECKOUT_ID}` and stores the extension's local
   one-shot activation token in Polar metadata.

   Optional public website Checkout Links can still exist for the
   marketing site/manual fallback path. Dashboard → Products → each
   product → Checkout Links → **Create checkout link**:
   - Founders Lifetime: `https://buy.polar.sh/polar_cl_fb4JZNVFoQeO27MpCC2DW1GPv749TSdq7b1CJ15qVgm`
   - Lifetime: `https://buy.polar.sh/polar_cl_KswtbSjjdLU1GyhD6JLJCVuCbsMMUBHAViGjy1XTr2m`
   - Annual: `https://buy.polar.sh/polar_cl_GEJwmyE8EqjVtLPr66dAalo8i4vF8VNTcLDrg3HR0Ci`
   - Monthly: `https://buy.polar.sh/polar_cl_EpBC3XMlvTYdFecu4t5nb5SGxKJjGCygpvCAW05T248`

   Set success URL to `https://mailshade.org/upgrade-success/?checkout_id={CHECKOUT_ID}`, return URL to `https://mailshade.org/#pricing`, allow discount codes, and do not require billing address. Product slug URLs such as `https://buy.polar.sh/mailshade-lifetime` are not valid checkout URLs for Mailshade.

   Populate local-currency prices after every product-id rotation or base
   price change:

   ```sh
   pnpm polar:sync-currencies -- --prod
   pnpm polar:sync-currencies
   ```

   This preserves the USD base price and adds explicit EUR/GBP/etc.
   prices. A Spain checkout should show EUR once the product has an EUR
   price and `/billing/checkout` forwards the buyer IP to Polar as
   `customer_ip_address`.

8. **Public checkout edge smoke.** Run `bash scripts/post-deploy-smoke.sh --skip-webhook` and confirm the success-page checks pass: `https://mailshade.org/upgrade-success/?checkout_id=<uuid>` returns the current page, `/assets/upgrade-success.js` returns 200, `https://auth.mailshade.org/polar/checkout-license?checkout_id=bad` returns the app's 400 validation response, `https://auth.mailshade.org/billing/checkout` returns the app's 400 validation response for malformed JSON, `https://auth.mailshade.org/billing/activate` returns the app's 400 validation response for malformed JSON, and `https://auth.mailshade.org/billing/portal` returns the app's 400 validation response for malformed JSON (not nginx 404). This catches the common failure where the container is healthy but nginx/static deploy did not expose the checkout or billing paths.
9. **Sandbox purchase matrix.** Complete `docs/operator-runbooks/polar-sandbox-matrix.md` for all four products before charging a real card. This covers Founders, Lifetime, Annual, Monthly, auto-activation, portal, refund/cancel/revoke, and the extension's sandbox license validation against `sandbox-api.polar.sh`. Current status: the automated four-tier sandbox runner passed on 2026-05-26; rerun it if any sandbox product id, benefit, token, webhook secret, or billing code changes.
10. **Live purchase smoke.** Use your own card. Open the installed extension's Options → Upgrade tab and click the Founders CTA so checkout starts through `/billing/checkout` and stores a pending local activation token. Fill the checkout: email = `<operator-personal-inbox>@gmail.com` (NOT the operator's Polar dashboard email; use a separate inbox so you receive the customer-side mail as a real customer would), card = personal card. Submit. Polar charges the Founders price in the checkout's detected local currency (base price **$19**; Spain should show the synced EUR price, not USD).
11. **Verify the success side of the flow** end-to-end:
    - Polar dashboard → Orders shows a new order, status `Completed`, amount matches the checkout currency, product `Mailshade Founders Lifetime`.
    - The same row has a **License key** issued (click the order → License keys tab → key visible, looks like `MS-XXXX-XXXX-XXXX-XXXX`).
    - The VPS webhook log shows `order.created` POST with HTTP 200 returned by your handler (`ssh vps "grep order.created /var/log/mailshade-webhook.log | tail"`).
    - The Polar success redirect lands on `https://mailshade.org/upgrade-success/?checkout_id=...`, the page status switches to **Mailshade Pro is active in your browser**, and the extension confirms **Activated, Founders Lifetime** in the Settings panel. If the bridge is unavailable or the checkout was started outside the extension, use the license key from the Polar receipt/customer portal and paste it in Settings → License.
    - Live evidence 2026-05-27: checkout `72a00154-b399-41df-bb1d-c3d43bcf462c`, order `b49dd767-c4e5-4a33-9050-f289a138919b`, `EUR 16.00`, product `Mailshade Founders Lifetime`, license key granted, auto-activation stored an active lifetime license in the clean Chrome profile. This run exposed a local Founder-flag persistence gap (`licenseIsFounder=false` after activation) because Polar's validate endpoint omitted product metadata; fixed in `src/core/checkoutLicensePatch.ts` so future auto-activations preserve the checkout plan.

12. **Verify restore copy for another profile.** Open a clean Chrome profile or clear the extension's local license state. Options → Upgrade must make the model clear: Mailshade has no separate account; the Polar receipt/license key is the restore credential for another browser. Manual license entry remains a fallback, not the default post-purchase path.
13. **Verify the refund side of the flow.** Polar dashboard → Orders → click the test order → **Refund order** → confirm full refund for the charged amount. Polar may emit `refund.created`, `order.refunded`, and/or a subscription revocation event depending on product shape; the handler routes all refund/cancel variants it subscribes to. Verify:
    - Polar dashboard → Orders status flips to `Refunded`.
    - VPS webhook log shows `refund.created` or `order.refunded` with HTTP 200. `refund.created` may only carry `order_id`; the handler resolves the original product from the founder ledger.
    - In the extension, click **Re-validate** and confirm the Settings → License panel switches to **License revoked**. Without that manual action, the periodic license revalidation runs once every 24 hours; do not use a 30-second wait as evidence.
    - Live evidence 2026-05-27: order `b49dd767-c4e5-4a33-9050-f289a138919b` was refunded in Polar Dashboard with `Revoke Benefits` enabled. Polar API confirmed status `refunded`, refunded net `EUR 13.22` plus `EUR 2.78` tax, the issued license key status `revoked`, customer-portal validation returned `404`, and founder quota returned `used: 0`.

14. Archive the test order out of the operator's view: Orders → test order → menu → **Hide from list** (optional cosmetic step; the audit log retains it).
15. Re-hide the **Founders Lifetime** product (Settings → Visibility → Hidden) if you un-hid it for the test. It stays hidden until the approval-day operator action `Founders Lifetime $19 tier activated/published in Polar dashboard on approval day`. Tick the four launch-tracker checkboxes: `- [ ] Polar account + KYC live`, `- [ ] 4 products configured`, `- [ ] Sandbox purchase matrix verified`, `- [ ] Live purchase + refund round-trip verified`.

## Verification

```sh
# 1. DNS + TLS to the webhook reachable
curl -sS -o /dev/null -w "%{http_code}\n" -X POST https://auth.mailshade.org/polar/webhook -d '{}'
# expect: 400 / 401 / 403 (the handler MUST reject empty bodies). NOT 502 / 000 / connection refused.

# 2. Webhook endpoint registered in Polar (manual — Dashboard → Settings → Developers → Webhooks)
#    expect: one endpoint, URL https://auth.mailshade.org/polar/webhook, status Active, last delivery: order.created 200

# 3. Production env points at the four product ids
grep -E '^POLAR_PRODUCT_(FOUNDERS|LIFETIME|ANNUAL|MONTHLY)_ID=' .env.production
# expect: four non-empty lines. Cross-check each id against the Polar dashboard URL of the product.

# 4. Webhook secret matches between .env.local and Polar dashboard
#    Polar UI obscures the secret after save (shows ••••••). If you forgot it, rotate:
#    Polar dashboard → Webhooks → endpoint → Roll secret → paste new value into .env.local + restart handler.
```

- Polar dashboard → Verification status reads **Verified** (NOT "Pending").
- Polar dashboard → Products lists exactly **four** products with the names + prices in step 5.
- Polar sandbox matrix has all four rows completed per `docs/operator-runbooks/polar-sandbox-matrix.md`.
- Polar dashboard → Orders shows the test order from step 10 with status `Refunded` after step 13.
- Operator personal-inbox Gmail received both (a) the order confirmation with license key from step 10 and (b) the refund confirmation from step 13, within 60s of each event.
- VPS webhook log shows both events with HTTP 200; no `signature mismatch` errors (a mismatch means the secret in `.env.local` does not match the one in Polar — fix before launch).
- All four launch-tracker checkboxes from step 15 are ticked.
- See also `docs/post-launch-monitoring.md` § webhook-tail.sh (authored by phase3-w1-t6) for the post-launch tail recipe.

## Done when

> Owning DoD (account + products + webhook): operator-action: Polar account registered, KYC verification completed, 4 products created (Founders Lifetime $19 limit 1000, Lifetime $59, Annual $29, Monthly $3.99), license-key generation enabled on each, refund-policy URL set to https://mailshade.org/refund, webhook endpoint configured to https://auth.mailshade.org/polar/webhook
>
> Owning DoD (sandbox matrix): operator-action: all four products bought in Polar sandbox with Stripe test card, auto-activated through the extension bridge, then refunded/canceled/revoked with expected license state.
>
> Owning DoD (live purchase + refund round-trip): operator-action: one final Founders purchase against the deployed webhook handler using a real card; verify license key emitted, success-page auto-activation works in extension, refund flow deactivates.
