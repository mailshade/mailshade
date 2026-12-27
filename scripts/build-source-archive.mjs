#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workingPackage = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

function fail(message) {
  console.error(`source-archive: ${message}`);
  process.exit(1);
}

// Production deploys default to the immutable tag matching package.json.
// Passing an explicit ref remains useful in the release workflow and for
// auditing an older release.
const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
if (args.length > 1) fail('usage: build-source-archive.mjs [--] [git-ref]');
const ref = args[0] || `v${workingPackage.version}`;
const outDir = path.join(root, 'site', 'downloads');

let dirty;
try {
  dirty = execFileSync('git', ['status', '--porcelain'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
} catch (error) {
  fail(`cannot inspect git worktree: ${error instanceof Error ? error.message : String(error)}`);
}
if (dirty) {
  fail('tracked worktree is dirty; commit the exact release before publishing its source archive');
}

let pkg;
let commit;
try {
  pkg = JSON.parse(
    execFileSync('git', ['show', `${ref}:package.json`], { cwd: root, encoding: 'utf8' }),
  );
  commit = execFileSync('git', ['rev-parse', `${ref}^{commit}`], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
} catch (error) {
  fail(`cannot resolve ${ref}: ${error instanceof Error ? error.message : String(error)}`);
}

if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) fail(`invalid package version at ${ref}`);
if (/^v\d+\.\d+\.\d+$/.test(ref) && ref !== `v${pkg.version}`) {
  fail(`tag ${ref} does not match package version ${pkg.version}`);
}

const versionedName = `mailshade-v${pkg.version}-source.tar.gz`;
const versionedArchive = path.join(outDir, versionedName);
const versionedChecksum = `${versionedArchive}.sha256`;
const currentArchive = path.join(outDir, 'mailshade-source.tar.gz');
const currentChecksum = `${currentArchive}.sha256`;

mkdirSync(outDir, { recursive: true });
const tempDir = mkdtempSync(path.join(outDir, '.source-archive-'));
const tempArchive = path.join(tempDir, versionedName);
const tempVersionedChecksum = `${tempArchive}.sha256`;
const tempCurrentArchive = path.join(tempDir, 'mailshade-source.tar.gz');
const tempCurrentChecksum = `${tempCurrentArchive}.sha256`;

let digest;
let buildError;
try {
  execFileSync(
    'git',
    [
      'archive',
      '--format=tar.gz',
      `--prefix=mailshade-v${pkg.version}/`,
      `--output=${tempArchive}`,
      ref,
    ],
    { cwd: root, stdio: 'inherit' },
  );

  digest = createHash('sha256').update(readFileSync(tempArchive)).digest('hex');
  writeFileSync(tempVersionedChecksum, `${digest}  ${versionedName}\n`, 'utf8');
  copyFileSync(tempArchive, tempCurrentArchive);
  writeFileSync(tempCurrentChecksum, `${digest}  mailshade-source.tar.gz\n`, 'utf8');

  if (existsSync(versionedArchive)) {
    const existingDigest = createHash('sha256')
      .update(readFileSync(versionedArchive))
      .digest('hex');
    if (existingDigest !== digest) {
      throw new Error(`${versionedName} already exists with different contents`);
    }
  } else {
    renameSync(tempArchive, versionedArchive);
  }
  renameSync(tempVersionedChecksum, versionedChecksum);

  // Stable aliases power /source/ while versioned files remain append-only.
  renameSync(tempCurrentArchive, currentArchive);
  renameSync(tempCurrentChecksum, currentChecksum);
} catch (error) {
  buildError = error;
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
if (buildError) {
  fail(buildError instanceof Error ? buildError.message : String(buildError));
}
console.log(`source-archive: v${pkg.version} ${commit}`);
console.log(`source-archive: ${path.relative(root, versionedArchive)} sha256=${digest}`);
console.log(`source-archive: current alias → ${versionedName}`);
