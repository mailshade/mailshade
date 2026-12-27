#!/usr/bin/env node
import { hashTree } from '../lib/tree-hash.mjs';

if (process.argv.length !== 3) {
  process.stderr.write('usage: node scripts/hash-tree.mjs /absolute/directory\n');
  process.exit(2);
}

try {
  const result = await hashTree(process.argv[2], { rejectEmptyDirectories: true });
  process.stdout.write(`${JSON.stringify({ schema_version: 'mailshade.tree-hash-result.v1', root: result.root, sha256: result.sha256, file_count: result.entries.length })}\n`);
} catch (error) {
  process.stderr.write(`hash-tree: ${error.message}\n`);
  process.exit(1);
}
