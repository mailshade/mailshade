# Product-neutral setup-driver template v2

This is a nonfunctional reference package for `mailshade.setup-driver-package.v2`. Do not edit it in place. Copy the whole directory outside `benchmarks/email-tracker-blockers`, implement only `product-adapter.mjs`, keep the reviewed `run.mjs` and `driver.json`, freeze every dependency inside the copy, and make `run.mjs` executable.

The wrapper validates the exact `mailshade.setup-driver-request.v2` object, including the candidate ZIP/tree, driver, browser launcher, and complete browser-bundle hashes. It receives six logical client IDs/origins and a loopback CDP endpoint, but no family, tracker/control URL, response, case, order, expected outcome, or score. The seven-origin setup union is not directly included; prepared origins may nevertheless be inferred from the candidate's observable permission state.

The adapter may operate the extension UI/runtime and return `mailshade.setup-evidence.v2` as defined in `../runner/SETUP-DRIVER-CONTRACT.md`. It must not change permission or inventory state. Evidence contains only runtime ID/version/manifest version, canonical permissions, a data-minimized settings snapshot capped at 131,072 canonical bytes, a run-bound readiness artifact, and a strict synthetic query/fragment/credential-free calibration URL containing the nonce marker. It contains no driver-selected producer or target URL.

The runner independently closes every driver-visible page, creates a fresh fixed `chrome-extension://ID/manifest.json` realm, and rechecks candidate identity, inventory, permissions, and calibration. The artifact itself does not attest its producer realm, so reviewers must audit the external adapter for extension-origin production.

The template deliberately throws and contains no Mailshade logic, product identifiers, settings assumptions, calibration host, or case knowledge. A lone `.mjs` file is not a package.

```sh
chmod +x /absolute/external-driver/run.mjs
node /absolute/holdout/scripts/hash-tree.mjs /absolute/external-driver
```

Pass the printed full tree SHA with `--setup-driver-sha256`. V1 adapters must be migrated to v2 and rehashed before use.
