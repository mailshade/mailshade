# External setup-driver package contract v2

The setup driver is a separate, product-specific, case-blind adapter package. It is a trusted and reviewer-audited observation input, not part of the sealed corpus and not a general host sandbox. `setup-driver-template/` is a nonfunctional reference wrapper.

## Package

The directory supplied to `--setup-driver` must contain:

```json
{
  "schema_version": "mailshade.setup-driver-package.v2",
  "entrypoint": "run.mjs"
}
```

The entrypoint must be an executable non-symlink regular file at a relative path inside the directory. The complete regular-file tree must contain no symlinks or empty directories and must match `--setup-driver-sha256`. A lone script is invalid. The runner verifies the original tree, copies it into a fresh external temporary stage, verifies it again, and rehashes both original and staged trees after setup and scoring.

## Invocation and request

After launching the frozen candidate and completing browser-owned host pregrant, the runner invokes:

```text
ENTRYPOINT --request ABSOLUTE_REQUEST_JSON --output ABSOLUTE_EVIDENCE_JSON
```

The exact request schema is `mailshade.setup-driver-request.v2`. It contains only:

- nonce and fresh-workspace paths;
- canonical loopback CDP endpoint;
- staged candidate path;
- candidate ZIP and extracted-tree hashes;
- setup-driver tree hash;
- exact browser launcher and complete install-tree hashes;
- the six logical scored client IDs/origins.

It contains no benchmark/corpus path, companion origin, family, tracker/control URL, response fixture, case, row order, expected outcome, or score. The seven-origin setup union is not directly supplied, but it may be inferred from the already-prepared permission state exposed through CDP and `chrome.permissions.getAll()`.

The driver may use CDP or extension UI to configure ordinary blocking settings. It must not add, remove, or broaden permissions; edit the candidate; navigate to external resources; fetch updates; inspect holdout/results; or intentionally write outside its evidence output and isolated temporary space. The runner independently rechecks exact inventory, manifest identity, permission declarations, `getAll/contains`, and runtime state after driver exit.

## Enforced isolation and trusted boundary

The macOS setup-driver profile enforces:

- read and write denial for the entire canonical repository and canonical result parent;
- read denial for the benchmark scope, original driver, original candidate ZIP, and complete browser bundle;
- write denial for original/staged driver, original/staged candidate, fresh profile, benchmark, result namespace, and browser bundle;
- external outbound network denial with one exact loopback exception: the ephemeral CDP TCP port parsed from canonical `http://127.0.0.1:PORT/`;
- child-process denial, a dedicated process group, and termination before calibration/rows;
- an allowlisted environment containing only search path, fixed locale, isolated temporary path, proxy variables pinned to the runner-owned accept/destroy sink, and macOS-injected `__CF_USER_TEXT_ENCODING`.

The browser separately denies external outbound network except its owned sink, and denies repository, result, and benchmark-scope access, so CDP cannot read those namespaces. It necessarily reads the staged candidate and browser bundle. Every driver-visible page is closed after process exit; the runner then creates a fresh extension realm before independent validation and scoring. Extra browser contexts, an additional enabled unpacked extension, inventory drift, and non-extension service-worker state fail closed.

These profiles use `allow default` because Chrome and the small adapter runtime require broader host facilities. Non-denied host reads, writes, and other capabilities may remain possible. Chrome also runs with the explicit `--no-sandbox` compatibility argument. This contract is not general containment for a malicious adapter, candidate, native-messaging host, or dependency. Freeze and audit both candidate and complete adapter tree; use a disposable OS account or host for any untrusted input.

## Browser-owned candidate identity and pregrant

Before the adapter runs, `chrome://extensions` `developerPrivate` inventory must contain exactly one enabled unpacked extension whose canonical staged path, ID, version, and manifest version match the independently extracted candidate. The runner opens the fixed `chrome-extension://ID/manifest.json` document for runtime and permission observation, so static-DNR/content-script-only candidates without a worker/background page remain eligible.

The fresh-profile baseline requires active API permissions to equal the exact required manifest APIs and active origins to equal the exact required host/content-script declarations. For each of seven locked setup origins, the gate partitions the exact `${origin}/*` pattern into required/already-contained, declared-optional/requested, or unsupported. It never adds an optional API permission, an origin outside the locked union, or a broader wildcard.

For requested origins, browser-owned `developerPrivate.addHostPermission` must leave public `getAll/contains` unchanged by itself. A later public `chrome.permissions.request` in the fixed extension page with a CDP user gesture must return true and create the exact origin-only delta. Every baseline/intermediate/public/final snapshot is hashed and embedded. The mechanism models browser-pregranted site access; it does not test native onboarding UI.

Optional `<all_urls>` is intentionally narrowed to the seven origins. A candidate requiring optional target-host access can therefore be incompatible and yield `no_observation`; that is not evidence of inferiority. Required `<all_urls>` remains exact and broad.

The union contains six scored-client primaries plus the non-scored `outlook.office365.com` companion. The companion and generic 128 KiB settings ceiling were candidate-informed compatibility corrections made before activation and before any efficacy observation, independently constrained, applied symmetrically, and given no score weight.

## Evidence v2

The driver writes one JSON object matching `schema/setup-evidence.schema.json` with `schema_version: "mailshade.setup-evidence.v2"` and `status: "ready"`. It includes:

- nonce, candidate ZIP/tree hash, and driver tree hash;
- runtime extension ID/version/manifest version only—no driver-selected target or producer URL;
- complete sorted/deduplicated `chrome.permissions.getAll()` arrays and canonical hash;
- a public blocking-relevant settings snapshot, at most 131,072 canonical UTF-8 bytes, depth at most 8, at most 256 items/keys per container, keys at most 128 characters, strings at most 4 KiB, finite numbers only, and case-insensitive rejection of password/secret/token/cookie/authorization/credential/private-key/API-key names;
- strict-base64 canonical readiness-artifact bytes and SHA-256;
- one strict synthetic calibration declaration.

The readiness artifact has exactly:

```json
{
  "schema_version": "mailshade.extension-readiness.v1",
  "nonce": "request nonce",
  "extension_id": "32 lowercase extension-id letters",
  "extension_version": "manifest version",
  "candidate_package_sha256": "original frozen ZIP hash",
  "permissions_sha256": "canonical permission-object hash",
  "settings_sha256": "canonical settings-object hash",
  "ready": true
}
```

Canonical object hashes use UTF-8 JSON with recursively lexicographically sorted object keys, original array order, no insignificant whitespace, and finite numbers. Artifact bytes contain no trailing newline.

The readiness artifact is adapter-produced and run-bound. Because v2 excludes raw driver-selected producer/target URLs, the evidence bytes do not independently prove the realm that serialized them. Reviewers must audit the frozen adapter implementation to verify extension-origin production. The runner independently observes the fixed manifest page, runtime identity, inventory, permissions, and calibration outcome.

## Calibration

The adapter chooses one permitted client ID and one synthetic HTTPS image URL. The URL must use canonical default-port HTTPS with no credentials, query, or fragment; a non-local DNS hostname; a conservative ASCII pathname of at most 256 bytes and segments of at most 64 bytes; no sensitive-looking component; and the exact `setup-${nonce.slice(0, 12)}` marker in a hostname label or pathname segment. It must not overlap any scored host, URL, or tracker path prefix.

Calibration passes only if there are zero expected requests, zero new unknown HTTP/WebSocket attempts, no bounded-counter overflow, and the independently observed runtime/inventory/permission state remains unchanged. The result adds no score.

## Freeze

Copy `setup-driver-template/` outside `benchmarks/email-tracker-blockers`, implement and audit `product-adapter.mjs`, keep the v2 wrapper/descriptor, freeze all dependencies, make the entrypoint executable, and hash the complete tree:

```sh
chmod +x /absolute/external-driver/run.mjs
node scripts/hash-tree.mjs /absolute/external-driver
```

External v1 adapters are incompatible with v2 and must be migrated and rehashed before any observation. Missing or incompatible packaging yields `no_observation`, never failed efficacy rows.
