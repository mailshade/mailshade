#!/usr/bin/env node
// W1 retention from docs/metrics/sample-cws-stats.csv. No deps.
// Formula: active installs at t+7d / installs at t. Prints one line.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const csvPath = resolve(here, "sample-cws-stats.csv");

let raw;
try {
  raw = readFileSync(csvPath, "utf8");
} catch (err) {
  console.error(`compute-w1-retention: cannot read ${csvPath}: ${err.message}`);
  process.exit(1);
}

const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
if (lines.length < 2) {
  console.error("compute-w1-retention: CSV has no data rows");
  process.exit(1);
}

const header = lines[0].split(",");
const dateCol = header.indexOf("Date");
const installCol = header.indexOf("Active installs");
if (dateCol < 0 || installCol < 0) {
  console.error("compute-w1-retention: missing Date or Active installs column");
  process.exit(1);
}

const rows = lines.slice(1).map((line) => {
  const cells = line.split(",");
  return { date: cells[dateCol], installs: Number(cells[installCol]) };
});

const baseline = rows[0];
const target = new Date(`${baseline.date}T00:00:00Z`);
if (!Number.isFinite(baseline.installs) || Number.isNaN(target.getTime())) {
  console.error("compute-w1-retention: malformed baseline row");
  process.exit(1);
}
target.setUTCDate(target.getUTCDate() + 7);
const targetDate = target.toISOString().slice(0, 10);
const cohort = rows.find((r) => r.date === targetDate);
if (!cohort) {
  console.error(`compute-w1-retention: no row for t+7d (${targetDate})`);
  process.exit(1);
}
if (baseline.installs <= 0) {
  console.error("compute-w1-retention: baseline installs is non-positive");
  process.exit(1);
}

const ratio = (cohort.installs / baseline.installs) * 100;
console.log(`W1 retention: ${ratio.toFixed(2)}%`);
