/**
 * Badge helper — unit tests.
 *
 * applyBadgeForSettings: no-client → amber "!" badge; any-client → clear.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyBadgeForSettings, hasAnyClientEnabled } from '../badge';
import type { Settings } from '../types';
import { DEFAULT_SETTINGS } from '../settings';

function makeSettings(overrides: Partial<Settings['clients']> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    clients: { ...DEFAULT_SETTINGS.clients, ...overrides },
  };
}

let setBadgeText: ReturnType<typeof vi.fn>;
let setBadgeBackgroundColor: ReturnType<typeof vi.fn>;
let setTitle: ReturnType<typeof vi.fn>;
let contains: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setBadgeText = vi.fn();
  setBadgeBackgroundColor = vi.fn();
  setTitle = vi.fn();
  contains = vi.fn(async () => true);

  vi.stubGlobal('chrome', {
    action: { setBadgeText, setBadgeBackgroundColor, setTitle },
    permissions: { contains },
    i18n: {
      getMessage: (key: string) => `[${key}]`,
      getUILanguage: () => 'en',
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('hasAnyClientEnabled', () => {
  it('returns false when all clients are off', () => {
    expect(hasAnyClientEnabled(makeSettings())).toBe(false);
  });

  it('returns true when gmail is enabled', () => {
    expect(hasAnyClientEnabled(makeSettings({ gmail: true }))).toBe(true);
  });

  it('returns true when any single client is enabled', () => {
    expect(hasAnyClientEnabled(makeSettings({ protonmail: true }))).toBe(true);
  });
});

describe('applyBadgeForSettings', () => {
  it('sets "!" badge + amber color when no client is enabled', async () => {
    await applyBadgeForSettings(makeSettings());

    expect(setBadgeText).toHaveBeenCalledWith({ text: '!' });
    expect(setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#f59e0b' });
    expect(setTitle).toHaveBeenCalled();
    const titleArg = setTitle.mock.calls[0]?.[0] as { title: string };
    expect(titleArg.title).toBeTruthy();
  });

  it('clears badge when at least one client is enabled and locally granted', async () => {
    await applyBadgeForSettings(makeSettings({ gmail: true }));

    expect(setBadgeText).toHaveBeenCalledWith({ text: '' });
    // background color should NOT be called on clear
    expect(setBadgeBackgroundColor).not.toHaveBeenCalled();
    expect(setTitle).toHaveBeenCalledWith({ title: 'Mailshade (Alt+M)' });
  });

  it('badge title differs between setup-incomplete and normal state', async () => {
    await applyBadgeForSettings(makeSettings());
    const incompleteTitle = (setTitle.mock.calls[0]?.[0] as { title: string }).title;

    setTitle.mockClear();
    await applyBadgeForSettings(makeSettings({ outlook: true }));
    const normalTitle = (setTitle.mock.calls[0]?.[0] as { title: string }).title;

    expect(incompleteTitle).not.toBe(normalTitle);
  });

  it('keeps the setup badge when synced intent lacks a local grant', async () => {
    contains.mockResolvedValue(false);
    await applyBadgeForSettings(makeSettings({ gmail: true }));
    expect(setBadgeText).toHaveBeenCalledWith({ text: '!' });
  });
});
