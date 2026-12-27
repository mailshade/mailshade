import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assertExactKeys, assertSha256, canonicalStringify, sha256Bytes } from './canonical.mjs';
import { hashTree } from './tree-hash.mjs';

export const MANIFEST_FILE = 'SEALED-MANIFEST.json';
export const MANIFEST_SCHEMA = 'mailshade.sealed-holdout-manifest.v1';

export function manifestPayload(entries) {
  return {
    schema_version: MANIFEST_SCHEMA,
    sealed_on: '2026-08-17',
    algorithm: 'sha256(canonical-json({schema_version,sealed_on,algorithm,entries})); SEALED-MANIFEST.json and package_sha256 excluded from the preimage',
    entries
  };
}

export function calculatePackageSha(payload) {
  return sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8'));
}

export async function verifySeal(packageRoot, expectedPackageSha256) {
  assertSha256(expectedPackageSha256, 'expected package SHA-256');
  const root = path.resolve(packageRoot);
  const manifestPath = path.join(root, MANIFEST_FILE);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read sealed manifest: ${error.message}`);
  }
  assertExactKeys(manifest, ['schema_version', 'sealed_on', 'algorithm', 'entries', 'package_sha256'], 'sealed manifest');
  if (manifest.schema_version !== MANIFEST_SCHEMA || manifest.sealed_on !== '2026-08-17') {
    throw new Error('sealed manifest metadata mismatch');
  }
  const tree = await hashTree(root, { exclude: [MANIFEST_FILE] });
  const payload = manifestPayload(tree.entries);
  if (manifest.algorithm !== payload.algorithm) throw new Error('sealed manifest algorithm mismatch');
  if (canonicalStringify(manifest.entries) !== canonicalStringify(tree.entries)) {
    throw new Error('sealed package entries do not match the manifest');
  }
  const calculated = calculatePackageSha(payload);
  if (manifest.package_sha256 !== calculated) throw new Error('sealed manifest package SHA-256 is invalid');
  if (expectedPackageSha256 !== calculated) throw new Error('sealed package SHA-256 does not match the caller expectation');
  return { manifest, package_sha256: calculated, entries: tree.entries };
}
