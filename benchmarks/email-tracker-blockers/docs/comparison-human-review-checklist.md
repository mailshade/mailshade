# Comparison human-review checklist

This is a read-only review template, not evidence and not an active result. Do not add this Markdown
file to `benchmarks/email-tracker-blockers/results/active-run-roster.json`, do not use it as
`discoveryEvidence`, and do not fill a reviewer name or timestamp until every applicable machine
integrity gate is green and the exact artifacts below have been inspected. A green verifier proves
internal consistency; it does not turn an incomplete comparison or a release candidate into an
eligible winner.

## Dated starting snapshot

Recompute every hash at review time. The 2026-08-16 starting state is:

- frozen Mailshade candidate: `opdjbaphkkfkngiaafcdaommanebfamn@1.0.8`, release candidate ZIP
  SHA-256 `0d288d0ac968c2fa9863981520f517d8b05a7fe9a56e2a669d3f881d75a69a9b`;
- active roster: `benchmarks/email-tracker-blockers/results/active-run-roster.json`, SHA-256
  `a4dada7731e6cfc1f159f3164d977d4b945f2c57f1047492cb8cc2a0f73d1058`;
- canonical cross report: `benchmarks/email-tracker-blockers/results/reports/cross-product.report.json`,
  SHA-256
  `e03d48cf98902a9ddaf4bd45ff72e68707ace098cd0eb8a8d4aa9981a10c0b4b`;
- cross status: `incomplete`, `winner: null`, `comparisonReviewComplete: false`;
- active observations: Mailshade 1.0.8 release candidate and Trocker 3.4.1 current public;
- active supplementals: Trocker runtime-v3 only; no supplemental is selected for the frozen
  Mailshade package;
- Mailshade's
  [official Chrome Web Store listing](https://chromewebstore.google.com/detail/mailshade/opdjbaphkkfkngiaafcdaommanebfamn)
  reported 1.0.6 on the recorded date, so the tested 1.0.8 ZIP is not current public. Refresh this
  fact and authoritative current-public acquisition evidence before reviewing any later claim.

This snapshot is intentionally not signable. The missing exact-package Mailshade supplemental,
missing discovery/review artifact, release-candidate status and incomplete cross report are blockers,
not review notes that a person can waive.

## Machine gates before inspection

- [ ] Start from the exact intended checkout and record the outputs of `git rev-parse HEAD` and
      `git status --short`; identify every uncommitted input rather than assuming a clean tree.
- [ ] Recompute SHA-256 for the active roster, each selected observation/supplemental, the canonical
      cross report, methodology, ranking corpus, report schema, exact retained packages, package
      bindings, runner, setup drivers and every referenced evidence artifact.
- [ ] Run `pnpm verify:extension`, `pnpm verify:benchmark`, `pnpm verify:landing`, `pnpm test:e2e`,
      `pnpm check:zip`, `pnpm format:check`, `pnpm lint` and `git diff --check`; retain the complete
      command output and exit status. An expected environment-gated skip must be identified, not
      counted as a pass.
- [ ] Run the benchmark-specific integrity commands directly:

  ```sh
  node benchmarks/email-tracker-blockers/bin/benchmark.mjs check
  node benchmarks/email-tracker-blockers/bin/quality-matrix.mjs check
  node --test benchmarks/email-tracker-blockers/tests/*.test.mjs
  ```

- [ ] Confirm the regenerated `cross-product.report.json` is byte-identical to the checked-in report.
- [ ] Stop if any command fails, any hash drifts, any artifact is missing/orphaned, or a machine gate
      reports a blocker beyond the still-unfilled human review itself.

## Exact roster and method inspection

- [ ] Open `benchmarks/email-tracker-blockers/results/active-run-roster.json`; verify its recorded
      date, exact one-observation-per-product selection, at most one matching supplemental per
      product, comparison-review reference and every file hash.
- [ ] Confirm every selected supplemental has the same run/product/package identity as its selected
      observation. In particular, never attach any superseded Mailshade supplemental to the frozen
      package observation.
- [ ] Open `benchmarks/email-tracker-blockers/methodology/methodology.v2.json`,
      `benchmarks/email-tracker-blockers/corpus/pixel-quality.v2.json`, their locked evidence inputs
      and `benchmarks/email-tracker-blockers/schema/cross-product-report.schema.json`; compare their
      ids and hashes with the raw observations, supplementals, discovery artifact and cross report.
- [ ] Confirm the environment, fixture protocol, intercepted-before-dispatch semantics and locked
      1500 ms settle interval match across candidates.
- [ ] Verify that archived or superseded runs remain diagnostic-only and are absent from the active
      roster and public-claim inputs.

## Candidate discovery and current-public inspection

- [ ] Inspect the candidate-discovery artifact itself, not a prose summary. Reproduce its search date,
      inclusion rules and exact candidate/reference product keys.
- [ ] Confirm there are at least two genuine direct category candidates and that each candidate
      satisfies the published cohort definition; detector-only or unacquired paid tiers remain
      references.
- [ ] For every claimed current-public product, verify the official listing id/version and the exact
      signed CRX acquired through the authoritative Chrome Web Store update service. Recompute its
      package hash, signature-derived id, manifest hash and unpacked-tree hash.
- [ ] Confirm every candidate's exact tested build was current public on the recorded date. A ZIP
      release candidate, pending review, listing text, or a different public version does not pass.
- [ ] Confirm `candidateProductKeys` and `referenceProductKeys` are unique, disjoint and exactly match
      all selected observations and supplementals.

## Evidence-layer inspection

- [ ] Pixel efficacy/precision: inspect all scored rows, controls, per-family macro calculations,
      hard failures, missed trackers and blocked/flagged benign cases for each product.
- [ ] Multi-webmail coverage: inspect package-bound execution bindings and semantic sidecars for at
      least three distinct locked `familyId` values per candidate. Confirm separate fresh control and
      treatment profiles, both control probe requests, tracker blocking, benign passage and positive
      detection calibration. Aliases within `microsoft` count once.
- [ ] Link protection: inspect each trusted-gesture run and verify that the original tracking URL did
      not reach the monitor and that unwrap, warning or cancellation behavior matches the scored row.
- [ ] Privacy/permissions: inspect the exact manifest, optional/required origins, privilege review and
      complete sanitized outbound capture for the tested runtime.
- [ ] Local evidence/reporting: visually inspect the exact hash-bound per-message and retained-history
      images plus the inspectable/exportable local record. Machine-generated PNG/JSON presence alone
      earns no human-reviewed points.
- [ ] Confirm no screenshot or semantic sidecar contains mailbox pixels, addresses, credentials,
      message text, marker plaintext or other private account content.
- [ ] Confirm every runtime-derived claim resolves through a verified execution binding to the exact
      retained package, runtime id, runner, driver, source/plan, setup evidence and artifact roster.

## Cross-report and claim inspection

- [ ] Open the regenerated cross report and verify all dimension totals, aggregate scores, cohort
      eligibility, hard-failure exclusions, missing layers, claim limits and the uniquely highest
      eligible score by hand.
- [ ] Require `claimEligibility.status: "eligible"`,
      `categoryWinnerClaimEligible: true`, `comparisonReviewComplete: true`, all candidates
      `current-public`, complete supplemental layers and a non-null unique winner before approving a
      category-winner claim. Do not infer a winner from pixel-only scores.
- [ ] Compare the proposed public wording with the recorded date, exact versions, environment,
      candidate roster, corpus/method ids and all claim limits. It must say “best among the reviewed
      candidates under the published method,” not imply universal or future coverage.
- [ ] Check the proposed report URL and every public citation against the exact canonical artifacts;
      no local-only, superseded or release-candidate evidence may be presented as current-public proof.

## Reviewer attestation — leave blank until all checks pass

- [ ] I inspected the exact artifacts above and did not rely on machine presence alone.
- [ ] All machine gates were green before this attestation.
- [ ] Candidate discovery is complete and current-public identities are authoritative.
- [ ] The exact roster, supplementals, evidence layers, calculations and claim wording passed review.

Reviewer:

Reviewed at (ISO 8601 with offset):

Decision:

Notes:

Only after a real reviewer completes this section should a separate JSON review be created under
`benchmarks/email-tracker-blockers/results/reviews/` according to
`benchmarks/email-tracker-blockers/schema/comparison-review.schema.json`, with the exact discovery
artifact reference and the reviewer's actual name/time. Hash that JSON, add its exact reference to
the active roster, regenerate the report, and rerun every machine gate. This template itself remains
unchanged and never becomes evidence.
