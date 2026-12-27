#!/usr/bin/env node
// qa-matrix-checklist.mjs — parses docs/qa-matrix-results.md and asserts
// every (client, scenario) cell carries a valid Status. Exits 1 if any
// cell uses an unknown status, is blank, or is `pending` without a
// matching ACTION line in BLOCKERS.md.
//
// Zero dependencies — regex parse over the markdown tables.

import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const RESULTS_PATH = resolve(REPO_ROOT, 'docs/qa-matrix-results.md');
const BLOCKERS_PATH = resolve(REPO_ROOT, 'BLOCKERS.md');

const ALLOWED_STATUSES = new Set([
  'pass',
  'fail',
  'n/a',
  'blocked-by-creds',
  'pending',
]);

// Canonical client labels — must match exactly (case-insensitive on the
// left-hand cell). The order of this array is the order the summary
// table renders.
const CLIENTS = [
  'Gmail',
  'Outlook consumer',
  'Outlook OWA/365',
  'Superhuman',
  'Yahoo Mail',
  'ProtonMail',
];

// Scenario headings as written in the markdown. The script anchors on
// the leading `## Scenario N` and grabs whatever short label follows the
// em-dash for the summary table.
const SCENARIO_PREFIX = '## Scenario ';

function fail(message) {
  // eslint-disable-next-line no-console
  console.error(`\x1b[31m✘ ${message}\x1b[0m`);
}

function info(message) {
  // eslint-disable-next-line no-console
  console.log(message);
}

function readFileOrDie(path) {
  if (!existsSync(path)) {
    fail(`missing required file: ${path}`);
    process.exit(1);
  }
  return readFileSync(path, 'utf8');
}

function parseScenarios(markdown) {
  // Split on `## Scenario N — <label>` headings.
  const blocks = markdown.split(/(?=^## Scenario \d+)/m);
  const scenarios = [];
  for (const block of blocks) {
    if (!block.startsWith(SCENARIO_PREFIX)) continue;
    const headingMatch = block.match(/^## Scenario (\d+)\s*—\s*(.+)$/m);
    if (!headingMatch) continue;
    const number = parseInt(headingMatch[1], 10);
    const label = headingMatch[2].trim();
    scenarios.push({ number, label, body: block });
  }
  return scenarios;
}

function parseRows(scenarioBlock) {
  // Pick the FIRST markdown table inside the scenario block. The table
  // starts at a line beginning `| Client |` and ends at the first blank
  // line after the divider.
  const lines = scenarioBlock.split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\|\s*Client\s*\|/i.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start === -1) return [];

  const rows = [];
  // Skip header (start) and divider (start+1).
  for (let i = start + 2; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) break;
    if (!line.trim().startsWith('|')) break;
    // Split on `|` and trim. First and last entries are empty edges.
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    const [client, status, evidence, lastVerified, ...notesParts] = cells;
    rows.push({
      client,
      status: status.toLowerCase(),
      evidence,
      lastVerified,
      notes: notesParts.join(' | ').trim(),
      lineNumber: i + 1, // 1-indexed for human consumption
    });
  }
  return rows;
}

function pendingHasBlocker(blockersMarkdown, client, scenarioNumber) {
  // ACTION line must mention both the client name (case-insensitive) and
  // the scenario number ("scenario 3" or "Scenario #3").
  const clientPattern = new RegExp(
    `\\b${client.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\b`,
    'i',
  );
  const scenarioPattern = new RegExp(`scenario\\s*#?\\s*${scenarioNumber}\\b`, 'i');
  const lines = blockersMarkdown.split('\n');
  for (const line of lines) {
    if (!/^\s*-\s*ACTION/i.test(line)) continue;
    if (clientPattern.test(line) && scenarioPattern.test(line)) {
      return true;
    }
  }
  return false;
}

function main() {
  const resultsMd = readFileOrDie(RESULTS_PATH);
  const blockersMd = existsSync(BLOCKERS_PATH) ? readFileSync(BLOCKERS_PATH, 'utf8') : '';
  const scenarios = parseScenarios(resultsMd);

  if (scenarios.length !== 5) {
    fail(
      `expected 5 scenario tables in docs/qa-matrix-results.md, found ${scenarios.length}`,
    );
    process.exit(1);
  }

  const violations = [];
  const summary = []; // {scenarioLabel, byStatus: {pass: n, ...}}

  for (const scenario of scenarios) {
    const rows = parseRows(scenario.body);
    if (rows.length !== CLIENTS.length) {
      violations.push(
        `Scenario ${scenario.number}: expected ${CLIENTS.length} client rows, found ${rows.length}`,
      );
      continue;
    }

    // Verify the row clients match the canonical list, in order. We're
    // strict about order so reading the matrix top-to-bottom always
    // gives the same client sequence.
    for (let i = 0; i < CLIENTS.length; i++) {
      if (rows[i].client.toLowerCase() !== CLIENTS[i].toLowerCase()) {
        violations.push(
          `Scenario ${scenario.number} row ${i + 1}: expected client "${CLIENTS[i]}", got "${rows[i].client}"`,
        );
      }
    }

    const byStatus = { pass: 0, fail: 0, 'n/a': 0, 'blocked-by-creds': 0, pending: 0 };

    for (const row of rows) {
      // 1) Status must be in the allowed enum.
      if (!ALLOWED_STATUSES.has(row.status)) {
        violations.push(
          `Scenario ${scenario.number} / ${row.client}: invalid status "${row.status}" ` +
            `(allowed: ${[...ALLOWED_STATUSES].join(', ')})`,
        );
        continue;
      }
      byStatus[row.status] = (byStatus[row.status] || 0) + 1;

      // 2) Evidence must be non-empty (not just `—` or blank) when status is `pass`.
      if (row.status === 'pass' && (!row.evidence || row.evidence === '—')) {
        violations.push(
          `Scenario ${scenario.number} / ${row.client}: status=pass but Evidence column is empty`,
        );
      }

      // 3) `pending` requires a matching BLOCKERS.md ACTION line.
      if (row.status === 'pending') {
        if (!pendingHasBlocker(blockersMd, row.client, scenario.number)) {
          violations.push(
            `Scenario ${scenario.number} / ${row.client}: status=pending without a matching ACTION line in BLOCKERS.md ` +
              `(expected an ACTION line citing "${row.client}" and "scenario ${scenario.number}")`,
          );
        }
      }

      // 4) `fail` is treated as a hard block at submit-gate. Permitted in
      //    the file (so a bug-hunter run can record observed failures)
      //    but flagged loudly so the launcher notices.
      if (row.status === 'fail') {
        violations.push(
          `Scenario ${scenario.number} / ${row.client}: status=fail — blocks Web Store submit. ` +
            `Resolve the bug or downgrade to pending+BLOCKERS.md`,
        );
      }
    }

    summary.push({ label: `S${scenario.number} ${scenario.label}`, byStatus });
  }

  if (violations.length) {
    fail(`QA matrix checklist FAILED — ${violations.length} violation(s):`);
    for (const v of violations) {
      // eslint-disable-next-line no-console
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  info('\x1b[32m✓ QA matrix checklist OK\x1b[0m');
  info('');
  info('Summary:');
  // Render a tiny ascii table: scenario, pass, fail, n/a, blocked, pending.
  const header = '| Scenario'.padEnd(60) + '| pass | fail | n/a | blocked | pending |';
  info(header);
  info('|' + '-'.repeat(header.length - 2) + '|');
  const totals = { pass: 0, fail: 0, 'n/a': 0, 'blocked-by-creds': 0, pending: 0 };
  for (const row of summary) {
    const cells =
      `| ${row.label}`.padEnd(60) +
      `|  ${row.byStatus.pass}  ` +
      `|  ${row.byStatus.fail}  ` +
      `|  ${row.byStatus['n/a']}  ` +
      `|  ${row.byStatus['blocked-by-creds']}    ` +
      `|  ${row.byStatus.pending}   |`;
    info(cells);
    for (const k of Object.keys(totals)) totals[k] += row.byStatus[k] || 0;
  }
  info('|' + '-'.repeat(header.length - 2) + '|');
  info(
    `| TOTAL`.padEnd(60) +
      `|  ${totals.pass}  ` +
      `|  ${totals.fail}  ` +
      `|  ${totals['n/a']}  ` +
      `|  ${totals['blocked-by-creds']}    ` +
      `|  ${totals.pending}   |`,
  );

  // Final submit-gate hint.
  const remaining = totals.pending + totals.fail;
  if (remaining === 0) {
    info('');
    info('\x1b[32mSubmit gate: OK — no pending or fail cells.\x1b[0m');
  } else {
    info('');
    info(
      `\x1b[33mSubmit gate: ${remaining} cell(s) still pending/fail — see BLOCKERS.md.\x1b[0m`,
    );
  }
  process.exit(0);
}

main();
