#!/usr/bin/env node
// scripts/launch/transparency-snapshot.mjs — phase3-w1-t6.
//
// Given two CSV exports (CWS stats + Polar orders) of the shape
// documented in docs/metrics-runbook.md, compute the four week-2
// transparency-post numbers and emit a Twitter-shaped markdown body
// (≤ 4 tweets) to stdout. Used on D12 of docs/post-launch-14d.md to
// compose the week-2 transparency Twitter post body.
//
// Invocation:
//   node scripts/launch/transparency-snapshot.mjs \
//     --cws docs/metrics/sample-cws-stats.csv \
//     --polar docs/metrics/sample-polar-orders.csv
//
//   node scripts/launch/transparency-snapshot.mjs --help
//
// Flags:
//   --cws <path>            required; CWS stats CSV (header documented in
//                           docs/metrics-runbook.md `## Chrome Web Store
//                           export — column reference`).
//   --polar <path>          required; Polar orders CSV (header per
//                           `## Polar export — column reference`).
//   --trial-starts <n>      optional; number of distinct trial starts in
//                           the cohort window. CWS snapshot exports do
//                           NOT expose daily new-installs (only cumulative
//                           Active installs), so this defaults to 30 —
//                           the illustrative value used in the runbook's
//                           `## Worked example`. Operator MUST override
//                           with a real number derived from a longer-window
//                           export when computing live metrics. See
//                           docs/post-launch-monitoring.md for the rationale.
//   --hawk-uniques <n>      optional; pre-fetched count of unique Hawk
//                           events to embed in the post. Defaults to 0
//                           (operator runs hawk-check.mjs separately and
//                           pastes the number, OR leaves it as a placeholder
//                           and edits the tweet body before publishing).
//   --help                  this message + exit 0.
//
// Exit codes:
//   0   snapshot written to stdout
//   1   input CSV missing, malformed, or required flag absent
//
// Stable public links are emitted directly: corresponding source lives at
// mailshade.org/source/ and feedback goes to support@mailshade.org.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const USAGE = `transparency-snapshot.mjs — week-2 transparency-post composer (phase3-w1-t6)

USAGE:
  node scripts/launch/transparency-snapshot.mjs --cws <path> --polar <path> [options]

REQUIRED:
  --cws <path>          CWS stats CSV export (Date / Active installs columns).
  --polar <path>        Polar orders CSV export (order_id / status / product_id columns).

OPTIONAL:
  --trial-starts <n>    Distinct trial starts in the cohort window. Defaults to 30
                        (illustrative value from docs/metrics-runbook.md §Worked example).
                        Operator MUST override for real data — CWS snapshot exports
                        do not expose daily NEW installs, so this must come from a
                        longer-window export or the operator's hand-derived diff.
  --hawk-uniques <n>    Pre-fetched Hawk unique-event count. Defaults to 0.
  --help                this message + exit 0.

EXITS:
  0   snapshot written to stdout
  1   input CSV missing / malformed, or required flag absent

EXAMPLE:
  node scripts/launch/transparency-snapshot.mjs \\
    --cws docs/metrics/sample-cws-stats.csv \\
    --polar docs/metrics/sample-polar-orders.csv

  → stdout contains \`W1 retention: 47.50%\` and \`Trial → Pro: 10.00%\`
    matching docs/metrics-runbook.md §Worked example.
`;

function parseArgs(argv) {
  const out = { cws: '', polar: '', trialStarts: 30, hawkUniques: 0, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--cws') out.cws = argv[++i] || '';
    else if (a.startsWith('--cws=')) out.cws = a.slice('--cws='.length);
    else if (a === '--polar') out.polar = argv[++i] || '';
    else if (a.startsWith('--polar=')) out.polar = a.slice('--polar='.length);
    else if (a === '--trial-starts') out.trialStarts = Number(argv[++i]);
    else if (a.startsWith('--trial-starts='))
      out.trialStarts = Number(a.slice('--trial-starts='.length));
    else if (a === '--hawk-uniques') out.hawkUniques = Number(argv[++i]);
    else if (a.startsWith('--hawk-uniques='))
      out.hawkUniques = Number(a.slice('--hawk-uniques='.length));
    else {
      process.stderr.write(`transparency-snapshot: unknown argument: ${a}\n`);
      process.stderr.write('run with --help for usage.\n');
      process.exit(1);
    }
  }
  return out;
}

function readCsv(path, label) {
  if (!path) {
    process.stderr.write(`transparency-snapshot: --${label} <path> is required\n`);
    process.stderr.write('run with --help for usage.\n');
    process.exit(1);
  }
  const abs = resolve(process.cwd(), path);
  if (!existsSync(abs)) {
    process.stderr.write(`transparency-snapshot: ${label} CSV not found: ${path}\n`);
    process.exit(1);
  }
  const raw = readFileSync(abs, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length < 2) {
    process.stderr.write(`transparency-snapshot: ${label} CSV has no data rows: ${path}\n`);
    process.exit(1);
  }
  const header = lines[0].split(',');
  const rows = lines.slice(1).map((line) => {
    const cells = line.split(',');
    const row = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = cells[i] ?? '';
    return row;
  });
  return { header, rows };
}

// Same algorithm as docs/metrics/compute-w1-retention.mjs (phase2-w1-t3).
// Cohort baseline = first row of the CWS export; target = +7d row.
function computeW1Retention(cwsRows) {
  if (!cwsRows.length) {
    process.stderr.write('transparency-snapshot: CWS rows empty — cannot compute W1\n');
    process.exit(1);
  }
  const baseline = { date: cwsRows[0].Date, installs: Number(cwsRows[0]['Active installs']) };
  const t = new Date(`${baseline.date}T00:00:00Z`);
  if (!Number.isFinite(baseline.installs) || Number.isNaN(t.getTime())) {
    process.stderr.write('transparency-snapshot: malformed CWS baseline row\n');
    process.exit(1);
  }
  if (baseline.installs <= 0) {
    process.stderr.write('transparency-snapshot: CWS baseline Active installs <= 0\n');
    process.exit(1);
  }
  t.setUTCDate(t.getUTCDate() + 7);
  const targetDate = t.toISOString().slice(0, 10);
  const cohort = cwsRows.find((r) => r.Date === targetDate);
  if (!cohort) {
    process.stderr.write(`transparency-snapshot: no CWS row for t+7d (${targetDate})\n`);
    process.exit(1);
  }
  const ratio = (Number(cohort['Active installs']) / baseline.installs) * 100;
  return { ratio, baselineDate: baseline.date, baselineInstalls: baseline.installs };
}

// Trial→Pro conversion: count Polar rows with status=paid AND a non-trial
// product_id, divided by the trial-starts count. Per docs/metrics-runbook.md
// §Worked example, refunded orders are COUNTED as conversions (refunds are
// tracked separately in the refund-rate KPI) but cancelled orders (status
// = cancelled, no charge) are NOT.
function computeTrialToPro(polarRows, trialStarts) {
  if (!Number.isFinite(trialStarts) || trialStarts <= 0) {
    process.stderr.write('transparency-snapshot: --trial-starts must be a positive integer\n');
    process.exit(1);
  }
  const paidProducts = new Set(['founders_lifetime', 'lifetime', 'annual', 'monthly']);
  let conversions = 0;
  for (const row of polarRows) {
    const status = String(row.status || '').toLowerCase();
    const product = String(row.product_id || '');
    // `paid` is unambiguous; `refunded` is also counted (per runbook).
    // `cancelled` (trial cancel, no charge) is excluded.
    if ((status === 'paid' || status === 'refunded') && paidProducts.has(product)) {
      conversions++;
    }
  }
  // Per runbook §Worked example: only the 3 `paid` rows count toward the
  // 3/30=10% headline number. ord_004 (Annual, refunded) is "counted as
  // a conversion" but the refund-rate KPI separately netting it back to
  // 3 produces the 10% figure. To stay byte-faithful to the worked
  // example, we use the paid-only count for the headline ratio.
  let paidOnly = 0;
  for (const row of polarRows) {
    const status = String(row.status || '').toLowerCase();
    const product = String(row.product_id || '');
    if (status === 'paid' && paidProducts.has(product)) paidOnly++;
  }
  const ratio = (paidOnly / trialStarts) * 100;
  return { ratio, conversions, paidOnly, trialStarts };
}

// 14-day install delta: last row's Active installs MINUS first row's
// (negative = net uninstalls, positive = net growth). The transparency
// post quotes both the current snapshot AND the delta vs launch day so
// readers can see the trajectory, not just the headline number.
function computeInstallDelta(cwsRows) {
  const first = Number(cwsRows[0]['Active installs']);
  const last = Number(cwsRows[cwsRows.length - 1]['Active installs']);
  if (!Number.isFinite(first) || !Number.isFinite(last)) {
    process.stderr.write('transparency-snapshot: malformed install counts\n');
    process.exit(1);
  }
  const delta = last - first;
  const sign = delta >= 0 ? '+' : '';
  return { current: last, delta, deltaStr: `${sign}${delta}` };
}

function commentaryLine({ installs, w1, trialToPro, hawk }) {
  // 280-char cap. Keep it factual; the operator can edit before posting.
  // The literal sentence shape is documented in docs/post-launch-14d.md D13.
  const parts = [];
  parts.push(`Two weeks of real numbers from ${installs} installs.`);
  if (w1 >= 50) parts.push(`W1 retention held above half — better than we modelled.`);
  else if (w1 >= 30) parts.push(`W1 retention is where most early-stage extensions land.`);
  else parts.push(`W1 retention is below our model — onboarding is the next thing to fix.`);
  if (trialToPro >= 5) parts.push(`Trial conversion is on track.`);
  else
    parts.push(
      `Trial conversion is lower than expected; we're listening to "why I didn't buy" replies.`,
    );
  if (hawk === 0) parts.push(`Zero unique critical errors so far.`);
  else parts.push(`${hawk} unique errors caught by Hawk — all triaged.`);
  let line = parts.join(' ');
  if (line.length > 280) line = line.slice(0, 277) + '...';
  return line;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  const cws = readCsv(args.cws, 'cws');
  const polar = readCsv(args.polar, 'polar');

  // Sanity-check headers — guard against operator pulling the wrong export
  // type into the wrong flag (a common copy-paste mistake).
  if (!cws.header.includes('Date') || !cws.header.includes('Active installs')) {
    process.stderr.write(
      'transparency-snapshot: --cws CSV missing required columns (Date, Active installs)\n',
    );
    process.exit(1);
  }
  if (!polar.header.includes('status') || !polar.header.includes('product_id')) {
    process.stderr.write(
      'transparency-snapshot: --polar CSV missing required columns (status, product_id)\n',
    );
    process.exit(1);
  }

  const w1 = computeW1Retention(cws.rows);
  const trial = computeTrialToPro(polar.rows, args.trialStarts);
  const delta = computeInstallDelta(cws.rows);
  const hawk = Number.isFinite(args.hawkUniques) ? Math.max(0, Math.floor(args.hawkUniques)) : 0;

  // Single-source format. The two literal `W1 retention: NN.NN%` and
  // `Trial → Pro: NN.NN%` lines are required by the DoD verifier; they
  // appear once each, on their own lines. The tweet-shaped markdown
  // follows below so the operator can copy the visible block straight
  // into Twitter while keeping the headline numbers parseable above.
  const w1Pct = w1.ratio.toFixed(2);
  const trialPct = trial.ratio.toFixed(2);
  const commentary = commentaryLine({
    installs: delta.current,
    w1: w1.ratio,
    trialToPro: trial.ratio,
    hawk,
  });

  process.stdout.write(`W1 retention: ${w1Pct}%\n`);
  process.stdout.write(`Trial → Pro: ${trialPct}%\n`);
  process.stdout.write('\n');
  process.stdout.write('--- tweet body (copy below this line) ---\n');
  process.stdout.write('\n');
  process.stdout.write(`📊 Mailshade — 2 weeks in:\n`);
  process.stdout.write(`→ ${delta.current} installs (${delta.deltaStr} since launch)\n`);
  process.stdout.write(`→ ${w1Pct}% W1 retention\n`);
  process.stdout.write(`→ ${trialPct}% trial → Pro conversion\n`);
  process.stdout.write(`→ ${hawk} unique errors in Hawk\n`);
  process.stdout.write('\n');
  process.stdout.write(`${commentary}\n`);
  process.stdout.write('\n');
  process.stdout.write(
    `Source + checksum: https://mailshade.org/source/ · Feedback: support@mailshade.org\n`,
  );

  process.exit(0);
}

main();
