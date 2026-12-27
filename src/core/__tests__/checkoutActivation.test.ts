import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECKOUT_ACTIVATION_STORAGE_KEY,
  CHECKOUT_ACTIVATION_TTL_MS,
  type PendingCheckoutActivation,
  clearCheckoutAttempt,
  clearPendingCheckoutActivation,
  findCheckoutAttempt,
  getIssuedCheckoutIds,
  getOrStartCheckoutAttempt,
  loadPendingCheckoutActivation,
  openCheckoutTab,
  saveCheckoutAttempt,
  savePendingCheckoutActivation,
} from '../checkoutActivation';
import { SerialOperationCoordinator } from '../serialOperationCoordinator';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function pending(
  activationToken: string,
  checkoutId: string,
  createdAt: number,
): PendingCheckoutActivation {
  return { activationToken, checkoutId, plan: 'annual', createdAt };
}

let backing: Map<string, unknown>;
let getHook: (() => void) | undefined;

beforeEach(() => {
  backing = new Map();
  getHook = undefined;
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (key: string) => {
          getHook?.();
          return backing.has(key) ? { [key]: backing.get(key) } : {};
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) backing.set(key, value);
        }),
        remove: vi.fn(async (key: string) => {
          backing.delete(key);
        }),
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pending checkout activation concurrency', () => {
  it('lets the user choose when the original checkout tab cannot be verified', async () => {
    const session = new Map<string, unknown>();
    const tabs = new Map<number, { id: number; windowId: number; url?: string }>();
    let nextId = 0;
    const create = vi.fn(async (_options: { url: string }) => {
      const tab = { id: ++nextId, windowId: 10 };
      tabs.set(tab.id, tab);
      return tab;
    });
    const update = vi.fn();
    const focus = vi.fn();
    vi.stubGlobal('chrome', {
      storage: {
        session: {
          get: async (key: string) => ({ [key]: session.get(key) }),
          set: async (rows: Record<string, unknown>) => {
            for (const [key, value] of Object.entries(rows)) session.set(key, value);
          },
        },
      },
      tabs: {
        create,
        update,
        get: async (id: number) => {
          const tab = tabs.get(id);
          if (!tab) throw new Error(`No tab with id: ${id}`);
          return tab;
        },
      },
      windows: { update: focus },
    });
    const checkout = 'https://mailshade.lemonsqueezy.com/checkout/custom/fixture';
    const completion = 'https://mailshade.org/upgrade-success/?checkout_id=id';
    expect(await openCheckoutTab('monthly', 'id', checkout)).toMatchObject({ tabStatus: 'opened' });
    expect(await openCheckoutTab('monthly', 'id', checkout)).toMatchObject({ tabStatus: 'choose' });
    expect(create).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
    expect(
      await openCheckoutTab('monthly', 'id', checkout, false, {
        checkoutId: 'id',
        tabId: 1,
        action: 'focus',
      }),
    ).toMatchObject({ tabStatus: 'focused' });
    expect(create).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(1, { active: true });
    expect(focus).toHaveBeenCalledWith(10, { focused: true });

    expect(
      await openCheckoutTab('monthly', 'id', checkout, false, {
        checkoutId: 'id',
        tabId: 1,
        action: 'reopen',
      }),
    ).toMatchObject({ tabStatus: 'opened' });
    expect(tabs.has(1)).toBe(true);
    expect(
      await openCheckoutTab('monthly', 'id', checkout, false, {
        checkoutId: 'id',
        tabId: 1,
        action: 'reopen',
      }),
    ).toEqual({ tabStatus: 'choose', tabId: 2 });
    expect(create).toHaveBeenCalledTimes(2);
    tabs.delete(2);
    expect(await openCheckoutTab('monthly', 'id', checkout)).toMatchObject({ tabStatus: 'opened' });
    await openCheckoutTab('annual', 'other-id', checkout);
    await openCheckoutTab('monthly', 'id', completion, true);
    tabs.get(5)!.url = completion;
    expect(await openCheckoutTab('monthly', 'id', completion, true)).toMatchObject({
      tabStatus: 'focused',
    });
    expect(await openCheckoutTab('monthly', 'id', checkout)).toMatchObject({
      tabStatus: 'focused',
    });
    expect(create.mock.calls).toEqual([
      [{ url: checkout }],
      [{ url: checkout }],
      [{ url: checkout }],
      [{ url: checkout }],
      [{ url: completion }],
    ]);
    expect(update).toHaveBeenLastCalledWith(5, { active: true });
    expect([...session.values()]).toEqual([
      { checkoutId: 'id', tabId: 5, completion: true },
      { checkoutId: 'other-id', tabId: 4, completion: false },
    ]);
  });

  it('retains a retry token between tabs and independent tokens for different plans', async () => {
    const operations = new SerialOperationCoordinator();
    const [first, retry, other] = await Promise.all([
      operations.run(() => getOrStartCheckoutAttempt('monthly', 'lemonsqueezy')),
      operations.run(() => getOrStartCheckoutAttempt('monthly', 'polar')),
      operations.run(() => getOrStartCheckoutAttempt('annual', 'polar')),
    ]);
    expect(first.retry).toBe(false);
    expect(retry).toEqual({ ...first, retry: true });
    expect(other.attempt.activationToken).not.toBe(first.attempt.activationToken);
    expect(await getOrStartCheckoutAttempt('monthly', 'polar')).toEqual(retry);
  });

  it('preserves a known old checkout after expiry and clears only the activated attempt', async () => {
    const { attempt: old } = await getOrStartCheckoutAttempt('monthly', 'lemonsqueezy');
    await saveCheckoutAttempt({ ...old, provider: 'polar', checkoutId: 'prior', superseded: true });
    const { attempt: fresh } = await getOrStartCheckoutAttempt('monthly', 'lemonsqueezy');
    expect(fresh.activationToken).not.toBe(old.activationToken);
    expect(await getIssuedCheckoutIds()).toEqual({});
    await saveCheckoutAttempt({ ...fresh, checkoutId: 'next' });
    expect(await getIssuedCheckoutIds()).toEqual({ monthly: 'next' });
    expect(await findCheckoutAttempt('prior')).toMatchObject({ provider: 'polar' });
    await clearCheckoutAttempt(old.activationToken);
    expect(await findCheckoutAttempt('prior')).toBeUndefined();
    expect(await findCheckoutAttempt('next')).toMatchObject({
      activationToken: fresh.activationToken,
    });
  });
  it('loads the issuing provider and still accepts records written before it was stored', async () => {
    const legacyCheckout = pending('token-a', 'checkout-a', 1);
    const checkout = { ...legacyCheckout, provider: 'lemonsqueezy' } as const;

    await savePendingCheckoutActivation(legacyCheckout);
    expect(await loadPendingCheckoutActivation(2)).toEqual(legacyCheckout);

    await savePendingCheckoutActivation(checkout);
    await clearPendingCheckoutActivation(legacyCheckout);
    expect(await loadPendingCheckoutActivation(2)).toEqual(checkout);
  });

  it('does not let a stale completion clear a newer checkout', async () => {
    const checkoutA = pending('token-a', 'checkout-a', 1);
    const checkoutB = pending('token-b', 'checkout-b', 2);

    await savePendingCheckoutActivation(checkoutA);
    await savePendingCheckoutActivation(checkoutB);
    await clearPendingCheckoutActivation(checkoutA);

    expect(await loadPendingCheckoutActivation(2)).toEqual(checkoutB);
  });

  it('preserves intent order when two checkout network responses finish out of order', async () => {
    const operations = new SerialOperationCoordinator();
    const firstResponse = deferred<void>();
    const checkoutA = pending('token-a', 'checkout-a', 1);
    const checkoutB = pending('token-b', 'checkout-b', 2);

    const first = operations.run(async () => {
      await firstResponse.promise;
      await savePendingCheckoutActivation(checkoutA);
    });
    const second = operations.run(() => savePendingCheckoutActivation(checkoutB));

    await Promise.resolve();
    expect(backing.has(CHECKOUT_ACTIVATION_STORAGE_KEY)).toBe(false);

    firstResponse.resolve();
    await Promise.all([first, second]);

    expect(await loadPendingCheckoutActivation(2)).toEqual(checkoutB);
  });

  it('finishes activation A before saving a later checkout B', async () => {
    const operations = new SerialOperationCoordinator();
    const activationResponse = deferred<void>();
    const checkoutA = pending('token-a', 'checkout-a', 1);
    const checkoutB = pending('token-b', 'checkout-b', 2);
    await savePendingCheckoutActivation(checkoutA);

    const activation = operations.run(async () => {
      const observed = await loadPendingCheckoutActivation(1);
      expect(observed).toEqual(checkoutA);
      await activationResponse.promise;
      await clearPendingCheckoutActivation(observed!);
    });
    const laterCheckout = operations.run(() => savePendingCheckoutActivation(checkoutB));

    activationResponse.resolve();
    await Promise.all([activation, laterCheckout]);

    expect(await loadPendingCheckoutActivation(2)).toEqual(checkoutB);
  });

  it('does not let expired-load cleanup remove a record written after its read', async () => {
    const now = CHECKOUT_ACTIVATION_TTL_MS + 10;
    const expired = pending('expired-token', 'expired-checkout', 0);
    const fresh = pending('fresh-token', 'fresh-checkout', now);
    await savePendingCheckoutActivation(expired);

    let readCount = 0;
    getHook = () => {
      readCount += 1;
      if (readCount === 2) {
        backing.set(CHECKOUT_ACTIVATION_STORAGE_KEY, fresh);
      }
    };

    await expect(loadPendingCheckoutActivation(now)).resolves.toBeNull();
    getHook = undefined;
    expect(await loadPendingCheckoutActivation(now)).toEqual(fresh);
  });
});
