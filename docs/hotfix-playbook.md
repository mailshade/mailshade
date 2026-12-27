<!-- markdownlint-disable MD013 MD010 -->

# Hotfix playbook

How to ship an urgent fix without skipping the bar that keeps Mailshade
shippable: every hotfix lands with a **new test that fails on `main`
and passes with the fix**. That single rule means a regression cannot
be silently re-introduced later — the test stays in the suite forever.

## When to hotfix vs feature branch

A change qualifies as a hotfix when **all** of the following are true:

- A user-visible behaviour is wrong on the released version (CWS or
  Edge Add-ons store, or the latest `v*.*.*` tag).
- The fix is **small and local** — one or two files, no schema change,
  no permission change, no copy revamp.
- Waiting for the next feature release (a minor / weekly cadence) is
  unacceptable: blocked workflow, data loss risk, store-policy breach,
  or licensing/payment broken.

Anything else — refactors, perf passes, polish, partial bug fixes that
need follow-up — goes through the normal feature-branch flow into the
next minor. Resist the urge to label something "hotfix" just to skip
review queue: the gate exists to keep released zips trustworthy, not
to be a fast lane.

## The bug-reproducing-test requirement and why

Every PR labeled `hotfix` MUST add a new test file under
`tests/**/*.{test,spec}.{ts,tsx}` or
`src/**/__tests__/**/*.{test,spec}.{ts,tsx}`. The CI workflow
`pr-bug-test-gate` (`.github/workflows/pr-bug-test-gate.yml`) enforces
this by running `node scripts/check-hotfix-pr.mjs`, which inspects the
diff against the PR base and fails the check if no NEWLY ADDED test
file matches the pattern.

Why NEW, not MODIFIED:

- An existing test already passed on `main` — by definition it did not
  exercise the bug. Editing it to cover the bug after the fix is in
  hand is too easy to do "to taste" without proving the regression
  shape; the test gets rewritten to fit the patch, not the failure.
- A net-new test forces the author to **first** reproduce the bug —
  write a test that fails on `main`, then make it pass with the fix.
  This is the only way the regression-proofing guarantee actually
  holds: anyone running `git checkout <pre-fix-sha> && pnpm test` in
  six months will see the suite go red exactly where the bug lived.
- A new file is also cheap to grep for during incident retros
  (`ls tests/regression/`) and gives a stable URL to point at from the
  changelog entry.

If the fix genuinely cannot be expressed as a new test (e.g. it is a
build-system tweak, a manifest field rename, or a CI YAML fix), the
PR does not belong on the `hotfix` label — open it as a normal PR
and write up the verification in `## Test plan`.

## Step-by-step

1. **Open a GitHub issue** describing the bug. Even one-liner issues
   are fine — the issue gives the test file a stable
   `Refs #NNN`/`Fixes #NNN` to anchor against.
2. **Cut a branch** named `hotfix/<issue-number>-<short-slug>`
   (e.g. `hotfix/142-resolver-empty-href`). Branch from `main`,
   never from `dev` — hotfixes ship from the same commit graph that
   produced the released tag.
3. **Write the failing test FIRST**. Place it at
   `tests/regression/<issue-or-slug>.spec.ts` (Vitest) or
   `tests/regression/<slug>.e2e.spec.ts` (Playwright). Confirm it
   FAILS locally on `main` — `pnpm test` (or `pnpm test:e2e`) must
   reproduce the bug. If the test passes on `main`, you are not
   testing the right thing yet.
4. **Apply the fix.** Keep the diff tight — one or two non-test files
   ideally. Re-run `pnpm test` (and `pnpm test:e2e` if relevant);
   the new test must now go green, and nothing else should turn red.
5. **Open the PR with the hotfix template.** The URL is:
   `https://github.com/mailshade/mailshade/compare/main...hotfix/...?expand=1&template=hotfix.md`
   The query parameter `?template=hotfix.md` selects
   `.github/PULL_REQUEST_TEMPLATE/hotfix.md` over the default
   `.github/PULL_REQUEST_TEMPLATE.md`. Apply the `hotfix` label —
   the `pr-bug-test-gate` workflow is gated on that label and will
   not run (and therefore will not block merge) without it.
6. **Review.** Reviewer runs the reproducer block from the PR body on
   `main` to see it fail, then on the PR HEAD to see it pass. Approve
   when both are green and the fix surface is minimal.
7. **Merge** (squash). The `pr-bug-test-gate` check, the existing
   `ci.yml` gates (lint / typecheck / test / build / e2e /
   store-assets / landing-lighthouse), and a human approval all need
   to be green.
8. **Cut the patch release locally:**

   ```bash
   git checkout main && git pull --ff-only
   bash scripts/release.sh patch   # creates the next patch version
   git push origin main
   git push origin "v$(node -p "require('./package.json').version")"
   ```

   The tag push triggers `.github/workflows/release.yml`, which builds
   and verifies the extension, publishes its corresponding source, uploads
   the checksum-verified ZIP to the fixed existing CWS item, and emits both
   the release artifact and upload receipt. It deliberately stops before
   submitting the draft for review. See
   [`docs/release-pipeline.md`](release-pipeline.md) for the full contract.

9. **Review and submit the existing CWS draft.** In the Developer Dashboard,
   confirm the fixed item ID and the newly created package version, listing, privacy, and
   distribution fields. Do not upload the ZIP again and do not click the
   dashboard submit button. Within 24 hours, manually dispatch
   `.github/workflows/cws-publish.yml` with the release tag, successful
   `release.yml` run ID, visible dashboard version, and
   `SUBMIT_EXISTING_CWS_ITEM`; confirm `PENDING_REVIEW` in Actions and the
   dashboard. Edge Add-ons still receives the same verified ZIP through its
   separate dashboard flow.
10. **Update the changelog page.** The next deploy regenerates
    `site/changelog/index.html` from `CHANGELOG.md` automatically —
    see [`docs/changelog-page.md`](changelog-page.md) — but you should
    still verify the new entry shows on `https://mailshade.org/changelog/`
    after deploy.

## Local dry-run of `check-hotfix-pr.mjs`

The CI gate is just `node scripts/check-hotfix-pr.mjs` driven by the
GitHub Actions event payload. Locally you can drive it with explicit
refs to make sure your branch will pass before pushing.

### Mode 1 — explicit refs (recommended for pre-push check)

```bash
# From your hotfix branch, after the failing-test commit is in place:
node scripts/check-hotfix-pr.mjs --base origin/main --head HEAD
```

Exit `0` means the gate will pass on CI. Exit `1` means CI will block
the merge — add a new test file before pushing.

### Mode 2 — synthesized event payload (mirrors CI exactly)

The CI job sets `GITHUB_EVENT_PATH` to a JSON file containing the
`pull_request` object. You can reproduce that locally:

```bash
BASE=$(git rev-parse origin/main)
HEAD=$(git rev-parse HEAD)
cat > /tmp/event.json <<EOF
{"pull_request": {"base": {"sha": "$BASE"}, "head": {"sha": "$HEAD"}, "labels": [{"name":"hotfix"}]}}
EOF
GITHUB_EVENT_PATH=/tmp/event.json node scripts/check-hotfix-pr.mjs
```

### Worked examples

Both scenarios were exercised against synthesized git fixtures during
the script's CI bring-up (task `phase2-w1-t4`):

**(a) Hotfix PR adds `tests/regression/issue-42.spec.ts` →** the script
detects one matching line in the diff (`A\ttests/regression/issue-42.spec.ts`)
and exits `0` with stdout:

```text
check-hotfix-pr: OK — 1 new test file(s) added (base=<sha> head=<sha>, source=flags):
  A	tests/regression/issue-42.spec.ts
```

**(b) Hotfix PR adds only `src/fix.ts` (no test file) →** the script
finds no matching line and exits `1` with stderr listing the full diff
plus a pointer back to this playbook:

```text
check-hotfix-pr: FAIL — hotfix PRs must add a new bug-reproducing test
(file matching tests/**/*.{test,spec}.{ts,tsx} or src/**/__tests__/**/*.{test,spec}.{ts,tsx}).
Diff (base=<sha> head=<sha>, source=flags):
  A	src/fix.ts

See docs/hotfix-playbook.md → "The bug-reproducing-test requirement and why".
```

A modified-only diff (`M\ttests/foo.spec.ts`) ALSO exits `1` — the
pattern matches only `A\t` (added) lines. This is intentional; see
the rationale above.

## See also

- [`docs/release-pipeline.md`](release-pipeline.md) — how
  `scripts/release.sh patch`, `release.yml`, and the gated CWS publish
  workflow ship the hotfix after merge.
- [`docs/changelog-page.md`](changelog-page.md) — how the new entry
  reaches `https://mailshade.org/changelog/` on the next deploy.
- [`.github/PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md) — the
  default PR template (Summary / Test plan / Linked issue) every PR
  inherits.
- [`.github/PULL_REQUEST_TEMPLATE/hotfix.md`](../.github/PULL_REQUEST_TEMPLATE/hotfix.md) — the
  hotfix variant, opted into via `?template=hotfix.md` on the compare URL.
