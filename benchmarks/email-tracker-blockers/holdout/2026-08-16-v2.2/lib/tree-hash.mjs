import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { canonicalStringify, sha256Bytes, sha256File } from './canonical.mjs';

export const TREE_SCHEMA = 'mailshade.canonical-tree.v1';

function portablePath(relativePath) {
  return relativePath.split(path.sep).join('/');
}

export async function hashTree(root, { exclude = [], rejectEmptyDirectories = false } = {}) {
  const requestedRoot = path.resolve(root);
  const requestedStat = await lstat(requestedRoot);
  if (requestedStat.isSymbolicLink() || !requestedStat.isDirectory()) throw new Error(`tree root is not a non-symlink directory: ${root}`);
  const resolvedRoot = await realpath(requestedRoot);
  const rootStat = await lstat(resolvedRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error(`tree root is not a regular directory: ${root}`);
  const excluded = new Set(exclude);
  const entries = [];

  async function visit(relativeDirectory) {
    const absoluteDirectory = path.join(resolvedRoot, relativeDirectory);
    const children = await readdir(absoluteDirectory, { withFileTypes: true });
    children.sort((left, right) => Buffer.from(left.name).compare(Buffer.from(right.name)));
    let includedChildren = 0;
    for (const child of children) {
      const relative = relativeDirectory ? path.join(relativeDirectory, child.name) : child.name;
      const portable = portablePath(relative);
      if (excluded.has(portable)) continue;
      includedChildren += 1;
      const absolute = path.join(resolvedRoot, relative);
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) throw new Error(`symlinks are forbidden in hashed trees: ${portable}`);
      if (stat.isDirectory()) {
        await visit(relative);
        continue;
      }
      if (!stat.isFile()) throw new Error(`non-regular file is forbidden in hashed trees: ${portable}`);
      entries.push({
        path: portable,
        size: stat.size,
        mode: (stat.mode & 0o111) === 0 ? 'regular' : 'executable',
        sha256: await sha256File(absolute)
      });
    }
    if (rejectEmptyDirectories && includedChildren === 0) {
      throw new Error(`empty directories are forbidden in complete regular-file trees: ${portablePath(relativeDirectory) || '.'}`);
    }
  }

  await visit('');
  entries.sort((left, right) => Buffer.from(left.path).compare(Buffer.from(right.path)));
  const payload = { schema_version: TREE_SCHEMA, entries };
  return {
    root: resolvedRoot,
    entries,
    sha256: sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8'))
  };
}
