#!/usr/bin/env node
import path from 'node:path';
import { parseCli } from '../lib/canonical.mjs';
import { verifySeal } from '../lib/seal.mjs';

const packageRoot = path.resolve(new URL('..', import.meta.url).pathname);

try {
  const args = parseCli(process.argv.slice(2));
  const expected = args['expected-package-sha256'];
  if (!expected || Object.keys(args).length !== 1) {
    throw new Error('usage: node scripts/verify-seal.mjs --expected-package-sha256 FULL_SHA256');
  }
  const result = await verifySeal(packageRoot, expected);
  process.stdout.write(`${JSON.stringify({ status: 'verified', package_sha256: result.package_sha256, file_count: result.entries.length })}\n`);
} catch (error) {
  process.stderr.write(`verify-seal: ${error.message}\n`);
  process.exit(1);
}
