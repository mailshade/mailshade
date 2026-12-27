/**
 * trackerDb — URL-aware TrackerVendor lookup with eTLD+1-style fallback.
 * Спецификация — docs/04-technical-architecture.md §6 (Tracker DB).
 *
 * Pure in-memory map. Loads bundled src/public/trackers/vendors.json once
 * from chrome.runtime.getURL at module init; in node/test contexts the
 * loader short-circuits and the map is hydrated via __setTrackerDbForTests.
 */

import type { TrackerVendor } from './types';

const db = new Map<string, TrackerVendor[]>();
let loaded = false;
let loadingPromise: Promise<void> | null = null;
let catalogAvailable = false;

interface ChromeRuntimeLike {
  runtime?: { getURL?: (path: string) => string };
}

function getChromeRuntime(): ChromeRuntimeLike['runtime'] | undefined {
  const c = (globalThis as { chrome?: ChromeRuntimeLike }).chrome;
  if (!c || !c.runtime || typeof c.runtime.getURL !== 'function') return undefined;
  return c.runtime;
}

function hydrate(vendors: readonly TrackerVendor[]): void {
  db.clear();
  for (const v of vendors) {
    if (!v || typeof v.domain !== 'string' || v.domain.length === 0) continue;
    const domain = v.domain.toLowerCase();
    const current = db.get(domain) ?? [];
    current.push(v);
    current.sort((a, b) => (b.pathPrefix?.length ?? 0) - (a.pathPrefix?.length ?? 0));
    db.set(domain, current);
  }
}

function entriesForHost(domain: string): TrackerVendor[] {
  let host = domain.toLowerCase().trim();
  if (host.length === 0) return [];
  if (host.endsWith('.')) host = host.slice(0, -1);

  const exact = db.get(host);
  if (exact) return exact;
  const labels = host.split('.');
  while (labels.length > 2) {
    labels.shift();
    const hit = db.get(labels.join('.'));
    if (hit) return hit;
  }
  return [];
}

/**
 * Idempotent loader: pulls bundled vendors.json from the extension package
 * via chrome.runtime.getURL. In a non-extension context (e.g. vitest under
 * happy-dom without chrome stubbed) it logs a warn and leaves the map empty
 * — tests are expected to hydrate via __setTrackerDbForTests.
 */
export async function loadTrackerDb(): Promise<void> {
  if (loaded) return;
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    const runtime = getChromeRuntime();
    if (!runtime || !runtime.getURL) {
      console.warn('[trackerDb] chrome.runtime.getURL unavailable; tracker DB stays empty');
      loaded = true;
      return;
    }
    try {
      const url = runtime.getURL('trackers/vendors.json');
      const res = await fetch(url);
      if (!res.ok) {
        console.warn(`[trackerDb] vendors.json fetch failed: HTTP ${res.status}`);
        loaded = true;
        return;
      }
      const data = (await res.json()) as TrackerVendor[];
      if (!Array.isArray(data)) {
        console.warn('[trackerDb] vendors.json is not an array; ignoring');
        loaded = true;
        return;
      }
      hydrate(data);
      catalogAvailable = true;
      loaded = true;
    } catch (err) {
      console.warn('[trackerDb] vendors.json load error:', err);
      loaded = true;
    }
  })();
  return loadingPromise;
}

/** Whether a valid packaged catalog (including an intentionally empty test catalog) is ready. */
export function isTrackerDbAvailable(): boolean {
  return loaded && catalogAvailable;
}

/**
 * Synchronous lookup. Tries exact lowercase match, then strips leftmost
 * labels until a match or only 2 labels remain — a deliberately simple
 * approximation of eTLD+1 that avoids pulling in tldts/psl. Works for the
 * common email-tracker cases: `mc.us3.list-manage.com` → `list-manage.com`.
 * Will misclassify multi-label TLDs (e.g. `*.co.uk`) — acceptable for v1.
 */
export function lookupVendor(domain: string): TrackerVendor | undefined {
  if (typeof domain !== 'string' || domain.length === 0) return undefined;
  // A domain-only lookup cannot prove a path-scoped tracker match.
  return entriesForHost(domain).find((entry) => !entry.pathPrefix);
}

export function lookupVendorByUrl(url: string): TrackerVendor | undefined {
  if (typeof url !== 'string' || url.length === 0) return undefined;
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return undefined;
  }
  if (!hostname) return undefined;
  const parsed = new URL(url);
  const path = `${parsed.pathname}${parsed.search}`;
  return entriesForHost(hostname).find((entry) => {
    if (!entry.pathPrefix) return true;
    if (!path.startsWith(entry.pathPrefix)) return false;
    if (!entry.pathBoundary) return true;
    const next = path.charAt(entry.pathPrefix.length);
    return next === '' || /[^A-Za-z0-9_.%-]/.test(next);
  });
}

/**
 * @internal Test-only: pre-populates the in-memory map and marks the loader
 * as resolved so loadTrackerDb is a no-op. Pass [] to reset.
 */
export function __setTrackerDbForTests(vendors: TrackerVendor[], available = true): void {
  hydrate(vendors);
  loaded = true;
  catalogAvailable = available;
  loadingPromise = null;
}
