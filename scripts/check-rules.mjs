#!/usr/bin/env node
/* global console, process */
/**
 * check-rules — validate bundled DNR pixel ruleset:
 *  - parses as JSON,
 *  - is generated exactly from the reviewed provenance catalog,
 *  - every entry has a unique numeric id, action.type === 'block', and a
 *    truthy condition.urlFilter,
 *  - every rule has a sourced positive; multipurpose hosts also have a
 *    same-host benign control; whole-host rules require an explicit dedicated
 *    tracker-host review.
 *
 * Exits 0 on success, non-zero with a clear message on failure.
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generatedPixelRules,
  generatedVendorMap,
  REVIEWED_AT,
  SOURCE_DEFINITIONS,
  TRACKER_RULE_CATALOG,
} from './generate-tracker-rules.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PIXELS = join(ROOT, 'src', 'public', 'rules', 'pixels.json');
const VENDORS = join(ROOT, 'src', 'public', 'trackers', 'vendors.json');
const CATALOG = join(ROOT, 'src', 'core', '__tests__', 'fixtures', 'tracker-rules.v2.json');
const REL = relative(ROOT, PIXELS);

function fail(msg) {
  console.error(`check:rules FAIL — ${msg}`);
  process.exit(1);
}

let raw;
try {
  raw = readFileSync(PIXELS, 'utf8');
} catch (err) {
  fail(`cannot read ${REL}: ${err.message}`);
}

let rules;
try {
  rules = JSON.parse(raw);
} catch (err) {
  fail(`${REL} is not valid JSON: ${err.message}`);
}

if (!Array.isArray(rules)) fail(`${REL} must be a JSON array, got ${typeof rules}`);
if (rules.length === 0) fail(`${REL} must not be empty`);

const seenIds = new Set();
for (let i = 0; i < rules.length; i++) {
  const r = rules[i];
  if (!r || typeof r !== 'object') fail(`entry #${i} is not an object`);
  if (typeof r.id !== 'number' || !Number.isFinite(r.id)) fail(`entry #${i} has no numeric id`);
  if (seenIds.has(r.id)) fail(`duplicate id ${r.id} at entry #${i}`);
  seenIds.add(r.id);
  if (!r.action || r.action.type !== 'block') fail(`entry id=${r.id} action.type !== 'block'`);
  if (!r.condition || !r.condition.urlFilter) fail(`entry id=${r.id} has no condition.urlFilter`);
  if (r.condition.isUrlFilterCaseSensitive !== true) {
    fail(`entry id=${r.id} must use a case-sensitive endpoint filter`);
  }
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(`cannot parse ${label}: ${error.message}`);
  }
}

function sameJson(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

if (!sameJson(rules, generatedPixelRules())) {
  fail(`${REL} is stale; run node scripts/generate-tracker-rules.mjs`);
}

const vendors = readJson(VENDORS, relative(ROOT, VENDORS));
if (!sameJson(vendors, generatedVendorMap())) {
  fail(`${relative(ROOT, VENDORS)} is stale; run node scripts/generate-tracker-rules.mjs`);
}

const snapshot = readJson(CATALOG, relative(ROOT, CATALOG));
const expectedSnapshot = {
  version: 2,
  reviewedAt: REVIEWED_AT,
  probeSemantics: 'source-derived-synthetic; intercepted locally; not a captured mailbox sample',
  sources: SOURCE_DEFINITIONS,
  rules: TRACKER_RULE_CATALOG,
};
if (!sameJson(snapshot, expectedSnapshot)) {
  fail(`${relative(ROOT, CATALOG)} is stale; run node scripts/generate-tracker-rules.mjs`);
}

function matchesFilter(filter, input) {
  const match = /^\|\|([a-z0-9.-]+)(.*)$/i.exec(filter);
  if (!match) fail(`unsupported urlFilter grammar: ${filter}`);
  const [, ruleHost = '', rawSuffix = ''] = match;
  const url = new URL(input);
  const hostMatches = url.hostname === ruleHost || url.hostname.endsWith(`.${ruleHost}`);
  if (!hostMatches) return false;
  if (rawSuffix === '^') return true;
  const boundary = rawSuffix.endsWith('^');
  const suffix = boundary ? rawSuffix.slice(0, -1) : rawSuffix;
  if (!suffix.startsWith('/')) fail(`unsupported urlFilter grammar: ${filter}`);
  const path = `${url.pathname}${url.search}`;
  if (!path.startsWith(suffix)) return false;
  if (!boundary) return true;
  const next = path.charAt(suffix.length);
  return next === '' || /[^A-Za-z0-9_.%-]/.test(next);
}

for (const item of TRACKER_RULE_CATALOG) {
  if (item.reviewedAt !== REVIEWED_AT) fail(`rule ${item.id} has a stale review date`);
  if (!Array.isArray(item.sources) || item.sources.length === 0) {
    fail(`rule ${item.id} has no evidence source`);
  }
  for (const source of item.sources) {
    if (!Object.hasOwn(SOURCE_DEFINITIONS, source)) {
      fail(`rule ${item.id} references unknown source ${source}`);
    }
  }
  if (!matchesFilter(item.urlFilter, item.positiveUrl)) {
    fail(`rule ${item.id} misses its positive fixture`);
  }
  if (!item.pathPrefix && !item.dedicatedTrackerHost) {
    fail(`rule ${item.id} blocks a whole multipurpose host`);
  }
  if (!item.dedicatedTrackerHost) {
    if (!item.benignUrl) fail(`rule ${item.id} has no same-host benign control`);
    if (matchesFilter(item.urlFilter, item.benignUrl)) {
      fail(`rule ${item.id} blocks its same-host benign control`);
    }
  }
  if (item.pathBoundary && item.boundaryBenignUrl) {
    if (matchesFilter(item.urlFilter, item.boundaryBenignUrl)) {
      fail(`rule ${item.id} blocks its near-sibling boundary control`);
    }
  }
  if (item.pathPrefix && item.caseBenignUrl) {
    if (matchesFilter(item.urlFilter, item.caseBenignUrl)) {
      fail(`rule ${item.id} blocks its case-variant control`);
    }
  }
}

console.log(
  `check:rules OK — ${rules.length} sourced rules, ${vendors.length} path-aware vendor mappings, no broad multipurpose hosts`,
);
