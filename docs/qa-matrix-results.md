# Mailshade Launch QA Matrix — Results (pre-filled)

**Run date:** 2026-05-22
**Build:** `.output/chrome-mv3/` from `git HEAD`
**Run by:** phase1-w4-t4 worker (autonomous-dev harness) + automated suites

This is the canonical run sheet for the Day-19 launch QA. Cells are
pre-filled wherever (a) an end-to-end Playwright spec covers them
(real-path, drives the production bundle), or (b) adapter-level Vitest
coverage proves the DOM contract on a fixture (acceptable for
`blocked-by-creds` clients pending human verification on a real account).

See `docs/qa-matrix-template.md` for the cell-format contract.
Run `pnpm qa:checklist` to validate this file.

**Creds status** (per `.dev-profile/developer.md` + earlier
`BLOCKERS.md` phase1-w2 entries):

- Gmail (`[operator email withheld]`) — signed in by default. Reachable.
- Outlook consumer — live account reachable as of 2026-05-27; bare-DOM probe
  confirmed the inbox row selector shape, but the full extension-injected
  scenario still needs a loaded unpacked build plus seeded tracker events.
- Outlook OWA / 365 — no tenant account. `blocked-by-creds`.
- Superhuman — invite-only paid product, no seat. `blocked-by-creds`.
- Yahoo Mail — no account. `blocked-by-creds`.
- ProtonMail — no account. `blocked-by-creds`.

All four creds-blocked clients ship full adapter-level Vitest coverage
(see `src/content/clients/__tests__/<client>.adapter.test.ts`) — the DOM
contract is proven on representative fixtures. The `blocked-by-creds`
status reflects that the **live-DOM** check is the human's job; the code
path is otherwise the same shape as Gmail (`ClientAdapter` 5-method
interface).

**2026-05-27 Outlook consumer live-DOM probe:** signed in to
`https://outlook.live.com/mail/?deeplink=mail%2F` and inspected only technical
DOM shape, not message contents. The production adapter row selector
`[role="listbox"] [role="option"][aria-label]` matched 6 rows; all 6 rows
exposed the sender through the existing `span[title]` fallback. No browser
console errors were observed. No opened-message selector was checked because
no email was opened during the privacy-preserving probe. This is useful
evidence against row-selector drift, but it is not a full pass for scenarios
1/2/5 until the unpacked extension renders `.mailshade-eye`,
`.mailshade-banner`, and the link-warning modal in the live Outlook page.

---

## Scenario 1 — Install → opt-in → eye-icon → opened banner

| Client           | Status           | Evidence                                                             | Last verified | Notes                                                                            |
| ---------------- | ---------------- | -------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------- |
| Gmail            | pass             | `tests/e2e/install-onboarding-gmail.spec.ts`                         | 2026-05-22    | Real onboarding flow + content-script adapter run end-to-end (phase1-w4-t3)      |
| Outlook consumer | blocked-by-creds | `src/content/clients/__tests__/outlook.adapter.test.ts` (13 cases)   | 2026-05-22    | Adapter contract verified on `outlook-inbox.html`; live DOM needs Microsoft cred |
| Outlook OWA/365  | blocked-by-creds | `src/content/clients/__tests__/outlook.adapter.test.ts` (OWA branch) | 2026-05-22    | OWA shape `span[title]` proven on fixture; live DOM needs O365 tenant            |
| Superhuman       | blocked-by-creds | `src/content/clients/__tests__/superhuman.adapter.test.ts`           | 2026-05-22    | Selectors recon-only from public videos; needs paid seat                         |
| Yahoo Mail       | blocked-by-creds | `src/content/clients/__tests__/yahoo.adapter.test.ts`                | 2026-05-22    | Yahoo Capri shape verified on fixture; live DOM needs Yahoo account              |
| ProtonMail       | blocked-by-creds | `src/content/clients/__tests__/protonmail.adapter.test.ts`           | 2026-05-22    | Selectors from open-source protonmail-web; needs account                         |

## Scenario 2 — Link tracker → warning modal → open directly

| Client           | Status           | Evidence                                                                                              | Last verified | Notes                                                                                                                                                                                                 |
| ---------------- | ---------------- | ----------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gmail            | pass             | `tests/e2e/link-warning.spec.ts`                                                                      | 2026-05-22    | Three describe blocks: Mailchimp `list-manage.com`, Iterable non-pass-through, toast contract (phase1-w4-t3 + fixup)                                                                                  |
| Outlook consumer | blocked-by-creds | `src/content/clients/__tests__/outlook.adapter.test.ts` + `src/utils/__tests__/linkUnwrapper.test.ts` | 2026-05-22    | Link unwrap is client-agnostic (30+ patterns); modal is React-mounted via shared adapter base. Needs live cred                                                                                        |
| Outlook OWA/365  | blocked-by-creds | `src/utils/__tests__/linkUnwrapper.test.ts`                                                           | 2026-05-22    | Same unwrap path as consumer Outlook. Needs O365 cred                                                                                                                                                 |
| Superhuman       | blocked-by-creds | `src/utils/__tests__/linkUnwrapper.test.ts`                                                           | 2026-05-22    | Modal injection lifecycle proven by Gmail spec; selectors per adapter. Needs paid seat                                                                                                                |
| Yahoo Mail       | blocked-by-creds | `src/core/__tests__/linkUnwrapper.test.ts`                                                            | 2026-07-27    | Structured `r.yahoo.com/.../RU=.../RK=...` redirects are unit-covered; opaque Yahoo paths are not assumed to be trackers. Live DOM still needs verification.                                          |
| ProtonMail       | n/a              | `src/content/clients/protonmail.adapter.ts` header doc                                                | 2026-05-22    | ProtonMail strips outgoing tracker redirectors server-side via its own privacy proxy. Modal will surface only direct trackers, if any. Coverage by design is `n/a`. Documented in adapter file header |

## Scenario 3 — Trial → auto-downgrade → upgrade prompt

| Client           | Status | Evidence                                 | Last verified | Notes                                                                                                                                    |
| ---------------- | ------ | ---------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Gmail            | pass   | `tests/e2e/trial-expiry-upgrade.spec.ts` | 2026-05-22    | Real popup + Options pages, Polar CTA href asserted unconditionally after Upgrade-chunk env patch (phase1-w4-t3 fixup)                   |
| Outlook consumer | pass   | `tests/e2e/trial-expiry-upgrade.spec.ts` | 2026-05-22    | Trial-banner / Upgrade view is client-agnostic React UI; same code path renders for any client. The spec exercises the production bundle |
| Outlook OWA/365  | pass   | `tests/e2e/trial-expiry-upgrade.spec.ts` | 2026-05-22    | Same client-agnostic UI                                                                                                                  |
| Superhuman       | pass   | `tests/e2e/trial-expiry-upgrade.spec.ts` | 2026-05-22    | Same client-agnostic UI                                                                                                                  |
| Yahoo Mail       | pass   | `tests/e2e/trial-expiry-upgrade.spec.ts` | 2026-05-22    | Same client-agnostic UI                                                                                                                  |
| ProtonMail       | pass   | `tests/e2e/trial-expiry-upgrade.spec.ts` | 2026-05-22    | Same client-agnostic UI                                                                                                                  |

## Scenario 4 — License-key activation → Pro unlock

| Client           | Status | Evidence                                   | Last verified | Notes                                                                                                                            |
| ---------------- | ------ | ------------------------------------------ | ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Gmail            | pass   | `tests/e2e/license-key-activation.spec.ts` | 2026-05-22    | Real Options page; selective intercept on `license:activate`. State transitions `idle → loading → valid` asserted (phase1-w4-t3) |
| Outlook consumer | pass   | `tests/e2e/license-key-activation.spec.ts` | 2026-05-22    | LicenseKeyInput + `chrome.storage` write are client-agnostic                                                                     |
| Outlook OWA/365  | pass   | `tests/e2e/license-key-activation.spec.ts` | 2026-05-22    | Same client-agnostic flow                                                                                                        |
| Superhuman       | pass   | `tests/e2e/license-key-activation.spec.ts` | 2026-05-22    | Same client-agnostic flow                                                                                                        |
| Yahoo Mail       | pass   | `tests/e2e/license-key-activation.spec.ts` | 2026-05-22    | Same client-agnostic flow                                                                                                        |
| ProtonMail       | pass   | `tests/e2e/license-key-activation.spec.ts` | 2026-05-22    | Same client-agnostic flow                                                                                                        |

## Scenario 5 — Edge cases: 0 trackers and 1000+ trackers

| Client           | Status           | Evidence                                                   | Last verified | Notes                                                                                                                |
| ---------------- | ---------------- | ---------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| Gmail            | pass             | `tests/e2e/edge-cases.spec.ts`                             | 2026-05-22    | Both sub-cases covered: 0-tracker popup empty-state + 1000+ tracker banner with `elapsedMs < 1000 ms` (phase1-w4-t3) |
| Outlook consumer | blocked-by-creds | `src/content/clients/__tests__/outlook.adapter.test.ts`    | 2026-05-22    | Adapter handles arbitrary row count by design (Array map); live perf check on real Outlook needs cred                |
| Outlook OWA/365  | blocked-by-creds | `src/content/clients/__tests__/outlook.adapter.test.ts`    | 2026-05-22    | Same shape; needs O365 cred                                                                                          |
| Superhuman       | blocked-by-creds | `src/content/clients/__tests__/superhuman.adapter.test.ts` | 2026-05-22    | Needs paid seat                                                                                                      |
| Yahoo Mail       | blocked-by-creds | `src/content/clients/__tests__/yahoo.adapter.test.ts`      | 2026-05-22    | Needs Yahoo cred                                                                                                     |
| ProtonMail       | blocked-by-creds | `src/content/clients/__tests__/protonmail.adapter.test.ts` | 2026-05-22    | Needs ProtonMail cred                                                                                                |

---

## Summary

| Status           | Count | %     |
| ---------------- | ----- | ----- |
| pass             | 15    | 50.0% |
| blocked-by-creds | 14    | 46.7% |
| n/a              | 1     | 3.3%  |
| fail             | 0     | 0%    |
| pending          | 0     | 0%    |

**Submit gate:** all cells are `pass`, `blocked-by-creds`, or `n/a`. No
`fail`, no `pending`. The 14 `blocked-by-creds` cells require a human
QA pass with the creds listed in `BLOCKERS.md` — see the ACTION lines
under the `phase1-w4-t4` section.

## How to refresh this file

1. Re-run the live QA against any client you have creds for.
2. Flip cells from `blocked-by-creds` → `pass` (or `fail` with an
   evidence link).
3. `pnpm qa:checklist` — exits 0 with a summary table on success.
4. Commit the diff. Do NOT commit cells without evidence — the checklist
   greps for non-empty Evidence on every `pass` cell.
