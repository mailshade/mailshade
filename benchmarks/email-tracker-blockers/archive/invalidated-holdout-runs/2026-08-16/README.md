# Invalidated holdout diagnostic — 2026-08-16

These two byte-identical files preserve the first post-freeze holdout attempt for forensic review only. The runner loaded the extension bytes but did not execute the product setup driver, verify permissions, prove runtime readiness or calibrate the product-visible detector before recording its 66 rows.

Consequently, the rows are not evidence of Mailshade efficacy or failure. The observation and its derived report are permanently ineligible for scoring, active-run selection, cross-product comparison and public claims. A later holdout may be considered only if its runner independently proves the required hash-bound setup and readiness contract.

The adjacent `manifest.json` records the original active-result paths and byte hashes. `benchmark.mjs check` verifies this archive separately and fails if either invalidated file reappears under the active `results/observed` or `results/reports` namespaces.
