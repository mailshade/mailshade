#!/usr/bin/env node
/* global console, process */
/**
 * check-bundle-size — phase1-w2 DoD #5 gate.
 *
 * Runs after `pnpm build` against `.output/chrome-mv3/` and enforces:
 *   - each content script ≤ 80 KB raw
 *   - popup raw total (popup.html + eager popup chunks + popup-eager stylesheet) ≤ 150 KB
 *   - report raw total (report.html + eager report chunks + report-eager stylesheet) ≤ 280 KB
 *
 * "Eager" here means files that block first paint — i.e. the chunks the
 * surface HTML names directly via <script src> or <link rel="modulepreload">,
 * plus the <link rel="stylesheet"> CSS. Async/lazy chunks (Recharts via
 * React.lazy, Hawk via dynamic import) are intentionally NOT counted — that
 * matches the trim-strategy locked in by phase1-w2-t6.
 *
 * Resolution algorithm is documented in docs/bundle-budget.md.
 *
 * Exit codes: 0 = all within budget. 1 = at least one violation; the message
 * names the violator(s) and their raw bytes vs cap.
 */
import { readFileSync, statSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const outDir = resolve(repoRoot, '.output/chrome-mv3');

const KB = 1024;
const CONTENT_CAP = 80 * KB;
const POPUP_CAP = 150 * KB;
const REPORT_CAP = 280 * KB;

const CONTENT_SCRIPTS = [
  'content-gmail.js',
  'content-outlook.js',
  'content-superhuman.js',
  'content-yahoo.js',
  'content-protonmail.js',
  'content-unknown-pixels.js',
  'content-scripts/mailshade-success.js',
];

function fail(msg) {
  console.error('check-bundle-size: ' + msg);
  process.exit(1);
}

if (!existsSync(outDir)) {
  fail(`build output ${outDir} not found — run \`pnpm build\` first`);
}

function size(absPath) {
  return statSync(absPath).size;
}

/**
 * Resolve every URL the given HTML file pulls in eagerly:
 *   - the main <script type="module" src="...">
 *   - every <link rel="modulepreload" href="...">
 *   - every <link rel="stylesheet" href="...">
 *
 * Returns absolute file paths inside `outDir`. WXT emits the build relative
 * to the extension root (`/chunks/...`, `/assets/...`); we strip the leading
 * slash and resolve against `outDir`.
 */
function resolveEagerAssets(htmlAbsPath) {
  const html = readFileSync(htmlAbsPath, 'utf8');
  const urls = new Set();

  const scriptRe = /<script\b[^>]*\bsrc\s*=\s*"([^"]+)"/gi;
  const preloadRe = /<link\b[^>]*\brel\s*=\s*"modulepreload"[^>]*\bhref\s*=\s*"([^"]+)"/gi;
  const stylesheetRe = /<link\b[^>]*\brel\s*=\s*"stylesheet"[^>]*\bhref\s*=\s*"([^"]+)"/gi;

  for (const re of [scriptRe, preloadRe, stylesheetRe]) {
    let m;
    while ((m = re.exec(html)) !== null) {
      urls.add(m[1]);
    }
  }

  return [...urls].map((u) => {
    const rel = u.replace(/^\//, '');
    return resolve(outDir, rel);
  });
}

function surfaceBudget(label, htmlName, cap) {
  const htmlPath = resolve(outDir, htmlName);
  if (!existsSync(htmlPath)) {
    return { label, cap, total: 0, breakdown: [], missing: htmlName };
  }

  const eager = resolveEagerAssets(htmlPath);
  const breakdown = [];
  let total = size(htmlPath);
  breakdown.push({ file: htmlName, bytes: size(htmlPath) });

  for (const abs of eager) {
    if (!existsSync(abs)) {
      return {
        label,
        cap,
        total: 0,
        breakdown,
        missing: abs.replace(outDir + '/', ''),
      };
    }
    const b = size(abs);
    total += b;
    breakdown.push({ file: abs.replace(outDir + '/', ''), bytes: b });
  }

  return { label, cap, total, breakdown };
}

const rows = [];
const violations = [];

for (const f of CONTENT_SCRIPTS) {
  const abs = resolve(outDir, f);
  if (!existsSync(abs)) {
    violations.push(`missing content script: ${f}`);
    rows.push({ surface: f, raw: 0, cap: CONTENT_CAP, pass: false });
    continue;
  }
  const b = size(abs);
  const pass = b <= CONTENT_CAP;
  rows.push({ surface: f, raw: b, cap: CONTENT_CAP, pass });
  if (!pass) {
    violations.push(
      `${f}: ${b} B (${(b / KB).toFixed(2)} KB) exceeds cap ${CONTENT_CAP} B (${CONTENT_CAP / KB} KB)`,
    );
  }
}

const popup = surfaceBudget('popup', 'popup.html', POPUP_CAP);
const report = surfaceBudget('report', 'report.html', REPORT_CAP);

for (const s of [popup, report]) {
  if (s.missing) {
    violations.push(`${s.label}: referenced asset missing — ${s.missing}`);
    rows.push({ surface: s.label, raw: 0, cap: s.cap, pass: false });
    continue;
  }
  const pass = s.total <= s.cap;
  rows.push({ surface: s.label, raw: s.total, cap: s.cap, pass });
  if (!pass) {
    violations.push(
      `${s.label} raw total: ${s.total} B (${(s.total / KB).toFixed(2)} KB) exceeds cap ${s.cap} B (${s.cap / KB} KB)`,
    );
  }
}

// Print table — columns: surface, raw bytes, raw KB, cap KB, pct, status
const headers = ['surface', 'raw B', 'raw KB', 'cap KB', 'pct', 'status'];
const rowsFmt = rows.map((r) => [
  r.surface,
  String(r.raw),
  (r.raw / KB).toFixed(2),
  String(r.cap / KB),
  r.raw === 0 ? '—' : ((r.raw / r.cap) * 100).toFixed(1) + '%',
  r.pass ? 'PASS' : 'FAIL',
]);
const widths = headers.map((h, i) => Math.max(h.length, ...rowsFmt.map((row) => row[i].length)));
function fmtRow(cells) {
  return cells.map((c, i) => c.padEnd(widths[i])).join('  ');
}

console.log('check-bundle-size — phase1-w2 DoD #5');
console.log(fmtRow(headers));
console.log(fmtRow(widths.map((w) => '-'.repeat(w))));
for (const r of rowsFmt) console.log(fmtRow(r));

if (popup.breakdown.length) {
  console.log('\npopup eager breakdown:');
  for (const e of popup.breakdown) console.log(`  ${e.bytes.toString().padStart(7)} B  ${e.file}`);
  console.log(`  ${'-'.repeat(7)}    ${'-'.repeat(30)}`);
  console.log(`  ${popup.total.toString().padStart(7)} B  TOTAL`);
}
if (report.breakdown.length) {
  console.log('\nreport eager breakdown:');
  for (const e of report.breakdown) console.log(`  ${e.bytes.toString().padStart(7)} B  ${e.file}`);
  console.log(`  ${'-'.repeat(7)}    ${'-'.repeat(30)}`);
  console.log(`  ${report.total.toString().padStart(7)} B  TOTAL`);
}

if (violations.length) {
  console.error('\nBUDGET FAIL:');
  for (const v of violations) console.error('  - ' + v);
  process.exit(1);
}

console.log('\nbundle budget: all surfaces within budget');
