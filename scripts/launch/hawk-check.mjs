#!/usr/bin/env node
/* global fetch */
// scripts/launch/hawk-check.mjs — phase3-w1-t6.
//
// Daily green/red gate against Hawk.so (https://docs.hawk.so/). Fetches
// unique events in the last 24h for the configured project and prints
// one line; exits 0 when critical-count == 0, 1 when > 0, 2 on any
// misconfig (token unset, network error, non-2xx response).
//
// Invocation examples:
//   node scripts/launch/hawk-check.mjs                       # 24h, text
//   node scripts/launch/hawk-check.mjs --since 7d            # 7-day window
//   node scripts/launch/hawk-check.mjs --since 2026-05-08T00:00:00Z
//   node scripts/launch/hawk-check.mjs --format json         # cron-pipe-into-issue
//   node scripts/launch/hawk-check.mjs --dry-run             # offline, fixture summary
//   node scripts/launch/hawk-check.mjs --help                # usage + exit 0
//
// Env-var prerequisites (read from process.env first, then `.env.production`,
// then `.env.local` — same precedence as scripts/deploy.sh):
//   HAWK_GARAGE_TOKEN   Bearer token for the Hawk Garage management API.
//                       Obtained from https://garage.hawk.so/ → workspace
//                       settings → "API tokens".
//   HAWK_PROJECT_ID     Project id (the numeric/string id, NOT the
//                       client-side integration token VITE_HAWK_TOKEN
//                       which is for catcher SDK ingest).
//
// Exit codes:
//   0   ok, 0 critical events in the window
//   1   ok, but ≥ 1 critical event present (expected-failure / red gate)
//   2   misconfig (token unset) OR API call failed (network, 401, 5xx)
//
// Note on endpoint choice: Hawk is open-source and the public Garage API
// schema is documented at https://docs.hawk.so/ . This script tries the
// REST endpoint first and falls back to the GraphQL endpoint if REST
// returns 404 — both are documented and the wire format stabilised at
// Garage v2. See docs/post-launch-monitoring.md `## API contracts` for
// the request shapes and the rotation playbook if the endpoints change.
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

const USAGE = `hawk-check.mjs — daily green/red Hawk.so gate (phase3-w1-t6)

USAGE:
  node scripts/launch/hawk-check.mjs [--since <duration|iso>] [--format text|json] [--dry-run] [--help]

FLAGS:
  --since <window>   trailing-window selector. Accepts \`24h\`, \`7d\`, \`2h\`,
                     or an ISO 8601 timestamp (\`2026-05-08T00:00:00Z\`).
                     Default: 24h.
  --format <fmt>     \`text\` (default) — one-line summary for terminals;
                     \`json\` — single-line JSON for cron-pipe-into-issue.
  --dry-run          do NOT call the API; emit a fixture summary so the
                     script's contract can be verified offline.
  --help             this message + exit 0.

ENV:
  HAWK_GARAGE_TOKEN  Bearer token (Garage → settings → API tokens). Read
                     from process.env, then .env.production, then .env.local.
  HAWK_PROJECT_ID    Hawk project id (NOT VITE_HAWK_TOKEN — that is the
                     client-side ingest token).

EXITS:
  0  no critical events in the window (green)
  1  ≥ 1 critical event in the window (red — hotfix-playbook candidate)
  2  misconfig (token unset) or API failure (network / 401 / 5xx)
`;

function parseArgs(argv) {
  const out = { since: '24h', format: 'text', dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--since') out.since = argv[++i];
    else if (a.startsWith('--since=')) out.since = a.slice('--since='.length);
    else if (a === '--format') out.format = argv[++i];
    else if (a.startsWith('--format=')) out.format = a.slice('--format='.length);
    else {
      process.stderr.write(`hawk-check: unknown argument: ${a}\n`);
      process.exit(2);
    }
  }
  if (out.format !== 'text' && out.format !== 'json') {
    process.stderr.write(`hawk-check: --format must be 'text' or 'json'\n`);
    process.exit(2);
  }
  return out;
}

// Parse `.env.production` / `.env.local` into a flat key→value map.
// Same tiny regex per task hint — respects single/double-quoted values.
function loadEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  const raw = readFileSync(path, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

function loadEnv() {
  // Precedence: process.env > .env.production > .env.local.
  const fromProd = loadEnvFile(resolve(REPO_ROOT, '.env.production'));
  const fromLocal = loadEnvFile(resolve(REPO_ROOT, '.env.local'));
  return {
    HAWK_GARAGE_TOKEN:
      process.env.HAWK_GARAGE_TOKEN || fromProd.HAWK_GARAGE_TOKEN || fromLocal.HAWK_GARAGE_TOKEN || '',
    HAWK_PROJECT_ID:
      process.env.HAWK_PROJECT_ID || fromProd.HAWK_PROJECT_ID || fromLocal.HAWK_PROJECT_ID || '',
  };
}

// Accept a duration shorthand (`24h`, `7d`, `2h`) OR an ISO timestamp.
function resolveSince(spec) {
  const m = spec.match(/^(\d+)([smhd])$/);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2];
    const multipliers = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
    return new Date(Date.now() - n * multipliers[unit]);
  }
  const d = new Date(spec);
  if (Number.isNaN(d.getTime())) {
    process.stderr.write(`hawk-check: invalid --since '${spec}' (expected '24h', '7d', or ISO timestamp)\n`);
    process.exit(2);
  }
  return d;
}

function emit(format, payload) {
  if (format === 'json') {
    process.stdout.write(JSON.stringify(payload) + '\n');
  } else {
    const { uniqueEvents, criticalEvents, since } = payload;
    process.stdout.write(
      `Hawk: ${uniqueEvents} unique events / ${criticalEvents} critical in last 24h (since ${since})\n`,
    );
  }
}

async function fetchHawkRest({ token, projectId, sinceIso }) {
  const sinceTs = Math.floor(new Date(sinceIso).getTime() / 1000);
  const url = `https://api.hawk.so/projects/${encodeURIComponent(projectId)}/events?sort=-occurredAt&limit=100&since=${sinceTs}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (!res.ok) {
    const e = new Error(`REST ${res.status}`);
    e.status = res.status;
    throw e;
  }
  const body = await res.json();
  const events = Array.isArray(body) ? body : body.events || body.data || [];
  return events;
}

async function fetchHawkGraphql({ token, projectId, sinceIso }) {
  const query = `query($id: ID!, $from: String!) { project(id: $id) { events(limit: 100, occurredFrom: $from) { id severity message } } }`;
  const res = await fetch('https://api.hawk.so/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query, variables: { id: projectId, from: sinceIso } }),
  });
  if (!res.ok) {
    const e = new Error(`GraphQL ${res.status}`);
    e.status = res.status;
    throw e;
  }
  const body = await res.json();
  if (body.errors && body.errors.length) {
    throw new Error(`GraphQL: ${body.errors[0].message}`);
  }
  return body?.data?.project?.events || [];
}

function isCritical(ev) {
  const sev = String(ev.severity || ev.level || '').toLowerCase();
  return sev === 'critical' || sev === 'fatal' || sev === 'error';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  const sinceDate = resolveSince(args.since);
  const sinceIso = sinceDate.toISOString().replace(/\.\d{3}Z$/, 'Z');

  if (args.dryRun) {
    // Offline contract check — fixture numbers chosen to be obviously
    // synthetic (operator can grep this line in test transcripts).
    emit(args.format, {
      uniqueEvents: 0,
      criticalEvents: 0,
      since: sinceIso,
      dryRun: true,
    });
    process.exit(0);
  }

  const env = loadEnv();
  if (!env.HAWK_GARAGE_TOKEN) {
    process.stderr.write('hawk-check: cannot authenticate — set HAWK_GARAGE_TOKEN in .env.production\n');
    process.exit(2);
  }
  if (!env.HAWK_PROJECT_ID) {
    process.stderr.write('hawk-check: HAWK_PROJECT_ID not set in .env.production or .env.local\n');
    process.exit(2);
  }

  let events;
  try {
    events = await fetchHawkRest({
      token: env.HAWK_GARAGE_TOKEN,
      projectId: env.HAWK_PROJECT_ID,
      sinceIso,
    });
  } catch (err) {
    if (err.status === 404) {
      try {
        events = await fetchHawkGraphql({
          token: env.HAWK_GARAGE_TOKEN,
          projectId: env.HAWK_PROJECT_ID,
          sinceIso,
        });
      } catch (err2) {
        process.stderr.write(`hawk-check: API call failed (REST 404, GraphQL ${err2.message})\n`);
        process.exit(2);
      }
    } else {
      process.stderr.write(`hawk-check: API call failed (${err.message})\n`);
      process.exit(2);
    }
  }

  // Dedupe by event id (Hawk emits one row per occurrence; "unique" is
  // per group fingerprint). If the API already groups, the array length
  // is the unique count; otherwise we dedupe on id as a fallback.
  const seenIds = new Set();
  let unique = 0;
  let critical = 0;
  for (const ev of events) {
    const id = ev.id || ev.fingerprint || ev.message;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    unique++;
    if (isCritical(ev)) critical++;
  }

  emit(args.format, {
    uniqueEvents: unique,
    criticalEvents: critical,
    since: sinceIso,
  });
  process.exit(critical > 0 ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`hawk-check: unexpected error: ${err.stack || err.message}\n`);
  process.exit(2);
});
