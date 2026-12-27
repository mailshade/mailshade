# Playwright e2e — options-page Senders/whitelist

Covers `tests/e2e/options-whitelist.spec.ts`, owned by `phase1-w3-t5`.
The spec proves the options-page DoD line:

> Settings page renders all 8 sections; toggling whitelist persists
> across reload.

## What the spec proves

1. The 9 sidebar entries render under `options.html`:
   `nav-general`, `nav-clients`, `nav-blocking`, `nav-senders`,
   `nav-domains`, `nav-reports`, `nav-privacy`, `nav-upgrade`,
   `nav-about`. (8 visible sections + about; the count matches the
   nav, not the DoD's "8 sections" wording.)
2. Clicking into **Senders** shows the whitelist editor — but only
   because the spec seeds a paid lifetime license into
   `chrome.storage.local["mailshade.license"]` from the SW's
   evaluate context. Without that seed Senders is Pro-gated and
   read-only, so the test would only prove the upsell shows.
3. Typing `example.com` into the whitelist input and clicking **Add**:
   - inserts an item with the new domain,
   - writes through to `chrome.storage.sync["mailshade.settings"]
.whitelistedSenders`.
4. **Reload** the page → reselect **Senders** → assert `example.com`
   is still rendered (the persistence proof).

## How to run

```bash
pnpm install
pnpm exec playwright install chromium

pnpm build
pnpm exec playwright test options-whitelist     # this spec only
# or
pnpm test:e2e                                   # full chromium-extension suite
```

Expected wall-time: ~500 ms once Chromium is warm.

## Harness

`launchPersistentContext('')` with `--load-extension=.output/chrome-mv3`
and `--headless=new`. The license seed is poked through the SW's
`evaluate` context so it lands in the same `chrome.storage.local`
the options page reads — this is what makes Senders editable.

The whitelist persists because `chrome.storage.sync` survives a page
reload within the same persistent context (the SW and storage
backings outlive the document). The spec asserts that without
re-launching Chromium.

## How to debug a flake

1. **Senders is read-only.** The most common cause is the license seed
   not landing in storage. Open with `PWDEBUG=1` and at the pause
   point run:
   ```js
   await chrome.storage.local.get('mailshade.license');
   ```
   in the options-page console. You should see
   `{ licenseIsLifetime: true, ... }`. If not, the SW's evaluate
   call ran before the SW was ready — confirm
   `await ctx.waitForEvent('serviceworker')` fired in `beforeAll`.
2. **Sidebar entries missing.** The `data-testid` for each nav item
   is `nav-<section>`. If `toBeVisible` times out on one of them,
   either the section was removed from `App.tsx` or the testid
   shifted; grep `src/entrypoints/options/App.tsx` and confirm.
3. **Add button is a no-op.** Check the form's submit handler — it
   may be debounced. Add a short `await page.waitForTimeout(50)`
   after the click to confirm; if that "fixes" it, lift the debounce
   into a `data-state` attribute the test can poll instead of
   sleeping.
4. **Whitelist item not present after reload.** This is the
   persistence DoD failing for real. Open `chrome.storage.sync` in
   the post-reload options page console (`chrome.storage.sync.get
('mailshade.settings')`) and confirm `whitelistedSenders`
   contains the entry. If storage has it but the UI does not, the
   Senders section is reading from local state and not rehydrating
   on mount — fix in `src/entrypoints/options/sections/Senders.tsx`,
   not in the spec.
5. **Pro gate flipped back to free after reload.** The license seed
   should be durable; if a reload clears it, something in the
   background SW is rewriting `mailshade.license` (most likely the
   `license-revalidate` alarm hit a 401 against the Polar API and
   reset to trial). For the spec we want the seed to win — make
   sure your local environment isn't running with a live
   `POLAR_API_KEY` that would let the revalidation fire.

Headed-mode debug:

```bash
PWDEBUG=1 pnpm exec playwright test options-whitelist
```
