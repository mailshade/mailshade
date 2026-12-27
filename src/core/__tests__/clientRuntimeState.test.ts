import { describe, expect, it, vi } from 'vitest';

import {
  applyClientRuntimeState,
  type ClientRuntimeStateDependencies,
} from '../clientRuntimeState';
import { DEFAULT_SETTINGS } from '../settings';
import type { Settings } from '../types';

function settings(gmail: boolean): Settings {
  return {
    ...DEFAULT_SETTINGS,
    clients: { ...DEFAULT_SETTINGS.clients, gmail },
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
  };
}

function dependencies(order: string[]): ClientRuntimeStateDependencies {
  return {
    teardownInactive: vi.fn(async () => {
      order.push('teardown');
    }),
    syncRules: vi.fn(async () => {
      order.push('rules');
    }),
    syncRegistrations: vi.fn(async () => {
      order.push('registrations');
    }),
    injectActive: vi.fn(async () => {
      order.push('inject');
    }),
  };
}

describe('applyClientRuntimeState', () => {
  it('tears down inactive runtimes and enables DNR before content registration', async () => {
    const order: string[] = [];
    await applyClientRuntimeState(settings(true), dependencies(order));
    expect(order).toEqual(['teardown', 'rules', 'registrations', 'teardown', 'inject']);
  });

  it('leaves every client registration inactive when DNR enable fails', async () => {
    const order: string[] = [];
    const deps = dependencies(order);
    vi.mocked(deps.syncRules)
      .mockRejectedValueOnce(new Error('DNR failed'))
      .mockResolvedValueOnce(undefined);

    await expect(applyClientRuntimeState(settings(true), deps)).rejects.toThrow('DNR failed');

    expect(deps.syncRegistrations).toHaveBeenCalledOnce();
    expect(vi.mocked(deps.syncRegistrations).mock.calls[0]?.[0].clients.gmail).toBe(false);
    expect(deps.injectActive).not.toHaveBeenCalled();
  });

  it('rolls DNR and registrations back if a later phase fails', async () => {
    const order: string[] = [];
    const deps = dependencies(order);
    vi.mocked(deps.syncRegistrations)
      .mockRejectedValueOnce(new Error('registration failed'))
      .mockResolvedValueOnce(undefined);

    await expect(applyClientRuntimeState(settings(true), deps)).rejects.toThrow(
      'registration failed',
    );

    expect(deps.syncRules).toHaveBeenCalledTimes(2);
    expect(vi.mocked(deps.syncRules).mock.calls[1]?.[0].clients.gmail).toBe(false);
    expect(vi.mocked(deps.syncRegistrations).mock.calls[1]?.[0].clients.gmail).toBe(false);
    expect(deps.injectActive).not.toHaveBeenCalled();
  });
});
