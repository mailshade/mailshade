#!/usr/bin/env node
// Programmatic SEO codegen.
// Reads data/seo/{compare,guide,platform}/*.json, validates, writes:
//   src/lib/compare-pages.generated.ts
//   src/lib/guide-pages.generated.ts
//   src/lib/platform-pages.generated.ts
//
// The generated files export <KIND>_GENERATED arrays. src/lib/<kind>-pages.ts
// imports those and spreads them into the public <KIND>_PAGES array, so routes
// never import the generated file directly.

import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { lstat, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyGeneratedArtifacts } from '../../benchmarks/email-tracker-blockers/lib/artifacts.mjs';
import {
  CATEGORY_CLAIM_LIMITS,
  loadQualityInputs,
} from '../../benchmarks/email-tracker-blockers/lib/quality-matrix.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const REPOSITORY_ROOT = resolve(ROOT, '..');
const DATA_DIR = join(ROOT, 'data', 'seo');
const COMPARE_COPY_LOCK_PATH = join(DATA_DIR, 'compare-copy-locks.json');
const LIB_DIR = join(ROOT, 'src', 'lib');
const PUBLIC_DIR = join(ROOT, 'public');
const BENCHMARK_URL_PREFIX = '/benchmarks/email-tracker-blockers/';
const BENCHMARK_REPORT_TYPE = 'cross-product-quality-matrix';
const BENCHMARK_SCHEMA_VERSION = '1.0.0';
const CANONICAL_BENCHMARK_METHOD_URL =
  'https://mailshade.org/guide/how-to-audit-an-email-tracker-blocker/';
const SHA256_RE = /^[a-f0-9]{64}$/;
const SAFE_BENCHMARK_RELATIVE_PATH_RE = /^(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*\.json$/;
const MAX_BENCHMARK_REPORT_BYTES = 10 * 1024 * 1024;
const CANONICAL_BENCHMARK_REPORT = resolve(
  REPOSITORY_ROOT,
  'benchmarks',
  'email-tracker-blockers',
  'results',
  'reports',
  'cross-product.report.json',
);

const VALIDATE_ONLY = process.argv.includes('--validate') || process.argv.includes('--check');

// Minimum total page count across all kinds. A drop below this floor almost
// always means data/seo/**/*.json was accidentally deleted or moved, not an
// intentional teardown — so we fail loudly instead of silently emitting empty
// route arrays (which would build green and quietly de-index the whole site).
// The committed default (1) catches the empty-tree case. Bump it as the
// published catalog grows to also catch partial accidental deletions. For an
// intentional reset, override per-run with SEO_MIN_PAGES=0.
const MIN_PAGES = (() => {
  const raw = process.env.SEO_MIN_PAGES;
  if (raw === undefined || raw === '') return 1;
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 0 || String(n) !== raw.trim()) {
    throw new Error(`SEO_MIN_PAGES must be a non-negative integer (got ${JSON.stringify(raw)})`);
  }
  return n;
})();

// Per-kind config. `type` and `constName` map into src/lib/pages.ts types.
// `required` lists kind-specific non-empty string fields beyond BasePage.
const KINDS = {
  compare: { type: 'ComparePage', constName: 'COMPARE_GENERATED', required: ['vsName'] },
  guide: { type: 'GuidePage', constName: 'GUIDE_GENERATED', required: [] },
  platform: { type: 'PlatformPage', constName: 'PLATFORM_GENERATED', required: ['clientName'] },
};

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EVIDENCE_STATUSES = ['verified', 'pending', 'inconclusive'];
const RESULT_STATUSES = ['verified', 'pending', 'inconclusive'];
const KIND_NAMES = Object.keys(KINDS);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function isHttpsUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function isBenchmarkResultsUrl(value) {
  if (!isHttpsUrl(value)) return false;
  const parsed = new URL(value);
  const relativePath = parsed.pathname.slice(BENCHMARK_URL_PREFIX.length);
  return (
    parsed.origin === 'https://mailshade.org' &&
    parsed.pathname.startsWith(BENCHMARK_URL_PREFIX) &&
    !parsed.pathname.includes('%') &&
    SAFE_BENCHMARK_RELATIVE_PATH_RE.test(relativePath) &&
    parsed.search === '' &&
    parsed.hash === ''
  );
}

function comparisonRenderedStrings(page) {
  const strings = [];
  const add = (path, value) => {
    if (typeof value === 'string' && value.length > 0) strings.push({ path, value });
  };

  for (const field of ['title', 'description', 'h1', 'lead', 'body', 'vsName', 'vsTagline']) {
    add(field, page[field]);
  }
  page.faq?.forEach((item, index) => {
    add(`faq[${index}].q`, item?.q);
    add(`faq[${index}].a`, item?.a);
  });
  page.relatedLinks?.forEach((item, index) => add(`relatedLinks[${index}].title`, item?.title));
  page.audit?.productVersions?.forEach((item, index) => {
    add(`audit.productVersions[${index}].name`, item?.name);
    add(`audit.productVersions[${index}].version`, item?.version);
    add(`audit.productVersions[${index}].note`, item?.note);
  });
  add('audit.methodology.summary', page.audit?.methodology?.summary);
  add('audit.result.summary', page.audit?.result?.summary);
  add('audit.result.outcomeClaim', page.audit?.result?.outcomeClaim);
  page.audit?.sources?.forEach((item, index) => {
    add(`audit.sources[${index}].title`, item?.title);
    add(`audit.sources[${index}].publisher`, item?.publisher);
  });
  page.audit?.evidence?.forEach((item, index) => {
    add(`audit.evidence[${index}].claim`, item?.claim);
    add(`audit.evidence[${index}].note`, item?.note);
  });
  add('audit.disclosure.statement', page.audit?.disclosure?.statement);
  return strings;
}

export function comparisonFreeformCopySha256(page) {
  const snapshot = comparisonRenderedStrings(page).filter(
    ({ path }) => path !== 'audit.result.outcomeClaim',
  );
  return sha256(Buffer.from(JSON.stringify(snapshot), 'utf8'));
}

const HTML_NAMED_ENTITIES = new Map([
  ['AMP', '&'],
  ['COPY', '©'],
  ['GT', '>'],
  ['LT', '<'],
  ['NewLine', '\n'],
  ['QUOT', '"'],
  ['REG', '®'],
  ['Tab', '\t'],
  ['amp', '&'],
  ['apos', "'"],
  ['bsol', '\\'],
  ['bull', '•'],
  ['colon', ':'],
  ['comma', ','],
  ['copy', '©'],
  ['gt', '>'],
  ['hellip', '…'],
  ['hyphen', '‐'],
  ['laquo', '«'],
  ['ldquo', '“'],
  ['lsquo', '‘'],
  ['lt', '<'],
  ['mdash', '—'],
  ['middot', '·'],
  ['minus', '−'],
  ['nbsp', '\u00a0'],
  ['ndash', '–'],
  ['period', '.'],
  ['quot', '"'],
  ['raquo', '»'],
  ['rdquo', '”'],
  ['reg', '®'],
  ['rsquo', '’'],
  ['semi', ';'],
  ['sol', '/'],
  ['trade', '™'],
]);

const LEGACY_SEMICOLON_OPTIONAL_ENTITIES = new Set([
  'AMP',
  'COPY',
  'GT',
  'LT',
  'QUOT',
  'REG',
  'amp',
  'copy',
  'gt',
  'lt',
  'nbsp',
  'quot',
  'reg',
]);

function stripRenderedMarkup(value) {
  const visibleText = value
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(
      /<\/?(?:article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|section|table|tbody|td|tfoot|th|thead|tr|ul)\b[^>]*>/gi,
      '. ',
    )
    .replace(/<[^>]*>/g, '');
  return decodeRenderedEntities(visibleText)
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]+/gu, '')
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/gu, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeRenderedEntities(value) {
  let decoded = value;
  for (let depth = 0; depth < 8; depth += 1) {
    let changed = false;
    decoded = decoded.replace(/&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?/g, (_, hex, decimal) => {
      changed = true;
      const codePoint = Number.parseInt(hex ?? decimal, hex === undefined ? 10 : 16);
      if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return '\uFFFD';
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) return '\uFFFD';
      return String.fromCodePoint(codePoint);
    });
    decoded = decoded.replace(/&([A-Za-z][A-Za-z0-9]+);/g, (reference, name) => {
      const replacement = HTML_NAMED_ENTITIES.get(name);
      if (replacement === undefined) {
        throw new Error(`unsupported HTML entity ${JSON.stringify(reference)}`);
      }
      changed = true;
      return replacement;
    });
    decoded = decoded.replace(/&([A-Za-z][A-Za-z0-9]+)(?=$|[^=0-9A-Za-z;])/g, (reference, name) => {
      if (!LEGACY_SEMICOLON_OPTIONAL_ENTITIES.has(name)) return reference;
      changed = true;
      return HTML_NAMED_ENTITIES.get(name);
    });
    if (!changed) break;
  }
  const unresolved = decoded.match(
    /&#(?:[xX]?[0-9A-Za-z]*)|&[A-Za-z][A-Za-z0-9]+;|&[A-Za-z][A-Za-z0-9]{1,31}(?=$|[^=0-9A-Za-z])/,
  );
  if (unresolved) {
    throw new Error(
      `unsupported or recursively encoded HTML entity ${JSON.stringify(unresolved[0])}`,
    );
  }
  return decoded;
}

function isClearlyNonClaimingSentence(sentence) {
  return [
    /^(?:no\s+)?(?:winner|leader)(?:\s+yet)?[.!]*$/i,
    /^no\b[^.!?;,]{0,80}\b(?:winner|leader)\s+(?:is|was|has\s+been)\s+(?:claimed|named|declared|established|verified)(?:\s+(?:until|while|before|because)\b[^.!?]*)?[.!]*$/i,
    /^no\s+(?:product|extension|candidate)\s+(?:is|was|has\s+been)\s+(?:named|declared|verified|established)\s+(?:the\s+)?(?:category\s+)?(?:winner|leader)(?:\s+(?:until|while|before|because)\b[^.!?]*)?[.!]*$/i,
    /^neither\s+(?:product|extension|candidate|one|architecture)\s+(?:is|was|has\s+been)\s+(?:(?:automatically|currently)\s+)?(?:proven\s+|proved\s+|verified\s+|established\s+|shown\s+)?(?:to\s+be\s+)?superior[.!]*$/i,
    /^(?:a|the)\s+(?:winner|leader)\s+(?:can|may|will)\s+be\s+(?:named|stated|claimed|declared|verified)\s+only\s+(?:after|when)\b[^.!?]*[.!]*$/i,
  ].some((pattern) => pattern.test(sentence));
}

function comparativeOutcomeFragments(value) {
  const plain = stripRenderedMarkup(value);
  const sentences = plain
    .split(/(?<=[.!?])(?=\s|[A-Z])\s*|\s*[|•;]\s*|,\s*(?:but|and|yet|while|although)\s+/u)
    .filter(Boolean);
  // Free-form outcome prose is never trusted as the source of a ranking claim.
  // A verified winner may be stated only through the exact, machine-derived
  // audit.result.outcomeClaim template checked below.
  const patterns = [
    /\bbest(?:-tested)?\b/i,
    /\b(?:top-ranked|highest-scoring|number one|#\s*1)\b/i,
    /\btop\s+(?:choice|pick|performer|product|blocker|extension)\b/i,
    /\bleading\s+(?:choice|product|blocker|extension|option)\b/i,
    /\bmost\s+(?:effective|accurate|private|privacy-preserving|reliable|complete|capable)\b/i,
    /\b(?:strongest|fastest|safest|smartest)\b/i,
    /\boutperform(?:s|ed|ing)?\b/i,
    /\b(?:beats?|dominates?)\s+(?:the\s+)?(?:competition|category|benchmark|comparison|rivals?|alternatives?)\b/i,
    /\b(?:comes?|came)\s+out\s+ahead\b/i,
    /\branks?\s+first\b/i,
    /\b(?:wins?|won)\b.{0,45}\b(?:benchmark|comparison|category|test)\b/i,
    /\b(?:benchmark|comparison|category|test)\b.{0,45}\b(?:wins?|won)\b/i,
    /\bleads?\s+the\s+(?:benchmark|comparison|category|market|test)\b/i,
    /\b(?:the|a|our)\s+(?:clear\s+|unique\s+|category\s+|market\s+)?(?:winner|leader)\b/i,
    /\bcategory\s+leader\b/i,
    /\b(?:higher|highest)\s+(?:aggregate\s+)?score\b/i,
    /\b(?:highest|lowest|best|worst)\s+(?:tracker\s+|benign\s+|blocking\s+)?(?:recall|specificity|precision|accuracy|coverage|rate|result|score)\b/i,
    /\b(?:superior|inferior|better|worse|stronger|weaker)\s+(?:tracker\s+|benign\s+|blocking\s+)?(?:recall|specificity|precision|accuracy|coverage|rate|result|score)\b/i,
    /\b(?:rank|ranks|ranked|ranking)\b.{0,60}\b(?:above|below|ahead\s+of|behind)\b/i,
    /\b(?:lead|leads|led|leading)\b.{0,80}\bon\s+(?:tracker\s+|benign\s+|blocking\s+)?(?:recall|specificity|precision|accuracy|coverage|rate|result|score)\b/i,
    /\b(?:first|second|last)\s+on\s+(?:tracker\s+|benign\s+|blocking\s+)?(?:recall|specificity|precision|accuracy|coverage|rate|result|score)\b/i,
    /\bbetter\s+(?:blocking|protection|privacy|performance|accuracy|coverage|results?)\b/i,
    /\b(?:is|are|was|were|proved|proven|tested|ranked)\b.{0,45}\bbetter than\b/i,
    /\b(?:is|are|was|were|proved|proven|tested|ranked)\b.{0,45}\bsuperior(?:\s+to)?\b/i,
    /\b(?:is|are|was|were|named|declared|ranked|proved|proven)\b.{0,45}\b(?:category\s+)?(?:winner|leader)\b/i,
    /\b(?:category\s+)?(?:winner|leader)\b.{0,45}\b(?:is|are|was|were|:)\b/i,
    /\b(?:better|worse|stronger|weaker|superior|inferior)\s+than\b/i,
    /\b(?:surpass(?:es|ed|ing)?|exceed(?:s|ed|ing)?|outclass(?:es|ed|ing)?)\b/i,
    /\b(?:has|have|had|holds?|held|gains?|gained)\s+(?:a|the)\s+(?:clear\s+)?edge\s+(?:over|against)\b/i,
    /\b(?:deliver(?:s|ed|ing)?|offer(?:s|ed|ing)?|provide(?:s|d|ing)?)\b.{0,35}\b(?:better|superior|stronger|worse|inferior|weaker)\b/i,
    /\bperform(?:s|ed|ing)?\s+(?:materially\s+|significantly\s+)?(?:better|worse)\b/i,
    /\b(?:block(?:s|ed|ing)?|prevent(?:s|ed|ing)?|detect(?:s|ed|ing)?|stop(?:s|ped|ping)?|miss(?:es|ed|ing)?)\s+(?:materially\s+|significantly\s+)?(?:more|fewer|less)\b/i,
    /\b(?:block(?:s|ed|ing)?|prevent(?:s|ed|ing)?|detect(?:s|ed|ing)?|stop(?:s|ped|ping)?|miss(?:es|ed|ing)?)\s+\d+\s*\/\s*\d+\b.{0,60}\b(?:vs\.?|versus|compared\s+(?:with|to)|while)\b.{0,60}\b\d+\s*\/\s*\d+\b/i,
    /\bscor(?:e|es|ed|ing)\s+\d+(?:\.\d+)?\b.{0,60}\b(?:vs\.?|versus|compared\s+(?:with|to)|while)\b.{0,60}\b\d+(?:\.\d+)?\b/i,
    /\b(?:score|points?)\b.{0,45}\b(?:exceed(?:s|ed)?|higher\s+than|lower\s+than|ahead\s+of)\b/i,
    /\bfinish(?:es|ed|ing)?\s+(?:the\s+test\s+|the\s+benchmark\s+)?ahead\b/i,
    /\bprevail(?:s|ed|ing)?\s+(?:over|against)\b/i,
    /\b(?:places?|placed|comes?|came|ranks?|ranked)\s+ahead\s+of\b/i,
    /\b(?:defeat(?:s|ed|ing)?|eclips(?:e|es|ed|ing)|trounc(?:e|es|ed|ing)|crush(?:es|ed|ing)?)\b/i,
    /\ble(?:ave|aves|ft|aving)\b.{0,45}\bbehind\b/i,
    /\b(?:take|takes|took|taken|taking|secure|secures|secured|securing|claim|claims|claimed|claiming)\s+(?:the\s+)?(?:first\s+place|top\s+spot)\b/i,
    /\bemerg(?:e|es|ed|ing)\s+(?:as\s+)?(?:the\s+)?(?:winner|leader|on\s+top)\b/i,
    /\btrails?\b/i,
    /\b\d+(?:\.\d+)?(?:-point|\s+point)\s+(?:lead|advantage|margin)\b/i,
    /\b(?:lead|advantage|margin)\s+of\s+\d+(?:\.\d+)?\s+points?\b/i,
    /\b(?:benchmark\s+)?ranking\s*:\s*(?:1|#\s*1)\b/i,
    /(?:^|[;|•]\s*)#?\s*(?:1\.\s+|1[):\-]\s*)[\p{L}\p{N}]/iu,
    /\b(?:aggregate\s+)?score\s*[:=]\s*\d+(?:\.\d+)?\b/i,
    /\bsole\s+(?:product|extension|candidate|one)\b.{0,60}\b(?:block|prevent|detect|stop|pass)(?:s|ed|ing)?\s+(?:all|every|each)\b/i,
    /\b(?:block|prevent|detect|stop|pass)(?:s|ed|ing)?\s+(?:all|every|each)\s+(?:tracker|case|test|probe|row)s?\b/i,
    /\b(?:fail(?:s|ed|ing)?|miss(?:es|ed|ing)?)\s+(?:none|zero|no|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b/i,
    /\b(?:perfect\s+(?:result|record|score)|clean\s+sweep)\b/i,
    /\brecommend(?:s|ed|ing|ation)?\b.{0,60}\b(?:based\s+on|after|under)\s+(?:the\s+)?(?:benchmark|comparison|test)\b/i,
    /\b(?:wins?|won)\b/i,
  ];

  return sentences.filter((sentence) => {
    if (!patterns.some((pattern) => pattern.test(sentence))) return false;
    return !isClearlyNonClaimingSentence(sentence);
  });
}

function findComparativeOutcomeClaims(page) {
  const productNames = page.audit?.productVersions?.map((product) => product.name) ?? [];
  return comparisonRenderedStrings(page).flatMap(({ path, value }) => {
    const claims = comparativeOutcomeFragments(value)
      .filter(
        (fragment) => !(path.startsWith('faq[') && path.endsWith('.q')) || !fragment.endsWith('?'),
      )
      .map((fragment) => ({ path, fragment }));
    const plain = stripRenderedMarkup(value);
    const namedProducts = productNames.filter((name) => {
      const escaped = stripRenderedMarkup(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(plain);
    });
    const scoredProducts = productNames.filter((name) => {
      const escaped = stripRenderedMarkup(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(
        `(?:^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])\\s*(?:(?::|=|\\.)\\s*)+\\d{1,3}(?:\\.\\d+)?(?!\\.\\d)`,
        'iu',
      ).test(plain);
    });
    if (scoredProducts.length >= 2 && !claims.some(({ fragment }) => fragment === plain)) {
      claims.push({ path, fragment: plain });
    }
    const numericPerformanceOutcome =
      /(?:\b\d+(?:\.\d+)?\s*%?\s+(?:tracker\s+|benign\s+|blocking\s+)?(?:recall|specificity|precision|accuracy|coverage|blocking\s+rate|false[- ]positive\s+rate)\b|\b(?:tracker\s+|benign\s+|blocking\s+)?(?:recall|specificity|precision|accuracy|coverage|blocking\s+rate|false[- ]positive\s+rate|aggregate\s+score|score|points?)\b.{0,24}\b\d+(?:\.\d+)?\s*%?\b)/iu;
    const namedPerformanceOutcome =
      namedProducts.length > 0 && numericPerformanceOutcome.test(plain);
    const explicitPercentOrFractionOutcome =
      namedProducts.length >= 2 &&
      ((plain.match(/\b\d+(?:\.\d+)?\s*%/g) ?? []).length >= 2 ||
        (plain.match(/\b\d+\s*\/\s*\d+\b/g) ?? []).length >= 2);
    const explicitActionCountOutcome =
      namedProducts.length >= 2 &&
      (
        plain.match(
          /\b(?:achiev(?:e|es|ed|ing)|block(?:s|ed|ing)?|detect(?:s|ed|ing)?|miss(?:es|ed|ing)?|pass(?:es|ed|ing)?|prevent(?:s|ed|ing)?|scor(?:e|es|ed|ing))\b[^.!?;,]{0,30}\b\d+(?:\.\d+)?\b/gi,
        ) ?? []
      ).length >= 2;
    if (
      (namedPerformanceOutcome || explicitPercentOrFractionOutcome || explicitActionCountOutcome) &&
      !claims.some(({ fragment }) => fragment === plain)
    ) {
      claims.push({ path, fragment: plain });
    }
    return claims;
  });
}

function canonicalWinnerOutcomeClaim(artifact, rawResultsUrl) {
  if (!artifact.winner) return null;
  const environment = artifact.environment;
  const candidates = artifact.candidateProducts
    .map((product) => `${product.name} ${product.version}`)
    .join('; ');
  return `${artifact.winner.name} ${artifact.winner.version} is the best-tested multi-webmail tracker blocker among the reviewed eligible candidates [${candidates}] as of ${artifact.recordedDate}, with an aggregate score of ${artifact.winner.aggregateScore}/100 in Chrome ${environment.chromeVersion} on ${environment.osName} ${environment.osVersion} (${environment.architecture}), using ranking corpus ${artifact.corpus.id} SHA-256 ${artifact.corpus.sha256} and methodology ${artifact.methodology.id} SHA-256 ${artifact.methodology.sha256}; raw report: ${rawResultsUrl}; limits: ${artifact.claimLimits.join(' ')}`;
}

function validateComparisonCopyLock(page, source, approvedCopySha256) {
  const actual = comparisonFreeformCopySha256(page);
  const errors = [];
  if (page.audit.copySha256 !== actual) {
    errors.push(
      `audit.copySha256 does not match the rendered free-form comparison copy; expected ${actual}`,
    );
  }
  if (approvedCopySha256 !== undefined && approvedCopySha256 !== actual) {
    errors.push(
      `rendered free-form comparison copy does not match the separately reviewed copy lock; expected ${approvedCopySha256}, got ${actual}`,
    );
  }
  if (errors.length > 0) invalidComparison(source, errors);
}

function invalidComparison(source, errors) {
  throw new Error(`Invalid compare page in ${source}:\n  - ${errors.join('\n  - ')}`);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function productCohortEntry(product) {
  return `${product.name}\u0000${product.version}`;
}

function validateBenchmarkReportShape(report, page, source, lockedInputs) {
  const errors = [];
  const must = (condition, message) => {
    if (!condition) errors.push(message);
  };
  const str = (value) => typeof value === 'string' && value.length > 0;

  must(isPlainObject(report), `raw benchmark report must be a JSON object`);
  if (!isPlainObject(report)) invalidComparison(source, errors);

  const exactKeys = (value, expected, label) => {
    if (!isPlainObject(value)) return;
    const actual = Object.keys(value).sort();
    const wanted = [...expected].sort();
    must(
      JSON.stringify(actual) === JSON.stringify(wanted),
      `${label} keys must exactly match the locked report schema`,
    );
  };
  exactKeys(
    report,
    [
      'schemaVersion',
      'reportType',
      'reportSchema',
      'recordedDate',
      'corpus',
      'methodology',
      'environment',
      'scope',
      'activeRunRoster',
      'cohort',
      'products',
      'claimLimits',
      'claimEligibility',
    ],
    'raw benchmark report',
  );

  must(
    report.schemaVersion === BENCHMARK_SCHEMA_VERSION,
    `raw benchmark schemaVersion must be ${BENCHMARK_SCHEMA_VERSION}`,
  );
  must(
    report.reportType === BENCHMARK_REPORT_TYPE,
    `raw benchmark reportType must be ${BENCHMARK_REPORT_TYPE}`,
  );
  must(isPlainObject(report.reportSchema), `raw benchmark reportSchema must be an object`);
  if (isPlainObject(report.reportSchema)) {
    exactKeys(report.reportSchema, ['id', 'sha256'], 'raw benchmark reportSchema');
    must(
      report.reportSchema.id === lockedInputs.crossProductSchemaInfo.schema.$id &&
        report.reportSchema.sha256 === lockedInputs.crossProductSchemaInfo.sha256,
      `raw benchmark reportSchema must exactly match the locked cross-product schema`,
    );
  }
  must(isIsoDate(report.recordedDate), `raw benchmark recordedDate must be YYYY-MM-DD`);
  must(
    report.recordedDate === page.audit.testedAt,
    `audit.testedAt must exactly match raw benchmark recordedDate`,
  );

  must(isPlainObject(report.methodology), `raw benchmark methodology must be an object`);
  must(
    page.audit.methodology.url === CANONICAL_BENCHMARK_METHOD_URL,
    `audit.methodology.url must be the canonical published benchmark method URL`,
  );
  must(
    page.audit.sources.some((item) => item?.url === CANONICAL_BENCHMARK_METHOD_URL),
    `audit.sources must include the canonical published benchmark method URL`,
  );
  if (isPlainObject(report.methodology)) {
    exactKeys(report.methodology, ['id', 'sha256'], 'raw benchmark methodology');
    must(str(report.methodology.id), `raw benchmark methodology.id is required`);
    must(
      SHA256_RE.test(report.methodology.sha256 ?? ''),
      `raw benchmark methodology.sha256 is invalid`,
    );
    must(
      page.audit.methodology.id === report.methodology.id,
      `audit.methodology.id must exactly match the raw benchmark method id`,
    );
    must(
      page.audit.methodology.sha256 === report.methodology.sha256,
      `audit.methodology.sha256 must exactly match the raw benchmark method hash`,
    );
    must(
      report.methodology.id === lockedInputs.methodologyInfo.methodology.methodologyId &&
        report.methodology.sha256 === lockedInputs.methodologyInfo.sha256,
      `raw benchmark methodology must exactly match the repository lock`,
    );
  }

  must(isPlainObject(report.corpus), `raw benchmark corpus must be an object`);
  if (isPlainObject(report.corpus)) {
    exactKeys(
      report.corpus,
      [
        'id',
        'sha256',
        'evidenceKind',
        'rankingEligible',
        'aggregationUnit',
        'probeSemantics',
        'provenancePolicy',
      ],
      'raw benchmark corpus',
    );
    must(
      report.corpus.id === lockedInputs.pixelCorpusInfo.corpus.corpusId &&
        report.corpus.sha256 === lockedInputs.pixelCorpusInfo.sha256 &&
        report.corpus.evidenceKind === lockedInputs.pixelCorpusInfo.corpus.evidenceKind &&
        report.corpus.rankingEligible === true &&
        report.corpus.aggregationUnit === 'independent-family-macro-average',
      `raw benchmark corpus must exactly match the locked ranking corpus`,
    );
  }
  must(isPlainObject(report.environment), `raw benchmark environment must be an object`);
  if (isPlainObject(report.environment)) {
    exactKeys(
      report.environment,
      ['chromeVersion', 'osName', 'osVersion', 'architecture'],
      'raw benchmark environment',
    );
    for (const field of ['chromeVersion', 'osName', 'osVersion', 'architecture']) {
      must(str(report.environment[field]), `raw benchmark environment.${field} is required`);
    }
  }
  must(isPlainObject(report.scope), `raw benchmark scope must be an object`);
  must(
    Array.isArray(report.claimLimits) &&
      JSON.stringify(report.claimLimits) === JSON.stringify(CATEGORY_CLAIM_LIMITS),
    `raw benchmark claimLimits must exactly match the locked public claim limits`,
  );

  must(isPlainObject(report.cohort), `raw benchmark cohort must be an object`);
  const cohort = isPlainObject(report.cohort) ? report.cohort : {};
  exactKeys(
    cohort,
    [
      'candidateProductKeys',
      'referenceProductKeys',
      'candidateCohortComplete',
      'discoveryEvidence',
      'review',
    ],
    'raw benchmark cohort',
  );
  for (const field of ['candidateProductKeys', 'referenceProductKeys']) {
    must(
      Array.isArray(cohort[field]) && new Set(cohort[field]).size === cohort[field].length,
      `raw benchmark cohort.${field} must be a unique array`,
    );
  }
  must(
    typeof cohort.candidateCohortComplete === 'boolean',
    `raw benchmark cohort.candidateCohortComplete must be boolean`,
  );
  must(isPlainObject(cohort.review), `raw benchmark cohort.review must be an object`);
  if (isPlainObject(cohort.review)) {
    exactKeys(
      cohort.review,
      ['reviewed', 'reviewedAt', 'reviewer', 'notes'],
      'raw benchmark cohort.review',
    );
  }

  must(
    Array.isArray(report.products) && report.products.length >= 2,
    `raw benchmark products must contain at least two products`,
  );
  const reportProducts = Array.isArray(report.products) ? report.products : [];
  const reportProductKeys = new Set();
  const reportCohort = new Set();
  for (const [index, product] of reportProducts.entries()) {
    must(isPlainObject(product), `raw benchmark products[${index}] must be an object`);
    if (!isPlainObject(product)) continue;
    exactKeys(
      product,
      [
        'productKey',
        'name',
        'version',
        'releaseStatus',
        'setup',
        'perOrigin',
        'confusion',
        'trackerRecall',
        'benignSpecificity',
        'missedTrackerCaseIds',
        'blockedBenignCaseIds',
        'provenanceStrata',
        'hardFailures',
        'hardFailureFree',
        'pixelQualityScoreEligible',
        'cohortEligible',
        'dimensions',
        'aggregateScore',
        'fullRubricScoreEligible',
      ],
      `raw benchmark products[${index}]`,
    );
    must(str(product.productKey), `raw benchmark products[${index}].productKey is required`);
    must(str(product.name), `raw benchmark products[${index}].name is required`);
    must(str(product.version), `raw benchmark products[${index}].version is required`);
    must(
      product.releaseStatus === 'current-public' || product.releaseStatus === 'release-candidate',
      `raw benchmark products[${index}].releaseStatus is invalid`,
    );
    must(
      typeof product.cohortEligible === 'boolean',
      `raw benchmark products[${index}].cohortEligible must be boolean`,
    );
    must(
      typeof product.fullRubricScoreEligible === 'boolean',
      `raw benchmark products[${index}].fullRubricScoreEligible must be boolean`,
    );
    must(
      Array.isArray(product.hardFailures),
      `raw benchmark products[${index}].hardFailures must be an array`,
    );
    must(
      typeof product.hardFailureFree === 'boolean' &&
        product.hardFailureFree ===
          (Array.isArray(product.hardFailures) && product.hardFailures.length === 0),
      `raw benchmark products[${index}].hardFailureFree must exactly reflect hardFailures`,
    );
    must(
      typeof product.pixelQualityScoreEligible === 'boolean',
      `raw benchmark products[${index}].pixelQualityScoreEligible must be boolean`,
    );
    must(isPlainObject(product.setup), `raw benchmark products[${index}].setup must be an object`);
    must(
      isPlainObject(product.perOrigin),
      `raw benchmark products[${index}].perOrigin must be an object`,
    );
    must(
      isPlainObject(product.confusion),
      `raw benchmark products[${index}].confusion must be an object`,
    );
    must(
      isPlainObject(product.provenanceStrata),
      `raw benchmark products[${index}].provenanceStrata must be an object`,
    );
    must(
      isPlainObject(product.dimensions) && Object.keys(product.dimensions).length === 6,
      `raw benchmark products[${index}].dimensions must contain the six locked dimensions`,
    );
    if (isPlainObject(product.dimensions)) {
      exactKeys(
        product.dimensions,
        [
          'trackerBlockingEfficacy',
          'benignAssetPrecision',
          'verifiedMultiWebmailCoverage',
          'trackingLinkProtection',
          'permissionAndDataMinimization',
          'localEvidenceAndReporting',
        ],
        `raw benchmark products[${index}].dimensions`,
      );
      const dimensionValues = Object.values(product.dimensions);
      must(
        dimensionValues.every(
          (value) =>
            value === null ||
            (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100),
        ),
        `raw benchmark products[${index}].dimensions contains an invalid score`,
      );
      if (product.fullRubricScoreEligible === true) {
        must(
          dimensionValues.every((value) => typeof value === 'number') &&
            dimensionValues.reduce((sum, value) => sum + value, 0) === product.aggregateScore,
          `raw benchmark products[${index}].aggregateScore must equal its six dimensions`,
        );
      }
    }
    must(
      product.aggregateScore === null ||
        (typeof product.aggregateScore === 'number' &&
          Number.isFinite(product.aggregateScore) &&
          product.aggregateScore >= 0 &&
          product.aggregateScore <= 100),
      `raw benchmark products[${index}].aggregateScore must be between 0 and 100 or null`,
    );
    if (product.fullRubricScoreEligible === true) {
      must(
        typeof product.aggregateScore === 'number' && Number.isFinite(product.aggregateScore),
        `raw benchmark products[${index}] requires aggregateScore when fullRubricScoreEligible=true`,
      );
    } else if (product.fullRubricScoreEligible === false) {
      must(
        product.aggregateScore === null,
        `raw benchmark products[${index}] must set aggregateScore=null when fullRubricScoreEligible=false`,
      );
    }
    if (str(product.productKey)) {
      must(
        !reportProductKeys.has(product.productKey),
        `raw benchmark contains duplicate productKey ${product.productKey}`,
      );
      reportProductKeys.add(product.productKey);
    }
    if (str(product.name) && str(product.version)) {
      const cohortEntry = productCohortEntry(product);
      must(
        !reportCohort.has(cohortEntry),
        `raw benchmark contains duplicate product/version ${product.name} ${product.version}`,
      );
      reportCohort.add(cohortEntry);
    }
  }

  const pageCohort = new Set(page.audit.productVersions.map(productCohortEntry));
  const missingFromReport = [...pageCohort].filter((entry) => !reportCohort.has(entry));
  const extraInReport = [...reportCohort].filter((entry) => !pageCohort.has(entry));
  must(
    missingFromReport.length === 0 && extraInReport.length === 0,
    `audit.productVersions must exactly match the raw benchmark product/version cohort`,
  );

  const candidateKeys = Array.isArray(cohort.candidateProductKeys)
    ? cohort.candidateProductKeys
    : [];
  const referenceKeys = Array.isArray(cohort.referenceProductKeys)
    ? cohort.referenceProductKeys
    : [];
  const reviewedKeys = new Set([...candidateKeys, ...referenceKeys]);
  must(
    candidateKeys.every((key) => !referenceKeys.includes(key)),
    `raw benchmark candidate and reference cohorts must be disjoint`,
  );
  must(
    reviewedKeys.size === reportProductKeys.size &&
      [...reviewedKeys].every((key) => reportProductKeys.has(key)),
    `raw benchmark cohort roster must exactly match product rows`,
  );

  const activeRunRoster = report.activeRunRoster;
  let activeRunRosterComplete = false;
  if (activeRunRoster !== null) {
    must(isPlainObject(activeRunRoster), `raw benchmark activeRunRoster must be an object or null`);
    if (isPlainObject(activeRunRoster)) {
      exactKeys(
        activeRunRoster,
        [
          'rosterId',
          'recordedDate',
          'manifest',
          'observations',
          'supplemental',
          'comparisonReview',
        ],
        'raw benchmark activeRunRoster',
      );
      const artifactRefValid = (value, pathPattern) =>
        isPlainObject(value) &&
        JSON.stringify(Object.keys(value).sort()) === JSON.stringify(['path', 'sha256']) &&
        pathPattern.test(value.path ?? '') &&
        SHA256_RE.test(value.sha256 ?? '');
      const runBindingValid = (value, pathPattern) =>
        isPlainObject(value) &&
        JSON.stringify(Object.keys(value).sort()) ===
          JSON.stringify(['path', 'productKey', 'runId', 'sha256'].sort()) &&
        pathPattern.test(value.path ?? '') &&
        SHA256_RE.test(value.sha256 ?? '') &&
        str(value.runId) &&
        str(value.productKey);
      const observationPath =
        /^benchmarks\/email-tracker-blockers\/results\/observed\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/;
      const supplementalPath =
        /^benchmarks\/email-tracker-blockers\/results\/supplemental\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/;
      const reviewPath =
        /^benchmarks\/email-tracker-blockers\/results\/reviews\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/;
      const manifestValid = artifactRefValid(
        activeRunRoster.manifest,
        /^benchmarks\/email-tracker-blockers\/results\/active-run-roster\.json$/,
      );
      const observationBindings = Array.isArray(activeRunRoster.observations)
        ? activeRunRoster.observations
        : [];
      const supplementalBindings = Array.isArray(activeRunRoster.supplemental)
        ? activeRunRoster.supplemental
        : [];
      const observationBindingsValid =
        observationBindings.length === reportProducts.length &&
        observationBindings.every((binding) => runBindingValid(binding, observationPath));
      const observationProductKeys = observationBindings.map((binding) => binding?.productKey);
      const observationKeysMatch =
        new Set(observationProductKeys).size === observationProductKeys.length &&
        observationProductKeys.length === reportProductKeys.size &&
        observationProductKeys.every((key) => reportProductKeys.has(key));
      const supplementalBindingsValid =
        supplementalBindings.every((binding) => runBindingValid(binding, supplementalPath)) &&
        new Set(supplementalBindings.map((binding) => binding?.productKey)).size ===
          supplementalBindings.length &&
        supplementalBindings.every((binding) => reportProductKeys.has(binding.productKey));
      const comparisonReviewValid =
        activeRunRoster.comparisonReview === null ||
        artifactRefValid(activeRunRoster.comparisonReview, reviewPath);
      activeRunRosterComplete =
        str(activeRunRoster.rosterId) &&
        activeRunRoster.recordedDate === report.recordedDate &&
        manifestValid &&
        observationBindingsValid &&
        observationKeysMatch &&
        supplementalBindingsValid &&
        comparisonReviewValid;
      must(
        activeRunRosterComplete,
        `raw benchmark activeRunRoster must bind one unique active observation per product/version and only selected supplemental/review inputs`,
      );
    }
  }

  const eligibility = report.claimEligibility;
  must(isPlainObject(eligibility), `raw benchmark claimEligibility must be an object`);
  let categoryWinnerClaimEligible = false;
  let expectedStatus = 'inconclusive';
  if (isPlainObject(eligibility)) {
    exactKeys(
      eligibility,
      [
        'status',
        'pixelQualityComparisonEligible',
        'fullRubricScoreEligible',
        'comparisonReviewComplete',
        'activeRunRosterVerified',
        'categoryWinnerClaimEligible',
        'winner',
        'canBecomeEligibleWithReviewedSupplementalEvidence',
        'missingEvidenceLayers',
        'reasons',
      ],
      'raw benchmark claimEligibility',
    );
    must(
      eligibility.status === 'eligible' || eligibility.status === 'incomplete',
      `raw benchmark claimEligibility.status must be eligible or incomplete`,
    );
    must(
      typeof eligibility.fullRubricScoreEligible === 'boolean',
      `raw benchmark claimEligibility.fullRubricScoreEligible must be boolean`,
    );
    must(
      typeof eligibility.comparisonReviewComplete === 'boolean',
      `raw benchmark claimEligibility.comparisonReviewComplete must be boolean`,
    );
    must(
      typeof eligibility.activeRunRosterVerified === 'boolean',
      `raw benchmark claimEligibility.activeRunRosterVerified must be boolean`,
    );
    must(
      typeof eligibility.categoryWinnerClaimEligible === 'boolean',
      `raw benchmark claimEligibility.categoryWinnerClaimEligible must be boolean`,
    );
    must(
      typeof eligibility.pixelQualityComparisonEligible === 'boolean',
      `raw benchmark claimEligibility.pixelQualityComparisonEligible must be boolean`,
    );
    must(
      typeof eligibility.canBecomeEligibleWithReviewedSupplementalEvidence === 'boolean',
      `raw benchmark claimEligibility.canBecomeEligibleWithReviewedSupplementalEvidence must be boolean`,
    );
    must(
      Array.isArray(eligibility.missingEvidenceLayers) && Array.isArray(eligibility.reasons),
      `raw benchmark claimEligibility diagnostics must be arrays`,
    );

    const cohortReviewComplete =
      cohort.candidateCohortComplete === true &&
      cohort.discoveryEvidence !== null &&
      cohort.review?.reviewed === true &&
      cohort.review?.reviewedAt !== null &&
      cohort.review?.reviewer !== null;
    must(
      eligibility.comparisonReviewComplete === cohortReviewComplete,
      `raw benchmark comparisonReviewComplete disagrees with the locked cohort review`,
    );
    must(
      eligibility.activeRunRosterVerified === activeRunRosterComplete,
      `raw benchmark activeRunRosterVerified disagrees with activeRunRoster`,
    );

    const candidateProducts = candidateKeys
      .map((key) => reportProducts.find((product) => product?.productKey === key))
      .filter(Boolean);
    must(
      eligibility.pixelQualityComparisonEligible ===
        (reportProducts.length >= 2 &&
          reportProducts.every((product) => product?.pixelQualityScoreEligible === true)),
      `raw benchmark pixelQualityComparisonEligible disagrees with product rows`,
    );
    const allProductsScored =
      candidateProducts.length >= 2 &&
      candidateProducts.every((product) => product?.fullRubricScoreEligible === true);
    must(
      eligibility.fullRubricScoreEligible === allProductsScored,
      `raw benchmark fullRubricScoreEligible disagrees with its product rows`,
    );

    const rankedCandidates = candidateProducts
      .filter(
        (product) =>
          product.hardFailureFree === true &&
          Array.isArray(product.hardFailures) &&
          product.hardFailures.length === 0 &&
          typeof product.aggregateScore === 'number',
      )
      .sort((a, b) => b.aggregateScore - a.aggregateScore);
    const uniqueTopCandidate =
      rankedCandidates.length > 0 &&
      (rankedCandidates.length === 1 ||
        rankedCandidates[0].aggregateScore > rankedCandidates[1].aggregateScore)
        ? rankedCandidates[0]
        : null;
    const calculatedWinnerEligibility =
      eligibility.activeRunRosterVerified === true &&
      activeRunRoster?.comparisonReview !== null &&
      eligibility.comparisonReviewComplete === true &&
      cohort.candidateCohortComplete === true &&
      cohort.discoveryEvidence !== null &&
      cohort.review?.reviewed === true &&
      cohort.review?.reviewedAt !== null &&
      cohort.review?.reviewer !== null &&
      candidateProducts.length >= 2 &&
      candidateProducts.every(
        (product) =>
          product.cohortEligible === true &&
          product.releaseStatus === 'current-public' &&
          product.fullRubricScoreEligible === true &&
          typeof product.aggregateScore === 'number',
      ) &&
      uniqueTopCandidate !== null;
    categoryWinnerClaimEligible = eligibility.categoryWinnerClaimEligible === true;
    must(
      categoryWinnerClaimEligible === calculatedWinnerEligibility,
      `raw benchmark categoryWinnerClaimEligible disagrees with the reviewed candidate cohort`,
    );
    must(
      eligibility.status === (categoryWinnerClaimEligible ? 'eligible' : 'incomplete'),
      `raw benchmark claimEligibility.status disagrees with categoryWinnerClaimEligible`,
    );

    if (categoryWinnerClaimEligible) {
      must(
        isPlainObject(eligibility.winner),
        `eligible raw benchmark requires claimEligibility.winner`,
      );
      if (isPlainObject(eligibility.winner) && uniqueTopCandidate !== null) {
        exactKeys(
          eligibility.winner,
          ['productKey', 'name', 'version', 'aggregateScore'],
          'raw benchmark claimEligibility.winner',
        );
        must(
          eligibility.winner.productKey === uniqueTopCandidate.productKey &&
            eligibility.winner.name === uniqueTopCandidate.name &&
            eligibility.winner.version === uniqueTopCandidate.version &&
            eligibility.winner.aggregateScore === uniqueTopCandidate.aggregateScore,
          `raw benchmark winner must exactly match the unique highest-scoring eligible candidate`,
        );
        const winnerProduct = reportProducts.find(
          (product) => product?.productKey === eligibility.winner.productKey,
        );
        must(
          winnerProduct?.hardFailureFree === true &&
            Array.isArray(winnerProduct?.hardFailures) &&
            winnerProduct.hardFailures.length === 0,
          `raw benchmark winner must be hard-failure-free`,
        );
      }
    } else {
      must(
        eligibility.winner === null,
        `ineligible raw benchmark must set claimEligibility.winner=null`,
      );
    }

    expectedStatus =
      categoryWinnerClaimEligible ||
      (eligibility.comparisonReviewComplete === true &&
        eligibility.fullRubricScoreEligible === true)
        ? 'verified'
        : 'inconclusive';
  }

  if (errors.length > 0) invalidComparison(source, errors);
  return {
    expectedStatus,
    categoryWinnerClaimEligible,
    winner:
      categoryWinnerClaimEligible && isPlainObject(eligibility?.winner) ? eligibility.winner : null,
    products: reportProducts.map(({ productKey, name, version }) => ({
      productKey,
      name,
      version,
    })),
    candidateProducts: candidateKeys
      .map((key) => reportProducts.find((product) => product?.productKey === key))
      .filter(Boolean)
      .map(({ productKey, name, version }) => ({ productKey, name, version })),
    recordedDate: report.recordedDate,
    environment: report.environment,
    corpus: report.corpus,
    methodology: report.methodology,
    claimLimits: report.claimLimits,
  };
}

async function verifyComparisonBenchmarkArtifact(
  page,
  source,
  {
    publicDir = PUBLIC_DIR,
    projectRoot = ROOT,
    requireTrackedArtifact = true,
    canonicalReportPath = CANONICAL_BENCHMARK_REPORT,
    verifyCanonicalGeneration = true,
  } = {},
) {
  const rawResultsUrl = page.audit.result.rawResultsUrl;
  if (!isBenchmarkResultsUrl(rawResultsUrl)) {
    invalidComparison(source, [
      `audit.result.rawResultsUrl must identify an allowlisted public benchmark JSON artifact`,
    ]);
  }
  const parsed = new URL(rawResultsUrl);
  const webRelativePath = parsed.pathname.slice(1);
  const artifactPath = resolve(publicDir, webRelativePath);
  const relativeToPublic = relative(resolve(publicDir), artifactPath);
  if (
    relativeToPublic === '' ||
    relativeToPublic === '..' ||
    relativeToPublic.startsWith(`..${sep}`) ||
    resolve(publicDir, relativeToPublic) !== artifactPath
  ) {
    invalidComparison(source, [`raw benchmark URL resolves outside the public allowlist`]);
  }

  let artifactStat;
  let publicRealPath;
  let artifactRealPath;
  try {
    [artifactStat, publicRealPath, artifactRealPath] = await Promise.all([
      lstat(artifactPath),
      realpath(publicDir),
      realpath(artifactPath),
    ]);
  } catch (error) {
    invalidComparison(source, [
      `raw benchmark artifact is not present under public/benchmarks/email-tracker-blockers (${error.code ?? error.message})`,
    ]);
  }
  mustArtifactFile(source, artifactStat, artifactPath);
  if (
    artifactRealPath !== publicRealPath &&
    !artifactRealPath.startsWith(`${publicRealPath}${sep}`)
  ) {
    invalidComparison(source, [`raw benchmark artifact resolves outside the public allowlist`]);
  }

  if (requireTrackedArtifact) {
    const relativeToProject = relative(projectRoot, artifactPath);
    if (
      relativeToProject === '' ||
      relativeToProject === '..' ||
      relativeToProject.startsWith(`..${sep}`)
    ) {
      invalidComparison(source, [`raw benchmark artifact is outside the landing-seo project`]);
    }
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', relativeToProject], {
      cwd: projectRoot,
      encoding: 'utf8',
    });
    if (tracked.status !== 0) {
      invalidComparison(source, [
        `raw benchmark artifact must be checked in before a comparison can use it`,
      ]);
    }
  }

  const raw = await readFile(artifactPath);
  const actualSha256 = sha256(raw);
  if (actualSha256 !== page.audit.result.rawResultsSha256) {
    invalidComparison(source, [
      `audit.result.rawResultsSha256 does not match the checked-in raw benchmark artifact`,
    ]);
  }

  let canonicalStat;
  let canonicalRaw;
  try {
    [canonicalStat, canonicalRaw] = await Promise.all([
      lstat(canonicalReportPath),
      readFile(canonicalReportPath),
    ]);
  } catch (error) {
    invalidComparison(source, [
      `canonical generated cross-product report is missing (${error.code ?? error.message})`,
    ]);
  }
  mustArtifactFile(source, canonicalStat, canonicalReportPath);
  if (!raw.equals(canonicalRaw)) {
    invalidComparison(source, [
      `public raw benchmark artifact must be byte-identical to the regenerated canonical report`,
    ]);
  }

  if (requireTrackedArtifact) {
    const canonicalRelative = relative(REPOSITORY_ROOT, canonicalReportPath);
    if (
      canonicalRelative === '' ||
      canonicalRelative === '..' ||
      canonicalRelative.startsWith(`..${sep}`)
    ) {
      invalidComparison(source, [`canonical benchmark report is outside the repository`]);
    }
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', canonicalRelative], {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
    });
    if (tracked.status !== 0) {
      invalidComparison(source, [
        `canonical generated cross-product report must be checked in before SEO can cite it`,
      ]);
    }
  }

  const lockedInputs = await loadQualityInputs().catch((error) =>
    invalidComparison(source, [`locked benchmark inputs are invalid (${error.message})`]),
  );
  if (verifyCanonicalGeneration) {
    await verifyGeneratedArtifacts(lockedInputs).catch((error) =>
      invalidComparison(source, [`canonical benchmark regeneration failed (${error.message})`]),
    );
  }

  let report;
  try {
    report = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    invalidComparison(source, [`raw benchmark artifact is not valid JSON (${error.message})`]);
  }
  return validateBenchmarkReportShape(report, page, source, lockedInputs);
}

function mustArtifactFile(source, stat, artifactPath) {
  const errors = [];
  if (!stat.isFile() || stat.isSymbolicLink()) {
    errors.push(`raw benchmark artifact must be a regular non-symlink file: ${artifactPath}`);
  }
  if (stat.size <= 0 || stat.size > MAX_BENCHMARK_REPORT_BYTES) {
    errors.push(
      `raw benchmark artifact size must be between 1 and ${MAX_BENCHMARK_REPORT_BYTES} bytes`,
    );
  }
  if (errors.length > 0) invalidComparison(source, errors);
}

// ---------------------------------------------------------------------------
// Validation (mirrors specs/mailshade-seo/schema.md + on-page-seo.md)
// ---------------------------------------------------------------------------

function validatePageStructure(page, source, kind) {
  const errs = [];
  const must = (cond, msg) => {
    if (!cond) errs.push(msg);
  };
  const str = (v) => typeof v === 'string';

  must(
    str(page.slug) && SLUG_RE.test(page.slug) && page.slug.length <= 60,
    `slug must be kebab-case latin, ≤60 chars (got: ${JSON.stringify(page.slug)})`,
  );
  must(
    str(page.title) && page.title.length >= 40 && page.title.length <= 65,
    `title must be 40–65 chars (got ${page.title?.length})`,
  );
  must(
    str(page.description) && page.description.length >= 130 && page.description.length <= 165,
    `description must be 130–165 chars (got ${page.description?.length})`,
  );
  must(
    str(page.h1) && page.h1.length > 0 && page.h1.length <= 70,
    `h1 required, ≤70 chars (got ${page.h1?.length})`,
  );
  must(
    str(page.lead) && page.lead.length >= 500 && page.lead.length <= 1800,
    `lead must be 500–1800 chars, one paragraph (got ${page.lead?.length})`,
  );
  must(
    str(page.body) && page.body.length >= 200,
    `body required (HTML string, ≥200 chars; got ${page.body?.length})`,
  );
  must(
    Array.isArray(page.faq) && page.faq.length >= 4 && page.faq.length <= 8,
    `faq must have 4–8 items (got ${page.faq?.length})`,
  );
  if (Array.isArray(page.faq)) {
    page.faq.forEach((f, i) => {
      must(str(f?.q) && f.q.length > 0, `faq[${i}].q required`);
      must(str(f?.a) && f.a.length > 0, `faq[${i}].a required`);
    });
  }
  if (page.relatedLinks !== undefined) {
    must(Array.isArray(page.relatedLinks), `relatedLinks must be array if present`);
    if (Array.isArray(page.relatedLinks)) {
      page.relatedLinks.forEach((l, i) => {
        must(str(l?.slug) && SLUG_RE.test(l.slug), `relatedLinks[${i}].slug must be kebab-case`);
        must(str(l?.title) && l.title.length > 0, `relatedLinks[${i}].title required`);
        must(
          KIND_NAMES.includes(l?.kind),
          `relatedLinks[${i}].kind must be one of ${KIND_NAMES.join('|')}`,
        );
      });
    }
  }

  if (page.publishedAt !== undefined) {
    must(isIsoDate(page.publishedAt), `publishedAt must be YYYY-MM-DD if present`);
  }
  if (page.lastModified !== undefined) {
    must(isIsoDate(page.lastModified), `lastModified must be YYYY-MM-DD if present`);
  }

  if (kind === 'compare') {
    const audit = page.audit;
    must(isPlainObject(audit), `compare page requires an audit object`);

    if (isPlainObject(audit)) {
      must(isIsoDate(audit.reviewedAt), `audit.reviewedAt must be YYYY-MM-DD`);
      must(
        typeof audit.copySha256 === 'string' && SHA256_RE.test(audit.copySha256),
        `audit.copySha256 must be a lowercase SHA-256`,
      );
      must(
        audit.testedAt === null || isIsoDate(audit.testedAt),
        `audit.testedAt must be YYYY-MM-DD or null`,
      );
      if (isIsoDate(audit.reviewedAt) && isIsoDate(audit.testedAt)) {
        must(
          audit.testedAt <= audit.reviewedAt,
          `audit.testedAt cannot be later than audit.reviewedAt`,
        );
      }
      must(
        page.lastModified === audit.reviewedAt,
        `lastModified must equal audit.reviewedAt on compare pages`,
      );

      must(
        Array.isArray(audit.productVersions) && audit.productVersions.length >= 2,
        `audit.productVersions must contain at least two products`,
      );
      const productNames = new Set();
      if (Array.isArray(audit.productVersions)) {
        audit.productVersions.forEach((product, i) => {
          must(isPlainObject(product), `audit.productVersions[${i}] must be an object`);
          if (!isPlainObject(product)) return;
          must(
            str(product.name) && product.name.length > 0,
            `audit.productVersions[${i}].name required`,
          );
          must(
            str(product.version) && product.version.length > 0,
            `audit.productVersions[${i}].version required`,
          );
          must(
            isHttpsUrl(product.sourceUrl),
            `audit.productVersions[${i}].sourceUrl must be HTTPS`,
          );
          if (product.note !== undefined) {
            must(
              str(product.note) && product.note.length > 0,
              `audit.productVersions[${i}].note must be non-empty if present`,
            );
          }
          if (str(product.name)) {
            const key = product.name.toLocaleLowerCase('en-US');
            must(
              !productNames.has(key),
              `audit.productVersions contains duplicate product "${product.name}"`,
            );
            productNames.add(key);
          }
        });
      }

      must(isPlainObject(audit.methodology), `audit.methodology must be an object`);
      if (isPlainObject(audit.methodology)) {
        must(isHttpsUrl(audit.methodology.url), `audit.methodology.url must be HTTPS`);
        must(
          str(audit.methodology.summary) && audit.methodology.summary.length >= 80,
          `audit.methodology.summary must be at least 80 chars`,
        );
        if (audit.methodology.id !== undefined) {
          must(
            str(audit.methodology.id) && audit.methodology.id.length > 0,
            `audit.methodology.id must be non-empty if present`,
          );
        }
        if (audit.methodology.sha256 !== undefined) {
          must(
            typeof audit.methodology.sha256 === 'string' &&
              SHA256_RE.test(audit.methodology.sha256),
            `audit.methodology.sha256 must be a lowercase SHA-256 if present`,
          );
        }
      }

      must(isPlainObject(audit.result), `audit.result must be an object`);
      if (isPlainObject(audit.result)) {
        must(
          RESULT_STATUSES.includes(audit.result.status),
          `audit.result.status must be one of ${RESULT_STATUSES.join('|')}`,
        );
        must(
          str(audit.result.summary) && audit.result.summary.length >= 80,
          `audit.result.summary must be at least 80 chars`,
        );
        if (audit.result.rawResultsUrl !== undefined) {
          must(
            isBenchmarkResultsUrl(audit.result.rawResultsUrl),
            `audit.result.rawResultsUrl must be a query-free public Mailshade benchmark JSON URL if present`,
          );
        }
        if (audit.result.rawResultsSha256 !== undefined) {
          must(
            typeof audit.result.rawResultsSha256 === 'string' &&
              /^[a-f0-9]{64}$/.test(audit.result.rawResultsSha256),
            `audit.result.rawResultsSha256 must be a lowercase SHA-256 if present`,
          );
        }
        if (audit.result.outcomeClaim !== undefined) {
          must(
            str(audit.result.outcomeClaim) && audit.result.outcomeClaim.length > 0,
            `audit.result.outcomeClaim must be non-empty if present`,
          );
        }
        if (audit.result.status === 'pending') {
          must(audit.testedAt === null, `pending result requires audit.testedAt=null`);
          must(
            audit.result.rawResultsUrl === undefined,
            `pending result must not declare audit.result.rawResultsUrl`,
          );
          must(
            audit.result.rawResultsSha256 === undefined,
            `pending result must not declare audit.result.rawResultsSha256`,
          );
          must(
            audit.result.outcomeClaim === undefined,
            `pending result must not declare audit.result.outcomeClaim`,
          );
        }
        if (audit.result.status === 'verified' || audit.result.status === 'inconclusive') {
          must(isIsoDate(audit.testedAt), `${audit.result.status} result requires audit.testedAt`);
          must(
            isBenchmarkResultsUrl(audit.result.rawResultsUrl),
            `${audit.result.status} result requires audit.result.rawResultsUrl`,
          );
          must(
            typeof audit.result.rawResultsSha256 === 'string' &&
              /^[a-f0-9]{64}$/.test(audit.result.rawResultsSha256),
            `${audit.result.status} result requires audit.result.rawResultsSha256`,
          );
          must(
            str(audit.methodology?.id),
            `${audit.result.status} result requires audit.methodology.id`,
          );
          must(
            typeof audit.methodology?.sha256 === 'string' &&
              SHA256_RE.test(audit.methodology.sha256),
            `${audit.result.status} result requires audit.methodology.sha256`,
          );
        }
      }

      must(
        Array.isArray(audit.sources) && audit.sources.length >= 2,
        `audit.sources must contain at least two sources`,
      );
      const sourceUrls = new Set();
      if (Array.isArray(audit.sources)) {
        audit.sources.forEach((sourceItem, i) => {
          must(isPlainObject(sourceItem), `audit.sources[${i}] must be an object`);
          if (!isPlainObject(sourceItem)) return;
          must(
            str(sourceItem.title) && sourceItem.title.length > 0,
            `audit.sources[${i}].title required`,
          );
          must(
            str(sourceItem.publisher) && sourceItem.publisher.length > 0,
            `audit.sources[${i}].publisher required`,
          );
          must(isHttpsUrl(sourceItem.url), `audit.sources[${i}].url must be HTTPS`);
          must(
            isIsoDate(sourceItem.accessedAt),
            `audit.sources[${i}].accessedAt must be YYYY-MM-DD`,
          );
          if (isIsoDate(sourceItem.accessedAt) && isIsoDate(audit.reviewedAt)) {
            must(
              sourceItem.accessedAt <= audit.reviewedAt,
              `audit.sources[${i}].accessedAt cannot be after audit.reviewedAt`,
            );
          }
          if (isHttpsUrl(sourceItem.url)) {
            must(
              !sourceUrls.has(sourceItem.url),
              `audit.sources contains duplicate URL ${sourceItem.url}`,
            );
            sourceUrls.add(sourceItem.url);
          }
        });
      }
      if (Array.isArray(audit.productVersions)) {
        audit.productVersions.forEach((product, i) => {
          if (isPlainObject(product) && isHttpsUrl(product.sourceUrl)) {
            must(
              sourceUrls.has(product.sourceUrl),
              `audit.productVersions[${i}].sourceUrl must also appear in audit.sources`,
            );
          }
        });
      }
      if (
        isPlainObject(audit.result) &&
        (audit.result.status === 'verified' || audit.result.status === 'inconclusive') &&
        isBenchmarkResultsUrl(audit.result.rawResultsUrl)
      ) {
        must(
          sourceUrls.has(audit.result.rawResultsUrl),
          `audit.result.rawResultsUrl must also appear in audit.sources`,
        );
      }

      must(
        Array.isArray(audit.evidence) && audit.evidence.length >= 2,
        `audit.evidence must contain at least two claims`,
      );
      if (Array.isArray(audit.evidence)) {
        audit.evidence.forEach((evidence, i) => {
          must(isPlainObject(evidence), `audit.evidence[${i}] must be an object`);
          if (!isPlainObject(evidence)) return;
          must(
            str(evidence.claim) && evidence.claim.length >= 20,
            `audit.evidence[${i}].claim must be at least 20 chars`,
          );
          must(
            EVIDENCE_STATUSES.includes(evidence.status),
            `audit.evidence[${i}].status must be one of ${EVIDENCE_STATUSES.join('|')}`,
          );
          must(
            Array.isArray(evidence.sourceUrls),
            `audit.evidence[${i}].sourceUrls must be an array`,
          );
          if (Array.isArray(evidence.sourceUrls)) {
            if (evidence.status === 'verified') {
              must(
                evidence.sourceUrls.length > 0,
                `verified audit.evidence[${i}] requires a source URL`,
              );
            }
            evidence.sourceUrls.forEach((url, j) => {
              must(isHttpsUrl(url), `audit.evidence[${i}].sourceUrls[${j}] must be HTTPS`);
              must(
                sourceUrls.has(url),
                `audit.evidence[${i}].sourceUrls[${j}] must also appear in audit.sources`,
              );
            });
          }
          if (evidence.note !== undefined) {
            must(
              str(evidence.note) && evidence.note.length > 0,
              `audit.evidence[${i}].note must be non-empty if present`,
            );
          }
        });
        if (isPlainObject(audit.result) && RESULT_STATUSES.includes(audit.result.status)) {
          must(
            audit.evidence.some((evidence) => evidence?.status === audit.result.status),
            `audit.evidence must contain a claim with status ${audit.result.status}`,
          );
          if (audit.result.status === 'verified') {
            must(
              audit.evidence.every((evidence) => evidence?.status === 'verified'),
              `verified result cannot contain pending or inconclusive evidence`,
            );
          }
        }
      }

      must(isPlainObject(audit.disclosure), `audit.disclosure must be an object`);
      if (isPlainObject(audit.disclosure)) {
        must(
          audit.disclosure.relationship === 'publisher-is-mailshade-developer',
          `audit.disclosure.relationship must be publisher-is-mailshade-developer`,
        );
        must(
          str(audit.disclosure.statement) && audit.disclosure.statement.length >= 80,
          `audit.disclosure.statement must be at least 80 chars`,
        );
      }
    }
  }

  for (const field of KINDS[kind].required) {
    must(str(page[field]) && page[field].length > 0, `${kind} page requires non-empty "${field}"`);
  }

  if (errs.length > 0) {
    throw new Error(`Invalid ${kind} page in ${source}:\n  - ${errs.join('\n  - ')}`);
  }
}

export async function validatePage(page, source, kind, options = {}) {
  validatePageStructure(page, source, kind);
  if (kind !== 'compare') return;

  const comparativeOutcomeClaims = findComparativeOutcomeClaims(page);
  const status = page.audit.result.status;
  if (status === 'pending') {
    if (comparativeOutcomeClaims.length > 0) {
      invalidComparison(
        source,
        comparativeOutcomeClaims.map(
          ({ path, fragment }) =>
            `${path} contains an unverified comparative outcome claim: ${JSON.stringify(fragment)}`,
        ),
      );
    }
    validateComparisonCopyLock(page, source, options.approvedCopySha256);
    return;
  }

  const artifact = await verifyComparisonBenchmarkArtifact(page, source, options);
  if (status !== artifact.expectedStatus) {
    invalidComparison(source, [
      `audit.result.status=${status} disagrees with machine-derived raw benchmark status ${artifact.expectedStatus}`,
    ]);
  }
  if (comparativeOutcomeClaims.length > 0 && !artifact.categoryWinnerClaimEligible) {
    invalidComparison(
      source,
      comparativeOutcomeClaims.map(
        ({ path, fragment }) =>
          `${path} claims a comparative outcome but the raw benchmark has categoryWinnerClaimEligible=false: ${JSON.stringify(fragment)}`,
      ),
    );
  }
  if (artifact.categoryWinnerClaimEligible) {
    const expectedClaim = canonicalWinnerOutcomeClaim(artifact, page.audit.result.rawResultsUrl);
    const errors = [];
    if (page.audit.result.outcomeClaim !== expectedClaim) {
      errors.push(
        `audit.result.outcomeClaim must exactly match the machine-derived winner, versions, date, score, environment, input hashes, raw report URL and limits: ${JSON.stringify(expectedClaim)}`,
      );
    }
    for (const { path, fragment } of comparativeOutcomeClaims) {
      if (
        path !== 'audit.result.outcomeClaim' ||
        stripRenderedMarkup(page.audit.result.outcomeClaim) !== expectedClaim
      ) {
        errors.push(
          `${path} contains free-form comparative outcome copy; only the exact audit.result.outcomeClaim template is allowed: ${JSON.stringify(fragment)}`,
        );
      }
    }
    if (errors.length > 0) invalidComparison(source, errors);
  } else if (page.audit.result.outcomeClaim !== undefined) {
    invalidComparison(source, [
      `audit.result.outcomeClaim is forbidden without a machine-derived eligible winner`,
    ]);
  }
  validateComparisonCopyLock(page, source, options.approvedCopySha256);
}

// ---------------------------------------------------------------------------
// Detect slug collisions with hand-written entries in src/lib/<kind>-pages.ts
// ---------------------------------------------------------------------------

async function readExistingSlugs(libFile) {
  if (!existsSync(libFile)) return new Set();
  const src = await readFile(libFile, 'utf8');
  const slugs = new Set();
  for (const m of src.matchAll(/^\s*slug:\s*['"]([a-z0-9-]+)['"]\s*,/gm)) {
    slugs.add(m[1]);
  }
  return slugs;
}

async function loadApprovedCompareCopyLocks() {
  let lock;
  try {
    lock = JSON.parse(await readFile(COMPARE_COPY_LOCK_PATH, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read compare copy lock ${COMPARE_COPY_LOCK_PATH}: ${error.message}`);
  }
  const keys = isPlainObject(lock) ? Object.keys(lock).sort() : [];
  if (
    JSON.stringify(keys) !== JSON.stringify(['pages', 'schemaVersion']) ||
    lock.schemaVersion !== '1.0.0' ||
    !isPlainObject(lock.pages)
  ) {
    throw new Error('compare-copy-locks.json must use the exact locked schema');
  }
  for (const [slug, digest] of Object.entries(lock.pages)) {
    if (!SLUG_RE.test(slug) || typeof digest !== 'string' || !SHA256_RE.test(digest)) {
      throw new Error(`Invalid reviewed copy lock for ${JSON.stringify(slug)}`);
    }
  }
  return lock.pages;
}

async function loadKind(kind) {
  const dir = join(DATA_DIR, kind);
  if (!existsSync(dir)) return [];
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  const approvedCopyLocks = kind === 'compare' ? await loadApprovedCompareCopyLocks() : null;

  const pages = [];
  const seen = new Set();
  for (const f of files) {
    const path = join(dir, f);
    let raw;
    try {
      raw = JSON.parse(await readFile(path, 'utf8'));
    } catch (e) {
      throw new Error(`Cannot parse JSON ${path}: ${e.message}`);
    }
    if (kind === 'compare' && approvedCopyLocks[raw.slug] === undefined) {
      throw new Error(`Missing separately reviewed copy lock for compare slug ${raw.slug}`);
    }
    await validatePage(raw, path, kind, {
      approvedCopySha256: approvedCopyLocks?.[raw.slug],
    });
    if (seen.has(raw.slug)) {
      throw new Error(`Duplicate slug "${raw.slug}" in data/seo/${kind}/ (file: ${f})`);
    }
    seen.add(raw.slug);
    pages.push({ source: f, page: raw });
  }
  if (kind === 'compare') {
    const unusedLocks = Object.keys(approvedCopyLocks).filter((slug) => !seen.has(slug));
    if (unusedLocks.length > 0) {
      throw new Error(`Orphan reviewed compare copy lock(s): ${unusedLocks.sort().join(', ')}`);
    }
  }
  return pages;
}

function renderGenerated(kind, pages) {
  const { type, constName } = KINDS[kind];
  return [
    '// AUTO-GENERATED by scripts/seo-merge.mjs — DO NOT EDIT.',
    `// Source: data/seo/${kind}/*.json`,
    '// Regenerate: pnpm seo:merge',
    '',
    `import type { ${type} } from "./pages";`,
    '',
    `export const ${constName}: ${type}[] = ` +
      JSON.stringify(
        pages.map((p) => p.page),
        null,
        2,
      ) +
      ';',
    '',
  ].join('\n');
}

async function main() {
  // Pass 1: load + validate every kind and count pages BEFORE writing anything,
  // so the floor guard below can abort cleanly without leaving a half-written tree.
  const perKind = [];
  let total = 0;
  for (const kind of KIND_NAMES) {
    const existing = await readExistingSlugs(join(LIB_DIR, `${kind}-pages.ts`));
    const loaded = await loadKind(kind);

    for (const { page, source } of loaded) {
      if (existing.has(page.slug)) {
        throw new Error(
          `Slug collision: "${page.slug}" already exists in src/lib/${kind}-pages.ts (file: ${source})`,
        );
      }
    }

    console.log(`[seo-merge] ${kind}: ${loaded.length} page(s) from JSON`);
    total += loaded.length;
    perKind.push({ kind, loaded });
  }

  // Empty-tree / floor guard. Catches accidental deletion of the source JSON
  // before it can silently emit empty route arrays. Applies to both --validate
  // and merge modes; throwing here means merge never writes when total < floor.
  if (total < MIN_PAGES) {
    throw new Error(
      `total page count ${total} is below the expected floor of ${MIN_PAGES}. ` +
        `This usually means data/seo/**/*.json was accidentally deleted or moved. ` +
        `If this drop is intentional, re-run with SEO_MIN_PAGES=${total}.`,
    );
  }

  // Pass 2: emit generated files (merge mode only).
  if (!VALIDATE_ONLY) {
    for (const { kind, loaded } of perKind) {
      const out = renderGenerated(kind, loaded);
      await writeFile(join(LIB_DIR, `${kind}-pages.generated.ts`), out);
      console.log(`[seo-merge] wrote src/lib/${kind}-pages.generated.ts`);
    }
  }

  if (VALIDATE_ONLY) {
    console.log(`[seo-merge] --validate: OK (${total} page(s)), nothing written.`);
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((e) => {
    console.error('[seo-merge] ERROR:', e.message);
    process.exit(1);
  });
}
