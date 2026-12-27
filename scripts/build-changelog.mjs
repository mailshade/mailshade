#!/usr/bin/env node
// Generate a CHANGELOG.md section from conventional-commit subjects.
//
// Usage:
//   node scripts/build-changelog.mjs --since=v0.1.0 --to=HEAD --version=v0.1.1
//   node scripts/build-changelog.mjs --since=v0.1.0 --to=HEAD --version=v0.1.1 --unreleased  # dry-run to stdout
//
// Behaviour:
//   * --since may be empty (no prior tag); then we log the full repo history.
//   * --version is the heading label written into CHANGELOG.md (e.g. v0.1.1).
//   * --unreleased prints the rendered block to stdout WITHOUT touching the file.
//   * Otherwise the rendered block is prepended to CHANGELOG.md (file is created if missing).
//   * Commit subjects are grouped by Conventional Commits prefix
//     (feat/fix/perf/docs/refactor/chore/test/build/ci); anything that
//     does not match a known prefix lands in `Other`.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');
const CHANGELOG_PATH = resolve(ROOT, 'CHANGELOG.md');

function parseArgs(argv) {
  const out = { since: '', to: 'HEAD', version: '', unreleased: false };
  for (const a of argv.slice(2)) {
    if (a.startsWith('--since=')) out.since = a.slice('--since='.length);
    else if (a.startsWith('--to=')) out.to = a.slice('--to='.length);
    else if (a.startsWith('--version=')) out.version = a.slice('--version='.length);
    else if (a === '--unreleased') out.unreleased = true;
    else {
      console.error(`build-changelog: unknown arg "${a}"`);
      process.exit(2);
    }
  }
  if (!out.version) {
    console.error('build-changelog: --version=<vX.Y.Z> is required');
    process.exit(2);
  }
  return out;
}

const GROUP_ORDER = [
  ['feat', 'Features'],
  ['fix', 'Fixes'],
  ['perf', 'Performance'],
  ['refactor', 'Refactoring'],
  ['docs', 'Documentation'],
  ['test', 'Tests'],
  ['build', 'Build'],
  ['ci', 'CI'],
  ['chore', 'Chores'],
];
const PREFIX_TO_GROUP = new Map(GROUP_ORDER);

// Parse "<prefix>(<scope>)<!>: <subject>" → { prefix, subject }.
// Defensive: subjects without a recognised conventional prefix go to "other".
function classify(subject) {
  const m = subject.match(/^([a-z]+)(?:\([^)]*\))?!?:\s*(.+)$/i);
  if (!m) return { group: 'other', body: subject };
  const prefix = m[1].toLowerCase();
  if (PREFIX_TO_GROUP.has(prefix)) return { group: prefix, body: m[2] };
  return { group: 'other', body: subject };
}

function gitLog(since, to) {
  const range = since && since.length > 0 ? `${since}..${to}` : to;
  const args = ['log', range, `--pretty=%h%x1f%s`];
  let raw = '';
  try {
    raw = execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  } catch (err) {
    console.error(`build-changelog: git log ${range} failed:`, err.message);
    process.exit(3);
  }
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, subject] = line.split('\x1f');
      return { sha, subject: subject || '' };
    });
}

function render(version, commits) {
  const date = new Date().toISOString().slice(0, 10);
  const buckets = new Map();
  for (const c of commits) {
    const { group, body } = classify(c.subject);
    if (!buckets.has(group)) buckets.set(group, []);
    buckets.get(group).push({ sha: c.sha, body });
  }

  const lines = [];
  lines.push(`## [${version}] - ${date}`);
  lines.push('');

  let wroteAny = false;
  for (const [prefix, heading] of GROUP_ORDER) {
    const entries = buckets.get(prefix);
    if (!entries || entries.length === 0) continue;
    lines.push(`### ${heading}`);
    lines.push('');
    for (const e of entries) lines.push(`- ${e.body} (${e.sha})`);
    lines.push('');
    wroteAny = true;
  }
  const other = buckets.get('other');
  if (other && other.length > 0) {
    lines.push('### Other');
    lines.push('');
    for (const e of other) lines.push(`- ${e.body} (${e.sha})`);
    lines.push('');
    wroteAny = true;
  }

  if (!wroteAny) {
    lines.push('_No commits found in this range._');
    lines.push('');
  }
  return lines.join('\n');
}

const HEADER =
  '# Changelog\n\nAll notable changes to Mailshade are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).\n\n';

/**
 * Merge a generated release block into the checked-in changelog.
 *
 * A curated Unreleased section is the canonical release note: promote its
 * exact body under the generated dated version heading and leave a fresh,
 * empty Unreleased section for the next cycle. Falling back to the commit-log
 * block is useful only when Unreleased is empty or absent.
 */
export function mergeReleaseBlock(existing, block) {
  // If there is no header yet, seed one.
  let body = existing;
  if (body.startsWith('# Changelog')) {
    // Strip the existing header block so we can splice ours back on top.
    const splitAt = body.indexOf('\n## ');
    body = splitAt === -1 ? '' : body.slice(splitAt + 1);
  }

  const releaseHeading = block.split('\n', 1)[0];
  if (!/^## \[v\d+\.\d+\.\d+\] - \d{4}-\d{2}-\d{2}$/.test(releaseHeading)) {
    throw new Error(`invalid generated release heading: ${releaseHeading}`);
  }
  const releaseLabel = releaseHeading.replace(/ - \d{4}-\d{2}-\d{2}$/, '');
  if (
    body
      .split(/\r?\n/)
      .some((line) => line === releaseLabel || line.startsWith(`${releaseLabel} - `))
  ) {
    throw new Error(`${releaseLabel} already exists in CHANGELOG.md`);
  }

  const marker = '## [Unreleased]';
  const markerIndex = body.indexOf(marker);
  if (markerIndex !== -1) {
    const contentStart = markerIndex + marker.length;
    const nextHeadingIndex = body.indexOf('\n## ', contentStart);
    const contentEnd = nextHeadingIndex === -1 ? body.length : nextHeadingIndex;
    const curated = body.slice(contentStart, contentEnd).trim();
    const before = body.slice(0, markerIndex);
    const after = nextHeadingIndex === -1 ? '' : body.slice(nextHeadingIndex + 1);
    const releaseBlock = curated ? `${releaseHeading}\n\n${curated}` : block.trim();
    body = `${before}${marker}\n\n${releaseBlock}\n\n${after}`;
  } else {
    body = `${block.trim()}\n\n${body}`;
  }

  return `${HEADER}${body}`.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function prepend(block) {
  let existing = '';
  if (existsSync(CHANGELOG_PATH)) existing = readFileSync(CHANGELOG_PATH, 'utf8');
  const next = mergeReleaseBlock(existing, block);
  writeFileSync(CHANGELOG_PATH, next.endsWith('\n') ? next : `${next}\n`, 'utf8');
}

function main() {
  const args = parseArgs(process.argv);
  const commits = gitLog(args.since, args.to);
  const block = render(args.version, commits);

  if (args.unreleased) {
    process.stdout.write(`${block}\n`);
    return;
  }
  prepend(block);
  console.log(
    `build-changelog: wrote ${args.version} section (${commits.length} commits) to ${CHANGELOG_PATH}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
