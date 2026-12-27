import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../settings';
import { SettingsRuntimeSyncCoordinator } from '../settingsRuntimeSync';
import type { Settings } from '../types';

function settings(locale: Settings['locale'], gmail: boolean): Settings {
  return {
    ...DEFAULT_SETTINGS,
    locale,
    clients: { ...DEFAULT_SETTINGS.clients, gmail },
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('SettingsRuntimeSyncCoordinator', () => {
  it('ignores an older settings read that resolves after a newer read', async () => {
    const applied: string[] = [];
    const coordinator = new SettingsRuntimeSyncCoordinator({
      applyRuntime: vi.fn(async (value) => {
        applied.push(`runtime:${value.locale}`);
      }),
      applyLocale: vi.fn(async (value) => {
        applied.push(`locale:${value.locale}`);
      }),
      applyBadge: vi.fn(async (value) => {
        applied.push(`badge:${value.locale}`);
      }),
    });
    const olderRead = deferred<Settings>();

    const older = coordinator.request(() => olderRead.promise);
    const newer = coordinator.request(async () => settings('ja', true));

    await newer;
    olderRead.resolve(settings('ru', false));
    await older;

    expect(applied).toEqual(['runtime:ja', 'locale:ja', 'badge:ja']);
  });

  it('stops stale locale and badge effects when superseded during runtime sync', async () => {
    const applied: string[] = [];
    const olderRuntime = deferred<void>();
    const coordinator = new SettingsRuntimeSyncCoordinator({
      applyRuntime: vi.fn(async (value) => {
        applied.push(`runtime:${value.locale}`);
        if (value.locale === 'ru') await olderRuntime.promise;
      }),
      applyLocale: vi.fn(async (value) => {
        applied.push(`locale:${value.locale}`);
      }),
      applyBadge: vi.fn(async (value) => {
        applied.push(`badge:${value.locale}`);
      }),
    });

    const older = coordinator.request(async () => settings('ru', false));
    await vi.waitFor(() => expect(applied).toEqual(['runtime:ru']));
    const newerRead = vi.fn(async () => settings('ja', true));
    const newer = coordinator.request(newerRead);
    await vi.waitFor(() => expect(newerRead).toHaveBeenCalledOnce());
    // Let the successful snapshot promote its effective revision while the
    // older runtime effect is still deliberately blocked.
    await Promise.resolve();
    olderRuntime.resolve();

    await Promise.all([older, newer]);

    expect(applied).toEqual(['runtime:ru', 'runtime:ja', 'locale:ja', 'badge:ja']);
  });

  it('finishes the current effects when a newer load rejects and recovers for the next request', async () => {
    const applied: string[] = [];
    const olderRuntime = deferred<void>();
    const coordinator = new SettingsRuntimeSyncCoordinator({
      applyRuntime: vi.fn(async (value) => {
        applied.push(`runtime:${value.locale}`);
        if (value.locale === 'ru') await olderRuntime.promise;
      }),
      applyLocale: vi.fn(async (value) => {
        applied.push(`locale:${value.locale}`);
      }),
      applyBadge: vi.fn(async (value) => {
        applied.push(`badge:${value.locale}`);
      }),
    });

    const older = coordinator.request(async () => settings('ru', false));
    await vi.waitFor(() => expect(applied).toEqual(['runtime:ru']));
    const rejected = coordinator.request(async () => {
      throw new Error('storage read failed');
    });

    await expect(rejected).rejects.toThrow('storage read failed');
    olderRuntime.resolve();
    await older;

    expect(applied).toEqual(['runtime:ru', 'locale:ru', 'badge:ru']);

    await coordinator.request(async () => settings('ja', true));
    expect(applied).toEqual([
      'runtime:ru',
      'locale:ru',
      'badge:ru',
      'runtime:ja',
      'locale:ja',
      'badge:ja',
    ]);
  });

  it('propagates a settled newer effect failure to an older loader that resolves later', async () => {
    const olderRead = deferred<Settings>();
    const coordinator = new SettingsRuntimeSyncCoordinator({
      applyRuntime: vi.fn(async (value) => {
        if (value.locale === 'ja') throw new Error('runtime failed');
      }),
      applyLocale: vi.fn(async () => {}),
      applyBadge: vi.fn(async () => {}),
    });

    const older = coordinator.request(() => olderRead.promise);
    const newer = coordinator.request(async () => settings('ja', true));

    await expect(newer).rejects.toThrow('runtime failed');
    olderRead.resolve(settings('ru', false));
    await expect(older).rejects.toThrow('runtime failed');
  });

  it('lets a post-clear defaults revision supersede an overlapping old snapshot', async () => {
    const applied: string[] = [];
    const coordinator = new SettingsRuntimeSyncCoordinator({
      applyRuntime: vi.fn(async (value) => {
        applied.push(`runtime:${value.locale}`);
      }),
      applyLocale: vi.fn(async (value) => {
        applied.push(`locale:${value.locale}`);
      }),
      applyBadge: vi.fn(async (value) => {
        applied.push(`badge:${value.locale}`);
      }),
    });
    let stored = settings('ru', true);
    const destructiveClear = deferred<void>();

    // Clear-all deliberately reserves no settings-runtime revision until its
    // destructive storage phase has completed.
    const clearAll = (async () => {
      await destructiveClear.promise;
      stored = settings('en', false);
      await coordinator.request(() => Promise.resolve(stored));
    })();

    // A permission callback overlaps deletion and is allowed to observe the
    // pre-clear snapshot.
    await coordinator.request(() => Promise.resolve(stored));
    destructiveClear.resolve();
    await clearAll;

    expect(applied.slice(-3)).toEqual(['runtime:en', 'locale:en', 'badge:en']);
  });
});
