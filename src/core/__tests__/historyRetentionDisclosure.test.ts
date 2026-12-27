import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY,
  acknowledgeHistoryRetentionDisclosure,
  isHistoryRetentionDisclosurePending,
  markHistoryRetentionDisclosureRequired,
  requiresHistoryRetentionDisclosure,
} from '../historyRetentionDisclosure';

function installStorage(initial: Record<string, unknown> = {}) {
  const backing = new Map(Object.entries(initial));
  const get = vi.fn(async (key: string) => (backing.has(key) ? { [key]: backing.get(key) } : {}));
  const set = vi.fn(async (items: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(items)) backing.set(key, value);
  });
  vi.stubGlobal('chrome', { storage: { local: { get, set } } });
  return { backing, get, set };
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('history retention disclosure lifecycle', () => {
  it.each([
    ['0.9.0', true],
    ['1.1.0', true],
    ['1.2.0', true],
    ['1.2.0-beta.1', true],
    ['1.2.1', false],
    ['2.0.0', false],
    [undefined, false],
    ['invalid', false],
  ] as const)('classifies previous version %s', (version, expected) => {
    expect(requiresHistoryRetentionDisclosure(version)).toBe(expected);
  });

  it('marks only an existing profile upgraded from 1.2.0 or earlier', async () => {
    const storage = installStorage();

    await expect(markHistoryRetentionDisclosureRequired('1.2.0', 123)).resolves.toBe(true);
    expect(storage.backing.get(HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY)).toEqual({
      pending: true,
      requiredAt: 123,
    });
    await expect(isHistoryRetentionDisclosurePending()).resolves.toBe(true);
  });

  it('does not mark fresh installs or upgrades from 1.2.1', async () => {
    const storage = installStorage();

    await expect(markHistoryRetentionDisclosureRequired(undefined)).resolves.toBe(false);
    await expect(markHistoryRetentionDisclosureRequired('1.2.1')).resolves.toBe(false);
    expect(storage.set).not.toHaveBeenCalled();
  });

  it('persists acknowledgement locally and never resurrects it', async () => {
    const storage = installStorage({
      [HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY]: { pending: true, requiredAt: 100 },
    });

    await acknowledgeHistoryRetentionDisclosure(200);
    expect(storage.backing.get(HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY)).toEqual({
      pending: false,
      requiredAt: 100,
      acknowledgedAt: 200,
    });
    await expect(markHistoryRetentionDisclosureRequired('1.2.0', 300)).resolves.toBe(false);
    await expect(isHistoryRetentionDisclosurePending()).resolves.toBe(false);
  });
});
