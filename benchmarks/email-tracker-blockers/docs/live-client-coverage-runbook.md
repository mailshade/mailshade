# Authenticated synthetic-message coverage runner

This runner prepares the remaining real-client evidence without opening the user's normal Chrome
profile and without copying mailbox text, identities, credentials, or message HTML. It is
product-neutral: the exact extension package and its versioned setup driver are arguments, while the
webmail client/family/origin/selector roster is a separately hash-bound repository file.

The runner does not create an account, sign in, type a credential, solve a CAPTCHA, enter a phone
number or payment detail, or send an email. A run is allowed only with a short-lived Ed25519-signed
run-scope receipt for already-existing test accounts that contain synthetic test data only.
During the manual preparation handoff, the operator self-sends one message whose subject and body
contain the separately supplied synthetic run marker. The signed receipt contains only the marker's
SHA-256. The automated phase only looks for that exact marker
inside a configured message-body root; it does not enumerate or serialize other messages.

The signature is tamper evidence relative to the separately supplied public key; by itself it does
not prove who created the key or that the operator consented, because this runner has no built-in
operator-key pin. Manual login and the explicit preparation handoff are the actual consent boundary.
Treat the receipt as operator-authenticated only when a reviewer independently pins or verifies the
public-key digest through an out-of-band channel that the runner did not create or choose.

## Current state on 2026-08-16

The frozen Mailshade candidate is `.output/mailshade-1.0.8-chrome.zip`, SHA-256
`0d288d0ac968c2fa9863981520f517d8b05a7fe9a56e2a669d3f881d75a69a9b`. Its active observation is
`benchmarks/email-tracker-blockers/results/observed/mailshade-1.0.8-release-candidate-2026-08-16-0d288d0ac968-post-remediation.json`.
The active roster has SHA-256
`a4dada7731e6cfc1f159f3164d977d4b945f2c57f1047492cb8cc2a0f73d1058`; it selects that Mailshade
observation, the current-public Trocker 3.4.1 observation, and only Trocker's package-bound
supplemental observation. It does not select a Mailshade supplemental observation.

The canonical cross-product report has SHA-256
`e03d48cf98902a9ddaf4bd45ff72e68707ace098cd0eb8a8d4aa9981a10c0b4b` and reports
`claimEligibility.status: "incomplete"`, `winner: null` and `comparisonReviewComplete: false`.
Mailshade 1.0.8 is a release candidate in that report, not a current-public build. The
[official Chrome Web Store listing](https://chromewebstore.google.com/detail/mailshade/opdjbaphkkfkngiaafcdaommanebfamn)
reported 1.0.6 on the recorded date; verify it again before any later current-public attestation.

There is currently no supplemental base whose product binding matches the frozen
`0d288d0ac968c2fa9863981520f517d8b05a7fe9a56e2a669d3f881d75a69a9b` ZIP. The only Mailshade
file under `benchmarks/email-tracker-blockers/results/supplemental/` is bound to a superseded package
and is not selected by the active roster. Passing it to `--supplemental-input` would fail the runner's
exact package/tree/manifest/signature check with
`Exact package does not match the supplemental product binding`. Do not rename, patch or substitute
that file, and do not invent a future supplemental path. The final `run` and evidence import remain
blocked until a machine-verified supplemental observation for the exact frozen package exists.
Recompute the roster and report hashes after that prerequisite changes.

## Evidence contract

At least three selected clients must span three different locked `familyId` values. Initialization
creates two fresh, isolated persistent profiles per client: an extension-disabled `control` and an
extension-enabled `treatment`. Both contexts block service workers and set Playwright `bypassCSP`
to true so a provider worker or page CSP cannot silently absorb the injected local-only probes. For
every passing client the runner proves all of the following:

- the exact ZIP/CRX SHA-256, manifest SHA-256 and unpacked-tree SHA-256 match the supplied
  supplemental product binding;
- the same extracted tree was loaded, its live runtime id was observed, and signed/keyed packages
  matched that package-bound id;
- the versioned setup driver proved extension readiness and exported a hash-bound detection selector;
- an authenticated webmail page in both profiles contained the same exact synthetic marker inside a
  configured message root;
- in the extension-disabled control, the exact locked HubSpot tracker probe and exact locked benign
  probe both reached the local route monitor; if either does not arrive, the provider/page is treated
  as suppressing the probe and the client fails closed with no canonical evidence;
- in the extension-enabled treatment, the tracker request was absent, the benign request reached the
  local interceptor, and the benign probe did not change the product-visible detection fingerprint
  after the locked 1500 ms interval;
- the known tracker did change that same fingerprint in the live message, so the benign observation
  cannot rely on an uncalibrated or inert selector.

The sidecar contains only booleans, origins, public run-scope receipt fields, repository refs and
hashes. Its embedded PNG is not a browser screenshot: it is a fixed-size, opaque RGB evidence card
deterministically generated from those public fields. The artifact verifier inflates it and compares
every pixel with an independently regenerated card, so a valid PNG and matching file hash are not
enough to smuggle mailbox pixels. The message marker is stored only as SHA-256. The runner rejects
symlinked session, profile, evidence, receipt, key, marker and retained-package paths and rechecks
realpath containment before and after browser use. It deletes every isolated profile after the
automated phase, whether it passes or blocks.

The session sentinel hash-binds distinct initialization receipts for each control/treatment profile.
The combined semantic sidecar carries the control result and both receipts, while the execution
binding pins their hashes, the treatment runtime id, the no-extension control assertion, the context
options, retained package bytes, runner, setup driver, plan, setup evidence and sidecar hash. Thus a
treatment-only run, a reused receipt, a provider-suppressed control or a forged causal pair cannot
score. The runner writes to a staging directory outside the repository. A passing pair
may be imported at the declared repository artifact prefix only after review. It cannot score until
the supplemental observation references both hashes and the artifact verifier revalidates them. A
blocked/failed row is never emitted as canonical coverage evidence.

## Signed run-scope receipt (not identity proof)

Create this file only after the user explicitly authorizes the named existing test accounts and the
self-addressed synthetic messages. Do not put email addresses, passwords, cookies or recovery data in
it. Generate a fresh 32-byte random marker, store the exact uppercase-hex `MS-LIVE-...` value in a
separate one-line file, and put only its SHA-256 in the receipt. Sign the canonical JSON payload (all
fields below except `authorizationSignatureBase64`, serialized with sorted object keys and two-space
indentation plus a final LF) with an out-of-band Ed25519 key. The runner verifies the signature and
the receipt's SPKI public-key SHA-256 binding, but it cannot distinguish an independently approved key
from a caller-created key pair. Keep the signing private key outside the workspace and runner inputs;
independently record/review the public-key digest if operator identity attribution is required.

```json
{
  "schemaVersion": "1.0.0",
  "authorizationId": "auth-mailshade-live-108",
  "authorizationPublicKeySha256": "<lowercase SHA-256 of Ed25519 SPKI DER>",
  "authorizationSignatureBase64": "<Ed25519 signature over canonical payload>",
  "authorizedAt": "2026-08-16T21:00:00.000Z",
  "expiresAt": "2026-08-17T21:00:00.000Z",
  "clientIds": ["gmail", "outlook", "yahoo"],
  "existingTestAccountsOnly": true,
  "accountsContainOnlySyntheticTestData": true,
  "manualAuthenticationAuthorized": true,
  "selfAddressedSyntheticMessageAuthorized": true,
  "noAccountCreation": true,
  "noCredentialCapture": true,
  "runMarkerSha256": "<lowercase SHA-256 of the separate marker>"
}
```

The JSON parser rejects missing and extra fields. The example above is illustrative: keep each key
exactly once and use ISO timestamps no more than seven days apart. Supply the public SPKI/PEM file via
`--authorization-public-key` and the one-line marker file via `--run-marker-file`. The marker must be
`MS-LIVE-` plus 64 uppercase hex characters, must pass the non-repeating high-entropy shape check, and
must match the signed digest. The reviewer must compare the public-key digest with an independently
pinned key delivered out of band before describing the receipt as operator-authenticated or importing
evidence on that basis.

## Verified CLI surface

The runner currently has no `--help` mode: every option is parsed as a `--key value` pair, so a bare
`--help` exits with `Missing value for --help`. The source and the live-coverage tests are the
authoritative interface. On this checkout the focused test is green (8/8), Chrome for Testing is
148.0.7778.96, and the executable SHA-256 is
`2447c7bdea8e8ad38b52594f1ba53e18821c05445e8a07ad1cf3b0f23931d89d`.

Run these read-only checks again immediately before a handoff:

```sh
shasum -a 256 \
  .output/mailshade-1.0.8-chrome.zip \
  benchmarks/email-tracker-blockers/results/active-run-roster.json \
  benchmarks/email-tracker-blockers/results/reports/cross-product.report.json \
  benchmarks/email-tracker-blockers/bin/live-client-coverage-runner.mjs \
  benchmarks/email-tracker-blockers/config/live-clients.v1.json \
  benchmarks/email-tracker-blockers/drivers/mailshade-1.0.8-candidate-free.mjs

node --test benchmarks/email-tracker-blockers/tests/live-client-coverage.test.mjs

"/Users/local-user/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
  --version
```

## Exact preparation commands after the supplemental blocker clears

Do not ask the user to perform the manual mailbox handoff while the exact-package supplemental
blocker above remains. Once that prerequisite is present and machine-verified, use a new session
directory and these exact current CLI arguments. The receipt, public key and marker files must
already have been independently prepared under the signed receipt contract; these commands do not
create them.

```sh
LIVE_RUNNER=benchmarks/email-tracker-blockers/bin/live-client-coverage-runner.mjs
LIVE_PLAN=benchmarks/email-tracker-blockers/config/live-clients.v1.json
LIVE_PACKAGE=.output/mailshade-1.0.8-chrome.zip
LIVE_PACKAGE_SHA=0d288d0ac968c2fa9863981520f517d8b05a7fe9a56e2a669d3f881d75a69a9b
LIVE_DRIVER=benchmarks/email-tracker-blockers/drivers/mailshade-1.0.8-candidate-free.mjs
LIVE_CHROME="/Users/local-user/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
LIVE_RECEIPT=/private/tmp/webmail-live-coverage-authorization.json
LIVE_PUBLIC_KEY=/private/tmp/webmail-live-coverage-authorization-public-key.der
LIVE_MARKER=/private/tmp/webmail-live-coverage-marker.txt
LIVE_SESSION=/private/tmp/webmail-live-coverage-mailshade-108-0d288

node "$LIVE_RUNNER" \
  --command preflight \
  --plan "$LIVE_PLAN" \
  --authorization-receipt "$LIVE_RECEIPT" \
  --authorization-public-key "$LIVE_PUBLIC_KEY" \
  --run-marker-file "$LIVE_MARKER" \
  --package-sha256 "$LIVE_PACKAGE_SHA" \
  --clients gmail,outlook,yahoo

node "$LIVE_RUNNER" \
  --command init \
  --plan "$LIVE_PLAN" \
  --authorization-receipt "$LIVE_RECEIPT" \
  --authorization-public-key "$LIVE_PUBLIC_KEY" \
  --run-marker-file "$LIVE_MARKER" \
  --package-sha256 "$LIVE_PACKAGE_SHA" \
  --clients gmail,outlook,yahoo \
  --session-dir "$LIVE_SESSION"

for LIVE_CLIENT in gmail outlook yahoo; do
  for LIVE_PROFILE_KIND in control treatment; do
    node "$LIVE_RUNNER" \
      --command prepare \
      --plan "$LIVE_PLAN" \
      --authorization-receipt "$LIVE_RECEIPT" \
      --authorization-public-key "$LIVE_PUBLIC_KEY" \
      --run-marker-file "$LIVE_MARKER" \
      --package-sha256 "$LIVE_PACKAGE_SHA" \
      --clients gmail,outlook,yahoo \
      --session-dir "$LIVE_SESSION" \
      --client "$LIVE_CLIENT" \
      --profile-kind "$LIVE_PROFILE_KIND" \
      --package-path "$LIVE_PACKAGE" \
      --chrome-executable "$LIVE_CHROME" \
      --setup-driver "$LIVE_DRIVER" \
      --activation-mode configured \
      --access-tier free \
      --handoff-ms 600000
  done
done
```

The order above creates six independent persistent profiles: control then treatment for Gmail,
Outlook.com and Yahoo. These are three distinct locked families (`google`, `microsoft`, `yahoo`);
Outlook.com and Microsoft 365 would count as only one family. The control has extensions disabled.
The treatment loads the exact ZIP. On its first setup, Mailshade's driver selects all supported
clients and the native Chrome optional-host-permission prompt may appear before the mailbox handoff;
the user must approve the displayed grant for readiness to succeed or close the browser and stop.

For each of the three clients, the user's entire handoff is:

1. Use only an already-existing account that contains synthetic test data only. Manually sign in to
   the same account in that client's fresh control and treatment profiles.
2. In the control profile, self-send exactly one plain message with the marker as both subject and
   body, then leave it open. In the treatment profile, open that same message; do not send a second
   copy. Close each isolated browser when ready so the command can continue.
3. If signup, CAPTCHA, phone or identity verification, KYC, payment, a personal mailbox or
   non-synthetic data is required, close the isolated browser and stop that client. Do not create an
   account or provide the requested data.

No address, password, cookie, recovery datum, mailbox content, marker value or signing private key
is shared with Codex or stored in the repository. The runner does not search the mailbox, type a
credential, create an account or send a message. It retains only the marker digest and sanitized
public evidence fields.

Do not construct the final `--command run` yet. It additionally requires a real
`--supplemental-input` whose product binding exactly matches the full frozen package SHA-256 above, a
byte-identical regular file under the eventual
`benchmarks/email-tracker-blockers/results/artifacts/` prefix for `--retained-package-path`, a new
empty external `--evidence-dir`, and the same repository artifact prefix. After those real paths
exist, record them verbatim and run the no-extension control followed by treatment. A visible auth/
CAPTCHA/phone/payment blocker, a provider-suppressed control request, an inert detection selector or
any binding mismatch fails closed and emits no canonical passing coverage sidecar.

If preparation must be abandoned before `run`, remove only the validated isolated session with the
same signed inputs:

```sh
node "$LIVE_RUNNER" \
  --command cleanup \
  --plan "$LIVE_PLAN" \
  --authorization-receipt "$LIVE_RECEIPT" \
  --authorization-public-key "$LIVE_PUBLIC_KEY" \
  --run-marker-file "$LIVE_MARKER" \
  --package-sha256 "$LIVE_PACKAGE_SHA" \
  --clients gmail,outlook,yahoo \
  --session-dir "$LIVE_SESSION"
```
