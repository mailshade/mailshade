import { lstat, readdir, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { canonicalStringify, isPathInside, sha256Bytes, sha256File } from './canonical.mjs';

export const BROWSER_BUNDLE_TREE_SCHEMA = 'mailshade.canonical-browser-bundle-tree.v1';

function portablePath(relativePath) {
  return relativePath.split(path.sep).join('/');
}

function bytewise(left, right) {
  return Buffer.from(left).compare(Buffer.from(right));
}

export async function hashBrowserBundle(root) {
  const requestedRoot = path.resolve(root);
  const requestedStat = await lstat(requestedRoot);
  if (requestedStat.isSymbolicLink() || !requestedStat.isDirectory()) throw new Error('browser bundle root must be a non-symlink directory');
  const resolvedRoot = await realpath(requestedRoot);
  const rootStat = await lstat(resolvedRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('browser bundle root must resolve to a regular directory');

  const entries = [];
  let regularFiles = 0;
  let symlinks = 0;
  let directories = 0;
  let fileBytes = 0;

  async function visit(relativeDirectory) {
    const absoluteDirectory = path.join(resolvedRoot, relativeDirectory);
    const children = await readdir(absoluteDirectory, { withFileTypes: true });
    children.sort((left, right) => bytewise(left.name, right.name));
    for (const child of children) {
      const relative = relativeDirectory ? path.join(relativeDirectory, child.name) : child.name;
      const portable = portablePath(relative);
      const absolute = path.join(resolvedRoot, relative);
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) {
        const target = await readlink(absolute);
        if (path.isAbsolute(target) || target.includes('\0')) throw new Error(`browser bundle symlink target must be relative: ${portable}`);
        const lexicalTarget = path.resolve(path.dirname(absolute), target);
        if (lexicalTarget !== resolvedRoot && !isPathInside(resolvedRoot, lexicalTarget)) throw new Error(`browser bundle symlink escapes its root: ${portable}`);
        let resolvedTarget;
        try { resolvedTarget = await realpath(absolute); } catch (error) { throw new Error(`browser bundle symlink target is missing or invalid at ${portable}: ${error.message}`); }
        if (resolvedTarget !== resolvedRoot && !isPathInside(resolvedRoot, resolvedTarget)) throw new Error(`browser bundle symlink resolves outside its root: ${portable}`);
        entries.push({ path: portable, type: 'symlink', target: portablePath(target) });
        symlinks += 1;
        continue;
      }
      if (stat.isDirectory()) {
        entries.push({ path: portable, type: 'directory' });
        directories += 1;
        await visit(relative);
        continue;
      }
      if (!stat.isFile()) throw new Error(`special file is forbidden in browser bundle: ${portable}`);
      entries.push({
        path: portable,
        type: 'file',
        size: stat.size,
        mode: (stat.mode & 0o111) === 0 ? 'regular' : 'executable',
        sha256: await sha256File(absolute)
      });
      regularFiles += 1;
      fileBytes += stat.size;
    }
  }

  await visit('');
  entries.sort((left, right) => bytewise(left.path, right.path));
  const payload = { schema_version: BROWSER_BUNDLE_TREE_SCHEMA, entries };
  return {
    root: resolvedRoot,
    entries,
    sha256: sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8')),
    regular_files: regularFiles,
    symlinks,
    directories,
    file_bytes: fileBytes
  };
}
