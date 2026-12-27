import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataMutationCoordinator } from '../dataMutationCoordinator';
import { fetchWithTimeout } from '../network';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('DataMutationCoordinator', () => {
  it('lets ordinary operations run concurrently', async () => {
    const coordinator = new DataMutationCoordinator();
    const gate = deferred<void>();
    const started: string[] = [];

    const first = coordinator.run(async () => {
      started.push('first');
      await gate.promise;
    });
    const second = coordinator.run(async () => {
      started.push('second');
      await gate.promise;
    });
    await Promise.resolve();

    expect(started).toEqual(['first', 'second']);
    gate.resolve();
    await Promise.all([first, second]);
  });

  it('makes clear a boundary between pre-clear events and later activity', async () => {
    const coordinator = new DataMutationCoordinator();
    const authorization = deferred<void>();
    const storedEvents: string[] = [];
    const order: string[] = [];

    const preClearEvent = coordinator.run(async () => {
      order.push('authorization-started');
      await authorization.promise;
      storedEvents.push('pre-clear');
      order.push('event-recorded');
    });
    await Promise.resolve();

    const clear = coordinator.runExclusive(async () => {
      order.push('clear');
      storedEvents.splice(0);
    });
    const postClearEvent = coordinator.run(async () => {
      order.push('post-clear-event');
      storedEvents.push('post-clear');
    });
    await Promise.resolve();

    expect(order).toEqual(['authorization-started']);
    authorization.resolve();
    await Promise.all([preClearEvent, clear, postClearEvent]);

    expect(order).toEqual(['authorization-started', 'event-recorded', 'clear', 'post-clear-event']);
    expect(storedEvents).toEqual(['post-clear']);
  });

  it('waits for an in-flight license validation before clearing local data', async () => {
    const coordinator = new DataMutationCoordinator();
    const response = deferred<void>();
    let storedLicense: string | undefined;

    const validation = coordinator.run(async () => {
      await response.promise;
      storedLicense = 'validated-key';
    });
    const clear = coordinator.runExclusive(async () => {
      storedLicense = undefined;
    });

    response.resolve();
    await Promise.all([validation, clear]);

    expect(storedLicense).toBeUndefined();
  });

  it('reopens admission when an exclusive operation fails', async () => {
    const coordinator = new DataMutationCoordinator();

    await expect(
      coordinator.runExclusive(async () => {
        throw new Error('clear failed');
      }),
    ).rejects.toThrow('clear failed');

    await expect(coordinator.run(async () => 'usable')).resolves.toBe('usable');
  });

  it('does not let a hung network writer block an exclusive clear forever', async () => {
    vi.useFakeTimers();
    const coordinator = new DataMutationCoordinator();
    const hangingFetch = vi.fn(async () => new Promise<Response>(() => {}));
    let cleared = false;

    const writer = coordinator
      .run(async () => fetchWithTimeout(hangingFetch, 'https://example.test/', {}, 50))
      .catch(() => undefined);
    await Promise.resolve();
    const clear = coordinator.runExclusive(async () => {
      cleared = true;
    });

    await vi.advanceTimersByTimeAsync(50);
    await Promise.all([writer, clear]);

    expect(cleared).toBe(true);
  });
});
