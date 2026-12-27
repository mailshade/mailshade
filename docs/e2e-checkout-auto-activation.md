# Playwright e2e - checkout-auto-activation

Covers `tests/e2e/checkout-auto-activation.spec.ts`. The spec proves
the purchase return path: a buyer lands on
`https://mailshade.org/upgrade-success/?checkout_id=...`, the page
asks the installed extension to activate that checkout, the background
service worker exchanges `checkout_id` plus its locally stored
one-shot activation token at `https://auth.mailshade.org/billing/activate`,
then stores the returned Pro license.

The same spec exercises the Upgrade screen with a fixture regional price.
The annual card displays the quoted EUR amount. A price rejection moves focus
to a button that shows the USD amount. Only clicking that button retries with
USD using the original activation token.

## What it asserts

- **Success page status**:
  `#activation-status` becomes `Mailshade Pro is active in your browser.`
  and `#manual-activation` is hidden.
- **Auth activation**: the background service worker calls
  `https://auth.mailshade.org/billing/activate` with the fixture
  `checkoutId` and the pending local activation token, then receives a
  fixture Founders Lifetime key.
- **Real extension path**: the page does not stub
  `chrome.runtime.sendMessage`; the production
  `content-scripts/mailshade-success.js` listener forwards
  `billing:activate` to the installed extension SW.
- **Polar validation**: the SW attempts exactly one
  `https://api.polar.sh/v1/customer-portal/license-keys/validate`
  call, intercepted in the service-worker context.
- **Storage write**:
  `chrome.storage.local.mailshade.license.licenseKey` equals the fixture
  key, `licenseIsFounder === true`, `licenseIsLifetime === true`, and
  `licenseRevoked === false`.

## How to run

```bash
pnpm build
pnpm exec playwright test checkout-auto-activation
# or
pnpm test:e2e
```

Expected wall-time: about 1 second after the persistent extension
context is warm.

## Harness

The spec launches a persistent Chromium context with
`--load-extension=.output/chrome-mv3` and serves the public success page
from the real `https://mailshade.org` origin via Playwright routing.
The page JS and CSS are also routed from `site/assets/`, so the fixture
exercises the same bytes that are deployed.

Network stubs are intentionally narrow:

- Page context: only the first-party success page and static assets are
  routed from `site/`.
- Service-worker context: `globalThis.fetch` is wrapped only for
  `auth.mailshade.org/billing/activate` and Polar's license validation
  URL. Other SW fetches fall through to the original fetch
  implementation.

That shape catches the important integration breakages: missing
`host_permissions` for Polar, a broken success-page bridge, bad storage
payload shape, or a success page that falls back to manual activation.

## How to debug a flake

1. **Status remains manual.** Check whether the runtime content script is
   registered with `https://mailshade.org/upgrade-success*` so the checkout
   query string matches. Then verify the content bundle and background both
   enforce the exact `/upgrade-success` or `/upgrade-success/` path before
   activation. If the registration is absent, rebuild and inspect
   `wxt.config.ts`.
2. **Stored license is empty.** The bridge reached the page but not the
   SW. Add a temporary console log around the
   `mailshade:auto-activate` postMessage handler in
   `src/entrypoints/mailshade-success.content.ts`.
3. **Validation count is 0.** The SW fetch wrapper did not install
   before activation. Move the `sw.evaluate` patch before `page.goto`
   or re-run with `PWDEBUG=1` to confirm service-worker startup.
4. **Activation returns `activation-token-mismatch`.** The pending
   `mailshade.pendingCheckoutActivation` seed does not match the
   `checkout_id` in the success URL or the body posted to
   `/billing/activate`.
5. **Validation count is >1.** The page retried activation. Inspect
   console errors from the test output and the auth route response.

```bash
PWDEBUG=1 pnpm exec playwright test checkout-auto-activation
```

## What this spec does NOT cover

- A real Polar checkout. That remains a manual/live smoke using a Polar
  sandbox or low-value product.
- Refund or license revocation after activation. That belongs in a
  separate revocation spec because it needs webhook delivery plus
  storage/broadcast assertions.
