/**
 * Validate and submit an immutable Mailshade release to the existing Chrome
 * Web Store item.
 *
 * The input is the artifact produced by `.github/workflows/release.yml`:
 *
 *   .output/mailshade-X.Y.Z-chrome.zip
 *   .output/SHA256SUMS
 *
 * The release ZIP filename, packed manifest, checksum, and immutable Git tag
 * must all identify the same version. HEAD must equal that tag and the
 * worktree must be clean. The tag is rebuilt in an isolated worktree and its
 * logical ZIP payload must match the candidate byte-for-byte per entry.
 * Canonical store copy/assets are checked before any OAuth or Chrome Web Store
 * request is made.
 *
 * Usage (Node 22.6+ can execute this file without an extra runtime):
 *
 *   node --experimental-strip-types scripts/release/cws-submit.ts \
 *     --dry-run .output/mailshade-X.Y.Z-chrome.zip
 *
 *   set -a; source .env.local; set +a
 *   node --experimental-strip-types scripts/release/cws-submit.ts \
 *     --upload-only .output/mailshade-X.Y.Z-chrome.zip
 *
 * Options:
 *   --dry-run             Run every local gate, write a JSON report, no network.
 *   --upload-only         Upload and verify the package; never submit for review.
 *   --publish-only        Submit a previously uploaded receipt for review.
 *   --tag vX.Y.Z          Override the tag inferred from the ZIP filename.
 *   --checksum PATH       Override the adjacent SHA256SUMS file.
 *   --report PATH         Override the dry-run JSON report path.
 *   --receipt PATH        Upload receipt path shared between the two live phases.
 *   --help                Print usage.
 *
 * Live-only environment:
 *   CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN, CWS_PUBLISHER_ID
 *   CWS_EXTENSION_ID must equal MAILSHADE_CWS_ITEM_ID below.
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '../..');

export const MAILSHADE_CWS_ITEM_ID = 'opdjbaphkkfkngiaafcdaommanebfamn';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CWS_API_ORIGIN = 'https://chromewebstore.googleapis.com';
const STORE_CHECK_SCRIPT = 'scripts/check-store-listing.mjs';
const METADATA_CHECK_SCRIPT = 'scripts/check-cws-metadata-contract.mjs';
const DEFAULT_REPORT_PATH = path.join(ROOT, '.output', 'cws-submit-dry-run.json');
const DEFAULT_RECEIPT_PATH = path.join(ROOT, '.output', 'cws-upload-receipt.json');
const LOG_PATH = process.env.CWS_LOG_PATH
  ? path.resolve(ROOT, process.env.CWS_LOG_PATH)
  : path.join(ROOT, '.output', 'cws-submit.log');

const CANONICAL_STORE_FILES = [
  'marketing/store/store-listing.md',
  'marketing/store/privacy-practices.md',
  'docs/permissions-justification.md',
  'docs/CWS-LISTING-PASTE.md',
  'marketing/store/icon-44.png',
  'marketing/store/icon-128.png',
  'marketing/store/icon-150.png',
  'marketing/store/icon-300.png',
  'marketing/store/icon-512.png',
  'marketing/store/screenshots/popup.png',
  'marketing/store/screenshots/report.png',
  'marketing/store/screenshots/eye-icons-gmail.png',
  'marketing/store/screenshots/link-warning.png',
  'marketing/store/screenshots/onboarding.png',
  'marketing/store/promo-small.png',
  'marketing/store/promo-marquee.png',
] as const;

const OPTIONAL_STORE_FILES = ['marketing/store/promo.mp4'] as const;

const STALE_CANONICAL_CLAIMS = [
  /nothing leaves your machine/i,
  /zero host permissions/i,
  /IP-hiding proxy/i,
  /\{\{repo_url\}\}/i,
  /github\.com\/mailshade\/mailshade/i,
  /UI\/content/i,
  /(?:never|does not)\s+(?:read|reads|inspect|inspects)[^.]{0,80}\bsubject\b/i,
  /declarativeNetRequestWithHostAccess/i,
  /(?:versus|vs\.)\s+(?:Ugly Email|PixelBlock|Trocker|Gblock)/i,
  /built by a small team who got tired/i,
] as const;

interface PackageJson {
  name?: unknown;
  version?: unknown;
}

interface PackedManifest {
  name?: unknown;
  version?: unknown;
  manifest_version?: unknown;
}

interface CliOptions {
  dryRun: boolean;
  uploadOnly: boolean;
  publishOnly: boolean;
  help: boolean;
  zipPath?: string;
  tag?: string;
  checksumPath?: string;
  reportPath?: string;
  receiptPath?: string;
}

interface StoreCheckResult {
  passed: boolean;
  summary: string;
  fileSha256: Record<string, string>;
}

interface MetadataCheckResult {
  passed: boolean;
  summary: string;
}

export interface PreflightOptions {
  root?: string;
  zipPath: string;
  tag?: string;
  checksumPath?: string;
  live?: boolean;
  now?: () => Date;
}

export interface PreflightReport {
  schema_version: 2;
  product: 'Mailshade';
  mode: 'dry-run' | 'live';
  validated_at: string;
  ok: boolean;
  errors: string[];
  target_item_id: typeof MAILSHADE_CWS_ITEM_ID;
  release: {
    tag: string;
    tag_commit: string | null;
    head_commit: string | null;
    head_matches_tag: boolean;
    worktree_clean: boolean;
    version: string | null;
    zip_path: string;
    zip_bytes: number;
    zip_sha256: string | null;
    checksum_path: string;
    checksum_verified: boolean;
    manifest_name: string | null;
    manifest_version: string | null;
    manifest_version_number: number | null;
    provenance: {
      attempted: boolean;
      verified: boolean;
      method: 'rebuild-tag-and-compare-logical-zip';
      candidate_content_sha256: string | null;
      reproduced_content_sha256: string | null;
      reproduced_zip_sha256: string | null;
      files_compared: number;
      uncompressed_bytes_compared: number;
    };
  };
  canonical_store: {
    check_script: typeof STORE_CHECK_SCRIPT;
    passed: boolean;
    summary: string;
    file_sha256: Record<string, string>;
  };
  cws_metadata_contract: {
    check_script: typeof METADATA_CHECK_SCRIPT;
    passed: boolean;
    summary: string;
    candidate_zip_verified: boolean;
    remote_dashboard_verified: false;
  };
  live_environment: {
    target_id_configured: boolean;
    target_id_matches: boolean | null;
    oauth_client_id_present: boolean;
    oauth_client_secret_present: boolean;
    oauth_refresh_token_present: boolean;
    publisher_id_present: boolean;
  };
  network_requests_made: false;
}

type CwsUploadState =
  | 'UPLOAD_STATE_UNSPECIFIED'
  | 'SUCCEEDED'
  | 'IN_PROGRESS'
  | 'UPLOAD_IN_PROGRESS'
  | 'FAILED'
  | 'NOT_FOUND';

interface CwsUploadResponse {
  name?: string;
  itemId?: string;
  uploadState?: CwsUploadState;
  crxVersion?: string;
}

type CwsItemState =
  | 'ITEM_STATE_UNSPECIFIED'
  | 'PENDING_REVIEW'
  | 'STAGED'
  | 'PUBLISHED'
  | 'PUBLISHED_TO_TESTERS'
  | 'REJECTED'
  | 'CANCELLED';

interface CwsRevisionStatus {
  state?: CwsItemState;
  distributionChannels?: Array<{
    deployPercentage?: number;
    crxVersion?: string;
  }>;
}

export interface CwsStatusResponse {
  name?: string;
  itemId?: string;
  publishedItemRevisionStatus?: CwsRevisionStatus;
  submittedItemRevisionStatus?: CwsRevisionStatus;
  lastAsyncUploadState?: CwsUploadState;
  takenDown?: boolean;
  warned?: boolean;
}

export type CwsUploadVerification = 'synchronous-response' | 'asynchronous-status';

interface CwsUploadReceipt {
  schema_version: 2;
  item_id: typeof MAILSHADE_CWS_ITEM_ID;
  tag: string;
  commit: string;
  version: string;
  zip_sha256: string;
  zip_content_sha256: string;
  upload_state: 'SUCCEEDED';
  crx_version: string;
  upload_verification: CwsUploadVerification;
  server_crx_version: string | null;
  uploaded_at: string;
}

interface PublishResponse {
  name?: string;
  itemId?: string;
  state?: CwsItemState;
  warningInfo?: {
    warnings?: Array<{ reason?: string; description?: string }>;
  };
}

interface CwsUrls {
  upload: string;
  status: string;
  publish: string;
}

function usage(): string {
  return [
    'Usage:',
    '  node --experimental-strip-types scripts/release/cws-submit.ts --dry-run [options] [zip]',
    '  node --experimental-strip-types scripts/release/cws-submit.ts --upload-only [options] [zip]',
    '  node --experimental-strip-types scripts/release/cws-submit.ts --publish-only [options] [zip]',
    '',
    'Options:',
    '  --dry-run          Validate locally; never authenticate, upload, or publish',
    '  --upload-only      Upload and verify the package; never publish',
    '  --publish-only     Publish only after validating an upload receipt',
    '  --tag vX.Y.Z       Release tag (default: inferred from ZIP filename)',
    '  --checksum PATH    Checksum file (default: SHA256SUMS beside ZIP)',
    '  --report PATH      Dry-run report (default: .output/cws-submit-dry-run.json)',
    '  --receipt PATH     Phase receipt (default: .output/cws-upload-receipt.json)',
    '  --help             Show this help',
    '',
    'Live environment:',
    `  CWS_EXTENSION_ID=${MAILSHADE_CWS_ITEM_ID}`,
    '  CWS_PUBLISHER_ID, CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN',
  ].join('\n');
}

function readOptionValue(argv: string[], index: number, flag: string): [string, number] {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`${flag} requires a value`);
  }
  return [value, index + 1];
}

export function parseArgv(argv: string[]): CliOptions {
  const result: CliOptions = {
    dryRun: false,
    uploadOnly: false,
    publishOnly: false,
    help: false,
  };
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--dry-run') {
      result.dryRun = true;
    } else if (arg === '--upload-only') {
      result.uploadOnly = true;
    } else if (arg === '--publish-only') {
      result.publishOnly = true;
    } else if (arg === '--help' || arg === '-h') {
      result.help = true;
    } else if (arg === '--tag') {
      const [value, nextIndex] = readOptionValue(argv, i, '--tag');
      result.tag = value;
      i = nextIndex;
    } else if (arg.startsWith('--tag=')) {
      result.tag = arg.slice('--tag='.length);
    } else if (arg === '--checksum') {
      const [value, nextIndex] = readOptionValue(argv, i, '--checksum');
      result.checksumPath = value;
      i = nextIndex;
    } else if (arg.startsWith('--checksum=')) {
      result.checksumPath = arg.slice('--checksum='.length);
    } else if (arg === '--report') {
      const [value, nextIndex] = readOptionValue(argv, i, '--report');
      result.reportPath = value;
      i = nextIndex;
    } else if (arg.startsWith('--report=')) {
      result.reportPath = arg.slice('--report='.length);
    } else if (arg === '--receipt') {
      const [value, nextIndex] = readOptionValue(argv, i, '--receipt');
      result.receiptPath = value;
      i = nextIndex;
    } else if (arg.startsWith('--receipt=')) {
      result.receiptPath = arg.slice('--receipt='.length);
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  const phases = [result.dryRun, result.uploadOnly, result.publishOnly].filter(Boolean).length;
  if (!result.help && phases !== 1) {
    throw new Error('choose exactly one phase: --dry-run, --upload-only, or --publish-only');
  }

  if (positional.length > 1) {
    throw new Error(`expected at most one ZIP path, received ${positional.length}`);
  }
  if (positional[0]) result.zipPath = positional[0];
  return result;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing required environment variable ${name}`);
  return value;
}

function envPresent(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function displayPath(root: string, filePath: string): string {
  const relative = path.relative(root, filePath);
  return relative && !relative.startsWith('..') ? relative : filePath;
}

function commandOutput(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const candidate = error as Error & { stdout?: string | Buffer; stderr?: string | Buffer };
  const stdout = candidate.stdout?.toString().trim() ?? '';
  const stderr = candidate.stderr?.toString().trim() ?? '';
  return [stdout, stderr, error.message].filter(Boolean).join('\n').slice(-4_000);
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  }).trim();
}

interface ZipContentFingerprint {
  sha256: string;
  fileCount: number;
  uncompressedBytes: number;
}

const MAX_ZIP_ENTRIES = 5_000;
const MAX_UNCOMPRESSED_ZIP_BYTES = 64 * 1024 * 1024;

/**
 * Hash the logical extension payload rather than ZIP container metadata. ZIP
 * timestamps and compression output may differ between machines; Chrome sees
 * entry paths and uncompressed bytes. Conservative path validation also makes
 * `unzip -p` an exact-name read instead of a wildcard expansion.
 */
export function fingerprintLogicalZip(zipPath: string): ZipContentFingerprint {
  execFileSync('unzip', ['-tqq', zipPath], { stdio: 'pipe', maxBuffer: 4 * 1024 * 1024 });
  const names = execFileSync('unzip', ['-Z1', zipPath], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  })
    .split(/\r?\n/)
    .filter(Boolean);

  if (names.length === 0) throw new Error('release ZIP contains no entries');
  if (names.length > MAX_ZIP_ENTRIES) {
    throw new Error(`release ZIP has ${names.length} entries; limit is ${MAX_ZIP_ENTRIES}`);
  }

  const seen = new Set<string>();
  const seenLogicalPaths = new Set<string>();
  const seenCaseFolded = new Set<string>();
  const records: string[] = [];
  let fileCount = 0;
  let uncompressedBytes = 0;

  for (const name of names) {
    const normalized = name.endsWith('/') ? name.slice(0, -1) : name;
    const segments = normalized.split('/');
    if (
      normalized.length === 0 ||
      normalized.startsWith('/') ||
      name.includes('\\') ||
      !/^[A-Za-z0-9_./@+-]+\/?$/.test(name) ||
      segments.some((segment) => segment === '' || segment === '.' || segment === '..')
    ) {
      throw new Error(`release ZIP contains unsafe or non-canonical entry path: ${name}`);
    }
    if (seen.has(name)) throw new Error(`release ZIP contains duplicate entry: ${name}`);
    seen.add(name);
    if (seenLogicalPaths.has(normalized)) {
      throw new Error(`release ZIP contains file/directory path collision: ${normalized}`);
    }
    seenLogicalPaths.add(normalized);
    const caseFolded = normalized.toLocaleLowerCase('en-US');
    if (seenCaseFolded.has(caseFolded)) {
      throw new Error(`release ZIP contains case-colliding entry: ${name}`);
    }
    seenCaseFolded.add(caseFolded);

    if (name.endsWith('/')) {
      records.push(`D\0${name}`);
      continue;
    }

    const bytes = execFileSync('unzip', ['-p', zipPath, name], {
      encoding: 'buffer',
      maxBuffer: MAX_UNCOMPRESSED_ZIP_BYTES + 1,
    });
    fileCount += 1;
    uncompressedBytes += bytes.byteLength;
    if (uncompressedBytes > MAX_UNCOMPRESSED_ZIP_BYTES) {
      throw new Error(`release ZIP expands to more than ${MAX_UNCOMPRESSED_ZIP_BYTES} bytes`);
    }
    const entrySha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    records.push(`F\0${name}\0${bytes.byteLength}\0${entrySha256}`);
  }

  records.sort();
  return {
    sha256: crypto.createHash('sha256').update(records.join('\n')).digest('hex'),
    fileCount,
    uncompressedBytes,
  };
}

interface ZipProvenanceResult {
  candidate: ZipContentFingerprint;
  reproduced: ZipContentFingerprint;
  reproducedZipSha256: string;
}

export function reproduceTaggedZip(
  root: string,
  tagCommit: string,
  version: string,
  candidateZipPath: string,
): ZipProvenanceResult {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-cws-provenance-'));
  const checkout = path.join(tempRoot, 'checkout');
  const buildEnv = { ...process.env, CI: 'true' };
  delete buildEnv.NODE_ENV;
  delete buildEnv.NPM_CONFIG_PRODUCTION;
  delete buildEnv.npm_config_production;
  let worktreeAdded = false;
  try {
    execFileSync('git', ['worktree', 'add', '--detach', checkout, tagCommit], {
      cwd: root,
      stdio: 'pipe',
      maxBuffer: 8 * 1024 * 1024,
    });
    worktreeAdded = true;
    // A dry-run is a local provenance check, so never let dependency
    // reconstruction silently reach a package registry. The release workflow
    // warms pnpm's content-addressable store before this isolated rebuild.
    execFileSync('pnpm', ['install', '--frozen-lockfile', '--offline'], {
      cwd: checkout,
      env: buildEnv,
      stdio: 'pipe',
      maxBuffer: 32 * 1024 * 1024,
    });
    execFileSync('pnpm', ['zip'], {
      cwd: checkout,
      env: buildEnv,
      stdio: 'pipe',
      maxBuffer: 32 * 1024 * 1024,
    });

    const reproducedZipPath = path.join(checkout, '.output', `mailshade-${version}-chrome.zip`);
    if (!fs.existsSync(reproducedZipPath)) {
      throw new Error(`tag rebuild did not create .output/mailshade-${version}-chrome.zip`);
    }
    return {
      candidate: fingerprintLogicalZip(candidateZipPath),
      reproduced: fingerprintLogicalZip(reproducedZipPath),
      reproducedZipSha256: sha256File(reproducedZipPath),
    };
  } catch (error) {
    throw new Error(`cannot reproduce ZIP from ${tagCommit}: ${commandOutput(error)}`);
  } finally {
    let pruneWorktrees = false;
    if (worktreeAdded) {
      try {
        execFileSync('git', ['worktree', 'remove', '--force', checkout], {
          cwd: root,
          stdio: 'pipe',
        });
      } catch {
        pruneWorktrees = true;
      }
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
    if (pruneWorktrees) {
      try {
        execFileSync('git', ['worktree', 'prune'], { cwd: root, stdio: 'pipe' });
      } catch {
        // Preserve the original provenance failure.
      }
    }
  }
}

function extractPackedManifest(zipPath: string): PackedManifest {
  const raw = execFileSync('unzip', ['-p', zipPath, 'manifest.json'], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  return JSON.parse(raw) as PackedManifest;
}

function checksumForZip(root: string, checksumPath: string, zipPath: string): string {
  const wantedName = path.basename(zipPath);
  const entries = fs
    .readFileSync(checksumPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => /^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line))
    .filter((entry): entry is RegExpExecArray => entry !== null)
    .filter((entry) => path.basename(entry[2]!) === wantedName);

  if (entries.length !== 1) {
    throw new Error(
      `${displayPath(root, checksumPath)} must contain exactly one checksum for ${wantedName}`,
    );
  }
  return entries[0]![1]!.toLowerCase();
}

function summarizeOutput(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  return lines.slice(-12).join('\n').slice(-4_000);
}

function runCanonicalStoreCheck(root: string, errors: string[]): StoreCheckResult {
  const fileSha256: Record<string, string> = {};
  for (const relative of CANONICAL_STORE_FILES) {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
      errors.push(`canonical store file missing: ${relative}`);
      continue;
    }
    if (fs.statSync(absolute).size === 0) {
      errors.push(`canonical store file is empty: ${relative}`);
      continue;
    }
    fileSha256[relative] = sha256File(absolute);
  }
  for (const relative of OPTIONAL_STORE_FILES) {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute)) continue;
    if (!fs.statSync(absolute).isFile() || fs.statSync(absolute).size === 0) {
      errors.push(`optional store file is empty or invalid: ${relative}`);
      continue;
    }
    fileSha256[relative] = sha256File(absolute);
  }

  for (const relative of [
    'marketing/store/store-listing.md',
    'marketing/store/privacy-practices.md',
    'docs/CWS-LISTING-PASTE.md',
  ]) {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute)) continue;
    const raw = fs.readFileSync(absolute, 'utf8');
    for (const pattern of STALE_CANONICAL_CLAIMS) {
      if (pattern.test(raw)) {
        errors.push(`canonical store copy contains stale claim ${pattern}: ${relative}`);
      }
    }
  }

  const checker = path.join(root, STORE_CHECK_SCRIPT);
  if (!fs.existsSync(checker)) {
    errors.push(`canonical store checker missing: ${STORE_CHECK_SCRIPT}`);
    return { passed: false, summary: 'store checker missing', fileSha256 };
  }

  try {
    const output = execFileSync(process.execPath, [checker], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
    return { passed: true, summary: summarizeOutput(output), fileSha256 };
  } catch (error) {
    const summary = commandOutput(error);
    errors.push(`canonical store check failed:\n${summary}`);
    return { passed: false, summary, fileSha256 };
  }
}

function runCwsMetadataContractCheck(
  root: string,
  zipPath: string,
  version: string | null,
  errors: string[],
): MetadataCheckResult {
  const checker = path.join(root, METADATA_CHECK_SCRIPT);
  if (!fs.existsSync(checker)) {
    errors.push(`CWS metadata checker missing: ${METADATA_CHECK_SCRIPT}`);
    return { passed: false, summary: 'CWS metadata checker missing' };
  }
  if (!version || !fs.existsSync(zipPath)) {
    const summary = 'candidate ZIP/version unavailable for CWS metadata contract';
    errors.push(summary);
    return { passed: false, summary };
  }

  try {
    const output = execFileSync(
      process.execPath,
      [checker, '--zip', zipPath, '--expected-version', version],
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    return { passed: true, summary: summarizeOutput(output) };
  } catch (error) {
    const summary = commandOutput(error);
    errors.push(`CWS metadata contract failed:\n${summary}`);
    return { passed: false, summary };
  }
}

function inferredZipPath(root: string, tag?: string): string {
  let version: string | null = null;
  if (tag) {
    const match = /^v(\d+\.\d+\.\d+)$/.exec(tag);
    if (match) version = match[1]!;
  }
  if (!version) {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as PackageJson;
    if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pkg.version)) {
      throw new Error('package.json has no valid X.Y.Z version');
    }
    version = pkg.version;
  }
  return path.join(root, '.output', `mailshade-${version}-chrome.zip`);
}

export function runPreflight(options: PreflightOptions): PreflightReport {
  const root = options.root ?? ROOT;
  const zipPath = path.resolve(root, options.zipPath);
  const checksumPath = options.checksumPath
    ? path.resolve(root, options.checksumPath)
    : path.join(path.dirname(zipPath), 'SHA256SUMS');
  const live = options.live ?? false;
  const errors: string[] = [];

  const filenameMatch = /^mailshade-(\d+\.\d+\.\d+)-chrome\.zip$/.exec(path.basename(zipPath));
  const version = filenameMatch?.[1] ?? null;
  if (!version) {
    errors.push(
      `release ZIP must be named mailshade-X.Y.Z-chrome.zip; got ${path.basename(zipPath)}`,
    );
  }

  const tag = options.tag ?? (version ? `v${version}` : '(invalid)');
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) errors.push(`invalid release tag: ${tag}`);
  if (version && tag !== `v${version}`) {
    errors.push(`release tag ${tag} does not match ZIP version ${version}`);
  }

  let zipBytes = 0;
  let zipSha256: string | null = null;
  let checksumVerified = false;
  let manifestName: string | null = null;
  let manifestVersion: string | null = null;
  let manifestVersionNumber: number | null = null;

  if (!fs.existsSync(zipPath) || !fs.statSync(zipPath).isFile()) {
    errors.push(`release ZIP not found: ${displayPath(root, zipPath)}`);
  } else {
    zipBytes = fs.statSync(zipPath).size;
    if (zipBytes === 0) errors.push(`release ZIP is empty: ${displayPath(root, zipPath)}`);
    zipSha256 = sha256File(zipPath);

    try {
      const manifest = extractPackedManifest(zipPath);
      manifestName = typeof manifest.name === 'string' ? manifest.name : null;
      manifestVersion = typeof manifest.version === 'string' ? manifest.version : null;
      manifestVersionNumber =
        typeof manifest.manifest_version === 'number' ? manifest.manifest_version : null;
      if (manifestName !== '__MSG_extName__') {
        errors.push(
          `packed manifest name must be __MSG_extName__; got ${manifestName ?? '(missing)'}`,
        );
      }
      if (manifestVersion !== version) {
        errors.push(
          `packed manifest version ${manifestVersion ?? '(missing)'} does not match ZIP version ${version ?? '(invalid)'}`,
        );
      }
      if (manifestVersionNumber !== 3) {
        errors.push(
          `packed manifest_version must be 3; got ${manifestVersionNumber ?? '(missing)'}`,
        );
      }
    } catch (error) {
      errors.push(`cannot read packed manifest.json: ${commandOutput(error)}`);
    }
  }

  if (!fs.existsSync(checksumPath) || !fs.statSync(checksumPath).isFile()) {
    errors.push(`release checksum file not found: ${displayPath(root, checksumPath)}`);
  } else if (zipSha256) {
    try {
      const expected = checksumForZip(root, checksumPath, zipPath);
      checksumVerified = expected === zipSha256;
      if (!checksumVerified) {
        errors.push(
          `SHA-256 mismatch for ${path.basename(zipPath)}: expected ${expected}, got ${zipSha256}`,
        );
      }
    } catch (error) {
      errors.push(commandOutput(error));
    }
  }

  let tagCommit: string | null = null;
  let headCommit: string | null = null;
  let headMatchesTag = false;
  let worktreeClean = false;
  if (/^v\d+\.\d+\.\d+$/.test(tag)) {
    try {
      tagCommit = git(root, ['rev-parse', '--verify', `${tag}^{commit}`]);
      const taggedPackage = JSON.parse(git(root, ['show', `${tag}:package.json`])) as PackageJson;
      if (taggedPackage.name !== 'mailshade') {
        errors.push(`package at ${tag} is not Mailshade`);
      }
      if (taggedPackage.version !== version) {
        errors.push(
          `package.json at ${tag} has version ${String(taggedPackage.version)}, expected ${version ?? '(invalid)'}`,
        );
      }
      const changelog = git(root, ['show', `${tag}:CHANGELOG.md`]);
      if (!changelog.includes(`## [${tag}]`)) {
        errors.push(`CHANGELOG.md at ${tag} has no ## [${tag}] release section`);
      }
    } catch (error) {
      errors.push(`cannot verify immutable release tag ${tag}: ${commandOutput(error)}`);
    }
  }

  const storeCheck = runCanonicalStoreCheck(root, errors);
  const metadataCheck = runCwsMetadataContractCheck(root, zipPath, version, errors);
  try {
    headCommit = git(root, ['rev-parse', '--verify', 'HEAD^{commit}']);
    headMatchesTag = tagCommit !== null && headCommit === tagCommit;
    if (!headMatchesTag) {
      errors.push(
        `HEAD ${headCommit} does not equal immutable tag commit ${tagCommit ?? '(unresolved)'}`,
      );
    }

    const status = git(root, ['status', '--porcelain=v1', '--untracked-files=all']);
    worktreeClean = status.length === 0;
    if (!worktreeClean) {
      const dirtyEntries = status.split(/\r?\n/).slice(0, 20);
      const omitted = status.split(/\r?\n/).length - dirtyEntries.length;
      errors.push(
        `release worktree is not clean:\n${dirtyEntries.join('\n')}${omitted > 0 ? `\n... ${omitted} more` : ''}`,
      );
    }
  } catch (error) {
    errors.push(`cannot verify release worktree identity: ${commandOutput(error)}`);
  }

  let provenanceAttempted = false;
  let provenanceVerified = false;
  let candidateContentSha256: string | null = null;
  let reproducedContentSha256: string | null = null;
  let reproducedZipSha256: string | null = null;
  let filesCompared = 0;
  let uncompressedBytesCompared = 0;
  if (
    errors.length === 0 &&
    tagCommit !== null &&
    version !== null &&
    zipSha256 !== null &&
    checksumVerified
  ) {
    provenanceAttempted = true;
    try {
      const provenance = reproduceTaggedZip(root, tagCommit, version, zipPath);
      candidateContentSha256 = provenance.candidate.sha256;
      reproducedContentSha256 = provenance.reproduced.sha256;
      reproducedZipSha256 = provenance.reproducedZipSha256;
      filesCompared = provenance.candidate.fileCount;
      uncompressedBytesCompared = provenance.candidate.uncompressedBytes;
      provenanceVerified =
        provenance.candidate.sha256 === provenance.reproduced.sha256 &&
        provenance.candidate.fileCount === provenance.reproduced.fileCount &&
        provenance.candidate.uncompressedBytes === provenance.reproduced.uncompressedBytes;
      if (!provenanceVerified) {
        errors.push(
          [
            'release ZIP logical contents do not match a clean rebuild of the immutable tag',
            `candidate=${provenance.candidate.sha256} (${provenance.candidate.fileCount} files, ${provenance.candidate.uncompressedBytes} bytes)`,
            `reproduced=${provenance.reproduced.sha256} (${provenance.reproduced.fileCount} files, ${provenance.reproduced.uncompressedBytes} bytes)`,
          ].join('; '),
        );
      }
    } catch (error) {
      errors.push(commandOutput(error));
    }
  }

  const configuredTarget = process.env.CWS_EXTENSION_ID?.trim() || null;
  const targetMatches = configuredTarget ? configuredTarget === MAILSHADE_CWS_ITEM_ID : null;
  if (configuredTarget && !targetMatches) {
    errors.push(
      `CWS_EXTENSION_ID targets ${configuredTarget}; Mailshade production item is ${MAILSHADE_CWS_ITEM_ID}`,
    );
  }
  if (live && !configuredTarget) {
    errors.push(`live submit requires CWS_EXTENSION_ID=${MAILSHADE_CWS_ITEM_ID}`);
  }
  if (live) {
    for (const name of [
      'CWS_CLIENT_ID',
      'CWS_CLIENT_SECRET',
      'CWS_REFRESH_TOKEN',
      'CWS_PUBLISHER_ID',
    ]) {
      if (!envPresent(name)) errors.push(`live submit requires ${name}`);
    }
    const publisherId = process.env.CWS_PUBLISHER_ID?.trim();
    if (publisherId && !/^[A-Za-z0-9_-]+$/.test(publisherId)) {
      errors.push('CWS_PUBLISHER_ID contains invalid URL-path characters');
    }
  }

  return {
    schema_version: 2,
    product: 'Mailshade',
    mode: live ? 'live' : 'dry-run',
    validated_at: (options.now ?? (() => new Date()))().toISOString(),
    ok: errors.length === 0,
    errors,
    target_item_id: MAILSHADE_CWS_ITEM_ID,
    release: {
      tag,
      tag_commit: tagCommit,
      head_commit: headCommit,
      head_matches_tag: headMatchesTag,
      worktree_clean: worktreeClean,
      version,
      zip_path: displayPath(root, zipPath),
      zip_bytes: zipBytes,
      zip_sha256: zipSha256,
      checksum_path: displayPath(root, checksumPath),
      checksum_verified: checksumVerified,
      manifest_name: manifestName,
      manifest_version: manifestVersion,
      manifest_version_number: manifestVersionNumber,
      provenance: {
        attempted: provenanceAttempted,
        verified: provenanceVerified,
        method: 'rebuild-tag-and-compare-logical-zip',
        candidate_content_sha256: candidateContentSha256,
        reproduced_content_sha256: reproducedContentSha256,
        reproduced_zip_sha256: reproducedZipSha256,
        files_compared: filesCompared,
        uncompressed_bytes_compared: uncompressedBytesCompared,
      },
    },
    canonical_store: {
      check_script: STORE_CHECK_SCRIPT,
      passed: storeCheck.passed,
      summary: storeCheck.summary,
      file_sha256: storeCheck.fileSha256,
    },
    cws_metadata_contract: {
      check_script: METADATA_CHECK_SCRIPT,
      passed: metadataCheck.passed,
      summary: metadataCheck.summary,
      candidate_zip_verified: metadataCheck.passed,
      remote_dashboard_verified: false,
    },
    live_environment: {
      target_id_configured: configuredTarget !== null,
      target_id_matches: targetMatches,
      oauth_client_id_present: envPresent('CWS_CLIENT_ID'),
      oauth_client_secret_present: envPresent('CWS_CLIENT_SECRET'),
      oauth_refresh_token_present: envPresent('CWS_REFRESH_TOKEN'),
      publisher_id_present: envPresent('CWS_PUBLISHER_ID'),
    },
    network_requests_made: false,
  };
}

function writeReport(reportPath: string, report: PreflightReport): void {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

function receiptFromUpload(
  report: PreflightReport,
  uploaded: CwsUploadResponse,
  verification: CwsUploadVerification,
): CwsUploadReceipt {
  const commit = report.release.tag_commit;
  const version = report.release.version;
  const zipSha256 = report.release.zip_sha256;
  const contentSha256 = report.release.provenance.candidate_content_sha256;
  if (!commit || !version || !zipSha256 || !contentSha256) {
    throw new Error('cannot create an upload receipt from an incomplete preflight report');
  }
  if (uploaded.uploadState !== 'SUCCEEDED') {
    throw new Error(
      `cannot create receipt for upload state ${uploaded.uploadState ?? '(missing)'}`,
    );
  }
  if (uploaded.crxVersion && uploaded.crxVersion !== version) {
    throw new Error(`uploaded crxVersion=${uploaded.crxVersion}, expected ${version}`);
  }
  if (verification === 'synchronous-response' && uploaded.crxVersion !== version) {
    throw new Error('synchronous CWS success did not return the expected crxVersion');
  }
  return {
    schema_version: 2,
    item_id: MAILSHADE_CWS_ITEM_ID,
    tag: report.release.tag,
    commit,
    version,
    zip_sha256: zipSha256,
    zip_content_sha256: contentSha256,
    upload_state: 'SUCCEEDED',
    crx_version: version,
    upload_verification: verification,
    server_crx_version: uploaded.crxVersion ?? null,
    uploaded_at: new Date().toISOString(),
  };
}

function writeUploadReceipt(receiptPath: string, receipt: CwsUploadReceipt): void {
  fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function readAndValidateUploadReceipt(
  receiptPath: string,
  report: PreflightReport,
): CwsUploadReceipt {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as unknown;
  } catch (error) {
    throw new Error(`cannot read upload receipt ${receiptPath}: ${commandOutput(error)}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('upload receipt must be a JSON object');
  }
  const receipt = parsed as Partial<CwsUploadReceipt>;
  const expected = {
    schema_version: 2,
    item_id: MAILSHADE_CWS_ITEM_ID,
    tag: report.release.tag,
    commit: report.release.tag_commit,
    version: report.release.version,
    zip_sha256: report.release.zip_sha256,
    zip_content_sha256: report.release.provenance.candidate_content_sha256,
    upload_state: 'SUCCEEDED',
    crx_version: report.release.version,
  } as const;
  const mismatches = Object.entries(expected)
    .filter(([key, value]) => receipt[key as keyof CwsUploadReceipt] !== value)
    .map(
      ([key, value]) =>
        `${key}: receipt=${String(receipt[key as keyof CwsUploadReceipt] ?? '(missing)')} expected=${String(value)}`,
    );
  if (
    typeof receipt.uploaded_at !== 'string' ||
    !Number.isFinite(Date.parse(receipt.uploaded_at))
  ) {
    mismatches.push('uploaded_at: missing or invalid timestamp');
  } else {
    const ageMs = Date.now() - Date.parse(receipt.uploaded_at);
    if (ageMs < -5 * 60_000 || ageMs > 24 * 60 * 60_000) {
      mismatches.push('uploaded_at: receipt must be no older than 24 hours');
    }
  }
  if (
    receipt.upload_verification !== 'synchronous-response' &&
    receipt.upload_verification !== 'asynchronous-status'
  ) {
    mismatches.push('upload_verification: invalid or missing');
  } else if (
    receipt.upload_verification === 'synchronous-response' &&
    receipt.server_crx_version !== report.release.version
  ) {
    mismatches.push(
      `server_crx_version: receipt=${String(receipt.server_crx_version ?? '(missing)')} expected=${String(report.release.version)}`,
    );
  } else if (
    receipt.server_crx_version !== null &&
    receipt.server_crx_version !== report.release.version
  ) {
    mismatches.push(
      `server_crx_version: receipt=${String(receipt.server_crx_version)} expected=${String(report.release.version)} or null`,
    );
  }
  if (mismatches.length > 0) {
    throw new Error(
      `upload receipt does not match this immutable release:\n${mismatches.join('\n')}`,
    );
  }
  return receipt as CwsUploadReceipt;
}

function formatErrors(report: PreflightReport): string {
  return report.errors.map((error, index) => `${index + 1}. ${error}`).join('\n');
}

function assertPreflight(report: PreflightReport): void {
  if (!report.ok) throw new Error(`CWS preflight failed:\n${formatErrors(report)}`);
}

function log(line: string): void {
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.appendFileSync(LOG_PATH, `${line}\n`, 'utf8');
  console.info(line);
}

async function fetchAccessToken(): Promise<string> {
  const body = new URLSearchParams({
    client_id: requireEnv('CWS_CLIENT_ID'),
    client_secret: requireEnv('CWS_CLIENT_SECRET'),
    refresh_token: requireEnv('CWS_REFRESH_TOKEN'),
    grant_type: 'refresh_token',
  });

  log('oauth: exchanging refresh token');
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`OAuth token exchange failed (HTTP ${response.status})`);

  let parsed: { access_token?: unknown };
  try {
    parsed = JSON.parse(text) as { access_token?: unknown };
  } catch {
    throw new Error('OAuth token exchange returned non-JSON');
  }
  if (typeof parsed.access_token !== 'string' || parsed.access_token.length === 0) {
    throw new Error('OAuth token exchange returned no access_token');
  }
  log('oauth: access token received');
  return parsed.access_token;
}

function parseCwsResponse<T>(text: string, operation: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${operation} returned non-JSON`);
  }
}

function assertCwsItemIdentity(itemId: string | undefined, operation: string): void {
  if (itemId !== MAILSHADE_CWS_ITEM_ID) {
    throw new Error(
      `${operation} returned item id ${itemId ?? '(missing)'}, expected ${MAILSHADE_CWS_ITEM_ID}`,
    );
  }
}

function cwsUrls(publisherId: string): CwsUrls {
  if (!/^[A-Za-z0-9_-]+$/.test(publisherId)) {
    throw new Error('CWS_PUBLISHER_ID contains invalid URL-path characters');
  }
  const itemName = `publishers/${publisherId}/items/${MAILSHADE_CWS_ITEM_ID}`;
  return {
    upload: `${CWS_API_ORIGIN}/upload/v2/${itemName}:upload`,
    status: `${CWS_API_ORIGIN}/v2/${itemName}:fetchStatus`,
    publish: `${CWS_API_ORIGIN}/v2/${itemName}:publish`,
  };
}

function isUploadSucceeded(state: CwsUploadState | undefined): boolean {
  return state === 'SUCCEEDED';
}

function isUploadInProgress(state: CwsUploadState | undefined): boolean {
  return state === 'IN_PROGRESS' || state === 'UPLOAD_IN_PROGRESS';
}

function isUploadFailed(state: CwsUploadState | undefined): boolean {
  return state === 'FAILED' || state === 'NOT_FOUND';
}

function revisionVersions(revision: CwsRevisionStatus | undefined): string[] {
  return [
    ...new Set(
      (revision?.distributionChannels ?? [])
        .map((channel) => channel.crxVersion?.trim())
        .filter((version): version is string => Boolean(version)),
    ),
  ];
}

function assertNoPolicyBlock(status: CwsStatusResponse, operation: string): void {
  if (status.takenDown) {
    throw new Error(`${operation} blocked: CWS item is taken down`);
  }
  if (status.warned) {
    throw new Error(`${operation} blocked: CWS item has an unresolved policy warning`);
  }
}

function assertNoActiveSubmission(status: CwsStatusResponse, operation: string): void {
  const state = status.submittedItemRevisionStatus?.state;
  if (state === 'PENDING_REVIEW' || state === 'STAGED') {
    const versions = revisionVersions(status.submittedItemRevisionStatus);
    throw new Error(
      `${operation} blocked: CWS already has an active ${state} submission${versions.length > 0 ? ` (${versions.join(', ')})` : ''}`,
    );
  }
}

function expectedSubmittedState(
  status: CwsStatusResponse,
  expectedVersion: string,
): CwsItemState | null {
  const state = status.submittedItemRevisionStatus?.state;
  if (state !== 'PENDING_REVIEW' && state !== 'STAGED') return null;
  const versions = revisionVersions(status.submittedItemRevisionStatus);
  if (versions.length !== 1 || versions[0] !== expectedVersion) {
    throw new Error(
      `publish blocked: CWS has active ${state} submission with ${versions.length > 0 ? versions.join(', ') : 'no verifiable version'}, expected ${expectedVersion}`,
    );
  }
  if (state === 'STAGED') {
    // STAGED means review has completed but the item is not public. This
    // workflow intentionally uses DEFAULT_PUBLISH; treating STAGED as an
    // idempotent success would leave an approved release unpublished.
    throw new Error(
      `publish blocked: version ${expectedVersion} is STAGED and requires an explicit STAGED_PUBLISH decision`,
    );
  }
  if (state === 'PENDING_REVIEW') return state;
  throw new Error(`publish blocked: unsupported submitted state ${String(state)}`);
}

function expectedPublishedState(
  status: CwsStatusResponse,
  expectedVersion: string,
): CwsItemState | null {
  const state = status.publishedItemRevisionStatus?.state;
  const versions = revisionVersions(status.publishedItemRevisionStatus);
  return state === 'PUBLISHED' && versions.includes(expectedVersion) ? state : null;
}

export function assertCwsUploadAllowed(status: CwsStatusResponse, expectedVersion: string): void {
  assertNoPolicyBlock(status, 'upload');
  assertNoActiveSubmission(status, 'upload');
  if (isUploadInProgress(status.lastAsyncUploadState)) {
    throw new Error('upload blocked: another CWS package upload is still in progress');
  }
  const publishedVersions = revisionVersions(status.publishedItemRevisionStatus);
  if (publishedVersions.includes(expectedVersion)) {
    throw new Error(`upload blocked: version ${expectedVersion} is already published`);
  }
}

export function assertCwsPublishAllowed(
  status: CwsStatusResponse,
  expectedVersion: string,
  uploadVerification: CwsUploadVerification,
): CwsItemState | null {
  assertNoPolicyBlock(status, 'publish');
  const submitted = expectedSubmittedState(status, expectedVersion);
  if (submitted) return submitted;
  const published = expectedPublishedState(status, expectedVersion);
  if (published) return published;

  if (isUploadInProgress(status.lastAsyncUploadState)) {
    throw new Error('CWS pre-publish upload is still in progress');
  }
  // A synchronous upload receipt is already bound to the exact ZIP/version
  // returned by CWS. In that case lastAsyncUploadState may still describe an
  // older, unrelated asynchronous attempt, so only interpret terminal async
  // failure states for receipts that were themselves verified by polling.
  if (uploadVerification === 'asynchronous-status' && isUploadFailed(status.lastAsyncUploadState)) {
    throw new Error(`CWS pre-publish upload state=${status.lastAsyncUploadState}`);
  }
  if (
    uploadVerification === 'asynchronous-status' &&
    !isUploadSucceeded(status.lastAsyncUploadState)
  ) {
    throw new Error(
      `CWS pre-publish upload state=${status.lastAsyncUploadState ?? '(missing)'}, expected SUCCEEDED`,
    );
  }
  return null;
}

async function uploadZip(
  accessToken: string,
  urls: CwsUrls,
  zipPath: string,
  expectedVersion: string,
  expectedSha256: string,
): Promise<CwsUploadResponse> {
  const bytes = fs.readFileSync(zipPath);
  const uploadSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (uploadSha256 !== expectedSha256) {
    throw new Error(
      `release ZIP changed after preflight: expected ${expectedSha256}, got ${uploadSha256}`,
    );
  }
  log(
    `upload: POST CWS API v2 item=${MAILSHADE_CWS_ITEM_ID} zip=${path.basename(zipPath)} bytes=${bytes.byteLength}`,
  );
  const response = await fetch(urls.upload, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/zip',
    },
    body: bytes,
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`CWS upload failed (HTTP ${response.status}): ${text.slice(0, 2_000)}`);
  }
  const item = parseCwsResponse<CwsUploadResponse>(text, 'CWS upload');
  assertCwsItemIdentity(item.itemId, 'CWS upload');
  if (isUploadFailed(item.uploadState)) {
    throw new Error(`CWS upload state=${item.uploadState}`);
  }
  if (item.crxVersion && item.crxVersion !== expectedVersion) {
    throw new Error(
      `CWS upload accepted crxVersion=${item.crxVersion}, expected ${expectedVersion}`,
    );
  }
  log(
    `upload: state=${item.uploadState ?? '(missing)'} crxVersion=${item.crxVersion ?? '(pending)'}`,
  );
  return item;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fetchUploadStatus(
  accessToken: string,
  urls: CwsUrls,
  operation = 'CWS upload-status request',
): Promise<CwsStatusResponse> {
  const response = await fetch(urls.status, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${operation} failed (HTTP ${response.status}): ${text.slice(0, 2_000)}`);
  }
  const status = parseCwsResponse<CwsStatusResponse>(text, operation);
  assertCwsItemIdentity(status.itemId, operation);
  return status;
}

async function waitForUpload(
  accessToken: string,
  urls: CwsUrls,
  initial: CwsUploadResponse,
): Promise<CwsUploadResponse> {
  if (isUploadSucceeded(initial.uploadState)) return initial;
  if (!isUploadInProgress(initial.uploadState)) {
    throw new Error(`CWS upload returned unexpected state ${initial.uploadState ?? '(missing)'}`);
  }

  for (let attempt = 1; attempt <= 30; attempt += 1) {
    await delay(2_000);
    const status = await fetchUploadStatus(accessToken, urls);
    log(`upload: poll=${attempt} state=${status.lastAsyncUploadState ?? '(missing)'}`);
    if (isUploadSucceeded(status.lastAsyncUploadState)) {
      return { ...initial, uploadState: 'SUCCEEDED' };
    }
    if (isUploadFailed(status.lastAsyncUploadState)) {
      throw new Error(`CWS upload state=${status.lastAsyncUploadState}`);
    }
  }
  throw new Error('CWS upload remained IN_PROGRESS for 60 seconds');
}

async function publish(accessToken: string, urls: CwsUrls): Promise<PublishResponse> {
  log(`publish: POST CWS API v2 item=${MAILSHADE_CWS_ITEM_ID} type=DEFAULT_PUBLISH`);
  const response = await fetch(urls.publish, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ publishType: 'DEFAULT_PUBLISH', blockOnWarnings: true }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`CWS publish failed (HTTP ${response.status}): ${text.slice(0, 2_000)}`);
  }

  const parsed = parseCwsResponse<PublishResponse>(text, 'CWS publish');
  assertCwsItemIdentity(parsed.itemId, 'CWS publish');
  const warnings = parsed.warningInfo?.warnings ?? [];
  if (warnings.length > 0) {
    throw new Error(
      `CWS publish returned warnings despite blockOnWarnings: ${JSON.stringify(warnings)}`,
    );
  }
  if (parsed.state !== 'PENDING_REVIEW') {
    throw new Error(
      `CWS publish returned unexpected state ${parsed.state ?? '(missing)'}, expected PENDING_REVIEW`,
    );
  }
  log(`publish: state=${parsed.state ?? '(missing)'} warnings=none`);
  return parsed;
}

async function reconcileAmbiguousPublish(
  accessToken: string,
  urls: CwsUrls,
  expectedVersion: string,
): Promise<CwsItemState | null> {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    if (attempt > 1) await delay(1_000);
    let status: CwsStatusResponse;
    try {
      status = await fetchUploadStatus(
        accessToken,
        urls,
        `CWS publish reconciliation attempt ${attempt}`,
      );
    } catch {
      continue;
    }
    assertNoPolicyBlock(status, 'publish reconciliation');
    const submitted = expectedSubmittedState(status, expectedVersion);
    if (submitted) return submitted;
    const published = expectedPublishedState(status, expectedVersion);
    if (published) return published;
  }
  return null;
}

async function main(): Promise<void> {
  const cli = parseArgv(process.argv.slice(2));
  if (cli.help) {
    console.info(usage());
    return;
  }

  const zipPath = cli.zipPath ? path.resolve(ROOT, cli.zipPath) : inferredZipPath(ROOT, cli.tag);
  const checksumPath = cli.checksumPath
    ? path.resolve(ROOT, cli.checksumPath)
    : path.join(path.dirname(zipPath), 'SHA256SUMS');
  const receiptPath = cli.receiptPath ? path.resolve(ROOT, cli.receiptPath) : DEFAULT_RECEIPT_PATH;
  const report = runPreflight({
    root: ROOT,
    zipPath,
    tag: cli.tag,
    checksumPath,
    live: !cli.dryRun,
  });

  if (cli.dryRun) {
    const reportPath = cli.reportPath ? path.resolve(ROOT, cli.reportPath) : DEFAULT_REPORT_PATH;
    writeReport(reportPath, report);
    console.info(
      `cws-submit dry-run: ${report.ok ? 'PASS' : 'FAIL'}; report=${displayPath(ROOT, reportPath)}; network=none`,
    );
    if (!report.ok) console.error(formatErrors(report));
    process.exitCode = report.ok ? 0 : 1;
    return;
  }

  assertPreflight(report);
  const phase = cli.uploadOnly ? 'upload-only' : 'publish-only';
  log(`\n=== Mailshade CWS ${phase} ${new Date().toISOString()} ===`);
  log(
    `preflight: tag=${report.release.tag} commit=${report.release.tag_commit} sha256=${report.release.zip_sha256}`,
  );
  log(
    `preflight: provenance=${report.release.provenance.candidate_content_sha256} files=${report.release.provenance.files_compared} bytes=${report.release.provenance.uncompressed_bytes_compared}`,
  );
  log(
    `preflight: candidate ZIP metadata contract=${report.cws_metadata_contract.passed ? 'PASS' : 'FAIL'} remoteDashboard=operator-required item=${MAILSHADE_CWS_ITEM_ID}`,
  );

  const urls = cwsUrls(requireEnv('CWS_PUBLISHER_ID'));
  const version = report.release.version;
  if (!version) throw new Error('release version disappeared after preflight');
  const zipSha256 = report.release.zip_sha256;
  if (!zipSha256) throw new Error('release checksum disappeared after preflight');

  if (cli.uploadOnly) {
    const accessToken = await fetchAccessToken();
    const initialStatus = await fetchUploadStatus(accessToken, urls, 'CWS pre-upload status');
    assertCwsUploadAllowed(initialStatus, version);
    const initial = await uploadZip(accessToken, urls, zipPath, version, zipSha256);
    const verification: CwsUploadVerification =
      initial.uploadState === 'SUCCEEDED' ? 'synchronous-response' : 'asynchronous-status';
    const uploaded = await waitForUpload(accessToken, urls, initial);
    const receipt = receiptFromUpload(report, uploaded, verification);
    writeUploadReceipt(receiptPath, receipt);
    log(`upload: receipt=${displayPath(ROOT, receiptPath)}; publish request=none`);
    log(
      `RESULT_JSON ${JSON.stringify({
        phase,
        itemId: MAILSHADE_CWS_ITEM_ID,
        tag: receipt.tag,
        commit: receipt.commit,
        version: receipt.version,
        zipSha256: receipt.zip_sha256,
        zipContentSha256: receipt.zip_content_sha256,
        uploadState: receipt.upload_state,
        uploadVerification: receipt.upload_verification,
        receiptPath: displayPath(ROOT, receiptPath),
        publishState: null,
      })}`,
    );
    return;
  }

  const receipt = readAndValidateUploadReceipt(receiptPath, report);
  log(
    `receipt: validated tag=${receipt.tag} version=${receipt.version} sha256=${receipt.zip_sha256}`,
  );
  const accessToken = await fetchAccessToken();
  const remoteStatus = await fetchUploadStatus(accessToken, urls, 'CWS pre-publish status');
  let publishState = assertCwsPublishAllowed(remoteStatus, version, receipt.upload_verification);
  if (publishState) {
    log(`publish: idempotent recovery state=${publishState} version=${version}`);
  } else {
    try {
      const published = await publish(accessToken, urls);
      publishState = published.state ?? null;
    } catch (error) {
      const recovered = await reconcileAmbiguousPublish(accessToken, urls, version);
      if (!recovered) throw error;
      publishState = recovered;
      log(`publish: recovered after ambiguous response state=${publishState} version=${version}`);
    }
  }
  log(
    `RESULT_JSON ${JSON.stringify({
      phase,
      itemId: MAILSHADE_CWS_ITEM_ID,
      tag: receipt.tag,
      commit: receipt.commit,
      version: receipt.version,
      zipSha256: receipt.zip_sha256,
      zipContentSha256: receipt.zip_content_sha256,
      uploadState: receipt.upload_state,
      uploadVerification: receipt.upload_verification,
      publishState,
    })}`,
  );
}

const isDirectRun =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    log(`FATAL: ${message}`);
    process.exitCode = 1;
  });
}
