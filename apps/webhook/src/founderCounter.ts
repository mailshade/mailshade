import fs from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import lockfile from 'proper-lockfile';

export interface LedgerEntry {
  /** Unix seconds timestamp of the Polar event. */
  ts: number;
  /** Polar order id (idempotency key). */
  orderId: string;
  /** Polar product id this entry relates to. */
  productId: string;
  /** +1 on purchase, -1 on refund/cancel. */
  delta: 1 | -1;
  /** Polar event type that produced the entry (for audit). */
  eventType: string;
}

export interface FounderCounterState {
  version: 2;
  /** Count imported before the append-only ledger existed (normally zero). */
  legacyBaseline: number;
  count: number;
  lastUpdated: number;
  ledger: LedgerEntry[];
}

export interface FounderCounterOptions {
  /** Absolute path to the data directory. The counter file lives at `<dataDir>/founder-counter.json`. */
  dataDir: string;
  /** Founder seat cap. Default 1000. */
  limit?: number;
}

const DEFAULT_LIMIT = 1000;
const FILE_NAME = 'founder-counter.json';
const LOCK_STALE_MS = 10_000;
// Generous retry budget so a burst of concurrent webhook deliveries from another
// process can't starve us. In-process concurrency is already serialised by the
// asyncMutex below — these retries only matter cross-process.
const LOCK_RETRIES = { retries: 20, factor: 1.4, minTimeout: 25, maxTimeout: 500 } as const;

function emptyState(): FounderCounterState {
  return { version: 2, legacyBaseline: 0, count: 0, lastUpdated: 0, ledger: [] };
}

export class FounderCounterCorruptionError extends Error {
  constructor(filePath: string, cause?: unknown) {
    super(`Founder counter ledger is corrupt: ${filePath}`, { cause });
    this.name = 'FounderCounterCorruptionError';
  }
}

function isLedgerEntry(value: unknown): value is LedgerEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<LedgerEntry>;
  return (
    Number.isFinite(entry.ts) &&
    typeof entry.orderId === 'string' &&
    entry.orderId.length > 0 &&
    typeof entry.productId === 'string' &&
    (entry.delta === 1 || entry.delta === -1) &&
    typeof entry.eventType === 'string'
  );
}

function parseState(raw: string, filePath: string): FounderCounterState {
  try {
    const parsed = JSON.parse(raw) as Partial<FounderCounterState>;
    if (
      !Number.isSafeInteger(parsed.count) ||
      parsed.count! < 0 ||
      !Number.isFinite(parsed.lastUpdated) ||
      !Array.isArray(parsed.ledger) ||
      !parsed.ledger.every(isLedgerEntry)
    ) {
      throw new TypeError('invalid founder counter schema');
    }

    const isV2 = parsed.version === 2;
    if (parsed.version !== undefined && !isV2) {
      throw new TypeError('unsupported founder counter schema version');
    }
    if (isV2 && (!Number.isSafeInteger(parsed.legacyBaseline) || parsed.legacyBaseline! < 0)) {
      throw new TypeError('invalid founder counter legacy baseline');
    }

    const activeOrders = activeOrderCount(parsed.ledger);
    // Version 1 had no explicit baseline. Preserve any imported/manual count
    // conservatively by subtracting only orders that are provably active in
    // its ledger. An old refund-first overcount is indistinguishable from such
    // a baseline, and retaining a seat is safer than accidentally reopening a
    // capped tier. Version 2 prevents any new order-dependent drift.
    const legacyBaseline = isV2
      ? parsed.legacyBaseline!
      : Math.max(0, parsed.count! - activeOrders);
    const count = legacyBaseline + activeOrders;
    if (isV2 && parsed.count !== count) {
      throw new TypeError('founder counter count does not match its ledger');
    }
    return {
      version: 2,
      legacyBaseline,
      count,
      lastUpdated: parsed.lastUpdated!,
      ledger: parsed.ledger,
    };
  } catch (error) {
    throw new FounderCounterCorruptionError(filePath, error);
  }
}

/**
 * A founder order is active after a purchase and only while no terminal
 * refund/cancel tombstone exists. This definition is independent of webhook
 * delivery order: -1 then +1 and +1 then -1 both end inactive.
 */
function activeOrderCount(ledger: readonly LedgerEntry[]): number {
  const orders = new Map<string, { purchased: boolean; refunded: boolean }>();
  for (const entry of ledger) {
    const state = orders.get(entry.orderId) ?? { purchased: false, refunded: false };
    if (entry.delta === 1) state.purchased = true;
    else state.refunded = true;
    orders.set(entry.orderId, state);
  }
  let active = 0;
  for (const state of orders.values()) {
    if (state.purchased && !state.refunded) active += 1;
  }
  return active;
}

/**
 * File-locked, atomic founder-counter.
 *
 * - All writes acquire a per-file lock via `proper-lockfile` so concurrent
 *   webhook deliveries can't double-increment.
 * - The actual write is to `<file>.tmp` + fsync + rename, so a crash mid-write
 *   never leaves a half-written JSON on disk.
 * - The ledger is append-only and keyed by Polar `orderId` for idempotency:
 *   a retry of the SAME purchase event will not double-count.
 * - Refund/cancel tombstones win regardless of delivery order, so an earlier
 *   refund followed by a delayed purchase never consumes a founder seat.
 */
export class FounderCounter {
  private readonly filePath: string;
  private readonly limit: number;
  /**
   * Per-instance in-process mutex. proper-lockfile's lockfile is the
   * cross-process guarantee; this mutex serialises calls from the SAME process
   * (where proper-lockfile's "lock is already held" error would otherwise trip
   * on its retry budget under heavy in-process concurrency).
   */
  private mutex: Promise<void> = Promise.resolve();

  constructor(private readonly opts: FounderCounterOptions) {
    this.filePath = path.join(opts.dataDir, FILE_NAME);
    this.limit = opts.limit ?? DEFAULT_LIMIT;
    this.ensureDataDir();
    // proper-lockfile requires the target file to exist before lock(); seed an
    // empty state synchronously at construction time so the first apply() never
    // races on file-creation.
    if (!existsSync(this.filePath)) {
      writeFileSync(this.filePath, JSON.stringify(emptyState(), null, 2), 'utf8');
    }
  }

  private ensureDataDir(): void {
    if (!existsSync(this.opts.dataDir)) {
      mkdirSync(this.opts.dataDir, { recursive: true });
    }
  }

  getLimit(): number {
    return this.limit;
  }

  getFilePath(): string {
    return this.filePath;
  }

  /** Reuse the existing durable-data lock for checkout activation records. */
  withDataLock<T>(operation: () => Promise<T>): Promise<T> {
    return this.withMutex(async () => {
      const release = await lockfile.lock(this.filePath, {
        stale: LOCK_STALE_MS,
        retries: LOCK_RETRIES,
      });
      try {
        return await operation();
      } finally {
        await release();
      }
    });
  }

  async read(): Promise<FounderCounterState> {
    if (!existsSync(this.filePath)) {
      return emptyState();
    }
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      return parseState(raw, this.filePath);
    } catch (error) {
      if (error instanceof FounderCounterCorruptionError) throw error;
      throw new FounderCounterCorruptionError(this.filePath, error);
    }
  }

  /**
   * Apply a delta atomically. Returns the post-write state and a `deactivate`
   * flag that is true iff this write caused the count to *cross over* the
   * founder limit (so the operator UI knows to flip the tier off).
   *
   * Idempotent on `orderId`+`delta`: if the same (orderId, delta) pair is
   * already in the ledger, this is a no-op and the existing state is returned
   * with `applied: false`.
   */
  async apply(entry: LedgerEntry): Promise<{
    state: FounderCounterState;
    applied: boolean;
    deactivate: boolean;
  }> {
    return this.withMutex(() => this.applyLocked(entry));
  }

  private async applyLocked(entry: LedgerEntry): Promise<{
    state: FounderCounterState;
    applied: boolean;
    deactivate: boolean;
  }> {
    this.ensureDataDir();
    if (!existsSync(this.filePath)) {
      // Re-seed defensively if the file vanished after construction (manual delete, etc.).
      await fs.writeFile(this.filePath, JSON.stringify(emptyState(), null, 2), 'utf8');
    }
    const release = await lockfile.lock(this.filePath, {
      stale: LOCK_STALE_MS,
      retries: LOCK_RETRIES,
    });
    try {
      const state = await this.read();
      const previouslyOverLimit = state.count >= this.limit;
      const dup = state.ledger.find((e) => e.orderId === entry.orderId && e.delta === entry.delta);
      if (dup) {
        return { state, applied: false, deactivate: previouslyOverLimit };
      }
      const nextLedger = [...state.ledger, entry];
      const nextCount = state.legacyBaseline + activeOrderCount(nextLedger);
      const nextState: FounderCounterState = {
        version: 2,
        legacyBaseline: state.legacyBaseline,
        count: nextCount,
        lastUpdated: Math.max(state.lastUpdated, entry.ts),
        ledger: nextLedger,
      };
      await this.write(nextState);
      const nowOverLimit = nextState.count >= this.limit;
      return {
        state: nextState,
        applied: true,
        // `deactivate: true` means "the tier should be inactive right now". We surface
        // it whenever the count is at-or-above limit after the write — so the operator
        // gets the signal not just on the boundary crossing but on every subsequent
        // founder-product webhook too (handy for healthcheck dashboards).
        deactivate: nowOverLimit,
      };
    } finally {
      await release();
    }
  }

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutex.then(fn, fn);
    // Swallow rejections in the chain so a failing apply doesn't poison the mutex.
    this.mutex = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Atomic write: tmp file → fsync → rename. fsync ensures Linux page-cache
   * data is flushed before the rename commits, so even an unclean container
   * stop won't lose the counter.
   */
  private async write(state: FounderCounterState): Promise<void> {
    // Per-write tmp suffix so two callers that somehow get into write() in parallel
    // don't share the same tmp inode (which would cause one rename to ENOENT).
    const tmp = `${this.filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const json = JSON.stringify(state, null, 2);
    const fh = await fs.open(tmp, 'w');
    try {
      await fh.writeFile(json, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fs.rename(tmp, this.filePath);
  }

  /** Public read-only snapshot for the GET /polar/founder-quota route. */
  async snapshot(): Promise<{ used: number; limit: number; remaining: number }> {
    const state = await this.read();
    const used = Math.max(0, state.count);
    return {
      used,
      limit: this.limit,
      remaining: Math.max(0, this.limit - used),
    };
  }
}
