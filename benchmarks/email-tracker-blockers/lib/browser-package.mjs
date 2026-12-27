/* global Buffer, URL, fetch, setTimeout */

import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPOSITORY_ROOT, sha256, stableJson } from './common.mjs';

export async function prepareExtensionPackage(packageInput, expectedSha256 = null) {
  const packagePath = await realpath(resolve(packageInput));
  const packageBytes = await readFile(packagePath);
  const packageSha256 = sha256(packageBytes);
  if (expectedSha256 !== null && expectedSha256 !== packageSha256) {
    throw new Error(`Expected package SHA-256 ${expectedSha256} does not match ${packageSha256}`);
  }
  const parsed = inspectExtensionPackageBytes(packageBytes);
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'tracker-blocker-package-'));
  const zipPath = join(temporaryRoot, 'package.zip');
  const extensionDir = join(temporaryRoot, 'extension');
  await mkdir(extensionDir);
  await writeFile(zipPath, parsed.zipBytes);
  const entries = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean);
  for (const entry of entries) {
    if (entry.startsWith('/') || entry.startsWith('\\') || entry.split(/[\\/]/).includes('..')) {
      throw new Error(`Package contains an unsafe archive entry: ${entry}`);
    }
  }
  execFileSync('unzip', ['-qq', zipPath, '-d', extensionDir]);
  const manifestPath = join(extensionDir, 'manifest.json');
  const manifestRaw = await readFile(manifestPath);
  const manifest = JSON.parse(manifestRaw.toString('utf8'));
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    throw new Error('The package manifest has no version');
  }
  const manifestKeyId = manifest.key ? extensionIdFromPublicKey(manifest.key) : null;
  return {
    inputPath: packagePath,
    inputBasename: basename(packagePath),
    packageFormat: parsed.format,
    packageSha256,
    packageStoreExtensionId: parsed.extensionId,
    signature: parsed.signature,
    manifestKeyExtensionId: manifestKeyId,
    archiveEntries: [...entries].sort(),
    extensionDir,
    unpackedSha256: await hashDirectory(extensionDir),
    manifest,
    manifestSha256: sha256(manifestRaw),
    async cleanup() {
      await rm(temporaryRoot, { recursive: true, force: true });
    },
  };
}

export async function verifyCurrentPublicCwsAcquisition({
  extensionId,
  version,
  expectedPackageSha256,
  expectedPackageFormat,
  chromeVersion,
  recordedDate,
  fetchImpl = fetch,
  now = () => new Date(),
}) {
  if (!/^[a-p]{32}$/.test(extensionId ?? '')) {
    throw new Error('CWS acquisition requires a valid extension id');
  }
  if (!/^[a-f0-9]{64}$/.test(expectedPackageSha256 ?? '')) {
    throw new Error('CWS acquisition requires the expected package SHA-256');
  }
  if (!['crx2', 'crx3'].includes(expectedPackageFormat)) {
    throw new Error('CWS acquisition requires a signed CRX package format');
  }
  if (typeof version !== 'string' || version.trim() === '') {
    throw new Error('CWS acquisition requires the exact manifest version');
  }
  if (typeof chromeVersion !== 'string' || chromeVersion.trim() === '') {
    throw new Error('CWS acquisition requires the Chrome version');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(recordedDate ?? '')) {
    throw new Error('CWS acquisition requires an ISO recorded date');
  }
  const requestUrl = new URL('https://clients2.google.com/service/update2/crx');
  requestUrl.searchParams.set('response', 'redirect');
  requestUrl.searchParams.set('prodversion', chromeVersion);
  requestUrl.searchParams.set('acceptformat', 'crx2,crx3');
  requestUrl.searchParams.set('x', `id=${extensionId}&uc`);
  const response = await fetchImpl(requestUrl, {
    redirect: 'follow',
    cache: 'no-store',
  });
  if (!response?.ok || response.status !== 200) {
    throw new Error(`Authoritative CWS acquisition returned HTTP ${response?.status ?? 'unknown'}`);
  }
  const finalUrl = new URL(response.url);
  if (
    finalUrl.protocol !== 'https:' ||
    !['clients2.google.com', 'clients2.googleusercontent.com'].includes(finalUrl.hostname)
  ) {
    throw new Error(`CWS acquisition ended at an untrusted origin: ${finalUrl.origin}`);
  }
  const contentType = response.headers.get('content-type')?.split(';')[0].trim() ?? null;
  if (!['application/x-chrome-extension', 'application/octet-stream'].includes(contentType)) {
    throw new Error(`CWS acquisition returned an unexpected content type: ${contentType}`);
  }
  const packageBytes = Buffer.from(await response.arrayBuffer());
  const packageSha256 = sha256(packageBytes);
  if (packageSha256 !== expectedPackageSha256) {
    throw new Error(
      `CWS current-public package SHA-256 ${packageSha256} does not match supplied package ${expectedPackageSha256}`,
    );
  }
  const inspected = inspectExtensionPackageBytes(packageBytes);
  if (
    inspected.extensionId !== extensionId ||
    inspected.format !== expectedPackageFormat ||
    inspected.signature.verified !== true
  ) {
    throw new Error(
      'CWS current-public package identity/signature does not match the supplied package',
    );
  }
  const retrievedAt = now().toISOString();
  if (retrievedAt.slice(0, 10) !== recordedDate) {
    throw new Error(
      `CWS acquisition UTC date ${retrievedAt.slice(0, 10)} does not match recorded date ${recordedDate}`,
    );
  }
  return {
    schemaVersion: '1.0.0',
    evidenceType: 'chrome-web-store-current-public-acquisition',
    sourceAuthority: 'chrome-web-store-update-service',
    recordedDate,
    retrievedAt,
    requestUrl: requestUrl.href,
    finalUrl: finalUrl.href,
    responseStatus: response.status,
    responseHeaders: {
      contentType,
      etag: response.headers.get('etag'),
      lastModified: response.headers.get('last-modified'),
    },
    extensionId,
    version,
    packageSha256,
    packageFormat: inspected.format,
    signature: inspected.signature,
  };
}

export async function runSetupDriver({
  driverInput,
  context,
  extensionId,
  manifest,
  activationMode,
  accessTier,
}) {
  const driverPath = await realpath(resolve(driverInput));
  const driverRepositoryPath = relativePath(REPOSITORY_ROOT, driverPath);
  if (driverRepositoryPath === null) {
    throw new Error('Setup driver must be a versioned repository file');
  }
  const driverRaw = await readFile(driverPath);
  const driverSha256 = sha256(driverRaw);
  const module = await import(`${pathToFileURL(driverPath).href}?sha256=${driverSha256}`);
  if (typeof module.driverId !== 'string' || module.driverId.trim() === '') {
    throw new Error('Setup driver must export a non-empty driverId');
  }
  if (typeof module.configureExtension !== 'function') {
    throw new Error('Setup driver must export configureExtension(context)');
  }
  if (module.activationMode !== activationMode || module.accessTier !== accessTier) {
    throw new Error(
      `Setup driver declares ${module.activationMode}/${module.accessTier}, not ${activationMode}/${accessTier}`,
    );
  }
  const measurement = normalizeMeasurementContract(module.measurement);
  const setupOutboundOrigins = new Set();
  const onRequest = (request) => {
    try {
      const parsed = new URL(request.url());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        setupOutboundOrigins.add(parsed.origin);
      }
    } catch {
      // Ignore non-URL browser targets.
    }
  };
  context.on('request', onRequest);
  let result;
  try {
    result = await module.configureExtension({ context, extensionId, manifest });
  } finally {
    context.off('request', onRequest);
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('Setup driver must return an object');
  }
  if (result.runtimeReady !== true) {
    throw new Error(`Setup driver did not prove runtime readiness: ${result.readinessProof ?? ''}`);
  }
  if (typeof result.readinessProof !== 'string' || result.readinessProof.trim() === '') {
    throw new Error('Setup driver must return a non-empty readinessProof');
  }
  if (
    !Array.isArray(result.qualifiers) ||
    result.qualifiers.length === 0 ||
    result.qualifiers.some((value) => typeof value !== 'string' || value.trim() === '')
  ) {
    throw new Error('Setup driver must return non-empty qualifiers');
  }
  const evidence = {
    ...(result.evidence ?? {}),
    setupOutboundOrigins: [...setupOutboundOrigins].sort(),
  };
  return {
    driver: { id: module.driverId, path: driverRepositoryPath, sha256: driverSha256 },
    runtimeReady: true,
    readinessProof: result.readinessProof,
    qualifiers: result.qualifiers,
    measurement: {
      mode: measurement.mode,
      selector: measurement.selector,
      readinessSelector: measurement.readinessSelector,
      readinessSelectorsByClient: measurement.readinessSelectorsByClient,
      requirePositiveCalibration: measurement.requirePositiveCalibration,
    },
    evidence,
    evidenceSha256: sha256(stableJson(evidence)),
  };
}

/**
 * Normalize the hash-bound page-visible detection contract exported by a
 * setup driver. A driver may require one readiness selector everywhere, or
 * provide an exact per-client map. A null per-client value means that client
 * has no DOM-readiness prerequisite; selector fingerprinting and positive
 * calibration remain enabled and are not silently downgraded.
 */
export function normalizeMeasurementContract(input) {
  const measurement = input ?? {
    mode: 'not-assessed',
    selector: null,
    readinessSelector: null,
    readinessSelectorsByClient: null,
    requirePositiveCalibration: false,
  };
  const allowedKeys = new Set([
    'mode',
    'selector',
    'readinessSelector',
    'readinessSelectorsByClient',
    'requirePositiveCalibration',
  ]);
  if (
    !measurement ||
    typeof measurement !== 'object' ||
    Array.isArray(measurement) ||
    Object.keys(measurement).some((key) => !allowedKeys.has(key))
  ) {
    throw new Error('Setup driver exports an invalid measurement contract');
  }
  const readinessSelector = measurement.readinessSelector ?? null;
  const readinessSelectorsByClient = measurement.readinessSelectorsByClient ?? null;
  const perClientValid =
    readinessSelectorsByClient === null ||
    (typeof readinessSelectorsByClient === 'object' &&
      !Array.isArray(readinessSelectorsByClient) &&
      Object.keys(readinessSelectorsByClient).length > 0 &&
      Object.entries(readinessSelectorsByClient).every(
        ([clientId, selector]) =>
          /^[a-z][a-z0-9-]*$/.test(clientId) &&
          (selector === null || (typeof selector === 'string' && selector.trim() !== '')),
      ));
  if (
    !['selector-fingerprint', 'not-assessed'].includes(measurement.mode) ||
    (measurement.mode === 'selector-fingerprint' &&
      (typeof measurement.selector !== 'string' || measurement.selector.trim() === '')) ||
    (measurement.mode === 'not-assessed' && measurement.selector !== null) ||
    (readinessSelector !== null &&
      (typeof readinessSelector !== 'string' || readinessSelector.trim() === '')) ||
    !perClientValid ||
    (readinessSelector !== null && readinessSelectorsByClient !== null) ||
    (measurement.mode === 'not-assessed' && readinessSelectorsByClient !== null) ||
    typeof measurement.requirePositiveCalibration !== 'boolean' ||
    (measurement.mode === 'not-assessed' && measurement.requirePositiveCalibration)
  ) {
    throw new Error('Setup driver exports an invalid measurement contract');
  }
  return {
    mode: measurement.mode,
    selector: measurement.selector,
    readinessSelector,
    readinessSelectorsByClient:
      readinessSelectorsByClient === null
        ? null
        : Object.fromEntries(
            Object.entries(readinessSelectorsByClient).sort(([left], [right]) =>
              left.localeCompare(right),
            ),
          ),
    requirePositiveCalibration: measurement.requirePositiveCalibration,
  };
}

/** Fail before probing if a per-client contract omits or invents a client. */
export function assertMeasurementClientRoster(measurement, clientIds) {
  const selectors = measurement.readinessSelectorsByClient;
  if (selectors === null) return;
  const expected = [...new Set(clientIds)].sort();
  const actual = Object.keys(selectors).sort();
  if (
    expected.length !== clientIds.length ||
    expected.length !== actual.length ||
    expected.some((clientId, index) => clientId !== actual[index])
  ) {
    throw new Error(
      `Setup driver readiness client roster must exactly match: ${expected.join(', ')}`,
    );
  }
}

/** Resolve the required DOM-readiness selector for one locked client. */
export function readinessSelectorForClient(measurement, clientId) {
  const selectors = measurement.readinessSelectorsByClient;
  if (selectors === null) return measurement.readinessSelector;
  if (!Object.hasOwn(selectors, clientId)) {
    throw new Error(`Setup driver has no readiness contract for ${clientId}`);
  }
  return selectors[clientId];
}

function relativePath(root, target) {
  const rootUrl = new URL(`file://${root.endsWith('/') ? root : `${root}/`}`);
  const targetUrl = new URL(`file://${target}`);
  if (!targetUrl.href.startsWith(rootUrl.href)) return null;
  return decodeURIComponent(targetUrl.href.slice(rootUrl.href.length));
}

export async function discoverExecutedExtensionId(context, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  let ids = [];
  do {
    ids = await extensionTargetIds(context);
    if (ids.length === 1) return ids[0];
    if (ids.length > 1)
      throw new Error(`Multiple extension runtime ids observed: ${ids.join(', ')}`);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  } while (Date.now() < deadline);
  return null;
}

async function extensionTargetIds(context) {
  const page = await context.newPage();
  try {
    const session = await context.newCDPSession(page);
    const { targetInfos } = await session.send('Target.getTargets');
    return [
      ...new Set(
        targetInfos
          .map((target) => target.url.match(/^chrome-extension:\/\/([a-p]{32})(?:\/|$)/)?.[1])
          .filter(Boolean),
      ),
    ].sort();
  } finally {
    await page.close().catch(() => {});
  }
}

async function hashDirectory(root) {
  const digest = createHash('sha256');
  async function visit(directory, prefix = '') {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = resolve(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`Symlinks are not accepted in extension packages: ${relativePath}`);
      }
      if (entry.isDirectory()) {
        await visit(absolutePath, relativePath);
      } else if (entry.isFile()) {
        const metadata = await stat(absolutePath);
        const bytes = await readFile(absolutePath);
        digest
          .update(relativePath)
          .update('\0')
          .update(String(metadata.size))
          .update('\0')
          .update(bytes);
      } else {
        throw new Error(`Unsupported extension package entry: ${relativePath}`);
      }
    }
  }
  await visit(root);
  return digest.digest('hex');
}

export function inspectExtensionPackageBytes(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (isZipAt(bytes, 0)) {
    return {
      format: 'zip',
      zipBytes: bytes,
      extensionId: null,
      signature: { verified: false, algorithm: null, publicKeySha256: null },
    };
  }
  if (bytes.subarray(0, 4).toString('ascii') !== 'Cr24' || bytes.length < 12) {
    throw new Error('Package must be a ZIP, CRX2 or CRX3 archive');
  }
  const version = bytes.readUInt32LE(4);
  if (version === 2) {
    if (bytes.length < 16) throw new Error('Truncated CRX2 header');
    const publicKeyLength = bytes.readUInt32LE(8);
    const signatureLength = bytes.readUInt32LE(12);
    const zipOffset = 16 + publicKeyLength + signatureLength;
    if (
      publicKeyLength === 0 ||
      signatureLength === 0 ||
      zipOffset > bytes.length ||
      zipOffset < 16
    ) {
      throw new Error('CRX2 header key/signature lengths are invalid');
    }
    if (!isZipAt(bytes, zipOffset)) throw new Error('CRX2 ZIP payload is missing');
    const publicKey = bytes.subarray(16, 16 + publicKeyLength);
    const signature = bytes.subarray(16 + publicKeyLength, zipOffset);
    const zipBytes = bytes.subarray(zipOffset);
    const key = parseSpkiPublicKey(publicKey, 'rsa', 'CRX2');
    if (!verifySignature('RSA-SHA1', zipBytes, key, signature)) {
      throw new Error('CRX2 signature verification failed');
    }
    const publicKeySha256 = sha256(publicKey);
    return {
      format: 'crx2',
      zipBytes,
      extensionId: extensionIdFromBytes(
        createHash('sha256').update(publicKey).digest().subarray(0, 16),
      ),
      signature: {
        verified: true,
        algorithm: 'rsa-pkcs1-sha1',
        publicKeySha256,
      },
    };
  }
  if (version === 3) {
    const headerLength = bytes.readUInt32LE(8);
    const headerEnd = 12 + headerLength;
    if (headerLength === 0 || headerLength > 16 * 1024 * 1024) {
      throw new Error('CRX3 header length is invalid');
    }
    if (headerEnd > bytes.length || headerEnd < 12 || !isZipAt(bytes, headerEnd)) {
      throw new Error('CRX3 ZIP payload is missing');
    }
    const header = bytes.subarray(12, headerEnd);
    if (containsBytes(header, Buffer.from([0x50, 0x4b, 0x05, 0x06]))) {
      throw new Error('CRX3 header contains a ZIP end-of-directory marker');
    }
    if (containsBytes(header, Buffer.from([0x50, 0x4b, 0x06, 0x07]))) {
      throw new Error('CRX3 header contains a ZIP64 end-of-directory marker');
    }
    const zipBytes = bytes.subarray(headerEnd);
    const verified = verifyCrx3Header(header, zipBytes);
    return {
      format: 'crx3',
      zipBytes,
      extensionId: verified.extensionId,
      signature: verified.signature,
    };
  }
  throw new Error(`Unsupported CRX version ${version}`);
}

function verifyCrx3Header(header, zipBytes) {
  const headerFields = protobufFields(header);
  const signedHeaders = headerFields.filter((field) => field.number === 10_000);
  if (signedHeaders.length !== 1) {
    throw new Error('CRX3 must contain exactly one signed_header_data field');
  }
  const signedHeader = signedHeaders[0].bytes;
  const crxIdFields = protobufFields(signedHeader).filter((field) => field.number === 1);
  if (crxIdFields.length !== 1 || crxIdFields[0].bytes.length !== 16) {
    throw new Error('CRX3 signed header must contain exactly one 16-byte crx_id');
  }
  const crxId = crxIdFields[0].bytes;
  const extensionId = extensionIdFromBytes(crxId);
  const signedHeaderLength = Buffer.alloc(4);
  signedHeaderLength.writeUInt32LE(signedHeader.length);
  const signedBytes = Buffer.concat([
    Buffer.from('CRX3 SignedData\0', 'utf8'),
    signedHeaderLength,
    signedHeader,
    zipBytes,
  ]);
  const proofs = headerFields
    .filter((field) => field.number === 2 || field.number === 3)
    .map((field) => ({
      algorithm: field.number === 2 ? 'rsa-pkcs1-sha256' : 'ecdsa-p256-sha256',
      keyType: field.number === 2 ? 'rsa' : 'ec',
      bytes: field.bytes,
    }));
  if (proofs.length === 0) {
    throw new Error('CRX3 has no asymmetric signature proof');
  }
  let developerProof = null;
  for (const proof of proofs) {
    const proofFields = protobufFields(proof.bytes);
    const publicKeys = proofFields.filter((field) => field.number === 1);
    const signatures = proofFields.filter((field) => field.number === 2);
    if (
      publicKeys.length !== 1 ||
      signatures.length !== 1 ||
      publicKeys[0].bytes.length === 0 ||
      signatures[0].bytes.length === 0
    ) {
      throw new Error('CRX3 signature proof is malformed');
    }
    const publicKey = publicKeys[0].bytes;
    const signature = signatures[0].bytes;
    const key = parseSpkiPublicKey(publicKey, proof.keyType, 'CRX3');
    if (proof.keyType === 'ec' && key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new Error('CRX3 ECDSA proof must use the NIST P-256 curve');
    }
    if (!verifySignature('sha256', signedBytes, key, signature)) {
      throw new Error('CRX3 signature verification failed');
    }
    const publicKeySha256 = sha256(publicKey);
    if (Buffer.from(publicKeySha256, 'hex').subarray(0, 16).equals(crxId)) {
      developerProof = { algorithm: proof.algorithm, publicKeySha256 };
    }
  }
  if (developerProof === null) {
    throw new Error('CRX3 has no verified developer proof matching crx_id');
  }
  return {
    extensionId,
    signature: {
      verified: true,
      algorithm: developerProof.algorithm,
      publicKeySha256: developerProof.publicKeySha256,
    },
  };
}

function parseSpkiPublicKey(bytes, expectedType, label) {
  let key;
  try {
    key = createPublicKey({ key: bytes, format: 'der', type: 'spki' });
  } catch (error) {
    throw new Error(`${label} public key is not valid DER SPKI: ${error.message}`);
  }
  if (key.asymmetricKeyType !== expectedType) {
    throw new Error(`${label} public key type does not match its proof algorithm`);
  }
  return key;
}

function containsBytes(haystack, needle) {
  return haystack.indexOf(needle) !== -1;
}

function protobufFields(bytes) {
  const fields = [];
  let offset = 0;
  while (offset < bytes.length) {
    const key = readVarint(bytes, offset);
    offset = key.offset;
    const number = Number(key.value >> 3n);
    const wireType = Number(key.value & 7n);
    if (wireType === 2) {
      const length = readVarint(bytes, offset);
      offset = length.offset;
      const end = offset + Number(length.value);
      if (end > bytes.length) throw new Error('Truncated CRX3 protobuf field');
      fields.push({ number, bytes: bytes.subarray(offset, end) });
      offset = end;
    } else if (wireType === 0) {
      offset = readVarint(bytes, offset).offset;
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      throw new Error(`Unsupported CRX3 protobuf wire type ${wireType}`);
    }
    if (offset > bytes.length) throw new Error('Truncated CRX3 protobuf value');
  }
  return fields;
}

function readVarint(bytes, start) {
  let value = 0n;
  let shift = 0n;
  let offset = start;
  while (offset < bytes.length && shift <= 63n) {
    const byte = bytes[offset];
    offset += 1;
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value, offset };
    shift += 7n;
  }
  throw new Error('Invalid protobuf varint');
}

function extensionIdFromPublicKey(base64) {
  const bytes = Buffer.from(base64, 'base64');
  return extensionIdFromBytes(createHash('sha256').update(bytes).digest().subarray(0, 16));
}

function extensionIdFromBytes(bytes) {
  return [...bytes]
    .flatMap((byte) => [byte >> 4, byte & 0x0f])
    .map((nibble) => String.fromCharCode('a'.charCodeAt(0) + nibble))
    .join('');
}

function isZipAt(bytes, offset) {
  return bytes.length >= offset + 4 && bytes.readUInt32LE(offset) === 0x04034b50;
}
