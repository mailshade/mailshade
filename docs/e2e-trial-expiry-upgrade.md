# Playwright e2e — trial-expiry-upgrade (day-19 scenario #3)

Covers `tests/e2e/trial-expiry-upgrade.spec.ts`, owned by
`phase1-w4-t3`. The spec proves the trial-expired → Pro-disabled →
upgrade-CTA branch of the day-19 acceptance checklist.

## What it asserts

After seeding an expired-trial license payload
(`installedAt = now - 15d`, `trialEndsAt = now - 1d`, no `licenseKey`)
via the SW:

- **Popup**: `[data-testid="trial-banner-expired"]` is visible and
  carries `data-state="expired"`. This is the production code path
  in `src/ui/components/TrialBanner.tsx` — the `'expired'` branch
  renders when `featureGate.isPro()` returns false.
- **Senders section** (Pro-gated): `[data-testid="whitelist-input"]`
  has count 0 — the input is replaced by an `UpsellNotice` when the
  user is not Pro (see `src/entrypoints/options/sections/Senders.tsx`
  `readOnly = !isPro`).
- **Upgrade section**:
  - `[data-testid="pricing-card-founders"]` is visible with
    `data-coming-soon="false"`,
  - `[data-testid="pricing-price-founders"]` reads `$19`,
  - `[data-testid="pricing-cta-founders"]` is visible as a button (and
    the coming-soon placeholder is absent),
  - clicking the CTA sends `billing:checkout` to the background service
    worker, which calls `https://auth.mailshade.org/billing/checkout`
    with `{ plan: "founders", activationToken }`,
  - the activation token is a locally generated 72-char hex secret,
  - the background opens the Polar URL returned by the auth proxy in a
    new tab. The spec stubs that URL so the flow is offline-safe.

The two acceptable Founders CTA states documented in the previous
revision (Polar URL **or** "Coming soon") are no longer both accepted:
the spec asserts the Polar branch unconditionally. The "Coming soon"
fallback is exercised by the `UpgradePricingCard` unit tests under
`src/ui/components/__tests__/`.

## Billing checkout stub

The extension no longer ships public `VITE_POLAR_CHECKOUT_*_URL` values.
The Options page asks the background service worker to create a checkout
through `https://auth.mailshade.org/billing/checkout`. The backend owns
the Polar product ids, creates the Polar checkout, stores the local
one-shot activation token in checkout metadata, and returns only the
session URL to the extension.

The spec wraps `globalThis.fetch` inside the service-worker context and
stubs only that auth endpoint. The stub records the request body and
returns a synthetic extension-local checkout URL plus a fixture checkout
id. After the CTA click, the test asserts both the opened tab URL and
the captured `{ plan, activationToken }` payload.

## How to run

```bash
pnpm build                                 # produces .output/chrome-mv3/
pnpm exec playwright test trial-expiry-upgrade
# or
pnpm test:e2e                              # full suite
```

Expected wall-time: ~750 ms once the persistent-context shell is up
(~10 s extra for first cold boot of Chromium).

## Harness

`launchPersistentContext` + `--load-extension=.output/chrome-mv3` +
`--headless=new` — same pattern as `options-whitelist.spec.ts`. The
expired-trial payload is set via `sw.evaluate(async () =>
chrome.storage.local.set({ 'mailshade.license': … }))`. Two assertion
pages share the context:

1. `chrome-extension://<id>/popup.html` — popup re-mounts on every
   open; we wait for `[data-testid="kpi-grid"]` to confirm the first
   `report:get` round-trip has resolved before reading the banner.
2. `chrome-extension://<id>/options.html` — navigated to via the
   `#senders` hash for the read-only assertion, then re-navigated to
   `#upgrade` (via the sidebar) for the pricing-card assertion.

- Network egress: none.
- `https://auth.mailshade.org/billing/checkout` is stubbed in the
  extension service worker.
- The returned synthetic checkout URL is a `chrome-extension://...`
  page, so the spec asserts the click opens a new tab at the right URL
  without reaching Polar.
- No analytics / vitals beacons fire from `options.html`.

## How to debug a flake

1. **Popup banner missing.** The popup mounts the banner from
   `App.tsx renderBanner()` based on `license` state which is
   fetched async via `popupBridge.fetchLicense()`. If the assertion
   trips before the license has loaded, the banner won't be in the
   DOM. The spec waits for `[data-testid="kpi-grid"]` first to gate
   the assertion behind the first paint — if you removed that wait
   you'll flake. Re-add it.
2. **Whitelist input still visible.** The Pro gate flips on
   `chrome.storage.local.mailshade.license`; if the SW seed didn't
   complete before the page navigates, `featureGate.isPro()` returns
   true on the trial window and the input renders. The spec
   `await`s the SW `evaluate` in `beforeAll` so this should never
   trip — if it does, increase the await timeout from the default
   to 5 s.
3. **Founders CTA missing / coming-soon placeholder rendered.** The
   checkout handler or pricing-card state did not mount:
   - Re-run `pnpm build` to regenerate
     `.output/chrome-mv3/chunks/Upgrade-*.js`.
   - Confirm `src/entrypoints/options/sections/Upgrade.tsx` still passes
     `onCheckout={() => openCheckout("founders")}` to the Founders card.
   - Inspect the service-worker console for a failed
     `billing:checkout` handler.
4. **New-tab assertion times out.** The CTA click opens a new tab via
   `chrome.tabs.create`. If `ctx.waitForEvent('page')` never resolves,
   verify the service-worker fetch stub returned `{ ok: true, url }` and
   that `ctx.route(TEST_FOUNDERS_CHECKOUT_URL, …)` is registered BEFORE
   the click.

Run with the inspector:

```bash
PWDEBUG=1 pnpm exec playwright test trial-expiry-upgrade
```
