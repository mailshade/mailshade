<!-- markdownlint-disable MD013 MD034 MD031 -->

# Hawk.so workspace + project setup

Operator-facing runbook for optional, explicit-opt-in crash reporting. Run this
before the production ZIP is built if Hawk is enabled. The resulting
`VITE_HAWK_TOKEN` is read by `src/utils/hawk.ts` at build time. Hawk covers the
popup, options, report, and onboarding UI pages only after the user opts in.
Content scripts do not call `initHawk`, while `initHawk('background')` is an
intentional no-op because the SDK dereferences `window`. Do not use the Hawk
dashboard as evidence that content-script or background errors are absent.

## Preconditions

- A working email address (the operator's `[operator email withheld]`).
- The project repository is checked out locally and `.env.production` exists
  (or create it from the tracked `.env.example` template). `.env.production`
  is gitignored — verify with `git check-ignore .env.production` before editing.
- 10 minutes.

## Steps

1. Open <https://garage.hawk.so> in a fresh tab. Click **Sign Up**. Use `[operator email withheld]`. Verify the email link that arrives within 60s.
2. After first login, Hawk prompts to create a **workspace**. Name it `Mailshade` (capitalised, no slug). The slug auto-derives to `mailshade`. Skip the "invite teammates" step.
3. Inside the `Mailshade` workspace dashboard, click **+ Add project**. Name `mailshade-extension`. Choose platform **JavaScript**. The integration is for popup/options/report/onboarding UI pages; it is not instantiated in content scripts or the background service worker. Hawk creates the project and lands you on its overview page.
4. Project sidebar → **Settings** → **Integration**. Copy the **Integration Token** (a long opaque string, looks like `eyJpbnRlZ3JhdGlvbklkIjoi...`). This token is **not** a secret in the OAuth sense — it is a public client-side identifier — but treat it as a credential anyway: never paste into a GitHub issue or the Web Store reviewer notes.
5. Paste the token into `.env.production` as the value of `VITE_HAWK_TOKEN`:
   ```sh
   # at the repo root
   grep -q '^VITE_HAWK_TOKEN=' .env.production \
     && sed -i.bak 's|^VITE_HAWK_TOKEN=.*|VITE_HAWK_TOKEN=<paste-token-here>|' .env.production \
     || printf '\nVITE_HAWK_TOKEN=<paste-token-here>\n' >> .env.production
   rm -f .env.production.bak
   ```
   Open `.env.production` in an editor; confirm the line `VITE_HAWK_TOKEN=eyJpbnRlZ3...` is present and the value is the full token (no truncation, no quotes).
6. Confirm the tracked `.env.example` documents `VITE_HAWK_TOKEN=` with an
   empty value. Do not put the configured production value in the template.
7. Rebuild the extension with the token baked in: `pnpm build`. Confirm `pnpm build` exits 0. The Hawk token is bundled at build time (Vite inlines `import.meta.env.VITE_HAWK_TOKEN` as a string literal), so any token configuration change requires a new build and release artifact.
8. Load the rebuilt extension as **unpacked** in Chrome:
   - <chrome://extensions> → toggle **Developer mode** on → **Load unpacked** → select `.output/chrome-mv3/`.
   - The extension card should appear; note the generated extension ID (32-char hex).
9. In Settings, explicitly enable crash reporting. Open DevTools for that Settings window and schedule an uncaught **window** error:

   ```js
   setTimeout(() => {
     throw new Error(`hawk UI runbook test ${Date.now()}`);
   }, 0);
   ```

   This deliberately exercises a windowed UI context. Do not use the service-worker inspector for this test; Hawk is disabled there by design.

10. Open <https://garage.hawk.so/mailshade/mailshade-extension/events>. Wait for the synthetic event and refresh. Click it; verify `context.scope` identifies one of `popup`, `options`, `report`, or `onboarding`, the user agent is the operator's Chrome, and the filtered payload contains no inbox URL, email address, Polar token, or license-shaped string.
11. Disable crash reporting, repeat the scheduled error with a new marker, and verify no new Hawk event is created. Run `pnpm check:hawk` and `pnpm exec vitest run src/utils/__tests__/hawk.test.ts`; both must pass, including the background no-op contract.
12. Record the workspace + project URL in the launch tracker issue under `## Production accounts — Hawk.so` and tick the checkbox.

## Verification

```sh
# 1. Token landed in .env.production
grep -E '^VITE_HAWK_TOKEN=.+' .env.production
# expect: VITE_HAWK_TOKEN=<long-opaque-string>   (a single non-empty line)

# 2. Build succeeds with the token inlined
pnpm build
# expect: exit 0; .output/chrome-mv3/ regenerated

# 3. Token actually inlined into the bundle (literal substring present in any chunk)
node -e "require('fs').readdirSync('.output/chrome-mv3/chunks').forEach(f=>{const s=require('fs').readFileSync('.output/chrome-mv3/chunks/'+f,'utf8');if(s.includes('hawk'))console.log(f+': hawk reference found')});"
# expect: at least one chunk file printed referencing hawk

# 4. Entrypoints declare their Hawk policy; unit tests prove opt-in/out,
# filtering, and the service-worker no-op.
pnpm check:hawk
pnpm exec vitest run src/utils/__tests__/hawk.test.ts

# 5. Current content entrypoints do not start Hawk.
if rg -n "initHawk\\(['\"]content['\"]\\)" src/entrypoints src/content; then
  echo "unexpected content-script Hawk initialization" >&2
  exit 1
fi
```

- Hawk dashboard <https://garage.hawk.so/mailshade/mailshade-extension/events> renders the opt-in UI event from step 9 with a non-empty filtered stack and no event for the opt-out marker.
- `src/utils/hawk.ts` and its tests prove `initHawk('background')` does not construct the SDK; the explicit search above confirms no content entrypoint starts Hawk. Content/background diagnostics are outside this runbook's done condition.
- The synthetic error is **archived** (click the event → menu → Archive) before launch, so the dashboard counter starts from 0 on approval day.
- The launch tracker checkbox `- [ ] Hawk.so workspace + project + token live` is ticked.

## Done when

> Owning DoD: optional Hawk.so account and project are configured; production UI-page crash reporting is default-off, explicit opt-in/out is verified, payload filtering passes, and the content/background exclusions are documented
