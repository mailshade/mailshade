/* global Buffer */

import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import {
  inspectExtensionPackageBytes,
  verifyCurrentPublicCwsAcquisition,
} from '../lib/browser-package.mjs';

const ZIP_FIXTURE = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0]);

test('CRX2 identity is accepted only after its RSA-SHA1 archive signature verifies', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyDer = publicKey.export({ format: 'der', type: 'spki' });
  const signature = sign('RSA-SHA1', ZIP_FIXTURE, privateKey);
  const packageBytes = crx2(publicKeyDer, signature, ZIP_FIXTURE);
  const inspected = inspectExtensionPackageBytes(packageBytes);

  assert.equal(inspected.format, 'crx2');
  assert.equal(inspected.signature.verified, true);
  assert.equal(inspected.signature.algorithm, 'rsa-pkcs1-sha1');
  assert.equal(inspected.signature.publicKeySha256, sha256(publicKeyDer));

  const tampered = Buffer.from(packageBytes);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => inspectExtensionPackageBytes(tampered), /CRX2 signature verification failed/);
});

test('CRX3 verifies every proof and binds crx_id to a verified developer key', () => {
  const fixture = signedCrx3();
  const inspected = inspectExtensionPackageBytes(fixture.packageBytes);

  assert.equal(inspected.format, 'crx3');
  assert.equal(inspected.extensionId, extensionIdFromBytes(fixture.crxId));
  assert.equal(inspected.signature.verified, true);
  assert.equal(inspected.signature.algorithm, 'rsa-pkcs1-sha256');
  assert.equal(inspected.signature.publicKeySha256, sha256(fixture.publicKeyDer));

  const tampered = Buffer.from(fixture.packageBytes);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => inspectExtensionPackageBytes(tampered), /CRX3 signature verification failed/);
});

test('forged CRX3 crx_id-only wrappers and mismatched developer ids are rejected', () => {
  const forgedId = Buffer.alloc(16, 7);
  const unsignedHeader = protobufBytesField(10_000, protobufBytesField(1, forgedId));
  assert.throws(
    () => inspectExtensionPackageBytes(crx3(unsignedHeader, ZIP_FIXTURE)),
    /no asymmetric signature proof/,
  );

  const mismatched = signedCrx3(Buffer.alloc(16, 9));
  assert.throws(
    () => inspectExtensionPackageBytes(mismatched.packageBytes),
    /no verified developer proof matching crx_id/,
  );
});

test('CRX3 rejects an invalid additional proof even when the developer proof is valid', () => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const invalidProof = Buffer.concat([
    protobufBytesField(1, publicKey.export({ format: 'der', type: 'spki' })),
    protobufBytesField(2, Buffer.alloc(256, 1)),
  ]);
  const fixture = signedCrx3(null, [invalidProof]);
  assert.throws(
    () => inspectExtensionPackageBytes(fixture.packageBytes),
    /CRX3 signature verification failed/,
  );
});

test('current-public evidence is accepted only for exact bytes fetched from the official CWS service', async () => {
  const fixture = signedCrx3();
  const extensionId = extensionIdFromBytes(fixture.crxId);
  const packageSha256 = sha256(fixture.packageBytes);
  let requestedUrl = null;
  const fetchImpl = async (url) => {
    requestedUrl = url.href;
    return fakeResponse(fixture.packageBytes);
  };
  const evidence = await verifyCurrentPublicCwsAcquisition({
    extensionId,
    version: '1.2.3',
    expectedPackageSha256: packageSha256,
    expectedPackageFormat: 'crx3',
    chromeVersion: '148.0.7778.96',
    recordedDate: '2026-08-16',
    fetchImpl,
    now: () => new Date('2026-08-16T15:00:00.000Z'),
  });

  assert.match(requestedUrl, /^https:\/\/clients2\.google\.com\/service\/update2\/crx\?/);
  assert.equal(evidence.packageSha256, packageSha256);
  assert.equal(evidence.extensionId, extensionId);
  assert.equal(evidence.signature.verified, true);
  assert.equal(evidence.retrievedAt, '2026-08-16T15:00:00.000Z');

  await assert.rejects(
    verifyCurrentPublicCwsAcquisition({
      extensionId,
      version: '1.2.3',
      expectedPackageSha256: '0'.repeat(64),
      expectedPackageFormat: 'crx3',
      chromeVersion: '148.0.7778.96',
      recordedDate: '2026-08-16',
      fetchImpl,
    }),
    /does not match supplied package/,
  );
});

function signedCrx3(forcedCrxId = null, additionalRsaProofs = []) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyDer = publicKey.export({ format: 'der', type: 'spki' });
  const crxId = forcedCrxId ?? createHash('sha256').update(publicKeyDer).digest().subarray(0, 16);
  const signedHeader = protobufBytesField(1, crxId);
  const signedHeaderLength = Buffer.alloc(4);
  signedHeaderLength.writeUInt32LE(signedHeader.length);
  const signedBytes = Buffer.concat([
    Buffer.from('CRX3 SignedData\0', 'utf8'),
    signedHeaderLength,
    signedHeader,
    ZIP_FIXTURE,
  ]);
  const signature = sign('sha256', signedBytes, privateKey);
  const proof = Buffer.concat([
    protobufBytesField(1, publicKeyDer),
    protobufBytesField(2, signature),
  ]);
  const header = Buffer.concat([
    protobufBytesField(2, proof),
    ...additionalRsaProofs.map((additionalProof) => protobufBytesField(2, additionalProof)),
    protobufBytesField(10_000, signedHeader),
  ]);
  return { packageBytes: crx3(header, ZIP_FIXTURE), crxId, publicKeyDer };
}

function crx2(publicKey, signature, zipBytes) {
  const header = Buffer.alloc(16);
  header.write('Cr24', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(publicKey.length, 8);
  header.writeUInt32LE(signature.length, 12);
  return Buffer.concat([header, publicKey, signature, zipBytes]);
}

function crx3(headerBytes, zipBytes) {
  const header = Buffer.alloc(12);
  header.write('Cr24', 0, 'ascii');
  header.writeUInt32LE(3, 4);
  header.writeUInt32LE(headerBytes.length, 8);
  return Buffer.concat([header, headerBytes, zipBytes]);
}

function protobufBytesField(number, bytes) {
  return Buffer.concat([
    encodeVarint(BigInt((number << 3) | 2)),
    encodeVarint(bytes.length),
    bytes,
  ]);
}

function encodeVarint(input) {
  let value = BigInt(input);
  const bytes = [];
  do {
    let byte = Number(value & 0x7fn);
    value >>= 7n;
    if (value !== 0n) byte |= 0x80;
    bytes.push(byte);
  } while (value !== 0n);
  return Buffer.from(bytes);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function extensionIdFromBytes(bytes) {
  return [...bytes]
    .flatMap((byte) => [byte >> 4, byte & 0x0f])
    .map((nibble) => String.fromCharCode('a'.charCodeAt(0) + nibble))
    .join('');
}

function fakeResponse(packageBytes) {
  const headers = new Map([
    ['content-type', 'application/x-chrome-extension'],
    ['etag', 'benchmark-etag'],
    ['last-modified', 'Sun, 16 Aug 2026 12:00:00 GMT'],
  ]);
  return {
    ok: true,
    status: 200,
    url: 'https://clients2.googleusercontent.com/crx/blobs/benchmark-package.crx',
    headers: { get: (name) => headers.get(name) ?? null },
    arrayBuffer: async () => packageBytes,
  };
}
