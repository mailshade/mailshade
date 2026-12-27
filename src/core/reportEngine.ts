/**
 * Report aggregation queries.
 * Спецификация — docs/04-technical-architecture.md §9
 */

import { db } from './db';
import {
  isConfirmedTrackerEvent,
  type BlockedEvent,
  type EventFilter,
  type Report,
  type ReportFilter,
  type SenderStat,
} from './types';

export async function recordEvent(e: BlockedEvent): Promise<boolean> {
  let changed = false;

  await db.transaction('rw', db.events, db.senderStats, async () => {
    const existingEvent = await db.events.get(e.id);
    if (existingEvent) {
      // A separate document_start neutralizer can finish just after the base
      // reporter's first scan. Permit only this monotonic observation upgrade;
      // never overwrite identity/evidence fields or increment sender stats.
      if (isDomNeutralizationUpgrade(existingEvent, e)) {
        await db.events.put({
          ...existingEvent,
          outcome: 'dom-neutralized',
          delivery: 'direct',
        });
        changed = true;
      }
      return;
    }

    await db.events.add(e);
    changed = true;

    if (!e.sender) return;

    const existing = await db.senderStats.get(e.sender.emailDomain);
    if (existing) {
      existing.totalEvents += 1;
      if (e.type === 'pixel') existing.pixelEvents += 1;
      if (e.type === 'link') existing.linkEvents += 1;
      existing.lastSeen = e.timestamp;
      await db.senderStats.put(existing);
      return;
    }

    const stat: SenderStat = {
      emailDomain: e.sender.emailDomain,
      vendor: e.sender.vendor,
      totalEvents: 1,
      pixelEvents: e.type === 'pixel' ? 1 : 0,
      linkEvents: e.type === 'link' ? 1 : 0,
      uniqueSenders: 1,
      firstSeen: e.timestamp,
      lastSeen: e.timestamp,
      last7days: 1,
      last30days: 1,
      last90days: 1,
    };
    await db.senderStats.add(stat);
  });

  return changed;
}

function isDomNeutralizationUpgrade(existing: BlockedEvent, next: BlockedEvent): boolean {
  return (
    existing.type === 'pixel' &&
    next.type === 'pixel' &&
    existing.evidenceKind === 'heuristic-pixel' &&
    next.evidenceKind === 'heuristic-pixel' &&
    existing.confidence === 'suspected' &&
    next.confidence === 'suspected' &&
    existing.outcome === 'detected' &&
    next.outcome === 'dom-neutralized' &&
    existing.delivery === 'direct' &&
    next.delivery === 'direct' &&
    existing.id === next.id &&
    existing.client === next.client &&
    existing.url === next.url &&
    existing.domain === next.domain &&
    existing.occurrenceId === next.occurrenceId &&
    existing.sender?.email === next.sender?.email &&
    existing.message?.messageId === next.message?.messageId &&
    existing.message?.threadId === next.message?.threadId
  );
}

export async function listEvents(filter: EventFilter): Promise<BlockedEvent[]> {
  const from = filter.from ?? 0;
  const to = filter.to ?? Date.now();
  const clients = filter.clients?.length ? new Set(filter.clients) : undefined;
  let collection = db.events.where('timestamp').between(from, to, true, true);
  if (filter.client || clients || filter.type || filter.emailDomain) {
    collection = collection.filter((e) => {
      if (filter.client && e.client !== filter.client) return false;
      if (clients && !clients.has(e.client)) return false;
      if (filter.type && e.type !== filter.type) return false;
      if (filter.emailDomain && e.sender?.emailDomain !== filter.emailDomain) return false;
      return true;
    });
  }
  const events = await collection.toArray();
  events.sort((a, b) => b.timestamp - a.timestamp);
  return filter.limit !== undefined ? events.slice(0, Math.max(0, filter.limit)) : events;
}

export async function getReport(filter: ReportFilter): Promise<Report> {
  const clients = filter.clients?.length ? new Set(filter.clients) : undefined;
  const matchesClient = (event: BlockedEvent): boolean => {
    if (filter.client && event.client !== filter.client) return false;
    if (clients && !clients.has(event.client)) return false;
    return true;
  };
  const events = await db.events
    .where('timestamp')
    .between(filter.from, filter.to, true, true)
    .filter(matchesClient)
    .toArray();

  // Fail closed: only explicit confirmed confidence paired with a known
  // pixel endpoint or link redirect is eligible for the primary tracker KPIs.
  // Suspected signals stay in Recent Activity and receive their own count.
  const confirmedEvents = events.filter(isConfirmedTrackerEvent);

  const senderCounts = new Map<string, { count: number; vendor?: string; lastSeen: number }>();
  for (const ev of confirmedEvents) {
    if (!ev.sender) continue;
    const key = ev.sender.emailDomain;
    const cur = senderCounts.get(key) ?? { count: 0, vendor: ev.sender.vendor, lastSeen: 0 };
    cur.count += 1;
    cur.lastSeen = Math.max(cur.lastSeen, ev.timestamp);
    senderCounts.set(key, cur);
  }

  const bySender = Array.from(senderCounts.entries())
    .map(([emailDomain, { count, vendor, lastSeen }]) => ({ emailDomain, count, vendor, lastSeen }))
    .sort((a, b) => b.count - a.count)
    .slice(0, filter.bySenderLimit ?? 10);

  const byDay = groupByDay(confirmedEvents);
  let vsPrevious: number | undefined;
  const windowMs = filter.to - filter.from;
  if (filter.from > 0 && windowMs > 0) {
    const previousFrom = Math.max(0, filter.from - windowMs);
    const previousEvents = (
      await db.events
        .where('timestamp')
        .between(previousFrom, filter.from, true, false)
        .filter(matchesClient)
        .toArray()
    ).filter(isConfirmedTrackerEvent);
    if (previousEvents.length > 0) {
      vsPrevious = Math.round(
        ((confirmedEvents.length - previousEvents.length) / previousEvents.length) * 100,
      );
    } else if (confirmedEvents.length === 0) {
      vsPrevious = 0;
    }
  }

  return {
    totalBlocked: confirmedEvents.length,
    suspectedCount: events.length - confirmedEvents.length,
    uniqueSenders: senderCounts.size,
    linkTrackers: confirmedEvents.filter((e) => e.type === 'link').length,
    ...(vsPrevious === undefined ? {} : { vsPrevious }),
    byDay,
    bySender,
    recentActivity: events.slice(-50).reverse(),
  };
}

const MINUTE_MS = 60 * 1000;

/**
 * Format an instant as a calendar-day key at the supplied UTC offset.
 * `timeZoneOffsetMinutes` follows Date#getTimezoneOffset's sign convention,
 * which keeps this helper deterministic in tests while production uses the
 * browser's actual offset (including DST) for each event.
 */
export function localCalendarDayKey(
  timestamp: number,
  timeZoneOffsetMinutes: number = new Date(timestamp).getTimezoneOffset(),
): string {
  const localTimestamp = timestamp - timeZoneOffsetMinutes * MINUTE_MS;
  return new Date(localTimestamp).toISOString().slice(0, 10);
}

function groupByDay(events: BlockedEvent[]): Array<{ day: string; count: number }> {
  const map = new Map<string, number>();
  for (const e of events) {
    const day = localCalendarDayKey(e.timestamp);
    map.set(day, (map.get(day) ?? 0) + 1);
  }
  return Array.from(map.entries())
    .map(([day, count]) => ({ day, count }))
    .sort((a, b) => a.day.localeCompare(b.day));
}
