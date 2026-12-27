# Pro activation: focused release repair

## Scope and source

Direct user authorization: repair Pro activation after the missing release
configuration was explained. This is not a resumption of the paused VPS/FIFO
migration. No new purchase, customer charge, refund, or production entitlement
grant is authorized by this repair.

Base: `v1.2.2`, commit `2f5bbeb7947df602157346d8f93157722d35c616`.
The immutable current-public checkout and retained submitted release were clean.
The prior QA report binds the reproduced failure to the retained submitted ZIP,
not to a separately downloaded Chrome Web Store CRX.

## Mature-solution discovery (before implementation)

Checked on 2026-08-30:

| Candidate | Maintenance/adoption/license | Security and fit | Decision |
| --- | --- | --- | --- |
| Existing WXT/Vite environment loading | WXT GitHub: 10,428 stars, not archived, last push 2026-08-22; MIT. Vite: 82,605 stars, last push 2026-08-30; MIT. Already selected by this repository's frozen lockfile: WXT 0.19.29 with build Vite 6.4.2 (the test tooling separately uses Vite 5.4.21). | Official build-time `VITE_`/`WXT_` variables support committed non-secret production settings. Browser-visible settings must never contain API tokens, webhook secrets or license keys. | Reuse. Commit only public production coordinates and add a small fail-fast validation to the existing configuration hook. No build-system upgrade or replacement. |
| Official Polar license-key API and JavaScript SDK | Polar documents client-side license validation. Published `@polar-sh/sdk` 0.49.0 is MIT, maintained by `polarsource/polar-js`; depends on zod and standardwebhooks. Existing project already uses the documented HTTP endpoint. | `organization_id` is required. A SDK cannot supply a missing build-time organization ID. Adding it would expand the runtime dependency surface without fixing this configuration omission. | Keep the existing documented HTTP integration; do not add a SDK for this repair. |
| New configuration service / custom environment loader | Not needed: both the bundler and the current project already load production environment files. | A remote configuration dependency or second loader would add failure modes and broaden this small repair. | Reject. Use the existing toolchain and packed-artifact regression tests. |

Sources:

- <https://wxt.dev/guide/essentials/config/environment-variables>
- <https://vite.dev/guide/env-and-mode>
- <https://github.com/wxt-dev/wxt>
- <https://github.com/vitejs/vite>
- <https://polar.sh/docs/features/benefits/license-keys>
- <https://www.npmjs.com/package/@polar-sh/sdk>
- <https://github.com/polarsource/polar-js>

Current documentation describes newer toolchain versions. No new API is needed:
the existing pinned configuration already implements the same production-file
loading and `VITE_` mirroring used by this fix.

## Authoritative organization reconciliation

The historical local public organization ID was independently checked against
the existing Polar production product API using the project's existing token.
All four GET responses were HTTP 200, not archived, and returned organization
`b824d739-287b-4020-817d-00aeb7645302`:

- Mailshade Founders Lifetime: `d795af95-9cf6-4cd6-9bcb-ea9ba59238de`.
- Mailshade Lifetime: `fcd1c759-c0d0-4e89-8fd1-576f7a9da9dc`.
- Mailshade Annual: `a40486da-9af1-4834-9b85-4af66d087855`.
- Mailshade Monthly: `7429c90c-febb-41fe-9869-01a54614eb2c`.

Each product contains the existing `license_keys` benefit
`c48eb487-84d6-4ddc-8fbf-97bf500fa988` (Mailshade Pro license key).
The organization-detail endpoint returned HTTP 403; no organization-details
success is claimed. The four scoped product responses establish the required
ownership independently. No product or account setting was changed.

## Acceptance

- A fresh release checkout must build with the committed public configuration.
- A missing or malformed loaded production organization ID must fail the
  build; it must not silently produce a publishable paid-product package.
- The extracted ZIP must call the real activation handler with no organization,
  license-state, or messaging override. Only the external HTTP response may be
  controlled for an offline regression; record that boundary honestly.
- Verify request organization, rejected-key behavior, activation, persistence
  after restart, deactivation and restoration. Preserve privacy/permission gates.
- Connected provider validation, if feasible with an existing authorized test
  license, is separate evidence. Mocked successful validation is not a real
  purchase or live entitlement proof.
- Keep server deployment and store-submission states distinct from local PASS.

## Implemented repair

- `.env.production` contains only three public build coordinates. There are no
  provider access tokens, webhook secrets, license keys, or operator credentials
  in this file or in the release package.
- The existing WXT/Vite loading path is retained. A small production-only
  validator rejects a missing/malformed loaded organization ID, a sandbox Polar
  endpoint, and a non-production billing endpoint.
- `VITE_POLAR_ORG_ID=not-a-uuid pnpm build` fails before emitting a new build.
  An explicitly empty shell variable is populated from the committed production
  file by the pinned WXT dotenv implementation, so that case correctly builds
  with the verified ID; it is not evidence for the missing-loaded-value test.
- The checkout auto-activation E2E no longer supplies an organization override.
  It asserts the organization sent by the compiled production handler.
- The packed ZIP smoke now exercises actual licensing/message handlers and paid
  feature gates in a byte-identical private copy. Only external HTTP responses
  are fixtures; it does not fabricate successfully activated storage.
- The corresponding-source audit permits only the exact hash-pinned public
  root `.env.production`. This is not a blanket allowance for environment
  files, `VITE_` settings, or secrets.

## QA evidence on 2026-08-30

Candidate checkout:
`/Users/local-user/development/mailshade-pro-activation-v1.2.3-20260830`.
Branch: `codex/mailshade-pro-activation-v123`. Package version: `1.2.3`.

| Check | Observed result | Evidence boundary |
| --- | --- | --- |
| `pnpm verify:extension` | PASS | Formatting, ESLint, TypeScript, catalog/locale checks, unit coverage, build, bundle and repository CWS contract. |
| `pnpm test:e2e` | 26 passed, 1 skipped | The pre-existing opt-in native Gmail proxy test remains skipped. Checkout HTTP responses are fixtures. |
| `pnpm zip && pnpm check:zip` | PASS | Actual extracted 1.2.3 handlers: rejection, activation, invalid replacement, browser restart, deactivation, restore, CSV entitlement and mocked portal tab. No runtime organization/configuration override. |
| Retained submitted 1.2.2 ZIP with the same final packed helper | Expected failure reproduced | `license-validation-unavailable`; 0 validation requests instead of 1. Both old and new ZIP hashes stayed unchanged. |
| Connected existing Polar sandbox license | PASS | Activation and restore each made a real validation request and received HTTP 200. Entitlement survived a real browser restart. No new purchase. |
| Sandbox fixture cleanup | PASS | Existing test license restored to its initial `revoked` state with usage 0; the provider validation counter increased by 2 as expected. |
| `pnpm verify:webhook` | PASS: 83 tests, typecheck and build | Local service code only; no server rollout or real payment webhook claimed. |
| `pnpm verify:landing` | PASS: 37 schema tests, 25 source pages, static build | No website publication. |
| `pnpm verify:benchmark` | PASS: 71 tests and both contract checks | This is benchmark tooling validation, not a new competitive outcome claim. |
| `pnpm store:check` | PASS | Ten locale copies and packaged manifest strings, assets and privacy contract; not a remote Dashboard review. |
| Independent code review | No actionable finding in the initial repair | Production manifest grants/content-script scope stayed unchanged from 1.2.2. |
| Final full extension unit run after source-audit integration | 1,357 passed, 0 failed, 0 skipped | JSON evidence: `.output/unit-final-results.json`; line coverage 87.91%, branch coverage 84.64%. |
| Public environment/source audit | PASS | All three audit passes green, 0 detected secret values; six temporary git-fixture regressions reject unreviewed bytes and nested environment files. |

Final ESLint, TypeScript, scoped Prettier and `git diff --check` also passed.

Retained submitted 1.2.2 ZIP SHA-256:
`350a52d331d95aa0df4dd9145cf47c138230bbd92085de67d2eacacaefb8fb22`.

Verified 1.2.3 ZIP SHA-256:
`dd4de05ff2e9a5c81bedff6a2258c5cfe26fd8f93a858fd3e84fccf0cf5452b2`.

The exact packed billing tree hash is
`26f2f809032c61ea2deb2dbc2af3a11f4277fdae2b46f35b690d497e0e4acbf8`.
Offline evidence recorded 4 validation requests, 1 mocked portal request,
0 unexpected worker requests, and 0 actual provider requests. The packed smoke
also passed the existing DNR, Inbox Shield, benign-control and grant-revocation
checks.

Ignored operator evidence retained beside the candidate:

- `.output/packed-billing-negative-v1.2.2.json`.
- `.output/pro-activation-sandbox-evidence.json`.
- `.output/mailshade-1.2.3-chrome.zip`.

The connected check used a separate sandbox-configured build of the same source,
not the production ZIP. In its private manifest copy the sandbox origin was
pre-granted; native Chrome permission prompts were not exercised. The license
key and operator token were read in memory only and are absent from the saved
evidence. The retained temporary check script contains no credentials.

Actual production purchase, payment settlement, production automatic activation,
and the connected customer portal remain UNRUN. Offline portal success must not
be reported as a successful live customer billing session.

## Store preflight scope

The `audit-aso-seo` skill was used for an unchanged-metadata preflight, not for
new growth copy or a second store item. Its linter checked all ten packaged
names/short descriptions plus the existing corresponding detailed descriptions:
0 errors and 16 repeated-phrase warnings. These warnings concern repeated
technical phrases in the existing localized feature/limitation descriptions;
no metadata was changed or uploaded. The live Dashboard is not verified by
this local check and still needs immediate review before any future submission.

Official policies rechecked on 2026-08-30:

- [Chrome listing requirements](https://developer.chrome.com/docs/webstore/program-policies/listing-requirements).
- [Chrome spam FAQ](https://developer.chrome.com/docs/webstore/program-policies/spam-faq).
- [Manifest name limit](https://developer.chrome.com/docs/extensions/reference/manifest/name): 75 characters.
- [Manifest description limit](https://developer.chrome.com/docs/extensions/reference/manifest/description): 132 characters.

## Delivery gate: not uploaded or published

The existing release invariant in `docs/release-pipeline.md` requires the ZIP,
commit/tag and publicly available corresponding source to match. The configured
tag workflow publishes that source with the legacy SSH-based
`scripts/deploy-source.sh`. Running that path would violate the current shared
VPS rules; pushing a release tag would trigger the same prohibited path.

A read-only own-project fixed-client identity check returned
`project=mailshade`, `enrollment=advisory`, not ready/enforced. No safe enrolled
source-publication action was established in this task. The earlier server/FIFO
migration remains paused by the user's instruction. Therefore no tag is pushed,
no legacy deploy is run, and no Store package is uploaded or submitted here.

The public Chrome Web Store page was rechecked after QA and still reported
version 1.2.2, updated August 29, 2026. A local candidate and its tests do not
mean users have received the repair.

Next authority needed: a separately authorized, project-scoped way to publish
the exact corresponding source through the approved deployment mechanism.
After that succeeds and its public bytes are independently checked, perform
the immutable CWS preflight and review the existing item's current Dashboard
state before upload/submission. Do not confuse this delivery gate with a new
billing-runtime defect or with an unsuccessful test of the activation repair.
