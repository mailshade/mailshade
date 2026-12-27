#!/usr/bin/env node
// CI gate for hotfix-labeled PRs: asserts the diff contains at least one
// NEWLY ADDED test file. The rationale lives in docs/hotfix-playbook.md
// ("The bug-reproducing-test requirement and why"): a hotfix must add a
// regression-proofing test, not edit an existing one — existing tests
// already passed on main, so editing them can't prove the bug is gone.
//
// Two invocation modes:
//   1) CI (default): reads $GITHUB_EVENT_PATH (set by GitHub Actions),
//      pulls pull_request.base.sha + pull_request.head.sha, diffs them.
//   2) Local dry-run: `node scripts/check-hotfix-pr.mjs --base <ref> --head <ref>`.
//      Either ref may be a tag, branch, or SHA. The base ref is fetched
//      from `origin` if not present locally.
//
// Exit codes:
//   0 — at least one new `*.test.ts(x)` / `*.spec.ts(x)` file was added.
//   1 — no new test file found (with stderr listing the full diff so the
//       PR author can see what's there).
//   2 — usage error (missing event payload AND no --base/--head flags).

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const ADDED_TEST_PATTERN =
  /^A\t(tests\/.*|src\/.*__tests__\/.*)\.(test|spec)\.(ts|tsx)$/;

function parseFlags(argv) {
  const out = { base: '', head: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') out.base = argv[++i] || '';
    else if (a === '--head') out.head = argv[++i] || '';
    else if (a.startsWith('--base=')) out.base = a.slice('--base='.length);
    else if (a.startsWith('--head=')) out.head = a.slice('--head='.length);
  }
  return out;
}

function resolveRefs() {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.base && flags.head) {
    return { base: flags.base, head: flags.head, source: 'flags' };
  }

  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (eventPath && existsSync(eventPath)) {
    const payload = JSON.parse(readFileSync(eventPath, 'utf8'));
    const pr = payload.pull_request;
    if (!pr || !pr.base || !pr.head) {
      console.error(
        'check-hotfix-pr: GITHUB_EVENT_PATH is set but the payload is not a pull_request event.',
      );
      process.exit(2);
    }
    return { base: pr.base.sha, head: pr.head.sha, source: 'event' };
  }

  console.error(
    'check-hotfix-pr: no GITHUB_EVENT_PATH and no --base/--head flags. Usage:\n' +
      '  node scripts/check-hotfix-pr.mjs --base <ref> --head <ref>',
  );
  process.exit(2);
}

function gitDiffNameStatus(base, head) {
  // Ensure the base ref is reachable. In CI with fetch-depth: 0 it always
  // is; locally a maintainer may be diffing against an unfetched remote
  // branch — best-effort fetch, ignore failure (the diff itself will then
  // surface the real error).
  spawnSync('git', ['fetch', '--quiet', 'origin', base], { stdio: 'ignore' });

  const result = spawnSync(
    'git',
    ['diff', '--name-status', `${base}`, `${head}`],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    console.error(
      `check-hotfix-pr: \`git diff --name-status ${base} ${head}\` failed:\n${result.stderr}`,
    );
    process.exit(1);
  }
  return result.stdout.split('\n').filter(Boolean);
}

const { base, head, source } = resolveRefs();
const lines = gitDiffNameStatus(base, head);
const matches = lines.filter((l) => ADDED_TEST_PATTERN.test(l));

if (matches.length > 0) {
  console.log(
    `check-hotfix-pr: OK — ${matches.length} new test file(s) added (base=${base} head=${head}, source=${source}):`,
  );
  for (const m of matches) console.log(`  ${m}`);
  process.exit(0);
}

console.error(
  `check-hotfix-pr: FAIL — hotfix PRs must add a new bug-reproducing test ` +
    `(file matching tests/**/*.{test,spec}.{ts,tsx} or src/**/__tests__/**/*.{test,spec}.{ts,tsx}).`,
);
console.error(`Diff (base=${base} head=${head}, source=${source}):`);
if (lines.length === 0) {
  console.error('  (empty diff)');
} else {
  for (const l of lines) console.error(`  ${l}`);
}
console.error(
  '\nSee docs/hotfix-playbook.md → "The bug-reproducing-test requirement and why".',
);
process.exit(1);
