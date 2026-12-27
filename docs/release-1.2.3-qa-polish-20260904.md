# Mailshade 1.2.3 — historical QA follow-up candidate

Status as of 2026-09-04: local candidate verified and packaged; it had not been uploaded or published at that checkpoint. This file preserves historical QA evidence. The current mirrored release is described in [README](../README.md).

## Lineage and scope

Public Chrome Web Store listing was checked live on 2026-09-04: version 1.2.2,
updated August 29. The frozen source was `2f5bbeb7947df602157346d8f93157722d35c616`, package 1.2.2. The separate candidate started at `v1.2.2` and reused the reviewed, unpublished Pro configuration repair `1937f6ac26938d779e829a72b5bc6bfe91bb3424`.

The accepted independent QA report was `report-latest.xlsx` (2026-09-04), SHA-256
`ef9603b7aae0987e91032a12803d4b2d772884e37faa4f3964a5d8b5260c099b`.
All eleven entries in `Дефекты!B3:B13` concern Trocker, not Mailshade.
`Удобство!B11:D11` and the later correction `B14:D14` show that Shield's
opt-in was difficult to discover. `Удобство!B5` requests tracker highlighting;
existing banner Details already shows vendor/domain. Element highlighting is
deferred: invisible/proxied pixels need a separate semantics/privacy design.

This patch targets Pro activation configuration, a truthful visible Shield
status with a settings shortcut, and any narrowly reproduced license metadata
regression. No permission expansion, filter-list rewrite, payment, provider
mutation, server release, Store submission, or marketing campaign is needed
to prepare the candidate.

## Focused mature-solution search (before implementation)

| Candidate | Current evidence and license | Security / integration fit | Decision |
| --- | --- | --- | --- |
| Chrome MV3 `declarativeNetRequest.getEnabledRulesets`, existing per-client rule map and native DOM buttons | Official supported browser API, already used by this product; no new dependency or external runtime. Chrome reference checked 2026-09-04. | Actual rule state is stronger evidence than a settings toggle. Reuse existing optional-host checks and report unavailable instead of claiming ads are blocked. Native controls fit the popup's size/accessibility constraints. | Use; add a small read-only status presentation, never a second blocking engine. |
| WXT environment loading and existing production validator | WXT GitHub: not archived, pushed 2026-09-02, 10,452 stars, MIT. Official environment/build-mode documentation checked. Existing frozen toolchain supports `VITE_` values. | Build coordinates are public, not credentials. The previous repaired candidate already pins the verified organization and rejects missing/incorrect production settings. | Reuse the existing repair and packed ZIP regression, no bundler upgrade. |
| Official Polar license validation HTTP API / `@polar-sh/sdk` | Official client validation docs checked; npm SDK 0.49.0, MIT, official polarsource/polar-js repository. | SDK cannot supply a missing organization ID or decide how this app preserves optional display metadata. Existing fetch integration already handles validation and entitlement fail-closed. | Keep documented HTTP integration; if a metadata bug is reproduced, fix only this app's same-key merge with explicit invalidation tests. |
| Lit for new popup status widgets | npm 3.3.3, BSD-3-Clause; official GitHub not archived, pushed 2026-09-03, 21,805 stars. | Maintained component solution, but adds a runtime/dependency for a single native status card in an intentionally vanilla-DOM popup. No benefit for the core requirement or protection evidence. | Do not add; extend existing DOM renderer and its tests. |

Sources: [Chrome DNR](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest),
[WXT environment](https://wxt.dev/guide/essentials/config/environment-variables),
[WXT build modes](https://wxt.dev/guide/essentials/config/build-mode),
[WXT repository](https://github.com/wxt-dev/wxt),
[Polar validation](https://polar.sh/docs/api-reference/license-keys/validate),
[Polar SDK](https://www.npmjs.com/package/@polar-sh/sdk),
[Lit](https://github.com/lit/lit).

## Acceptance plan

Browser screenshot review additionally reproduced long Russian KPI labels
overflowing tiles and trial copy crowding its CTA. Reuse existing Tailwind
wrapping/min-width utilities in the native DOM components; no layout library.
Add real browser geometry checks at the shipping 360px width in all ten locales.

1. Regression tests before/with changes: Shield off/on/missing rules/no grant,
   per-client scope, settings shortcut, late responses and locale refresh.
2. Verify license activation repair from the packed production ZIP; fixture
   HTTP responses are explicitly not a purchase or live portal proof.
3. Run extension formatting/lint/typecheck/catalogs/unit coverage, production
   build, browser E2E, packed rules/billing/ZIP and store metadata checks.
4. Freeze exact source, create ZIP and deterministic corresponding source,
   record hashes and unchanged permission scope, perform independent review.
5. Leave remaining authenticated-live/provider scenarios explicitly unrun.

## QA boundaries carried forward

- Authenticated-live tester evidence: Gmail, Outlook.com and Proton selected
  tracking-link/message workflows on public 1.2.2, not this candidate.
- Yahoo and separate Microsoft 365/OWA: NOT TESTED (registration/access).
- Shield Outlook/Proton: NOT TESTED (no ads available). Local controlled
  request tests are a different evidence class, not those live results.
- Proton pixel controls: provider blocked images; no independent full pixel
  acceptance. A request returning 404 is not proof an image renders normally.
- Paid production purchase/settlement, connected portal and post-payment auto
  activation: NOT RUN. Existing sandbox evidence is historical and distinct.

## Store preparation

The `audit-aso-seo` skill was applied to the existing item's packaged and
dashboard-managed source copy. Official listing requirements, spam FAQ, and
manifest name/description references were checked on 2026-09-04:

- <https://developer.chrome.com/docs/webstore/program-policies/listing-requirements>
- <https://developer.chrome.com/docs/webstore/program-policies/spam-faq>
- <https://developer.chrome.com/docs/extensions/reference/manifest/name>
- <https://developer.chrome.com/docs/extensions/reference/manifest/description>

Normalized metadata lint: ten locales, zero errors, 26 warnings. Ten warnings
count the product name across ordinary prose, URLs and contact addresses;
sixteen concern repeated technical phrases in localized explanations of
feature scope and limitations. Semantic review retained these existing
descriptions: no keyword/client-brand list, superlative, or new compatibility
promise was added. No growth experiment or ranking claim is part of this patch.
Manifest title/short description, detailed description, pricing, and permission
scope remain unchanged. A future submit still requires a fresh Dashboard check.

The existing Playwright screenshot generator was reused. Its old illustrative
event rows lacked the current evidence discriminator, making the popup's
expected confirmed counters time out. Fixtures now explicitly carry known
pixel/link evidence with `outcome: detected`; this does not simulate prevented
network requests. Banner capture asserts one known pixel, one known link and
zero suspected signals. Five 1280×800 screenshots and the 440×280/1400×560
promotional assets were recaptured from the production UI and visually reviewed.
Mail data is illustrative, not the user's mailbox or the tester's private data.
The existing optional promo video was not regenerated.

The Node.js minimum is now 22.22.1, matching the already-frozen `lint-staged`
requirement instead of advertising unsupported Node 20. Dependencies and locks
were not upgraded; verification used local Node 24.16.0 and pnpm 9.15.0.

## Final local QA

| Gate | Result on this candidate | Boundary |
| --- | --- | --- |
| `pnpm verify:extension` | PASS; 85 files / 1,403 tests; line coverage 88.02%, branch 84.89% | Includes formatting, lint, TypeScript, locales, catalogs, build, bundle and CWS source contract. |
| `pnpm test:e2e` | 27 PASS, 1 opt-in skip; 1.2 minutes | Chrome for Testing 148.0.7778.96, disposable local profiles/fixtures, not authenticated provider QA. |
| Popup localization geometry | PASS 10/10 locales at 360px | KPI text stays inside tiles, trial text/CTA do not overlap, no horizontal overflow; active-trial state. |
| `pnpm zip && pnpm check:zip` | PASS; 56 packaged files, 653,938 bytes | Extracted ZIP boots with zero extension errors; actual DNR/grant/revocation and benign controls. |
| Packed billing | PASS | Real production handlers and browser restart; four fixture validations, one fixture portal call, zero actual provider calls; native payment permission prompts not exercised. |
| `pnpm verify:webhook` | PASS; 83 tests, typecheck/build | Unchanged service source, local tests only; no server release. |
| `pnpm verify:landing` | PASS; 37 schema tests, source validation/typecheck/build | No website publication. |
| `pnpm verify:benchmark` | PASS; 71 tests and contract checks | Tooling regression, not a new competitive benchmark claim. |
| `pnpm store:check`, metadata lint, screenshot generation | PASS; seven regenerated PNGs visually reviewed | Existing optional promo video unchanged; no Dashboard save or upload. |
| Source-publication scan | PASS all three passes | Tracked source/value/ignore checks, not public delivery. |
| Independent diff review | No remaining blocking finding | Earlier Shield OFF/rules mismatch and ES/PT wording findings were fixed and retested. |

The E2E opt-in skip is `gmail-proxy-dnr.spec.ts`. Separately, packed-ZIP QA
did run its local controlled Gmail proxy network contract: known tracker
blocked, three benign controls allowed. These are not authenticated Gmail
delivery/provider-proxy observations.

The packed billing test verifies rejected activation, valid activation,
invalid replacement preserving current entitlement, browser restart,
deactivation/restore, CSV entitlement, and a mocked isolated portal tab.
It does not prove purchase, settlement or a live customer portal.

Candidate ZIP: `.output/mailshade-1.2.3-chrome.zip`.
SHA-256: `e4807c1d04379766998cb78a13b6f2845eec7aa2a7e25afef36c449adad8f65a`.
Packed tree SHA-256: `d04c240575ed2ed86c388f4986045b062239afd537ae57db99e39f5ce9fc3be6`.
The retained submitted 1.2.2 ZIP SHA was verified as
`350a52d331d95aa0df4dd9145cf47c138230bbd92085de67d2eacacaefb8fb22`;
required/optional permissions, hosts, content-script scope, DNR resources and
minimum Chrome version match it exactly. Older unpublished 1.2.3 artifact
hashes are superseded; use only this candidate's evidence and files.

Logs are retained under `.output/*-20260904.log`; popup screenshots and
10-locale geometry JSON are under `.output/qa/`.

## Delivery boundary as of 2026-09-04

At this checkpoint, a dedicated Jenkins job covered the Mailshade webhook. Its
build 1 and nine public checks covered that webhook. Extension source and static
site distribution, as well as paid activation, were separate checks. No release
was invoked by this candidate preparation.
