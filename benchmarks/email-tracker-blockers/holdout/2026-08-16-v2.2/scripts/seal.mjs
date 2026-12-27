#!/usr/bin/env node
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalStringify } from '../lib/canonical.mjs';
import { calculatePackageSha, MANIFEST_FILE, manifestPayload } from '../lib/seal.mjs';
import { hashTree } from '../lib/tree-hash.mjs';

const packageRoot = path.resolve(new URL('..', import.meta.url).pathname);

try {
  await access(path.join(packageRoot, '.research'));
  throw new Error('refusing to seal while .research exists');
} catch (error) {
  if (error.code !== 'ENOENT') {
    process.stderr.write(`seal: ${error.message}\n`);
    process.exit(1);
  }
}

try {
  const tree = await hashTree(packageRoot, { exclude: [MANIFEST_FILE] });
  const payload = manifestPayload(tree.entries);
  const manifest = { ...payload, package_sha256: calculatePackageSha(payload) };
  await writeFile(path.join(packageRoot, MANIFEST_FILE), `${canonicalStringify(manifest)}\n`, { encoding: 'utf8', mode: 0o444 });
  process.stdout.write(`${manifest.package_sha256}\n`);
} catch (error) {
  process.stderr.write(`seal: ${error.message}\n`);
  process.exit(1);
}
