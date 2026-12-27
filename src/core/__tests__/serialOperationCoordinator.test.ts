import { describe, expect, it } from 'vitest';
import { SerialOperationCoordinator } from '../serialOperationCoordinator';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('SerialOperationCoordinator', () => {
  it('preserves admission order across a deferred validation and later deactivation', async () => {
    const coordinator = new SerialOperationCoordinator();
    const validation = deferred<void>();
    const transitions: string[] = [];
    let licenseKey: string | undefined;

    const activation = coordinator.run(async () => {
      transitions.push('validation-started');
      await validation.promise;
      licenseKey = 'validated-key';
      transitions.push('activation-persisted');
    });
    const deactivation = coordinator.run(async () => {
      transitions.push('deactivation-started');
      licenseKey = undefined;
      transitions.push('deactivation-persisted');
    });

    await Promise.resolve();
    expect(transitions).toEqual(['validation-started']);

    validation.resolve();
    await Promise.all([activation, deactivation]);

    expect(transitions).toEqual([
      'validation-started',
      'activation-persisted',
      'deactivation-started',
      'deactivation-persisted',
    ]);
    expect(licenseKey).toBeUndefined();
  });

  it('continues with the next admitted task after a rejection', async () => {
    const coordinator = new SerialOperationCoordinator();

    await expect(
      coordinator.run(async () => {
        throw new Error('validation-failed');
      }),
    ).rejects.toThrow('validation-failed');

    await expect(coordinator.run(async () => 'recovered')).resolves.toBe('recovered');
  });

  it('reserves license intent before an activation waits behind an older checkout', async () => {
    const checkoutOperations = new SerialOperationCoordinator();
    const licenseOperations = new SerialOperationCoordinator();
    const checkoutResponse = deferred<void>();
    const transitions: string[] = [];
    let licenseKey: string | undefined;

    const olderCheckout = checkoutOperations.run(async () => {
      transitions.push('checkout-started');
      await checkoutResponse.promise;
      transitions.push('checkout-finished');
    });
    const activation = licenseOperations.run(() =>
      checkoutOperations.run(async () => {
        transitions.push('activation-persisted');
        licenseKey = 'checkout-key';
      }),
    );
    const laterDeactivation = licenseOperations.run(async () => {
      transitions.push('deactivation-persisted');
      licenseKey = undefined;
    });

    await Promise.resolve();
    expect(transitions).toEqual(['checkout-started']);

    checkoutResponse.resolve();
    await Promise.all([olderCheckout, activation, laterDeactivation]);

    expect(transitions).toEqual([
      'checkout-started',
      'checkout-finished',
      'activation-persisted',
      'deactivation-persisted',
    ]);
    expect(licenseKey).toBeUndefined();
  });
});
