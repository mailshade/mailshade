import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FounderCounter, FounderCounterCorruptionError } from '../founderCounter.js';

async function mkTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-fc-'));
}

describe('FounderCounter', () => {
  let dataDir: string;
  beforeEach(async () => {
    dataDir = await mkTmpDir();
  });
  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('starts at 0 with no file present', async () => {
    const fc = new FounderCounter({ dataDir });
    const snap = await fc.snapshot();
    expect(snap).toEqual({ used: 0, limit: 1000, remaining: 1000 });
  });

  it('increments and persists to disk atomically', async () => {
    const fc = new FounderCounter({ dataDir });
    const res = await fc.apply({
      ts: 1_700_000_000,
      orderId: 'ord_1',
      productId: 'prod_founders',
      delta: 1,
      eventType: 'order.created',
    });
    expect(res.applied).toBe(true);
    expect(res.state.count).toBe(1);
    expect(res.deactivate).toBe(false);

    const raw = await fs.readFile(path.join(dataDir, 'founder-counter.json'), 'utf8');
    const parsed = JSON.parse(raw);
    expect(parsed.count).toBe(1);
    expect(parsed.version).toBe(2);
    expect(parsed.legacyBaseline).toBe(0);
    expect(parsed.ledger).toHaveLength(1);
    expect(parsed.ledger[0].orderId).toBe('ord_1');
  });

  it('does not double-count an idempotent retry of the same order', async () => {
    const fc = new FounderCounter({ dataDir });
    await fc.apply({
      ts: 1_700_000_000,
      orderId: 'ord_1',
      productId: 'p',
      delta: 1,
      eventType: 'order.created',
    });
    const res = await fc.apply({
      ts: 1_700_000_010,
      orderId: 'ord_1',
      productId: 'p',
      delta: 1,
      eventType: 'order.created',
    });
    expect(res.applied).toBe(false);
    expect(res.state.count).toBe(1);
  });

  it('crosses the 1000-seat threshold on the 1000th apply', async () => {
    // Seed state to count=999 directly (avoids 999 sequential disk fsyncs).
    await fs.writeFile(
      path.join(dataDir, 'founder-counter.json'),
      JSON.stringify({ count: 999, lastUpdated: 1, ledger: [] }),
    );
    const fc = new FounderCounter({ dataDir, limit: 1000 });
    const r = await fc.apply({
      ts: 1_700_000_999,
      orderId: 'ord_1000',
      productId: 'p',
      delta: 1,
      eventType: 'order.created',
    });
    expect(r.state.count).toBe(1000);
    expect(r.deactivate).toBe(true);
  });

  it('deactivate stays true on the 1001st apply (and counter advances)', async () => {
    await fs.writeFile(
      path.join(dataDir, 'founder-counter.json'),
      JSON.stringify({ count: 1000, lastUpdated: 1, ledger: [] }),
    );
    const fc = new FounderCounter({ dataDir, limit: 1000 });
    const r = await fc.apply({
      ts: 1_700_001_001,
      orderId: 'ord_1001',
      productId: 'p',
      delta: 1,
      eventType: 'order.created',
    });
    expect(r.state.count).toBe(1001);
    expect(r.deactivate).toBe(true);
  });

  it('decrements on a refund and never goes below 0', async () => {
    const fc = new FounderCounter({ dataDir });
    await fc.apply({
      ts: 1,
      orderId: 'ord_1',
      productId: 'p',
      delta: 1,
      eventType: 'order.created',
    });
    const r = await fc.apply({
      ts: 2,
      orderId: 'ord_1',
      productId: 'p',
      delta: -1,
      eventType: 'order.refunded',
    });
    expect(r.applied).toBe(true);
    expect(r.state.count).toBe(0);
    expect(r.deactivate).toBe(false);

    // a second refund attempt for the same order is a no-op (idempotent on delta+orderId)
    const r2 = await fc.apply({
      ts: 3,
      orderId: 'ord_1',
      productId: 'p',
      delta: -1,
      eventType: 'order.refunded',
    });
    expect(r2.applied).toBe(false);
    expect(r2.state.count).toBe(0);
  });

  it('refund below zero is clamped to 0 rather than negative', async () => {
    const fc = new FounderCounter({ dataDir });
    const r = await fc.apply({
      ts: 1,
      orderId: 'ord_x',
      productId: 'p',
      delta: -1,
      eventType: 'order.refunded',
    });
    expect(r.state.count).toBe(0);
  });

  it('refund-before-purchase is terminal and never consumes a seat', async () => {
    const fc = new FounderCounter({ dataDir });
    const refund = await fc.apply({
      ts: 1,
      orderId: 'ord_out_of_order',
      productId: '',
      delta: -1,
      eventType: 'refund.created',
    });
    const purchase = await fc.apply({
      ts: 2,
      orderId: 'ord_out_of_order',
      productId: 'prod_founders',
      delta: 1,
      eventType: 'order.created',
    });

    expect(refund.applied).toBe(true);
    expect(refund.state.count).toBe(0);
    expect(purchase.applied).toBe(true);
    expect(purchase.state.count).toBe(0);
    expect(await fc.snapshot()).toEqual({ used: 0, limit: 1000, remaining: 1000 });
  });

  it('does not move lastUpdated backwards for a delayed webhook', async () => {
    const fc = new FounderCounter({ dataDir });
    await fc.apply({
      ts: 20,
      orderId: 'ord_late',
      productId: '',
      delta: -1,
      eventType: 'refund.created',
    });
    const delayed = await fc.apply({
      ts: 10,
      orderId: 'ord_late',
      productId: 'prod_founders',
      delta: 1,
      eventType: 'order.created',
    });

    expect(delayed.state.lastUpdated).toBe(20);
  });

  it('preserves a conservative legacy baseline when the old ledger is non-empty', async () => {
    await fs.writeFile(
      path.join(dataDir, 'founder-counter.json'),
      JSON.stringify({
        count: 2,
        lastUpdated: 3,
        ledger: [
          { ts: 1, orderId: 'refunded', productId: 'p', delta: -1, eventType: 'refund.created' },
          { ts: 2, orderId: 'refunded', productId: 'p', delta: 1, eventType: 'order.created' },
          { ts: 3, orderId: 'active', productId: 'p', delta: 1, eventType: 'order.created' },
        ],
      }),
    );
    const fc = new FounderCounter({ dataDir });

    expect(await fc.snapshot()).toEqual({ used: 2, limit: 1000, remaining: 998 });
    const migrated = await fc.apply({
      ts: 4,
      orderId: 'new-active',
      productId: 'p',
      delta: 1,
      eventType: 'order.created',
    });
    expect(migrated.state.legacyBaseline).toBe(1);
    expect(migrated.state.count).toBe(3);
  });

  it('does not discard a large imported baseline after a legacy webhook entry', async () => {
    await fs.writeFile(
      path.join(dataDir, 'founder-counter.json'),
      JSON.stringify({
        count: 1001,
        lastUpdated: 1,
        ledger: [
          { ts: 1, orderId: 'active', productId: 'p', delta: 1, eventType: 'order.created' },
        ],
      }),
    );
    const fc = new FounderCounter({ dataDir, limit: 1000 });
    const state = await fc.read();

    expect(state.legacyBaseline).toBe(1000);
    expect(state.count).toBe(1001);
    expect(await fc.snapshot()).toEqual({ used: 1001, limit: 1000, remaining: 0 });
  });

  it('preserves an old count with an empty ledger as a migration baseline', async () => {
    await fs.writeFile(
      path.join(dataDir, 'founder-counter.json'),
      JSON.stringify({ count: 250, lastUpdated: 1, ledger: [] }),
    );
    const fc = new FounderCounter({ dataDir });
    await fc.apply({
      ts: 2,
      orderId: 'new-order',
      productId: 'p',
      delta: 1,
      eventType: 'order.created',
    });

    const state = await fc.read();
    expect(state.legacyBaseline).toBe(250);
    expect(state.count).toBe(251);
  });

  it('fails closed on a corrupt counter file without overwriting the ledger', async () => {
    const fc = new FounderCounter({ dataDir });
    const file = path.join(dataDir, 'founder-counter.json');
    const corrupt = '{ this is not json';
    await fs.writeFile(file, corrupt);

    await expect(fc.snapshot()).rejects.toBeInstanceOf(FounderCounterCorruptionError);
    await expect(
      fc.apply({
        ts: 2,
        orderId: 'ord_after_corruption',
        productId: 'p',
        delta: 1,
        eventType: 'order.created',
      }),
    ).rejects.toBeInstanceOf(FounderCounterCorruptionError);
    expect(await fs.readFile(file, 'utf8')).toBe(corrupt);
  });

  it('fails closed when a v2 count disagrees with its baseline and ledger', async () => {
    const file = path.join(dataDir, 'founder-counter.json');
    const inconsistent = JSON.stringify({
      version: 2,
      legacyBaseline: 0,
      count: 2,
      lastUpdated: 1,
      ledger: [
        { ts: 1, orderId: 'only-one', productId: 'p', delta: 1, eventType: 'order.created' },
      ],
    });
    await fs.writeFile(file, inconsistent);
    const fc = new FounderCounter({ dataDir });

    await expect(fc.snapshot()).rejects.toBeInstanceOf(FounderCounterCorruptionError);
    expect(await fs.readFile(file, 'utf8')).toBe(inconsistent);
  });

  it('snapshot reports remaining = limit - used', async () => {
    await fs.writeFile(
      path.join(dataDir, 'founder-counter.json'),
      JSON.stringify({ count: 250, lastUpdated: 1, ledger: [] }),
    );
    const fc = new FounderCounter({ dataDir, limit: 1000 });
    const snap = await fc.snapshot();
    expect(snap).toEqual({ used: 250, limit: 1000, remaining: 750 });
  });

  it('writes atomically — no .tmp file remains after a successful write', async () => {
    const fc = new FounderCounter({ dataDir });
    await fc.apply({
      ts: 1,
      orderId: 'ord_1',
      productId: 'p',
      delta: 1,
      eventType: 'order.created',
    });
    const entries = await fs.readdir(dataDir);
    expect(entries.some((f) => f.endsWith('.tmp'))).toBe(false);
  });

  it('serialises concurrent applies via the file lock (no lost updates)', async () => {
    const fc = new FounderCounter({ dataDir });
    const N = 25;
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        fc.apply({
          ts: 1_700_000_000 + i,
          orderId: `ord_${i}`,
          productId: 'p',
          delta: 1,
          eventType: 'order.created',
        }),
      ),
    );
    const snap = await fc.snapshot();
    expect(snap.used).toBe(N);
  });
});
