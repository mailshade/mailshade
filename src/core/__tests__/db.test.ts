/**
 * Vitest specs for src/core/db.ts CRUD helpers.
 *
 * happy-dom (vitest env) does not ship IndexedDB, and the task spec forbids
 * adding fake-indexeddb as a devDep (package.json is in forbidden_paths).
 * We swap `db.events` + `db.senderStats` with in-memory fakes that implement
 * just the slice of the Dexie API the wrappers call (add/put/get/clear,
 * `where('timestamp').between(...).and(...).toArray()`,
 * `orderBy('timestamp').reverse().limit(N).toArray()`).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BlockedEvent, SenderStat } from '../types';

interface FakeCollection<T> {
  reverse: () => FakeCollection<T>;
  limit: (n: number) => FakeCollection<T>;
  and: (pred: (item: T) => boolean) => FakeCollection<T>;
  toArray: () => Promise<T[]>;
}

function makeCollection<T>(items: T[]): FakeCollection<T> {
  let buf = [...items];
  const api: FakeCollection<T> = {
    reverse: () => {
      buf = [...buf].reverse();
      return api;
    },
    limit: (n: number) => {
      buf = buf.slice(0, Math.max(0, n));
      return api;
    },
    and: (pred) => {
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
    if (this.store.has(key)) {
      throw new Error(`duplicate key ${key}`);
    }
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

  async toArray(): Promise<T[]> {
    return [...this.store.values()];
  }

  async bulkPut(items: T[]): Promise<void> {
    for (const item of items) await this.put(item);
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
      below: (cutoff: number) => ({
        delete: async () => {
          let deleted = 0;
          for (const [key, item] of [...this.store.entries()]) {
            if ((item[field] as unknown as number) >= cutoff) continue;
            this.store.delete(key);
            deleted += 1;
          }
          return deleted;
        },
      }),
    };
  }

  orderBy(field: keyof T): FakeCollection<T> {
    const sorted = [...this.store.values()].sort((a, b) => {
      const av = a[field] as unknown as number;
      const bv = b[field] as unknown as number;
      return av < bv ? -1 : av > bv ? 1 : 0;
    });
    return makeCollection(sorted);
  }
}

// Install the fakes BEFORE importing the module under test so it picks up the
// substitute tables on first read. (db.ts assigns `db = new MailshadeDB()` at
// module load — Dexie's constructor is happy without IndexedDB; we overwrite
// the `events`/`senderStats` getters with plain properties below.)
let fakeEvents: FakeTable<BlockedEvent>;
let fakeSenders: FakeTable<SenderStat>;

async function loadDb() {
  const mod = await import('../db');
  // Cast through unknown to avoid widening to `any` while still being able to
  // overwrite the Dexie-managed table properties on the singleton.
  const dbAny = mod.db as unknown as {
    events: unknown;
    senderStats: unknown;
    transaction: (...args: unknown[]) => Promise<unknown>;
  };
  dbAny.events = fakeEvents;
  dbAny.senderStats = fakeSenders;
  dbAny.transaction = async (...args: unknown[]) => {
    const callback = args.at(-1) as () => Promise<unknown>;
    return callback();
  };
  return mod;
}

function makeEvent(over: Partial<BlockedEvent> = {}): BlockedEvent {
  return {
    id: 'evt-' + Math.random().toString(36).slice(2, 10),
    timestamp: Date.now(),
    type: 'pixel',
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

beforeEach(() => {
  fakeEvents = new FakeTable<BlockedEvent>('id');
  fakeSenders = new FakeTable<SenderStat>('emailDomain');
});

afterEach(() => {
  fakeEvents.store.clear();
  fakeSenders.store.clear();
});

describe('addEvent + getRecentEvents', () => {
  it('round-trips a BlockedEvent', async () => {
    const { addEvent, getRecentEvents } = await loadDb();
    const evt = makeEvent({ id: 'evt-1', timestamp: 1000 });
    await addEvent(evt);
    const out = await getRecentEvents(10);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(evt);
  });

  it('returns events ordered by timestamp descending', async () => {
    const { addEvent, getRecentEvents } = await loadDb();
    await addEvent(makeEvent({ id: 'a', timestamp: 100 }));
    await addEvent(makeEvent({ id: 'b', timestamp: 300 }));
    await addEvent(makeEvent({ id: 'c', timestamp: 200 }));
    const out = await getRecentEvents(2);
    expect(out.map((e) => e.id)).toEqual(['b', 'c']);
  });

  it('returns empty when limit is 0 or negative', async () => {
    const { addEvent, getRecentEvents } = await loadDb();
    await addEvent(makeEvent({ id: 'a', timestamp: 100 }));
    expect(await getRecentEvents(0)).toEqual([]);
    expect(await getRecentEvents(-5)).toEqual([]);
  });
});

describe('getEventsInRange', () => {
  it('respects [from, to] boundaries (inclusive)', async () => {
    const { addEvent, getEventsInRange } = await loadDb();
    await addEvent(makeEvent({ id: 'before', timestamp: 50 }));
    await addEvent(makeEvent({ id: 'lo', timestamp: 100 }));
    await addEvent(makeEvent({ id: 'mid', timestamp: 150 }));
    await addEvent(makeEvent({ id: 'hi', timestamp: 200 }));
    await addEvent(makeEvent({ id: 'after', timestamp: 250 }));
    const out = await getEventsInRange(100, 200);
    expect(out.map((e) => e.id).sort()).toEqual(['hi', 'lo', 'mid']);
  });

  it('applies client + type filters', async () => {
    const { addEvent, getEventsInRange } = await loadDb();
    await addEvent(makeEvent({ id: 'a', timestamp: 100, client: 'gmail', type: 'pixel' }));
    await addEvent(makeEvent({ id: 'b', timestamp: 110, client: 'outlook', type: 'pixel' }));
    await addEvent(makeEvent({ id: 'c', timestamp: 120, client: 'gmail', type: 'link' }));
    const gmailPixels = await getEventsInRange(0, 1000, { client: 'gmail', type: 'pixel' });
    expect(gmailPixels.map((e) => e.id)).toEqual(['a']);
  });

  it('filters by emailDomain via sender.emailDomain', async () => {
    const { addEvent, getEventsInRange } = await loadDb();
    await addEvent(
      makeEvent({
        id: 'acme',
        timestamp: 100,
        sender: {
          name: 'Acme',
          email: 'a@acme.example',
          emailDomain: 'acme.example',
        },
      }),
    );
    await addEvent(
      makeEvent({
        id: 'globex',
        timestamp: 110,
        sender: {
          name: 'Globex',
          email: 'b@globex.example',
          emailDomain: 'globex.example',
        },
      }),
    );
    const acme = await getEventsInRange(0, 1000, { emailDomain: 'acme.example' });
    expect(acme.map((e) => e.id)).toEqual(['acme']);
  });
});

describe('clearAll', () => {
  it('empties both tables', async () => {
    const { addEvent, clearAll, getRecentEvents, getSenderStat } = await loadDb();
    await addEvent(makeEvent({ id: 'e1', timestamp: 100 }));
    // seed senderStats directly via the fake table so clearAll has something to wipe
    fakeSenders.store.set('acme.example', {
      emailDomain: 'acme.example',
      vendor: 'Mailchimp',
      totalEvents: 1,
      pixelEvents: 1,
      linkEvents: 0,
      uniqueSenders: 1,
      firstSeen: 100,
      lastSeen: 100,
      last7days: 1,
      last30days: 1,
      last90days: 1,
    });
    expect((await getRecentEvents(10)).length).toBe(1);
    expect(await getSenderStat('acme.example')).toBeDefined();
    await clearAll();
    expect(await getRecentEvents(10)).toEqual([]);
    expect(await getSenderStat('acme.example')).toBeUndefined();
  });
});

describe('pruneEventsBefore', () => {
  it('deletes old rows and rebuilds sender statistics from retained events', async () => {
    const { addEvent, pruneEventsBefore } = await loadDb();
    const now = 100 * 24 * 60 * 60 * 1000;
    await addEvent(makeEvent({ id: 'old', timestamp: now - 10_000 }));
    await addEvent(makeEvent({ id: 'new-pixel', timestamp: now - 1000 }));
    await addEvent(makeEvent({ id: 'new-link', timestamp: now - 500, type: 'link' }));
    fakeSenders.store.set('stale.example', {
      emailDomain: 'stale.example',
      totalEvents: 99,
      pixelEvents: 99,
      linkEvents: 0,
      uniqueSenders: 1,
      firstSeen: 1,
      lastSeen: 1,
      last7days: 99,
      last30days: 99,
      last90days: 99,
    });

    await expect(pruneEventsBefore(now - 2000, now)).resolves.toBe(1);
    expect([...fakeEvents.store.keys()].sort()).toEqual(['new-link', 'new-pixel']);
    expect(fakeSenders.store.has('stale.example')).toBe(false);
    expect(fakeSenders.store.get('acme.example')).toMatchObject({
      totalEvents: 2,
      pixelEvents: 1,
      linkEvents: 1,
      last7days: 2,
    });
  });
});
