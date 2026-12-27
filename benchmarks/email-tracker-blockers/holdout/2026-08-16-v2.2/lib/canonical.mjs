import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename } from 'node:fs/promises';
import path from 'node:path';

export const SHA256_RE = /^[0-9a-f]{64}$/;

export function canonicalStringify(value) {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonical JSON cannot contain a non-finite number');
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object') {
    const output = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) throw new Error(`canonical JSON cannot contain undefined at ${key}`);
      output[key] = canonicalize(value[key]);
    }
    return output;
  }
  throw new Error(`unsupported canonical JSON value: ${typeof value}`);
}

export function sha256Bytes(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function sha256File(file) {
  const handle = await open(file, 'r');
  try {
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream()) hash.update(chunk);
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

export async function readJson(file) {
  const bytes = await readFile(file);
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(`invalid JSON in ${file}: ${error.message}`);
  }
  return { bytes, parsed };
}

export function assertSha256(value, label) {
  if (!SHA256_RE.test(value ?? '')) throw new Error(`${label} must be a full lowercase SHA-256`);
  return value;
}

export function assertPlainObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

export function assertExactKeys(value, keys, label) {
  assertPlainObject(value, label);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} keys must be exactly: ${expected.join(', ')}`);
  }
}

export function parseCli(argv) {
  const output = Object.create(null);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--') || token.length === 2) throw new Error(`unexpected argument: ${token}`);
    const name = token.slice(2);
    if (Object.hasOwn(output, name)) throw new Error(`duplicate argument: --${name}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for --${name}`);
    output[name] = value;
    index += 1;
  }
  return output;
}

export function isPathInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function canonicalOutputPath(file, { forbiddenRoots = [], forbiddenFiles = [] } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0') || file.includes('\n') || file.includes('\r')) {
    throw new Error('output must be an absolute single-line path');
  }
  const requested = path.resolve(file);
  const requestedParent = path.dirname(requested);
  let canonicalParent;
  try {
    canonicalParent = await realpath(requestedParent);
  } catch (error) {
    throw new Error(`output parent must already exist: ${error.message}`);
  }
  const parentStat = await lstat(canonicalParent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw new Error('output parent must resolve to a regular directory');
  const canonicalTarget = path.join(canonicalParent, path.basename(requested));
  try {
    const targetStat = await lstat(canonicalTarget);
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) throw new Error('existing output must be a non-symlink regular file');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const root of forbiddenRoots) {
    let canonicalRoot;
    try {
      canonicalRoot = await realpath(path.resolve(root));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      canonicalRoot = path.resolve(root);
    }
    if (canonicalTarget === canonicalRoot || isPathInside(canonicalRoot, canonicalTarget)) throw new Error('canonical output target is inside a forbidden tree');
  }
  for (const forbiddenFile of forbiddenFiles) {
    let canonicalFile;
    try {
      canonicalFile = await realpath(path.resolve(forbiddenFile));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      canonicalFile = path.resolve(forbiddenFile);
    }
    if (canonicalTarget === canonicalFile) throw new Error('canonical output target would overwrite a frozen input');
  }
  return canonicalTarget;
}

export async function canonicalResultOutputPath(file, resultRoot, options = {}) {
  const canonicalRoot = await realpath(path.resolve(resultRoot));
  const rootStat = await lstat(canonicalRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('result root must resolve to a regular directory');
  const target = await canonicalOutputPath(file, options);
  if (!isPathInside(canonicalRoot, target)) throw new Error('output must be inside the canonical package result root');
  return target;
}

export function randomNonce() {
  return randomBytes(32).toString('hex');
}

export async function atomicWriteJson(file, value) {
  const target = path.resolve(file);
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(`${canonicalStringify(value)}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, target);
}

export function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
