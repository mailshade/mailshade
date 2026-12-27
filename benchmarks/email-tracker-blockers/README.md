# Chrome multi-webmail tracker-blocker benchmark

This directory is the reproducible evidence gate for the dated claim “best tested multi-webmail tracker blocker for Chrome under the published method.” It can calculate a winner, but only after every candidate is the exact current public build, every rubric layer is complete, all referenced artifact hashes are recomputed, the reviewed cohort is complete, no candidate has a hard failure, and one score is uniquely highest.

Until those conditions are true, the machine-readable result is `status: "incomplete"` with no winner. A release candidate, a detector-only tier, a static source audit, a missing screenshot, or an unverified hash cannot cross the gate.

## Locked scoring inputs

The primary network-quality score uses:

- `corpus/pixel-quality.v2.json` plus its SHA-256 lock;
- `corpus/ranking-patterns.v1.json`, whose own bytes are locked by the manifest;
- `corpus/evidence/*.json`, whose hashes and individual observation ids are bound to every row;
- `methodology/methodology.v2.json` plus its SHA-256 lock;
- `schema/cross-product-report.schema.json` plus its SHA-256 lock.

The ranking corpus contains seven tracker rows across six independent tracker families and eleven benign rows across ten benign families. Tracker URLs are sanitized HTTPS patterns derived from publisher-controlled documentation or published examples. Five direct benign assets were observed in publisher-controlled pages; four are fixed `.invalid` controls served locally by the runner (1×1 image, 1×1 CSS background, regular image and a URL-authority boundary control). The Gmail fixture adds one proxy-form tracker derivative plus three proxy-form benign derivatives: an ordinary image, a same-vendor Mailchimp sibling and an adversarial userinfo/authority control whose parsed host is reserved and benign. Those rows share the `ci*.googleusercontent.com` host class, use distinct fragment-free request paths and are scoped only to Gmail, so broad proxy-host blocking or matching tracker-like userinfo is caught as a benign hard failure. Rows are macro-averaged by family, so adding aliases cannot inflate a product score.

The Mailshade-generated 87-rule catalog is locked separately as `corpus/rule-conformance.v2.json`. It exists to catch packaged-rule regressions and is always `rankingEligible: false`; it never contributes to a product comparison.

The older `corpus/corpus.v1.json` remains the locked link/control and generic browser corpus used by supplemental evidence. Every known tracking-link row is now bound to an observation in `corpus/evidence/independent-link-patterns.v1.json`, which records independently published source URLs, retrieval hashes, the concrete redirect URLs documented by those sources, the derived host/path pattern and the exact sanitized fixture URL. Mailshade production matchers are rejected as link ground truth. This corpus is not substituted for the independent pixel-ranking corpus.

Run the input and generated-artifact audit:

```sh
node benchmarks/email-tracker-blockers/bin/benchmark.mjs check
node benchmarks/email-tracker-blockers/bin/quality-matrix.mjs check
node --test benchmarks/email-tracker-blockers/tests/*.test.mjs
```

`benchmark.mjs check` walks all raw observation, supplemental, comparison-review, report and `results/artifacts/**` files. It fails on a stale report, missing reference, hash drift, symlink, semantic mismatch or orphan artifact. Raw input and generated-report directories are deliberately flat; a nested directory is rejected so stale files cannot hide below a one-level scan. Raw evidence artifacts are traversed recursively.

An execution later found to lack a prerequisite such as the product setup driver or runtime-readiness proof is removed from every active `results/**` namespace and preserved only under `archive/invalidated-holdout-runs/<date>/`. Each such flat archive has a fail-closed manifest, byte hashes and a human-readable reason. The verifier checks it separately, requires all scoring/active/public-claim flags to remain false and fails if an archived original reappears in active results. The sealed holdout corpus and runner directories are never used as an invalidation archive.

Superseded supplemental producer/measurement runs are likewise removed from active results and preserved under `archive/invalidated-supplemental-runs/<archive-id>/`. Their separate schema requires the raw supplemental observation and every evidence artifact, verifies each byte hash, rejects unmanifested files and fails if an original path reappears. These archives are diagnostic only and can never satisfy scoring, roster or public-claim gates.

## Active run roster and superseded evidence

`results/active-run-roster.json` is the explicit input manifest for the canonical cross-product report. It must select exactly one observation for each product/version in the active cohort, at most one matching supplemental observation per selected product/version, and zero or one comparison review. Every entry contains the repository-relative raw-input path and the SHA-256 of those exact bytes. Its `recordedDate` must match every selected input. A missing, malformed, hash-drifted or duplicate selection prevents generation of an eligible cross-product comparison.

Raw observations that are not selected remain immutable evidence, not hidden inputs. `benchmark.mjs check` still re-verifies each raw run and every referenced artifact, regenerates and byte-compares each individual JSON/CSV report, and rejects orphan artifacts. A superseded failed run therefore stays visible and auditable while being excluded from the one-run-per-product active comparison.

For a direct comparison command, supply the same canonical roster explicitly:

```sh
node benchmarks/email-tracker-blockers/bin/quality-matrix.mjs compare \
  --inputs observation-a.json,observation-b.json \
  --supplemental-inputs supplemental-a.json,supplemental-b.json \
  --active-run-roster benchmarks/email-tracker-blockers/results/active-run-roster.json
```

## Cohort

A direct category candidate must satisfy all of the following on the recorded date:

1. it is a Chrome extension and the exact tested build is current and public;
2. its public listing claims inbound email-tracker blocking;
3. the exact tested access tier exposes blocking (a detector-only free tier is a reference unless its paid blocking tier is separately acquired and tested);
4. at least three distinct named webmail product families are both claimed and verified in the real-client matrix. Outlook.com and Microsoft 365 Outlook share the locked `microsoft` family and count once.

Products outside that definition may remain in `referenceProductKeys`, but they cannot win and do not dilute the direct-candidate score comparison. The reviewed discovery artifact must reproduce the candidate/reference roster exactly.

## Fixed 100-point rubric

| Dimension                        | Points | Pass basis                                                                                                                                                                                                      |
| -------------------------------- | -----: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tracker blocking efficacy        |     35 | family-macro recall; only absence of the original tracker request passes                                                                                                                                        |
| Benign asset precision           |     25 | family-macro specificity; the benign request must be allowed and unflagged                                                                                                                                      |
| Verified multi-webmail coverage  |     15 | real-client UI plus tracker and benign network evidence, scored by distinct locked `familyId`; aliases in one family do not increase the score                                                                  |
| Tracking-link protection         |     10 | trusted gesture; original tracker URL must not reach the monitor; decoded destination or warned cancellation must be proven; artifact-backed unsupported behavior scores zero without becoming missing evidence |
| Permission and data minimization |      8 | exact manifest, webmail-scoped host patterns, privilege review and full sanitized outbound capture                                                                                                              |
| Local evidence and reporting     |      7 | reviewed UI artifacts for per-message evidence, retained local history and an inspectable/exportable local record                                                                                               |

The weights are locked before result entry. Any automatically leaked tracker URL, blocked/flagged benign control, or undisclosed product-controlled secret/message/identity egress is a hard failure. Scores remain visible for diagnosis, but a hard failure disqualifies the category-winner claim.

## Package-bound network run

`bin/pixel-quality-runner.mjs` accepts an exact ZIP/CRX, extracts it itself, hashes both package and unpacked tree, records the manifest hash and signed store id when present, loads only that tree into a fresh Chrome profile, discovers the executed runtime id, runs a versioned setup driver, and writes per-origin captures plus a package-binding artifact. CRX2 RSA-SHA1 and CRX3 RSA/ECDSA proofs are verified over the exact signed bytes according to Chromium's published CRX formats; a declared `crx_id` without a verified developer-key proof is rejected. Each capture is also bound to the exact runner bytes, versioned webmail-fixture source, computed fixture hash, the corpus-declared case roster for that client and the locked 1500 ms settle interval.

All evidence must go in a new run-specific directory under `results/artifacts/`:

```sh
node benchmarks/email-tracker-blockers/bin/pixel-quality-runner.mjs \
  --package-path /absolute/path/product.crx \
  --package-sha256 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
  --extension-name "Product name" \
  --release-status current-public \
  --setup-driver benchmarks/email-tracker-blockers/drivers/product-version-default-free.mjs \
  --activation-mode default \
  --access-tier free \
  --chrome-executable "/absolute/path/Google Chrome for Testing" \
  --evidence-dir benchmarks/email-tracker-blockers/results/artifacts/product-version-run \
  --settle-ms 1500 \
  --recorded-date 2026-08-16 \
  --output benchmarks/email-tracker-blockers/results/observed/product-version.json
```

For a signed public CRX, the listing id must equal the id derived from the verified developer key. A `current-public` run also downloads the package through the official Chrome Web Store update endpoint during the run, requires those bytes to match the supplied package SHA-256 exactly, re-verifies the signature/id, and retains a hash-bound acquisition sidecar. For a release-candidate ZIP, pass `--listing-extension-id`; the report will still remain claim-ineligible until that exact build is public and rerun as `current-public`.

The CRX verification implementation follows Chromium's [CRX2 format](https://chromium.googlesource.com/chromium/src/+/main/components/crx_file/crx2_file_format.md), [CRX3 protobuf](https://chromium.googlesource.com/chromium/src/+/main/components/crx_file/crx3.proto), and [CRX3 verifier](https://chromium.googlesource.com/chromium/src/+/main/components/crx_file/crx3_verifier.cc).

For a release-candidate ZIP the archive has no signed store id. Its package-binding artifact therefore records `packageStoreExtensionId: null`, while the separately supplied listing id remains part of the observation identity. A `current-public` run is stricter: the signed CRX id, observed product id and listing id must all agree.

Every target and control URL is intercepted before dispatch. The runner never intentionally contacts a tracker host. Each probe has a paired local control request; absence without runtime readiness, injection and control observation is an error, not a block. The runner waits the locked 1500 ms after fixture readiness, after paired-control injection and after target injection so polling detectors are sampled fairly; any timing override other than 1500 ms is rejected. That timing is recorded in every network capture, the observation scope and the package binding, and cross-product comparison requires the full scope to match exactly. URL fragments are removed before network matching, so the corpus requires a unique fragment-free request URL for every applicable row in each client. Product-visible detection/flagging is measured only through the selector-fingerprint contract exported by the hash-bound setup driver and must calibrate on at least one known tracker.

A setup driver may bind either one global DOM-readiness selector or an exact `readinessSelectorsByClient` map covering every locked client. A non-null per-client selector must exist before that client's probes begin. A null entry only removes the DOM-readiness prerequisite for that explicitly named client; it does not disable selector fingerprinting, the locked settle interval or positive-tracker calibration. Missing, extra or unknown client entries fail before the network matrix starts.

## Supplemental evidence

Raw supplemental observations live in `results/supplemental/`. Hashes alone are insufficient:

- the public-listing artifact is a JSON sidecar bound to the retrieval date, extension id, current version, blocking claims, exact tested-tier capability and named-client roster; it may in turn identify the reviewed listing capture;
- the supplemental product identity copies the exact quality-run package, verified signature, current-public CWS acquisition reference, package-binding reference, manifest, unpacked-tree and executed-runtime hashes/ids; the manifest artifact digest must equal that package-bound manifest digest, and its version plus four permission arrays must equal the observation;
- privacy capture, real-client coverage and tracking-link artifacts are JSON sidecars bound to `runId`, exact product identity, evidence type, facts and a top-level `executionBindingId`;
- every runtime-derived coverage, link, privacy-capture or reporting claim must resolve through `executionBindings` to a content-addressed `supplemental-execution-binding` sidecar. Its `bindingId` hashes the package, runtime, producer and setup fields but deliberately excludes `evidenceArtifacts`, because each semantic envelope contains that id and including the resulting envelope hash would create an impossible hash fixed-point cycle. The observation independently hashes the complete binding sidecar, and the verifier separately hashes every exact evidence artifact in its roster. It also hashes the runner, setup driver and fixture/source, recomputes the setup-evidence digest, opens the retained exact ZIP/CRX and independently recomputes its package, manifest, unpacked-tree, signature and store identities, then requires the separately observed supplemental runtime id and exact produced-artifact roster. Package-like fields nested under an envelope's free-form `evidence` object are diagnostic only and never establish this binding;
- privacy/reporting screenshots or snapshots are hash-checked, execution-bound and then covered by the named human review;
- the comparison discovery sidecar is bound to the date and exact candidate/reference keys.

Historical supplemental evidence that did not retain both the executable package and a hash-bound producer sidecar remains visible for audit, but its binding id is absent. It is therefore scored as unbound and cannot make `fullRubricSupplementEligible` true; the verifier never reconstructs or invents a sidecar after the fact.

`bin/supplemental-runner.mjs` is the only supported producer for new link, privacy and reporting evidence. It opens the retained exact package, verifies the quality observation and product-specific plan, runs the same hash-bound setup driver/tier, records the separately executed runtime id, emits semantic envelopes and a fixed-point-safe execution binding, then self-verifies the complete output before committing it. Output paths must not already exist; any failure removes the partial observation and evidence directory.

For the exact Mailshade release candidate in the active quality roster:

```sh
node benchmarks/email-tracker-blockers/bin/supplemental-runner.mjs \
  --package-path /absolute/path/mailshade-1.0.8-chrome.zip \
  --quality-observation benchmarks/email-tracker-blockers/results/observed/mailshade-1.0.8-release-candidate-2026-08-16-0d288d0ac968-post-remediation.json \
  --template-input benchmarks/email-tracker-blockers/results/supplemental/mailshade-1.0.8-release-candidate-2026-08-16-17e9cd76a66a.json \
  --setup-driver benchmarks/email-tracker-blockers/drivers/mailshade-1.0.8-candidate-free.mjs \
  --activation-mode configured --access-tier free \
  --plan-file benchmarks/email-tracker-blockers/config/supplemental-run-plans.v1.json \
  --plan-id mailshade-1.0.8-supplemental-v1 \
  --chrome-executable "/absolute/path/Google Chrome for Testing" \
  --evidence-dir benchmarks/email-tracker-blockers/results/artifacts/mailshade-new-supplemental-run \
  --output benchmarks/email-tracker-blockers/results/supplemental/mailshade-new-supplemental-run.json \
  --headed --permission-prompt-mode macos-accessibility
```

The macOS permission mode selects exactly one main Chrome process by executable plus fresh profile, binds the Playwright-owned onboarding URL and PID, and accepts only one product-matched native sheet with exactly one `Allow` and one `Deny` button. It polls only inside the unchanged setup-driver deadline and fails closed on no prompt, ambiguity or timeout. It does not inject profile preferences or replace the setup driver.

For the exact current-public Trocker CRX:

```sh
node benchmarks/email-tracker-blockers/bin/supplemental-runner.mjs \
  --package-path /absolute/path/trocker-3.4.1-current-public.crx \
  --quality-observation benchmarks/email-tracker-blockers/results/observed/trocker-3.4.1-current-public-20260816-chrome148-v2.json \
  --template-input benchmarks/email-tracker-blockers/results/supplemental/trocker-3.4.1-current-public-20260816-supplemental-v2.json \
  --setup-driver benchmarks/email-tracker-blockers/drivers/trocker-3.4.1-default-free.mjs \
  --activation-mode default --access-tier free \
  --plan-file benchmarks/email-tracker-blockers/config/supplemental-run-plans.v1.json \
  --plan-id trocker-3.4.1-supplemental-v1 \
  --chrome-executable "/absolute/path/Google Chrome for Testing" \
  --evidence-dir benchmarks/email-tracker-blockers/results/artifacts/trocker-new-supplemental-run \
  --output benchmarks/email-tracker-blockers/results/supplemental/trocker-new-supplemental-run.json
```

The automated runner deliberately writes `review.reviewed: false`. Runtime evidence can be complete while its reporting points remain zero until a named reviewer checks the bound screenshots/records; automation never self-attests that review.

Semantic sidecars use this envelope:

```json
{
  "schemaVersion": "1.0.0",
  "evidenceType": "real-client-coverage",
  "executionBindingId": "content-addressed supplemental execution binding id",
  "runId": "the-supplemental-run-id",
  "product": {
    "name": "Product",
    "version": "1.2.3",
    "releaseStatus": "current-public",
    "extensionId": "...",
    "packageSha256": "...",
    "packageFormat": "crx3",
    "packageSignature": {
      "verified": true,
      "algorithm": "rsa-pkcs1-sha256",
      "publicKeySha256": "..."
    },
    "manifestSha256": "...",
    "unpackedSha256": "...",
    "packageTreeBound": true,
    "executedExtensionId": "...",
    "packageBindingArtifact": { "path": "...", "sha256": "..." },
    "cwsAcquisitionArtifact": { "path": "...", "sha256": "..." },
    "sourceRevision": null,
    "sourceDirty": null,
    "sourceEvidence": [],
    "acquisition": "official Chrome Web Store update service"
  },
  "facts": { "clientId": "gmail", "supported": true, "realClientUiReady": true }
}
```

`facts` must contain the complete corresponding row except its `artifact` field. Privacy capture uses `evidenceType: "privacy-network-capture"`; link rows use `tracking-link-protection`.

## Reports and claim scope

Reports in `results/reports/` are generated outputs, not hand-authored conclusions. `benchmark.mjs check` re-evaluates every raw file and byte-compares JSON/CSV reports. The cross-product report carries the exact locked report-schema id/hash, verified active-run roster, reviewed candidate/reference roster and locked public claim limits. The landing SEO gate accepts a cited public report only when it is byte-identical to this regenerated canonical report and the active roster, method, ranking corpus, report schema, cohort and hard-failure-free winner all validate. Direct `quality-matrix.mjs evaluate`, `supplemental` and `compare` commands also recompute referenced artifacts before granting eligibility.

The eventual claim is generated from the report rather than hand-written. It must name the recorded date, exact public versions, Chrome/OS environment, corpus id and SHA-256, methodology id and SHA-256, candidate roster, raw report URL and every locked limit. It means “best among the reviewed category candidates on these controlled documented-pattern, benign-control, real-client, link, privacy and reporting tests.” It does not mean universal coverage of every tracker, every mailbox state or future version.
