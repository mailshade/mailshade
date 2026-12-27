# Mailshade 1.0.8 external setup driver

This self-contained directory implements `mailshade.setup-driver-package.v2` for the exact Mailshade 1.0.8 release candidate. It validates the v2 request's candidate ZIP/tree, driver-tree, browser launcher, and complete browser-bundle hash bindings; uses only the supplied loopback CDP endpoint; completes the product's normal onboarding with trusted CDP mouse input; and verifies the package-derived direct and Gmail-proxy DNR rules before emitting v2 readiness evidence.

The adapter does not read benchmark cases, fixtures, observations, reports, expected scores, or benchmark paths. It does not edit candidate bytes, make external requests, or spawn child processes. Its evidence contains no driver-selected target or producer URL. Its calibration URL is derived from an active blocking rule, is canonical HTTPS without credentials, query, fragment, or nondefault port, carries the run nonce marker, and is checked with `chrome.declarativeNetRequest.testMatchOutcome` without issuing the request.

Run the isolated tests from the repository root:

```sh
node --test setup-drivers/mailshade-1.0.8-candidate-free/test/package.test.mjs
```
