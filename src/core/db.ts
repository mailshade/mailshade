/**
 * Dexie database + CRUD helpers.
 * Schema — docs/08-data-model.md, §10 of docs/04-technical-architecture.md.
 */

import Dexie, { type Table } from 'dexie';
import type { BlockedEvent, ClientId, SenderStat } from './types';

class MailshadeDB extends Dexie {
  events!: Table<BlockedEvent, string>;
  senderStats!: Table<SenderStat, string>;

  constructor() {
    super('MailshadeDB');
    this.version(1).stores({
      events: 'id, timestamp, type, client, domain, [client+timestamp]',
      senderStats: 'emailDomain, lastSeen, totalEvents',
    });
  }
}

export const db = new MailshadeDB();

export async function addEvent(event: BlockedEvent): Promise<string> {
  return db.events.add(event);
}

export interface EventRangeFilter {
  client?: ClientId;
  type?: 'pixel' | 'link';
  emailDomain?: string;
}

export async function getEventsInRange(
  from: number,
  to: number,
  filter: EventRangeFilter = {},
): Promise<BlockedEvent[]> {
  let collection = db.events.where('timestamp').between(from, to, true, true);
  if (filter.client || filter.type || filter.emailDomain) {
    collection = collection.and((e) => {
      if (filter.client && e.client !== filter.client) return false;
      if (filter.type && e.type !== filter.type) return false;
      if (filter.emailDomain && e.sender?.emailDomain !== filter.emailDomain) return false;
      return true;
    });
  }
  return collection.toArray();
}

export async function getRecentEvents(limit: number): Promise<BlockedEvent[]> {
  if (limit <= 0) return [];
  return db.events.orderBy('timestamp').reverse().limit(limit).toArray();
}

export async function getSenderStat(emailDomain: string): Promise<SenderStat | undefined> {
  return db.senderStats.get(emailDomain);
}

export async function clearAll(): Promise<void> {
  await db.transaction('rw', db.events, db.senderStats, () =>
    Promise.all([db.events.clear(), db.senderStats.clear()]),
  );
}

/**
 * Delete events before a cutoff and rebuild the sender index atomically so
 * reports never retain counts for rows that no longer exist.
 */
export async function pruneEventsBefore(cutoff: number, now: number = Date.now()): Promise<number> {
  return db.transaction('rw', db.events, db.senderStats, async () => {
    const deleted = await db.events.where('timestamp').below(cutoff).delete();
    if (deleted === 0) return 0;

    const events = await db.events.toArray();
    const stats = new Map<string, SenderStat>();
    const day = 24 * 60 * 60 * 1000;
    for (const event of events) {
      const sender = event.sender;
      if (!sender) continue;
      const current = stats.get(sender.emailDomain) ?? {
        emailDomain: sender.emailDomain,
        vendor: sender.vendor,
        totalEvents: 0,
        pixelEvents: 0,
        linkEvents: 0,
        uniqueSenders: 1,
        firstSeen: event.timestamp,
        lastSeen: event.timestamp,
        last7days: 0,
        last30days: 0,
        last90days: 0,
      };
      current.totalEvents += 1;
      current.pixelEvents += event.type === 'pixel' ? 1 : 0;
      current.linkEvents += event.type === 'link' ? 1 : 0;
      current.firstSeen = Math.min(current.firstSeen, event.timestamp);
      current.lastSeen = Math.max(current.lastSeen, event.timestamp);
      if (event.timestamp >= now - 7 * day) current.last7days += 1;
      if (event.timestamp >= now - 30 * day) current.last30days += 1;
      if (event.timestamp >= now - 90 * day) current.last90days += 1;
      stats.set(sender.emailDomain, current);
    }

    await db.senderStats.clear();
    if (stats.size > 0) await db.senderStats.bulkPut([...stats.values()]);
    return deleted;
  });
}
