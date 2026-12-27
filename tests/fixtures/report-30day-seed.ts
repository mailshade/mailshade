/**
 * 30-day BlockedEvent seed used by tests/e2e/report.spec.ts.
 *
 * Why a dedicated module (not inline in the spec):
 *   - The schedule (clients × senders × days) drives every assertion the
 *     spec makes — chart point count, senders table narrowing, CSV row
 *     count. Pinning it once keeps those assertions in lock-step.
 *   - The seed runs inside the chrome-extension://<id>/ page via
 *     `page.evaluate`. The Dexie schema (MailshadeDB v1, store=`events`,
 *     keyPath=`id`) is exercised by writing rows the SW will then read
 *     through `report:get`. This bypasses the SW writer (DNR feedback) but
 *     hits the SAME IndexedDB instance the SW reads from at query time,
 *     so the production read path (reportEngine.getReport → db.events)
 *     is exercised end-to-end.
 *
 * Schedule (30 events, one per day going back 29 days through "today"):
 *   day i ∈ [0..29]   timestamp = nowMs - i * 86_400_000
 *   even i (15 evts)  client='gmail',   sender = gmail-{(i/2) mod 4}
 *   odd  i (15 evts)  client='outlook', sender = outlook-{(i/2) mod 4}
 *
 * That yields 8 unique senders (4 gmail + 4 outlook). With Free-tier
 * SendersTable showing the top 10 (FREE_LIMIT=10), all 8 fit. After
 * narrowing the FilterBar to gmail-only, only the 4 gmail senders remain.
 * That 8 → 4 transition is the assertion DoD #4 (c) asks for.
 *
 * Event type cycles `pixel`/`link` so report.linkTrackers > 0 — the
 * report KPI surfaces both event types, mirroring real DNR traffic.
 */

import type { BlockedEvent, ClientId } from '../../src/core/types';

export const SEED_DAYS = 30;
export const DAY_MS = 86_400_000;

interface SeedSender {
  name: string;
  email: string;
  emailDomain: string;
  vendor: string;
}

const GMAIL_SENDERS: SeedSender[] = [
  {
    name: 'Acme Marketing',
    email: 'news@acme.example',
    emailDomain: 'acme.example',
    vendor: 'Acme',
  },
  {
    name: 'Bravo Newsletter',
    email: 'hi@bravo.example',
    emailDomain: 'bravo.example',
    vendor: 'Bravo',
  },
  {
    name: 'Cobalt Sales',
    email: 'sales@cobalt.example',
    emailDomain: 'cobalt.example',
    vendor: 'Cobalt',
  },
  {
    name: 'Delta Updates',
    email: 'team@delta.example',
    emailDomain: 'delta.example',
    vendor: 'Delta',
  },
];

const OUTLOOK_SENDERS: SeedSender[] = [
  {
    name: 'Echo Reports',
    email: 'reports@echo.example',
    emailDomain: 'echo.example',
    vendor: 'Echo',
  },
  {
    name: 'Foxtrot Daily',
    email: 'daily@foxtrot.example',
    emailDomain: 'foxtrot.example',
    vendor: 'Foxtrot',
  },
  { name: 'Gamma CRM', email: 'crm@gamma.example', emailDomain: 'gamma.example', vendor: 'Gamma' },
  {
    name: 'Halo Notify',
    email: 'notify@halo.example',
    emailDomain: 'halo.example',
    vendor: 'Halo',
  },
];

/**
 * Build the deterministic event list anchored 5 s in the past so every
 * timestamp falls strictly inside the `range='30d'` window the spec
 * queries later. The 5-second backstop absorbs the latency between
 * `buildSeedEvents(Date.now())` and the eventual `report:get` (a few
 * hundred ms of debounce + IDB transaction commit + SW handler). An
 * earlier draft used `+1000ms` and event i=0 fell OUTSIDE the window
 * because the report's `to = Date.now()` evaluated below `nowMs +
 * 1000` → byDay returned 29 entries instead of 30.
 */
export function buildSeedEvents(nowMs: number): BlockedEvent[] {
  const events: BlockedEvent[] = [];
  const anchor = nowMs - 5_000;
  for (let i = 0; i < SEED_DAYS; i += 1) {
    const isGmail = i % 2 === 0;
    const client: ClientId = isGmail ? 'gmail' : 'outlook';
    const pool = isGmail ? GMAIL_SENDERS : OUTLOOK_SENDERS;
    // `pool[idx]` is `T | undefined` under noUncheckedIndexedAccess; the
    // modulo guarantees the index is in-bounds but the type-checker
    // can't prove it. Non-null assert is safe here (pools are non-empty
    // module constants).
    const sender = pool[Math.floor(i / 2) % pool.length]!;
    // Exactly DAY_MS apart anchored 5 s in the past → 30 unique UTC
    // dates → groupByDay returns 30 entries.
    const timestamp = anchor - i * DAY_MS;
    const type = i % 3 === 0 ? 'link' : 'pixel';
    events.push({
      id: `seed-${String(i).padStart(2, '0')}`,
      timestamp,
      type,
      evidenceKind: type === 'link' ? 'known-link-redirect' : 'known-pixel-endpoint',
      confidence: 'confirmed',
      outcome: 'detected',
      url: 'https://list-manage.example/',
      domain: 'list-manage.example',
      trackerVendor: sender.vendor,
      client,
      tabId: -1,
      sender,
    });
  }
  return events;
}

/**
 * Counts the spec asserts against — derived from `buildSeedEvents`.
 */
export const SEED_COUNTS = {
  totalEvents: SEED_DAYS,
  gmailEvents: 15,
  outlookEvents: 15,
  uniqueSenders: GMAIL_SENDERS.length + OUTLOOK_SENDERS.length, // 8
  gmailUniqueSenders: GMAIL_SENDERS.length, // 4
  byDayPoints: SEED_DAYS, // one row per day
} as const;
