/**
 * phase1-w3-fix-report-e2e — closes phase1-w2 DoD #4 behavioural gate.
 *
 * What this spec proves end-to-end against the real built bundle:
 *
 *   (a) The Report dashboard at chrome-extension://<id>/report.html
 *       loads, calls the SW's `report:get`, and reads exactly the 30
 *       BlockedEvents we seeded into MailshadeDB.events.
 *
 *   (b) The lazy-loaded Recharts AreaChart actually mounts in real
 *       Chromium (the unit test in report/__tests__/App.test.tsx mocks
 *       ResponsiveContainer because happy-dom reports zero size; that
 *       gap is what this e2e closes). We assert:
 *         · ResponsiveContainer's SVG with `.recharts-area` is present
 *         · the area `<path>` has a non-empty `d` attribute
 *         · the `d` attribute encodes ≥ 30 coordinate pairs (Area paths
 *           render M + 30 L-segments along the top curve, then close
 *           down the baseline, so the literal coord count is well over
 *           30 — we lower-bound to be charset/decimal-tolerant)
 *         · the wrapper's `data-points="30"` confirms React saw 30
 *           samples (covers the unlikely case where Recharts decimates)
 *
 *   (c) Changing the client filter from "all" to "gmail only" narrows
 *       the SendersTable from 8 rows (4 gmail + 4 outlook senders) to 4
 *       rows (gmail senders only). Strictly fewer — the DoD wording.
 *
 *   (d) Clicking Export CSV triggers a download whose:
 *         · first physical line equals the RFC 4180 header from
 *           src/utils/csv.ts (literal byte-for-byte equality, including
 *           CRLF) — see HEADER_FIELDS there
 *         · data row count equals the visible activity-log rows on
 *           screen (both are derived from the same `filteredActivity`
 *           list in report/App.tsx — they MUST agree)
 *
 * Harness — identical pattern to extension-load.spec.ts /
 * popup.spec.ts: launchPersistentContext + `--load-extension`, extension
 * id discovered from the SW URL, `--headless=new` (MV3 refuses classic
 * headless — see .dev-profile/common-issues/chrome-mv3.md §5).
 *
 * Seeding — direct IndexedDB write from a chrome-extension://<id>/
 * origin page (options.html). Same IDB instance the SW reads from at
 * `report:get` time, so the production read path (reportEngine.getReport
 * → db.events.where('timestamp').between(...)) is exercised end-to-end.
 * The schedule lives in tests/fixtures/report-30day-seed.ts so the
 * assertions and the data stay in lock-step.
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';

import { SEED_COUNTS, buildSeedEvents } from '../fixtures/report-30day-seed';
import type { BlockedEvent } from '../../src/core/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');

// RFC 4180 header from src/utils/csv.ts — kept in lock-step here so a
// drift in either side fails the spec rather than silently passing.
const CSV_HEADER =
  'time,sender_name,sender_email,tracker_domain,tracker_vendor,type,client,evidence_kind,confidence,outcome,delivery';

test.describe('report — DoD #4 (chart renders 30 pts, filter narrows, CSV exports)', () => {
  let ctx: BrowserContext;
  let extensionId: string;
  let downloadDir: string;

  test.beforeAll(async () => {
    // Distinct download dir per spec run so we can assert on the file
    // contents without colliding with other specs' artefacts.
    downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-e2e-dl-'));

    // MV3 only spawns under `--headless=new`; see chrome-mv3.md §5.
    ctx = await chromium.launchPersistentContext('', {
      headless: false,
      acceptDownloads: true,
      args: [
        `--disable-extensions-except=${buildDir}`,
        `--load-extension=${buildDir}`,
        '--headless=new',
        '--no-sandbox',
      ],
    });

    let [sw] = ctx.serviceWorkers();
    if (!sw) {
      sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    extensionId = new URL(sw.url()).host;
    expect(extensionId, 'extension id discovered from SW url').toMatch(/^[a-z]{32}$/);
  });

  test.afterAll(async () => {
    await ctx?.close();
    if (downloadDir) await fs.rm(downloadDir, { recursive: true, force: true });
  });

  test('30-day chart renders, gmail-only narrows senders, CSV header + row count match', async () => {
    // ── Step 1: seed MailshadeDB.events from a chrome-extension://<id>
    //    page. Same origin as the SW → same IDB instance. Await the
    //    transaction so the rows are observable when the report fetches.
    const seeder = await ctx.newPage();
    await seeder.goto(`chrome-extension://${extensionId}/options.html`);

    expect(await readEventCount(seeder), 'fresh persistent context IDB is empty').toBe(0);

    // SW boots lazily — `db.events` only exists in IDB once the SW (or
    // any code that imports core/db.ts via Dexie) has called .open().
    // A no-op `report:get` from the seeder triggers reportEngine →
    // db.events.where(...) on the SW side, which makes Dexie create
    // MailshadeDB v1 with the correct schema. Without this kick the
    // raw `indexedDB.open('MailshadeDB')` below would create a
    // schemaless v1 and reject (`events store missing`).
    await waitForEventsStore(seeder);

    const nowMs = Date.now();
    const seed = buildSeedEvents(nowMs);
    await seedEvents(seeder, seed);

    expect(await readEventCount(seeder), 'all 30 seed rows committed').toBe(
      SEED_COUNTS.totalEvents,
    );

    // ── Step 2: open the report dashboard. Wait for the FilterBar to
    //    render (proves report:get already resolved and the loading
    //    state was replaced).
    const report = await ctx.newPage();
    await report.goto(`chrome-extension://${extensionId}/report.html`);
    await report.waitForSelector('[data-testid="filter-bar"]', { timeout: 5_000 });

    // The default range is '7d'. Switch to '30d' so all 30 seeded
    // events fall inside the window (one per day, oldest at i=29 →
    // 29 days ago). 200 ms debounce + IDB read → use expect.poll.
    await report.locator('[data-testid="filter-range-30d"]').click();

    // ── Step 3: wait for the lazy Recharts chunk + AreaChart to mount.
    //    `.recharts-area` only appears once ResponsiveContainer measured
    //    a non-zero size AND Area painted its path — happy-dom can't do
    //    either, real Chromium can.
    await report.waitForSelector('[data-testid="activity-chart"][data-points="30"]', {
      timeout: 5_000,
    });
    await report.waitForSelector('.recharts-area path', { timeout: 5_000 });

    const areaPath = report.locator('.recharts-area path').first();
    const pathD = await areaPath.getAttribute('d');
    expect(pathD, 'area-path "d" attribute is populated in real Chromium').toBeTruthy();

    // 30 data points → at least 30 coordinate pairs in the path's `d`
    // attribute. Recharts emits an SVG path like
    // `M x0,y0 L x1,y1 L x2,y2 … L x29,y29 L x29,baseY L x0,baseY Z`
    // for area curves, so the literal coord-pair count is ≥ 30 + 2 + 1
    // closing. Lower-bound to 30 keeps the assertion robust against
    // future minor recharts refactors (e.g. step interpolation).
    const coordPairs = (pathD ?? '').split(',').length - 1;
    expect(
      coordPairs,
      `area-path encodes ≥30 coordinate pairs (got ${coordPairs} in d="${(pathD ?? '').slice(0, 60)}…")`,
    ).toBeGreaterThanOrEqual(30);

    // ── Step 4: baseline senders-table row count under the '30d' window
    //    with no client narrowing — should equal the 8 unique seeded
    //    senders (free-tier limit is 10, all fit).
    const senderRows = report.locator('[data-testid="senders-row"]');
    await expect(senderRows, 'unique senders before narrowing').toHaveCount(
      SEED_COUNTS.uniqueSenders,
    );
    const beforeCount = await senderRows.count();
    expect(beforeCount).toBe(8);

    // ── Step 5: narrow via the client multiselect. An empty `clients`
    //    array represents "all", so every checkbox starts checked. Leave
    //    Gmail selected and explicitly turn the other five clients off.
    for (const client of ['outlook', 'office365', 'superhuman', 'yahoo', 'protonmail']) {
      await report.locator(`[data-testid="filter-client-${client}"]`).click();
    }
    await expect(report.locator('[data-testid="filter-client-gmail"]')).toBeChecked();
    await expect(report.locator('[data-testid="filter-client-outlook"]')).not.toBeChecked();

    await expect(senderRows, 'gmail-only narrows senders to 4 (strictly fewer)').toHaveCount(
      SEED_COUNTS.gmailUniqueSenders,
    );
    const afterCount = await senderRows.count();
    expect(afterCount, 'after-count is strictly fewer than before-count').toBeLessThan(beforeCount);
    expect(afterCount).toBe(4);

    // ── Step 6: trigger CSV export and capture the download. The
    //    button writes via Blob + anchor.click in ExportCsvButton.tsx /
    //    src/utils/csv.ts → Playwright surfaces it as a `download` event.
    const activityRows = report.locator('[data-testid="activity-row"]');
    const visibleActivityCount = await activityRows.count();
    expect(
      visibleActivityCount,
      'filtered activity-log row count > 0 so the CSV will not be empty',
    ).toBeGreaterThan(0);

    const downloadPromise = report.waitForEvent('download', { timeout: 5_000 });
    await report.locator('[data-testid="export-csv-button"]').click();
    const download = await downloadPromise;

    expect(download.suggestedFilename(), 'CSV filename pinned by App.tsx').toBe(
      'mailshade-export.csv',
    );

    const downloadPath = path.join(downloadDir, download.suggestedFilename());
    await download.saveAs(downloadPath);
    const csvText = await fs.readFile(downloadPath, 'utf8');

    // RFC 4180 — physical line break is CRLF, written by serializeEvents
    // in src/utils/csv.ts. Splitting on \r\n then trimming a trailing
    // empty entry (CRLF after last row) gives header + data rows only.
    expect(csvText.includes('\r\n'), 'CSV uses CRLF per RFC 4180').toBeTruthy();
    const lines = csvText.split('\r\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

    expect(lines[0], 'CSV first line equals RFC 4180 header from src/utils/csv.ts').toBe(
      CSV_HEADER,
    );
    const csvDataRowCount = lines.length - 1;
    expect(
      csvDataRowCount,
      `CSV data row count (${csvDataRowCount}) equals filtered activity-log row count (${visibleActivityCount})`,
    ).toBe(visibleActivityCount);

    // Sanity: the filter is applied to the CSV too — every data row's
    // `client` field must be 'gmail'. These fixtures contain no commas,
    // so a physical split is sufficient for this column assertion.
    const clientColumn = CSV_HEADER.split(',').indexOf('client');
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      const cols = line.split(',');
      expect(cols[clientColumn], `row ${i} client column is 'gmail'`).toBe('gmail');
    }
  });
});

/**
 * Add many BlockedEvents to MailshadeDB.events from a
 * chrome-extension://<id> page in a single readwrite transaction. Waits
 * for `oncomplete` so callers can immediately read the rows back.
 *
 * Why a bulk transaction (not Dexie.bulkAdd from inside the page):
 *   - Pulling Dexie into the seeder page would mean either bundling it
 *     or importing the extension's own chunk into a page that doesn't
 *     normally do so. Raw IDB is one fewer moving part and matches the
 *     pattern in popup.spec.ts / extension-load.spec.ts.
 */
async function seedEvents(page: Page, events: BlockedEvent[]): Promise<void> {
  await page.evaluate(
    (rows) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('MailshadeDB');
        open.onerror = () => reject(open.error ?? new Error('idb open failed'));
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('events')) {
            db.close();
            reject(new Error('events store missing — SW has not booted yet?'));
            return;
          }
          const tx = db.transaction('events', 'readwrite');
          const store = tx.objectStore('events');
          for (const row of rows) store.add(row);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error ?? new Error('idb bulk add failed'));
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error ?? new Error('idb bulk add aborted'));
          };
        };
      }),
    events,
  );
}

/**
 * Trigger the SW to call into Dexie so MailshadeDB v1 is created with
 * the `events` object store. Polls `chrome.runtime.sendMessage`
 * (`report:get`) until either it returns a Report (proves the SW ran
 * getReport → db.events.where(...) → schema is in place) or a 5 s
 * budget elapses. Idempotent: the report is empty at this point but
 * the side-effect we care about is the IDB upgrade.
 */
async function waitForEventsStore(page: Page): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const ok = await page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          try {
            chrome.runtime.sendMessage(
              { type: 'report:get', filter: { from: 0, to: Date.now() } },
              (response: unknown) => {
                if (chrome.runtime.lastError) {
                  resolve(false);
                  return;
                }
                resolve(response !== undefined && response !== null);
              },
            );
          } catch {
            resolve(false);
          }
        }),
    );
    if (ok) {
      // Quick re-check: confirm the store is actually visible via raw IDB
      // now (handles the race between getReport returning and Dexie
      // committing the schema upgrade — usually instant).
      const storeReady = await page.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            const req = indexedDB.open('MailshadeDB');
            req.onerror = () => resolve(false);
            req.onsuccess = () => {
              const db = req.result;
              const has = db.objectStoreNames.contains('events');
              db.close();
              resolve(has);
            };
          }),
      );
      if (storeReady) return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('SW did not initialise MailshadeDB.events within 5 s');
}

/**
 * Read MailshadeDB.events row count from a chrome-extension://<id>/* page.
 * Mirrors readEventCount in popup.spec.ts / extension-load.spec.ts.
 */
async function readEventCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        if (!('databases' in indexedDB)) {
          resolve(0);
          return;
        }
        void indexedDB
          .databases()
          .then((dbs) => {
            const exists = dbs.some((d) => d.name === 'MailshadeDB');
            if (!exists) {
              resolve(0);
              return;
            }
            const req = indexedDB.open('MailshadeDB');
            req.onerror = () => reject(req.error ?? new Error('idb open failed'));
            req.onsuccess = () => {
              const db = req.result;
              if (!db.objectStoreNames.contains('events')) {
                db.close();
                resolve(0);
                return;
              }
              const tx = db.transaction('events', 'readonly');
              const countReq = tx.objectStore('events').count();
              countReq.onsuccess = () => {
                resolve(countReq.result);
                db.close();
              };
              countReq.onerror = () => reject(countReq.error ?? new Error('count failed'));
            };
          })
          .catch(reject);
      }),
  );
}
