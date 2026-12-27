import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from '../../core/settings';
import { applyAppearance, initializeAppearance } from '../appearance';

type StorageListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
) => void;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function installStorage(get: () => Promise<Record<string, unknown>>): Set<StorageListener> {
  const listeners = new Set<StorageListener>();
  vi.stubGlobal('chrome', {
    storage: {
      sync: { get: vi.fn(get) },
      onChanged: {
        addListener: (listener: StorageListener) => listeners.add(listener),
        removeListener: (listener: StorageListener) => listeners.delete(listener),
      },
    },
  });
  return listeners;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('applyAppearance', () => {
  it('applies persisted theme and reduced-motion preferences', () => {
    const root = document.createElement('html');
    applyAppearance({ theme: 'dark', reduceMotion: true }, root);
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.reduceMotion).toBe('true');
    expect(root.style.colorScheme).toBe('dark');
  });

  it('restores automatic color scheme and motion', () => {
    const root = document.createElement('html');
    applyAppearance({ theme: 'auto', reduceMotion: false }, root);
    expect(root.dataset.theme).toBe('auto');
    expect(root.dataset.reduceMotion).toBe('false');
    expect(root.style.colorScheme).toBe('light dark');
  });

  it('replaces every appearance value when the same root changes theme', () => {
    const root = document.createElement('html');

    applyAppearance({ theme: 'dark', reduceMotion: true }, root);
    applyAppearance({ theme: 'light', reduceMotion: false }, root);
    expect(root.dataset.theme).toBe('light');
    expect(root.dataset.reduceMotion).toBe('false');
    expect(root.style.colorScheme).toBe('light');

    applyAppearance({ theme: 'auto', reduceMotion: false }, root);
    expect(root.dataset.theme).toBe('auto');
    expect(root.style.colorScheme).toBe('light dark');
  });

  it('applies persisted settings and follows live sync-storage changes and reset', async () => {
    const root = document.createElement('html');
    const listeners = installStorage(async () => ({
      [SETTINGS_STORAGE_KEY]: { ...DEFAULT_SETTINGS, theme: 'light', reduceMotion: false },
    }));

    const stop = await initializeAppearance(root);
    expect(root.dataset.theme).toBe('light');
    expect(root.dataset.reduceMotion).toBe('false');

    for (const listener of listeners) {
      listener(
        {
          [SETTINGS_STORAGE_KEY]: {
            newValue: { ...DEFAULT_SETTINGS, theme: 'dark', reduceMotion: true },
          },
        },
        'sync',
      );
    }
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.reduceMotion).toBe('true');
    expect(root.style.colorScheme).toBe('dark');

    for (const listener of listeners) {
      listener({ [SETTINGS_STORAGE_KEY]: { newValue: undefined } }, 'sync');
    }
    expect(root.dataset.theme).toBe('auto');
    expect(root.dataset.reduceMotion).toBe('false');

    stop();
    expect(listeners.size).toBe(0);
  });

  it('does not let a slower initial read overwrite a newer storage event', async () => {
    const root = document.createElement('html');
    const initialRead = deferred<Record<string, unknown>>();
    const listeners = installStorage(() => initialRead.promise);

    const initialization = initializeAppearance(root);
    expect(listeners.size).toBe(1);

    for (const listener of listeners) {
      listener(
        {
          [SETTINGS_STORAGE_KEY]: {
            newValue: { ...DEFAULT_SETTINGS, theme: 'dark', reduceMotion: true },
          },
        },
        'sync',
      );
    }
    initialRead.resolve({
      [SETTINGS_STORAGE_KEY]: {
        ...DEFAULT_SETTINGS,
        theme: 'light',
        reduceMotion: false,
      },
    });

    const stop = await initialization;
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.reduceMotion).toBe('true');
    expect(root.style.colorScheme).toBe('dark');
    stop();
  });

  it('can limit synchronization to the race-safe initial bootstrap', async () => {
    const root = document.createElement('html');
    const listeners = installStorage(async () => ({
      [SETTINGS_STORAGE_KEY]: { ...DEFAULT_SETTINGS, theme: 'light' },
    }));

    await initializeAppearance(root, { live: false });
    expect(root.dataset.theme).toBe('light');
    expect(listeners.size).toBe(0);

    for (const listener of listeners) {
      listener(
        {
          [SETTINGS_STORAGE_KEY]: {
            newValue: { ...DEFAULT_SETTINGS, theme: 'dark' },
          },
        },
        'sync',
      );
    }
    expect(root.dataset.theme).toBe('light');
  });

  it('ignores unrelated storage changes and normalizes malformed appearance values', async () => {
    const root = document.createElement('html');
    const listeners = installStorage(async () => ({
      [SETTINGS_STORAGE_KEY]: { ...DEFAULT_SETTINGS, theme: 'dark', reduceMotion: true },
    }));
    const stop = await initializeAppearance(root);

    for (const listener of listeners) {
      listener({ other: { newValue: 'anything' } }, 'sync');
      listener(
        {
          [SETTINGS_STORAGE_KEY]: {
            newValue: { theme: 'sepia', reduceMotion: 'yes' },
          },
        },
        'local',
      );
    }
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.reduceMotion).toBe('true');

    for (const listener of listeners) {
      listener(
        {
          [SETTINGS_STORAGE_KEY]: {
            newValue: { theme: 'sepia', reduceMotion: 'yes' },
          },
        },
        'sync',
      );
    }
    expect(root.dataset.theme).toBe(DEFAULT_SETTINGS.theme);
    expect(root.dataset.reduceMotion).toBe(String(DEFAULT_SETTINGS.reduceMotion));
    stop();
  });
});
