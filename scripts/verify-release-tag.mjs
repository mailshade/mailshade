#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function fail(message) {
  console.error(`release-tag: ${message}`);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const tag = process.argv[2] || process.env.GITHUB_REF_NAME;

if (!tag) fail('pass a tag (vX.Y.Z) or set GITHUB_REF_NAME');
if (!/^v\d+\.\d+\.\d+$/.test(tag)) fail(`invalid release tag: ${tag}`);
if (tag !== `v${pkg.version}`) {
  fail(`tag ${tag} does not match package.json version ${pkg.version}`);
}

let tagCommit;
let headCommit;
try {
  tagCommit = execFileSync('git', ['rev-list', '-n', '1', tag], { encoding: 'utf8' }).trim();
  headCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
} catch (error) {
  fail(`cannot resolve tag and HEAD: ${error instanceof Error ? error.message : String(error)}`);
}

if (tagCommit !== headCommit) {
  fail(`tag ${tag} points to ${tagCommit}, but the build is using ${headCommit}`);
}

const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
if (!changelog.includes(`## [${tag}]`)) {
  fail(`CHANGELOG.md has no ${tag} release section`);
}

console.log(`release-tag: OK ${tag} → ${headCommit}`);
