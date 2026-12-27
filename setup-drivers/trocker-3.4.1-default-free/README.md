# Trocker 3.4.1 external setup driver

This self-contained directory implements `mailshade.setup-driver-package.v2` for the exact Trocker 3.4.1 default/free package. It validates the v2 request's candidate ZIP/tree, driver-tree, browser launcher, and complete browser-bundle hash bindings; leaves product settings unchanged; and requires the versioned driver's established runtime state of exactly 103 dynamic rules and two enabled static rulesets before emitting v2 readiness evidence.

The adapter reads only the extracted candidate's package manifest and runtime extension APIs. It does not read benchmark cases, fixtures, observations, reports, expected scores, or benchmark paths. It does not edit candidate bytes, make external requests, or spawn child processes. Its evidence contains no driver-selected target or producer URL. Its calibration URL is derived from an active blocking rule, is canonical HTTPS without credentials, query, fragment, or nondefault port, carries the run nonce marker, and is checked with `chrome.declarativeNetRequest.testMatchOutcome` without issuing the request.

Run the isolated tests from the repository root:

```sh
node --test setup-drivers/trocker-3.4.1-default-free/test/package.test.mjs
```
