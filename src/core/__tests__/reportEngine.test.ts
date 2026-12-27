/**
 * Vitest specs for src/core/reportEngine.ts.
 *
 * Same constraints as db.test.ts: happy-dom v15 ships without IndexedDB and the
 * project bans adding fake-indexeddb (package.json devDeps are an at-risk
 * surface). We swap db.events / db.senderStats with an in-memory FakeTable
 * that implements just the slice of the Dexie API reportEngine touches:
 *   - events.add(e)                                  (recordEvent)
 *   - events.where('timestamp').between(lo, hi).filter(pred).toArray()
 *   - senderStats.get(key) / .add(stat) / .put(stat) (recordEvent)
 *   - db.transaction('rw', events, senderStats, cb)   (recordEvent)
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BlockedEvent, SenderStat } from '../types';

interface FakeCollection<T> {
  filter: (pred: (item: T) => boolean) => FakeCollection<T>;
  toArray: () => Promise<T[]>;
}

function makeCollection<T>(items: T[]): FakeCollection<T> {
  let buf = [...items];
  const api: FakeCollection<T> = {
    filter: (pred) => {
      buf = buf.filter(pred);
      return api;
    },
    toArray: async () => [...buf],
  };
  return api;
}

class FakeTable<T> {
  store = new Map<string, T>();
  constructor(private keyField: keyof T) {}

  async add(obj: T): Promise<string> {
    const key = String(obj[this.keyField]);
    if (this.store.has(key)) throw new Error(`duplicate key ${key}`);
    this.store.set(key, obj);
    return key;
  }

  async put(obj: T): Promise<string> {
    const key = String(obj[this.keyField]);
    this.store.set(key, obj);
    return key;
  }

  async get(key: string): Promise<T | undefined> {
    return this.store.get(key);
  }

  async clear(): Promise<void> {
    this.store.clear();
  }

  where(field: keyof T) {
    return {
      between: (lo: number, hi: number, inclusiveLo = true, inclusiveHi = true) => {
        const items = [...this.store.values()].filter((item) => {
          const v = item[field] as unknown as number;
          const passLo = inclusiveLo ? v >= lo : v > lo;
          const passHi = inclusiveHi ? v <= hi : v < hi;
          return passLo && passHi;
        });
        return makeCollection(items);
      },
    };
  }
}

let fakeEvents: FakeTable<BlockedEvent>;
let fakeSenders: FakeTable<SenderStat>;
let txQueue: Promise<unknown>;

async function loadModule() {
  const dbMod = await import('../db');
  const dbAny = dbMod.db as unknown as {
    events: unknown;
    senderStats: unknown;
    transaction: (
      mode: string,
      events: unknown,
      senderStats: unknown,
      cb: () => Promise<unknown>,
    ) => Promise<unknown>;
  };
  dbAny.events = fakeEvents;
  dbAny.senderStats = fakeSenders;
  dbAny.transaction = async (_mode, _events, _senderStats, cb) => {
    const run = txQueue.then(() => cb());
    txQueue = run.catch(() => undefined);
    return run;
  };
  return import('../reportEngine');
}

function makeEvent(over: Partial<BlockedEvent> = {}): BlockedEvent {
  return {
    id: 'evt-' + Math.random().toString(36).slice(2, 10),
    timestamp: Date.now(),
    type: 'pixel',
    evidenceKind: 'known-pixel-endpoint',
    confidence: 'confirmed',
    outcome: 'detected',
    url: 'https://tracker.example.com/p.gif',
    domain: 'tracker.example.com',
    trackerVendor: 'Mailchimp',
    client: 'gmail',
    tabId: 1,
    sender: {
      name: 'Acme Marketing',
      email: 'news@acme.example',
      emailDomain: 'acme.example',
      vendor: 'Mailchimp',
    },
    ...over,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => {
  fakeEvents = new FakeTable<BlockedEvent>('id');
  fakeSenders = new FakeTable<SenderStat>('emailDomain');
  txQueue = Promise.resolve();
});

afterEach(() => {
  fakeEvents.store.clear();
  fakeSenders.store.clear();
});

describe('recordEvent', () => {
  it('inserts the event row and seeds a SenderStat for a new sender', async () => {
    const { recordEvent } = await loadModule();
    const evt = makeEvent({ id: 'e1', timestamp: 1000, type: 'pixel' });
    await recordEvent(evt);

    expect(fakeEvents.store.size).toBe(1);
    expect(fakeEvents.store.get('e1')).toEqual(evt);

    const stat = fakeSenders.store.get('acme.example');
    expect(stat).toBeDefined();
    expect(stat!.totalEvents).toBe(1);
    expect(stat!.pixelEvents).toBe(1);
    expect(stat!.linkEvents).toBe(0);
    expect(stat!.firstSeen).toBe(1000);
    expect(stat!.lastSeen).toBe(1000);
    expect(stat!.vendor).toBe('Mailchimp');
  });

  it('increments totalEvents and updates lastSeen for an existing sender', async () => {
    const { recordEvent } = await loadModule();
    await recordEvent(makeEvent({ id: 'e1', timestamp: 1000, type: 'pixel' }));
    await recordEvent(
      makeEvent({
        id: 'e2',
        timestamp: 5000,
        type: 'link',
        evidenceKind: 'known-link-redirect',
      }),
    );

    const stat = fakeSenders.store.get('acme.example')!;
    expect(stat.totalEvents).toBe(2);
    expect(stat.pixelEvents).toBe(1);
    expect(stat.linkEvents).toBe(1);
    expect(stat.lastSeen).toBe(5000);
  });

  it('rolls up multiple events on the same day under one senderStat row', async () => {
    const { recordEvent } = await loadModule();
    const day = Date.UTC(2026, 4, 21, 9, 0, 0); // 2026-05-21 09:00 UTC
    await recordEvent(makeEvent({ id: 'a', timestamp: day + 0, type: 'pixel' }));
    await recordEvent(makeEvent({ id: 'b', timestamp: day + 1000, type: 'pixel' }));
    await recordEvent(
      makeEvent({
        id: 'c',
        timestamp: day + 2000,
        type: 'link',
        evidenceKind: 'known-link-redirect',
      }),
    );

    expect(fakeSenders.store.size).toBe(1);
    const stat = fakeSenders.store.get('acme.example')!;
    expect(stat.totalEvents).toBe(3);
    expect(stat.pixelEvents).toBe(2);
    expect(stat.linkEvents).toBe(1);
  });

  it('records the event but does NOT create a senderStat when sender is absent', async () => {
    const { recordEvent } = await loadModule();
    const evt = makeEvent({ id: 'orphan', timestamp: 100, sender: undefined });
    await recordEvent(evt);

    expect(fakeEvents.store.size).toBe(1);
    expect(fakeSenders.store.size).toBe(0);
  });

  it('is idempotent for a stable event id', async () => {
    const { recordEvent } = await loadModule();
    const evt = makeEvent({ id: 'same', timestamp: 1000 });
    await expect(recordEvent(evt)).resolves.toBe(true);
    await expect(recordEvent({ ...evt, timestamp: 2000 })).resolves.toBe(false);

    expect(fakeEvents.store.size).toBe(1);
    expect(fakeSenders.store.get('acme.example')?.totalEvents).toBe(1);
  });

  it('monotonically upgrades the same direct heuristic row without double-counting', async () => {
    const { recordEvent } = await loadModule();
    const detected = makeEvent({
      id: 'same-heuristic',
      timestamp: 1_000,
      evidenceKind: 'heuristic-pixel',
      confidence: 'suspected',
      outcome: 'detected',
      delivery: 'direct',
      occurrenceId: 'view-1',
    });
    await expect(recordEvent(detected)).resolves.toBe(true);
    await expect(
      recordEvent({ ...detected, timestamp: 2_000, outcome: 'dom-neutralized' }),
    ).resolves.toBe(true);

    expect(fakeEvents.store).toHaveLength(1);
    expect(fakeEvents.store.get('same-heuristic')).toMatchObject({
      outcome: 'dom-neutralized',
      delivery: 'direct',
      timestamp: 1_000,
    });
    expect(fakeSenders.store.get('acme.example')?.totalEvents).toBe(1);

    await expect(recordEvent(detected)).resolves.toBe(false);
    expect(fakeEvents.store.get('same-heuristic')?.outcome).toBe('dom-neutralized');
  });

  it('does not upgrade a colliding row when immutable observation fields differ', async () => {
    const { recordEvent } = await loadModule();
    const detected = makeEvent({
      id: 'collision',
      evidenceKind: 'heuristic-pixel',
      confidence: 'suspected',
      outcome: 'detected',
      delivery: 'direct',
      occurrenceId: 'view-1',
    });
    await recordEvent(detected);

    await expect(
      recordEvent({
        ...detected,
        domain: 'different.example',
        url: 'https://different.example/',
        outcome: 'dom-neutralized',
      }),
    ).resolves.toBe(false);
    expect(fakeEvents.store.get('collision')).toEqual(detected);
  });

  it('serializes concurrent inserts for the same sender', async () => {
    const { recordEvent } = await loadModule();

    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        recordEvent(makeEvent({ id: `burst-${i}`, timestamp: 1000 + i })),
      ),
    );

    const stat = fakeSenders.store.get('acme.example')!;
    expect(fakeEvents.store.size).toBe(10);
    expect(stat.totalEvents).toBe(10);
    expect(stat.lastSeen).toBe(1009);
  });
});

describe('getReport', () => {
  it('aggregates totalBlocked, uniqueSenders, and linkTrackers across the window', async () => {
    const { recordEvent, getReport } = await loadModule();
    await recordEvent(makeEvent({ id: 'p1', timestamp: 1000, type: 'pixel' }));
    await recordEvent(makeEvent({ id: 'p2', timestamp: 2000, type: 'pixel' }));
    await recordEvent(
      makeEvent({
        id: 'l1',
        timestamp: 3000,
        type: 'link',
        evidenceKind: 'known-link-redirect',
      }),
    );
    await recordEvent(
      makeEvent({
        id: 'p3',
        timestamp: 4000,
        type: 'pixel',
        sender: {
          name: 'Globex',
          email: 'noreply@globex.example',
          emailDomain: 'globex.example',
          vendor: 'HubSpot',
        },
      }),
    );

    const report = await getReport({ from: 0, to: 1e7 });
    expect(report.totalBlocked).toBe(4);
    expect(report.linkTrackers).toBe(1);
    expect(report.uniqueSenders).toBe(2);
  });

  it('keeps heuristic and legacy signals out of every confirmed KPI', async () => {
    const { recordEvent, getReport } = await loadModule();
    const suspectedSender = {
      name: 'Unknown pixel sender',
      email: 'news@suspected.example',
      emailDomain: 'suspected.example',
    };

    await recordEvent(makeEvent({ id: 'previous-confirmed', timestamp: 1_000 }));
    await recordEvent(
      makeEvent({
        id: 'previous-suspected',
        timestamp: 2_000,
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
      }),
    );
    await recordEvent(makeEvent({ id: 'current-confirmed-pixel', timestamp: 10_000 }));
    await recordEvent(
      makeEvent({
        id: 'current-confirmed-link',
        timestamp: 11_000,
        type: 'link',
        evidenceKind: 'known-link-redirect',
      }),
    );
    // Exact event shape emitted for an unknown 1×1 pixel in balanced mode.
    await recordEvent(
      makeEvent({
        id: 'current-balanced-unknown-1x1',
        timestamp: 12_000,
        url: 'https://unknown.invalid/',
        domain: 'unknown.invalid',
        trackerVendor: undefined,
        sender: suspectedSender,
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
      }),
    );
    await recordEvent(
      makeEvent({
        id: 'current-legacy-no-confidence',
        timestamp: 13_000,
        confidence: undefined,
        sender: suspectedSender,
      }),
    );
    await recordEvent(
      makeEvent({
        id: 'current-malformed-heuristic-confirmed',
        timestamp: 14_000,
        evidenceKind: 'heuristic-pixel',
        confidence: 'confirmed',
        sender: suspectedSender,
      }),
    );
    await recordEvent(
      makeEvent({
        id: 'current-malformed-confidence-only',
        timestamp: 15_000,
        evidenceKind: undefined,
        confidence: 'confirmed',
        sender: suspectedSender,
      }),
    );
    await recordEvent(
      makeEvent({
        id: 'current-malformed-pixel-link-evidence',
        timestamp: 16_000,
        type: 'pixel',
        evidenceKind: 'known-link-redirect',
        confidence: 'confirmed',
        sender: suspectedSender,
      }),
    );
    await recordEvent(
      makeEvent({
        id: 'current-malformed-link-pixel-evidence',
        timestamp: 17_000,
        type: 'link',
        evidenceKind: 'known-pixel-endpoint',
        confidence: 'confirmed',
        sender: suspectedSender,
      }),
    );

    const report = await getReport({ from: 10_000, to: 20_000 });
    expect(report).toMatchObject({
      totalBlocked: 2,
      suspectedCount: 6,
      uniqueSenders: 1,
      linkTrackers: 1,
      vsPrevious: 100,
    });
    expect(report.byDay).toEqual([expect.objectContaining({ count: 2 })]);
    expect(report.bySender).toEqual([
      expect.objectContaining({ emailDomain: 'acme.example', count: 2 }),
    ]);
    expect(report.recentActivity.map((event) => event.id)).toEqual([
      'current-malformed-link-pixel-evidence',
      'current-malformed-pixel-link-evidence',
      'current-malformed-confidence-only',
      'current-malformed-heuristic-confirmed',
      'current-legacy-no-confidence',
      'current-balanced-unknown-1x1',
      'current-confirmed-link',
      'current-confirmed-pixel',
    ]);
  });

  it('groups events by local calendar day in YYYY-MM-DD buckets (sorted ascending)', async () => {
    const { recordEvent, getReport } = await loadModule();
    const d1 = new Date(2026, 4, 19, 12).getTime();
    const d2 = new Date(2026, 4, 20, 12).getTime();
    const d3 = new Date(2026, 4, 21, 12).getTime();
    await recordEvent(makeEvent({ id: 'a1', timestamp: d1 }));
    await recordEvent(makeEvent({ id: 'a2', timestamp: d1 + 10 }));
    await recordEvent(makeEvent({ id: 'b1', timestamp: d2 }));
    await recordEvent(makeEvent({ id: 'c1', timestamp: d3 }));

    const report = await getReport({ from: 0, to: d3 + DAY_MS });
    expect(report.byDay).toEqual([
      { day: '2026-05-19', count: 2 },
      { day: '2026-05-20', count: 1 },
      { day: '2026-05-21', count: 1 },
    ]);
  });

  it('uses the next local day after midnight in a positive UTC offset', async () => {
    const { localCalendarDayKey } = await loadModule();
    const eventAt0055UtcPlus3 = Date.UTC(2026, 7, 5, 21, 55);

    expect(localCalendarDayKey(eventAt0055UtcPlus3, -3 * 60)).toBe('2026-08-06');
    expect(localCalendarDayKey(eventAt0055UtcPlus3, 0)).toBe('2026-08-05');
  });

  it('returns top-N senders sorted by count desc and honours bySenderLimit', async () => {
    const { recordEvent, getReport } = await loadModule();
    const mk = async (domain: string, vendor: string, n: number) => {
      for (let i = 0; i < n; i++) {
        await recordEvent(
          makeEvent({
            id: `${domain}-${i}`,
            timestamp: 1000 + i,
            sender: { name: vendor, email: `u@${domain}`, emailDomain: domain, vendor },
          }),
        );
      }
    };
    await mk('acme.example', 'Mailchimp', 5);
    await mk('globex.example', 'HubSpot', 3);
    await mk('initech.example', 'Brevo', 1);

    const top2 = await getReport({ from: 0, to: 1e7, bySenderLimit: 2 });
    expect(top2.bySender).toHaveLength(2);
    expect(top2.bySender[0]).toMatchObject({ emailDomain: 'acme.example', count: 5 });
    expect(top2.bySender[1]).toMatchObject({ emailDomain: 'globex.example', count: 3 });

    const allButDefault = await getReport({ from: 0, to: 1e7 });
    expect(allButDefault.bySender).toHaveLength(3); // default 10 ≥ 3
  });

  it('returns recentActivity as the last 50 events reversed (newest first)', async () => {
    const { recordEvent, getReport } = await loadModule();
    // Insert 75 events; getReport keeps the last 50 then reverses → newest 50 first.
    for (let i = 0; i < 75; i++) {
      await recordEvent(makeEvent({ id: `e${i}`, timestamp: 1000 + i }));
    }
    const report = await getReport({ from: 0, to: 1e7 });
    expect(report.recentActivity).toHaveLength(50);
    const first = report.recentActivity[0]!;
    const last = report.recentActivity[report.recentActivity.length - 1]!;
    // First entry = newest of the kept window (id e74), last = id e25.
    expect(first.id).toBe('e74');
    expect(last.id).toBe('e25');
  });

  it('filters events by client when filter.client is set', async () => {
    const { recordEvent, getReport } = await loadModule();
    await recordEvent(makeEvent({ id: 'g1', timestamp: 1000, client: 'gmail' }));
    await recordEvent(makeEvent({ id: 'o1', timestamp: 1100, client: 'outlook' }));
    await recordEvent(makeEvent({ id: 'g2', timestamp: 1200, client: 'gmail' }));

    const gmailOnly = await getReport({ from: 0, to: 1e7, client: 'gmail' });
    expect(gmailOnly.totalBlocked).toBe(2);
    expect(gmailOnly.recentActivity.every((e) => e.client === 'gmail')).toBe(true);
  });

  it('filters events by every selected client when filter.clients is set', async () => {
    const { recordEvent, getReport } = await loadModule();
    await recordEvent(makeEvent({ id: 'g1', timestamp: 1000, client: 'gmail' }));
    await recordEvent(makeEvent({ id: 'o1', timestamp: 1100, client: 'outlook' }));
    await recordEvent(makeEvent({ id: 'y1', timestamp: 1200, client: 'yahoo' }));

    const selected = await getReport({
      from: 0,
      to: 1e7,
      clients: ['gmail', 'outlook'],
    });
    expect(selected.totalBlocked).toBe(2);
    expect(selected.recentActivity.map((event) => event.client).sort()).toEqual([
      'gmail',
      'outlook',
    ]);
  });

  it('compares the selected window with the immediately preceding equal window', async () => {
    const { recordEvent, getReport } = await loadModule();
    for (let index = 0; index < 4; index += 1) {
      await recordEvent(
        makeEvent({
          id: `previous-${index}`,
          timestamp: 1000 + index,
          client: index === 3 ? 'outlook' : 'gmail',
        }),
      );
    }
    for (let index = 0; index < 6; index += 1) {
      await recordEvent(
        makeEvent({
          id: `current-${index}`,
          timestamp: 10_000 + index,
          client: index === 5 ? 'outlook' : 'gmail',
        }),
      );
    }

    const allClients = await getReport({ from: 10_000, to: 20_000 });
    expect(allClients.totalBlocked).toBe(6);
    expect(allClients.vsPrevious).toBe(50);

    const gmailOnly = await getReport({ from: 10_000, to: 20_000, client: 'gmail' });
    expect(gmailOnly.totalBlocked).toBe(5);
    expect(gmailOnly.vsPrevious).toBe(67);
  });

  it('omits the comparison when the preceding window has no data', async () => {
    const { recordEvent, getReport } = await loadModule();
    await recordEvent(makeEvent({ id: 'current', timestamp: 10_000 }));

    const report = await getReport({ from: 10_000, to: 20_000 });
    expect(report.totalBlocked).toBe(1);
    expect(report.vsPrevious).toBeUndefined();
  });

  it('returns a neutral comparison when both equal windows are empty', async () => {
    const { getReport } = await loadModule();

    const report = await getReport({ from: 10_000, to: 20_000 });
    expect(report.totalBlocked).toBe(0);
    expect(report.vsPrevious).toBe(0);
  });

  it('returns a zero-shaped Report for an empty DB', async () => {
    const { getReport } = await loadModule();
    const report = await getReport({ from: 0, to: 1e7 });
    expect(report).toEqual({
      totalBlocked: 0,
      suspectedCount: 0,
      uniqueSenders: 0,
      linkTrackers: 0,
      byDay: [],
      bySender: [],
      recentActivity: [],
    });
  });

  it('uses the latest timestamp for each sender in bySender.lastSeen', async () => {
    const { recordEvent, getReport } = await loadModule();
    await recordEvent(makeEvent({ id: 'a', timestamp: 1000 }));
    await recordEvent(makeEvent({ id: 'b', timestamp: 9000 }));
    await recordEvent(makeEvent({ id: 'c', timestamp: 5000 }));

    const report = await getReport({ from: 0, to: 1e7 });
    expect(report.bySender[0]!.lastSeen).toBe(9000);
  });

  it('skips events without a sender when computing bySender / uniqueSenders', async () => {
    const { recordEvent, getReport } = await loadModule();
    await recordEvent(makeEvent({ id: 'with', timestamp: 1000 }));
    await recordEvent(makeEvent({ id: 'orphan', timestamp: 2000, sender: undefined }));

    const report = await getReport({ from: 0, to: 1e7 });
    expect(report.totalBlocked).toBe(2);
    expect(report.uniqueSenders).toBe(1);
    expect(report.bySender).toHaveLength(1);
    expect(report.bySender[0]!.emailDomain).toBe('acme.example');
  });
});

describe('listEvents', () => {
  it('returns matching events newest-first and honors limit', async () => {
    const { listEvents, recordEvent } = await loadModule();
    await recordEvent(makeEvent({ id: 'old', timestamp: 1000, client: 'gmail' }));
    await recordEvent(makeEvent({ id: 'new', timestamp: 3000, client: 'gmail' }));
    await recordEvent(makeEvent({ id: 'other', timestamp: 4000, client: 'outlook' }));

    const events = await listEvents({ from: 0, to: 5000, client: 'gmail', limit: 1 });
    expect(events.map((e) => e.id)).toEqual(['new']);
  });
});
