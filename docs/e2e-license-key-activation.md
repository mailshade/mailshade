# Playwright e2e — license-key-activation (day-19 scenario #4)

Covers `tests/e2e/license-key-activation.spec.ts`, owned by
`phase1-w4-t3`. The spec proves the
trial-expired → select seller → paste key → Pro-unlock chain
of the day-19 acceptance checklist.

## What it asserts

After seeding an expired-trial license (so the Pro unlock is observable):

- **Activate flow**: select Polar in `[data-testid="license-seller"]`,
  enter a `[A-Z0-9-]+` key, and click Activate. The active paid-account
  panel appears and the form and pricing cards close.
- **Narrow layout**: the seller, key input, and Activate button fit at
  320px and 390px without horizontal scrolling.
- **Storage write**:
  `chrome.storage.local.mailshade.license.licenseKey === FAKE_KEY` and
  `licenseIsLifetime === true` post-activation.
- **Pro unlock #1 — Senders**: `[data-testid="whitelist-input"]`
  becomes visible (the UpsellNotice gate flips off when
  `featureGate.isPro()` returns true on the new license).
- **Pro unlock #2 — Popup banner**: neither
  `[data-testid="trial-banner-expired"]` nor
  `[data-testid="trial-banner-3d"]` render — `TrialBanner` returns
  `null` for state `'pro'`.

## How to run

```bash
pnpm build                                  # produces .output/chrome-mv3/
pnpm exec playwright test license-key-activation
# or
pnpm test:e2e                               # full suite
```

Expected wall-time: ~600 ms once the persistent-context shell is up.

## Harness

`launchPersistentContext` + `--load-extension=.output/chrome-mv3` +
`--headless=new`. The `chrome.runtime.sendMessage` SW handler that
the production `LicenseKeyInput` calls (`{type:'license:activate', key,
provider:'polar'}` in this test) reaches `validateLicense` → fetches Polar's
`https://api.polar.sh/v1/customer-portal/license-keys/validate`. That
endpoint requires a real secret we cannot ship to CI.

**Intercept strategy**: `addInitScript` on the options page wraps
`chrome.runtime.sendMessage`. When the incoming `msg.type ===
'license:activate'`, we:

1. Persist a fake paid LicenseState directly into
   `chrome.storage.local.mailshade.license` — same storage area the
   SW writes to, so a reload or follow-up `license:get` round-trip
   reads the seeded value.
2. Resolve the LicenseKeyInput's pending Promise (or invoke its
   callback) with the same payload.

Any other message type (e.g. `report:get` from the popup, `license:get`
from a follow-up read) falls through to the **original** SW
handler — important so settings reads on the same page don't get
blackholed by the patch.

The fake LicenseState marks the license as `licenseIsLifetime: true`
+ `licenseIsFounder: true` + `licenseExpiresAt: null`, which is the
canonical "Founders lifetime" payload. That payload is enough for
`featureGate.isPro()` to return true for the lifetime of the spec.

Storage seeding happens inside the SW context via `sw.evaluate`
(seed expired trial). Page-level seeding via `addInitScript` instead
would race the production options page's first `license:get` round
trip.

## How to debug a flake

1. **`license-state-msg` never renders.** The element only mounts
   when `state !== 'idle'`. If the click handler short-circuited
   on a regex mismatch (`KEY_PATTERN = /^[A-Z0-9-]+$/`) you get
   `state === 'invalid'` instantly, no loading visible. Check the
   `FAKE_KEY` constant in the spec — it must be uppercase letters,
   digits, and dashes only.
2. **Terminal `data-state` is `network-error`.** The wrapped
   sendMessage threw. Almost always: the addInitScript ran AFTER
   the React bundle mounted (race). Add a
   `console.log('[lic stub] before bind:',
   chrome.runtime.sendMessage.toString().slice(0,80))` inside the
   init script — if the original is already a stub, you have a
   double-wrap. Move the init script before the first
   `page.goto(...)` and re-run.
3. **Senders section still shows the UpsellNotice.** The
   `chrome.storage.local.set` from the stub didn't commit before
   the spec navigated. The current spec uses `chrome.storage.local.set
   (..., () => resolve())` to wait for the commit before resolving
   the activate promise — if you change that to a fire-and-forget
   form you'll flake.
4. **Popup banner still renders.** The popup reads license via
   `popupBridge.fetchLicense()` on mount AND on a `license:changed`
   broadcast. Without the SW broadcast (we don't fake it in this
   spec since the SW would also need patching), the popup's initial
   fetch is the only source of truth. Make sure the popup is opened
   AFTER the storage write — the spec does this.

Run with the inspector:

```bash
PWDEBUG=1 pnpm exec playwright test license-key-activation
```

## What this spec does NOT cover

- The real Polar `/v1/customer-portal/license-keys/validate`
  network call. A follow-up integration test against a Polar
  test-mode key + `$POLAR_WEBHOOK_SECRET` lives outside the e2e
  scope.
- Revocation broadcast (`{type:'license:changed', license:
  {licenseRevoked:true}}`) → popup auto-flips back to expired.
  That belongs to a future revocation spec.
