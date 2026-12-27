import { Buffer } from 'node:buffer';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
const MAX_FILES = 20000;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

const crcTable = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
  crcTable[index] = value >>> 0;
}

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function findEocd(archive) {
  const minimum = Math.max(0, archive.length - 22 - 65535);
  for (let offset = archive.length - 22; offset >= minimum; offset -= 1) {
    if (archive.readUInt32LE(offset) === EOCD) return offset;
  }
  throw new Error('candidate package is not a supported ZIP archive');
}

function safeName(rawName) {
  const name = rawName.normalize('NFC');
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw new Error('unsafe path in candidate ZIP');
  const directory = name.endsWith('/');
  const components = name.split('/');
  if (directory) components.pop();
  if (!components.length || components.some((component) => !component || component === '.' || component === '..')) throw new Error('unsafe path component in candidate ZIP');
  return { name: components.join('/'), directory };
}

export async function extractExtensionZip(archiveFile, destination) {
  const archive = await readFile(archiveFile);
  if (archive.length < 22 || archive.length > MAX_ARCHIVE_BYTES) throw new Error('candidate ZIP size is outside package limits');
  const eocd = findEocd(archive);
  const disk = archive.readUInt16LE(eocd + 4);
  const centralDisk = archive.readUInt16LE(eocd + 6);
  const entriesOnDisk = archive.readUInt16LE(eocd + 8);
  const entryCount = archive.readUInt16LE(eocd + 10);
  const centralSize = archive.readUInt32LE(eocd + 12);
  const centralOffset = archive.readUInt32LE(eocd + 16);
  const commentLength = archive.readUInt16LE(eocd + 20);
  if (disk !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount || entryCount === 0 || entryCount > MAX_FILES || entryCount === 0xffff || centralOffset === 0xffffffff || centralSize === 0xffffffff) throw new Error('multi-disk, empty, oversized, or ZIP64 candidate packages are unsupported');
  if (eocd + 22 + commentLength !== archive.length || centralOffset + centralSize !== eocd) throw new Error('candidate ZIP central directory bounds are invalid');

  const entries = [];
  const names = new Set();
  let offset = centralOffset;
  let totalBytes = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > eocd || archive.readUInt32LE(offset) !== CENTRAL) throw new Error('candidate ZIP central entry is invalid');
    const versionMadeBy = archive.readUInt16LE(offset + 4);
    const flags = archive.readUInt16LE(offset + 8);
    const method = archive.readUInt16LE(offset + 10);
    const checksum = archive.readUInt32LE(offset + 16);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const uncompressedSize = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const entryCommentLength = archive.readUInt16LE(offset + 32);
    const externalAttributes = archive.readUInt32LE(offset + 38);
    const localOffset = archive.readUInt32LE(offset + 42);
    const end = offset + 46 + nameLength + extraLength + entryCommentLength;
    if (end > eocd || (flags & 1) !== 0 || ![0, 8].includes(method) || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw new Error('candidate ZIP entry uses unsupported or encrypted features');
    const encoding = (flags & 0x800) !== 0 ? 'utf8' : 'latin1';
    const rawName = archive.subarray(offset + 46, offset + 46 + nameLength).toString(encoding);
    const safe = safeName(rawName);
    const unixMode = (versionMadeBy >>> 8) === 3 ? (externalAttributes >>> 16) & 0xffff : 0;
    const fileType = unixMode & 0o170000;
    if (fileType === 0o120000) throw new Error('candidate ZIP symlinks are forbidden');
    const isDirectory = safe.directory || fileType === 0o040000;
    if (names.has(safe.name)) throw new Error(`duplicate normalized path in candidate ZIP: ${safe.name}`);
    names.add(safe.name);
    if (!isDirectory) {
      if (uncompressedSize > MAX_FILE_BYTES) throw new Error('candidate ZIP entry exceeds the per-file limit');
      totalBytes += uncompressedSize;
      if (totalBytes > MAX_TOTAL_BYTES) throw new Error('candidate ZIP exceeds the extracted-size limit');
      if (compressedSize > 0 && uncompressedSize / compressedSize > 10000) throw new Error('candidate ZIP entry exceeds the compression-ratio limit');
    }
    entries.push({ name: safe.name, isDirectory, flags, method, checksum, compressedSize, uncompressedSize, localOffset, executable: Boolean(unixMode & 0o111) });
    offset = end;
  }
  if (offset !== eocd) throw new Error('candidate ZIP central directory has trailing data');

  await mkdir(destination, { recursive: false, mode: 0o700 });
  for (const entry of entries.sort((left, right) => Buffer.from(left.name).compare(Buffer.from(right.name)))) {
    const target = path.join(destination, ...entry.name.split('/'));
    if (entry.isDirectory) {
      await mkdir(target, { recursive: true, mode: 0o755 });
      continue;
    }
    if (entry.localOffset + 30 > centralOffset || archive.readUInt32LE(entry.localOffset) !== LOCAL) throw new Error('candidate ZIP local entry is invalid');
    const localFlags = archive.readUInt16LE(entry.localOffset + 6);
    const localMethod = archive.readUInt16LE(entry.localOffset + 8);
    const localNameLength = archive.readUInt16LE(entry.localOffset + 26);
    const localExtraLength = archive.readUInt16LE(entry.localOffset + 28);
    if (localFlags !== entry.flags || localMethod !== entry.method) throw new Error('candidate ZIP local/central metadata mismatch');
    const dataStart = entry.localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataStart < 0 || dataEnd > centralOffset) throw new Error('candidate ZIP compressed data bounds are invalid');
    const compressed = archive.subarray(dataStart, dataEnd);
    const body = entry.method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: MAX_FILE_BYTES });
    if (body.length !== entry.uncompressedSize || crc32(body) !== entry.checksum) throw new Error('candidate ZIP entry length or CRC-32 mismatch');
    await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
    await writeFile(target, body, { flag: 'wx', mode: entry.executable ? 0o755 : 0o644 });
  }

  const rootManifest = path.join(destination, 'manifest.json');
  try {
    const stat = await lstat(rootManifest);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('manifest.json is not a regular file');
    return destination;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const top = [...new Set(entries.map((entry) => entry.name.split('/')[0]))];
  if (top.length !== 1) throw new Error('candidate ZIP must contain manifest.json at root or in one top-level directory');
  const nested = path.join(destination, top[0]);
  const nestedManifest = path.join(nested, 'manifest.json');
  const stat = await lstat(nestedManifest);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('candidate ZIP does not contain a regular manifest.json');
  return nested;
}
