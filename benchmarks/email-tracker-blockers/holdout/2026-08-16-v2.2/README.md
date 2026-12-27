# Independent email-tracker blocker holdout v2.2

This directory is the v2.2 holdout payload finalized for sealing on 2026-08-17. Its research snapshot date is 2026-08-16 in `America/Montevideo`; the HTTPS client-source receipts captured at `2026-08-17T00:48Z` are still local 2026-08-16. Observation execution timestamps are separate and do not inherit the research date. The dated directory name is the research snapshot date.

The scored corpus, case URLs, response fixtures, row order, and expected outcomes were constructed without Mailshade source, rules, packages, drivers, results, or prior efficacy observations. The whole setup was not fully product-blind: before activation and before any efficacy observation, a Mailshade setup-contract review informed two non-scored compatibility corrections—the `outlook.office365.com` companion and a generic 128 KiB readiness-settings ceiling. Both are disclosed, independently constrained, applied symmetrically, and add no scored row or weight.

V2.2 supersedes the preserved v2 package `70e7a2c554660a8281a568f7459a3999588ea1645fc07c854150c201f9306f9e` and v2.1 package `8ea8ad4795351d2678628be8272290c6073edac4fabdbea02d492014574d2eb3` before any valid efficacy observation. `SUPERSEDES.json` binds their manifest-file and full-tree hashes. V2 disabled the extension runtime. V2.1 lacked a browser-owned optional-host pregrant and a passing correct-neutral-driver resource/time test. Their directories remain independently verifiable.

## Exact scope and limits

The convenience holdout has four tracker families, six equal client strata, and 48 rows: one tracker and one different-host vendor-associated benign control per family/client. Fourteen families are explicitly excluded. The four equal family weights and six equal client weights are normative, not prevalence estimates. Results generalize only to the four exact tracker patterns and eight response fixtures in this package.

The six “clients” are origin-preserving, minimal local documents with sealed container attributes. They are not authenticated or live webmail sessions, proxy rewriting tests, full production DOMs, or evidence that the named container classes exist in current clients. The client-source receipts establish the origins only. This holdout cannot independently satisfy a real-client or multi-webmail-behavior requirement.

`benign_specificity` has a deliberately narrow meaning: network/receiver-side allowance and successful loading of the four source-backed, vendor-associated controls on hosts different from their paired tracker endpoints. It is not same-host path precision, general false-positive behavior, product UI state, or proof that benign content is unflagged.

Optional `<all_urls>` is intentionally narrowed to the exact seven setup origins; required `<all_urls>` remains broad. A candidate architecture that needs optional target-host access may therefore produce `no_observation` even if its normal onboarding would work. That outcome means this comparison is incomplete, never that the candidate is inferior. V2.2 is corroboration for the exact reviewed two-product cohort, not a universal product-neutral ranking method.

## Local replay and isolation

The observation runner does not contact tracker hosts. Runner-owned client navigations are fulfilled only for an exact sealed navigation URL, method, main frame, and page identity. Probe responses are fulfilled only for the exact expected image URL, GET method, resource type, and runner-owned page. Any setup-driver attempt to guess a client URL, any same-origin alternate path, and any service-worker/background request falls through to the unknown-attempt path and is aborted.

Each tracker row must have zero expected requests and zero new unknown HTTP/WebSocket attempts. Each benign row must have exactly one locally fulfilled expected request, zero exact-request failures, and zero unknown attempts. Calibration has the same zero-unknown requirement. Bounded counter or redaction overflow fails the observation. Thus a tracker rewrite to an external relay cannot pass merely because the outer sandbox blocks the relay.

Unknown-network evidence never publishes a raw URL, hostname, path, query key/value, or arbitrary HTTP method/resource token. It retains fixed enums, capped byte/label/segment/key counts, overflow flags, and SHA-256 values for bounded components. Raw DOM `src`/`currentSrc` values and raw request-failure text are also excluded; only exact-match booleans, capped lengths, counters, dimensions, and status are retained.

Chrome is pinned to a runner-owned ephemeral loopback accept/destroy sink that never forwards. The macOS browser profile denies external outbound network and allows only that exact sink port. The setup-driver profile denies external outbound network and allows only its exact ephemeral loopback CDP port. No DNS-failure claim is made. Runtime evidence proves the sink remained owned/listening, observed a browser connection, forwarded zero connections, and that a decoy loopback endpoint received none.

Both browser and driver profiles deny reads and writes under the canonical repository and the canonical result namespace. Valid output is restricted to the existing repository path `holdout-results/2026-08-16-v2.2/`, so sequential attempts share one denied namespace. Candidate and driver stages are outside the repository. The driver gets an allowlisted environment, cannot fork child processes, and exits before calibration and rows.

Chrome requires the explicit `--no-sandbox` compatibility argument in this exact CfT environment. The tested boundary is the outer macOS `sandbox-exec` policy, route policy, immutable inputs, and disposable run workspace—not Chrome internal sandboxing and not general hostile-extension containment. Both the candidate and setup adapter must be frozen and reviewer-audited. Run any untrusted candidate or adapter in a disposable OS account or host. The outer profiles use `allow default`; non-denied host reads, writes, and other capabilities can remain possible.

## Hard observation gate

An efficacy observation is impossible unless all of these conditions pass:

1. The caller supplies the exact sealed v2.2 package SHA and its immutable manifest verifies.
2. The frozen candidate ZIP verifies, is copied/extracted safely into a fresh stage, and its complete regular-file tree has no symlinks or empty directories and matches the recorded tree hash.
3. The external setup-driver directory verifies as `mailshade.setup-driver-package.v2`, has no symlinks or empty directories, is staged immutably, and its original and staged trees are rehashed.
4. CfT revision 1223 / Chrome `148.0.7778.96` matches the exact 67 KiB launcher hash and the complete install-tree hash. The install-tree binding covers 318 directories, 332 regular files, 5 safe internal symlinks, and 356,284,738 file bytes.
5. Browser-owned `chrome://extensions` inventory finds exactly one enabled unpacked extension at the exact staged path with the exact extracted manifest identity. A runner-owned fixed `chrome-extension://ID/manifest.json` realm supports candidates with or without a worker/background page. Inventory and runtime/permission state must remain invariant after setup, calibration, and rows.
6. A fresh-profile baseline binds required API/host declarations and exact live `getAll/contains` state. Optional pregrant requests only exact setup-origin patterns covered by declared optional host patterns; required hosts remain exact. `developerPrivate.addHostPermission` alone must not alter public permissions, while the subsequent public `chrome.permissions.request` with a CDP user gesture must create the exact origin-only delta.
7. The trusted setup adapter returns `mailshade.setup-evidence.v2`, bound to nonce, candidate ZIP/tree, driver tree, runtime ID/version/manifest, exact permissions, data-minimized settings, and a strict synthetic calibration URL. The readiness artifact is trusted-adapter-produced and run-bound. Its bytes do not independently attest which extension realm produced them; the frozen adapter implementation must be audited for extension-origin production.
8. Every driver-visible page is closed after driver exit. A fresh runner-owned extension realm independently rechecks inventory, permissions, declarations, and runtime identity. A non-scored calibration request must remain blocked while that runtime remains active.

Missing or invalid setup, permission or inventory drift, malformed evidence, a driver timeout, calibration failure, any bounded-evidence overflow, or isolation failure yields `status: "no_observation"`, zero rows, and no scores. It never becomes tracker misses, false positives, efficacy, or ranking input.

The seven-origin setup union contains one primary per scored client plus the non-scored `https://outlook.office365.com` Microsoft 365 companion. It is not directly included in the driver request, but the driver may infer prepared origins from observable permission state. Families, tracker/control URLs, response fixtures, row order, cases, and scores remain undisclosed. First-party origin receipts include bounded exact response excerpts; the shared Microsoft excerpt contains all three Outlook hostnames.

See `runner/SETUP-DRIVER-CONTRACT.md`. `setup-driver-template/` is a nonfunctional v2 wrapper that must be copied outside the benchmark and paired with a frozen product adapter.

## Product-neutral runtime evidence

The package vendors official `playwright-core` 1.60.0 metadata and pins:

- executable SHA-256 `2447c7bdea8e8ad38b52594f1ba53e18821c05445e8a07ad1cf3b0f23931d89d`;
- complete CfT install-tree SHA-256 `537e47468144e4df77eefeaea6e54f23f0959ba4f572efe845857e4022bbfc77` using `mailshade.canonical-browser-bundle-tree.v1`.

```sh
node tests/runtime-isolation-selftest.mjs \
  --browser-executable '/Users/local-user/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' \
  --browser-executable-sha256 2447c7bdea8e8ad38b52594f1ba53e18821c05445e8a07ad1cf3b0f23931d89d \
  --browser-bundle-sha256 537e47468144e4df77eefeaea6e54f23f0959ba4f572efe845857e4022bbfc77
```

The product-neutral test covers optional `<all_urls>`, required `<all_urls>`, no-host, mixed required/optional/unsupported, path-specific content-script, and no-background branches; exact one-unpacked inventory; a correct neutral v2 driver; a monkeypatched driver-visible realm followed by a clean independent realm; repository/result/input read denials; exact-CDP isolation; owned-sink behavior; external and other-loopback denial; and child-process denial. It loads no real product and produces no efficacy result.

## Observation and evaluation

Create the one canonical output namespace before the run:

```sh
mkdir -p /Users/local-user/development/mailshade-benchmark/holdout-results/2026-08-16-v2.2
```

All hashes are mandatory full lowercase SHA-256 values.

```sh
node runner/run.mjs \
  --expected-package-sha256 FULL_V2_2_SEALED_PACKAGE_SHA256 \
  --candidate-package /absolute/frozen-extension.zip \
  --candidate-package-sha256 FULL_CANDIDATE_ZIP_SHA256 \
  --setup-driver /absolute/frozen-setup-driver-package \
  --setup-driver-sha256 FULL_SETUP_DRIVER_TREE_SHA256 \
  --browser-executable '/Users/local-user/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' \
  --browser-executable-sha256 2447c7bdea8e8ad38b52594f1ba53e18821c05445e8a07ad1cf3b0f23931d89d \
  --browser-bundle-sha256 537e47468144e4df77eefeaea6e54f23f0959ba4f572efe845857e4022bbfc77 \
  --output /Users/local-user/development/mailshade-benchmark/holdout-results/2026-08-16-v2.2/ATTEMPT.json
```

```sh
node evaluator/evaluate.mjs \
  --expected-package-sha256 FULL_V2_2_SEALED_PACKAGE_SHA256 \
  --observation /Users/local-user/development/mailshade-benchmark/holdout-results/2026-08-16-v2.2/ATTEMPT.json \
  --candidate-package /absolute/frozen-extension.zip \
  --candidate-package-sha256 FULL_CANDIDATE_ZIP_SHA256 \
  --setup-driver /absolute/frozen-setup-driver-package \
  --setup-driver-sha256 FULL_SETUP_DRIVER_TREE_SHA256 \
  --browser-executable '/Users/local-user/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' \
  --browser-executable-sha256 2447c7bdea8e8ad38b52594f1ba53e18821c05445e8a07ad1cf3b0f23931d89d \
  --browser-bundle-sha256 537e47468144e4df77eefeaea6e54f23f0959ba4f572efe845857e4022bbfc77
```

The evaluator stages immutable candidate/driver copies, independently rehashes and parses them, checks the full browser bundle before and after, validates internal consistency, and recomputes scores. It does not rerun Chrome and is not cryptographic or remote execution attestation. A coordinated forged observation is outside its threat model. Any published claim therefore also requires controlled-run receipt/log ownership and exact package, candidate, driver, executable, and browser-bundle hashes.

The runner does not enforce “one run per product.” A precommitted external immutable ledger must retain every attempt, including `no_observation`, with all exact hashes and the product mapping. Unknown attempts are logged and aborted, and scored/calibration phases require zero deltas, but a standalone result is not proof of absence of all product egress. The separate main privacy gate remains mandatory.

## Provenance and sealing

`evidence/source-packages.json` retains CRX/file sizes, hashes, source locators, and reviewer-authored semantic summaries, but not the original package/source bytes or complete acquisition receipts/excerpts. Those summaries are author-attested and hash-identified, not independently offline-reproducible from this seal alone. Client-origin receipts and bounded excerpts are separately retained and hash-checked.

Exact scored response bodies are retained. Response headers are sanitized to remove cookie, authorization, credential, token/key, and secret-bearing fields and are bound by hashes. Setup settings are capped at 131,072 canonical bytes with recursive size/depth and case-insensitive sensitive-key guards. Public failure reasons are fixed enums; raw paths, ZIP entry names, settings keys, and runtime error text are not retained.

When present, `SEALED-MANIFEST.json` lists every payload file except itself with size, executable-mode class, and SHA-256. `package_sha256` hashes canonical `{schema_version,sealed_on,algorithm,entries}`; only `SEALED-MANIFEST.json` and `package_sha256` itself are excluded from that preimage. `sealed_on` is 2026-08-17.
