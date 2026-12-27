<!-- markdownlint-disable MD041 MD013 MD033 -->

## Bug-reproducing test

<!-- Paste the minimal failing reproducer (Vitest / Playwright) so reviewers
     can run it locally on `main` before approving. Required: this PR must
     ADD a new test file — editing an existing test does not satisfy the
     `pr-bug-test-gate` CI check. -->

```ts
// path: tests/regression/<issue-or-slug>.spec.ts
// (or src/<module>/__tests__/<slug>.test.ts)
//
// Paste the test body here. The test MUST fail on main and pass with this PR's fix.
```

- [ ] New test file added that fails on main and passes with this PR's fix
- [ ] Test path matches `tests/**/*.{test,spec}.{ts,tsx}` or `src/**/__tests__/**/*.{test,spec}.{ts,tsx}`
- [ ] `pnpm test` confirms the new test passes locally
- [ ] `hotfix` label applied to this PR (CI gate is label-gated)

## Summary

<!-- 1–3 lines. What the bug was, what the fix does. Link the originating
     issue / report / Sentry trace. -->

## Test plan

- [ ] `pnpm format && pnpm lint && pnpm compile`
- [ ] `pnpm test` (new reproducer included)
- [ ] `pnpm build && pnpm check:bundle`
- [ ] Manual verification on affected surface (popup / options / content / webhook)

## Linked issue

<!-- `Fixes #123` to auto-close. Bug reports without an issue still belong
     in an issue first — open one and link it here. -->

---

<sub>Policy: [`docs/hotfix-playbook.md`](../../docs/hotfix-playbook.md). Release flow: `bash scripts/release.sh patch` after merge, then push the tag — `release.yml` verifies and uploads the ZIP once; after Dashboard review, the receipt-bound manual **CWS publish** workflow submits it.</sub>
