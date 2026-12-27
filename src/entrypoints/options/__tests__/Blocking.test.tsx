import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DEFAULT_SETTINGS } from '../../../core/settings';
import type { Settings, SettingsPatch } from '../../../core/types';
import BlockingSection from '../sections/Blocking';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: string) => `[${key}]`,
      getUILanguage: () => 'en',
    },
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function settings(patch: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...patch,
    clients: { ...DEFAULT_SETTINGS.clients, ...(patch.clients ?? {}) },
  };
}

function render(current: Settings, onPatch = vi.fn<(patch: SettingsPatch) => void>()) {
  act(() => {
    root = createRoot(container);
    root.render(<BlockingSection settings={current} onPatch={onPatch} />);
  });
  return onPatch;
}

function input(testId: string): HTMLInputElement {
  const element = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
  expect(element).not.toBeNull();
  return element!;
}

describe('BlockingSection — Mailshade Shield', () => {
  it('renders tracker protection, unknown-pixel action, and ad blocking as sibling cards', () => {
    render(settings());

    const trackerCard = container.querySelector('[data-testid="tracker-protection-card"]');
    const unknownPixelCard = container.querySelector('[data-testid="unknown-pixel-action-card"]');
    const adCard = container.querySelector('[data-testid="ad-blocking-card"]');

    expect(trackerCard).not.toBeNull();
    expect(unknownPixelCard).not.toBeNull();
    expect(adCard).not.toBeNull();
    expect(trackerCard?.contains(unknownPixelCard)).toBe(false);
    expect(unknownPixelCard?.contains(adCard)).toBe(false);
    expect(trackerCard?.parentElement).toBe(adCard?.parentElement);
    expect(unknownPixelCard?.parentElement).toBe(adCard?.parentElement);
  });

  it('offers only detect-only and opt-in high-confidence neutralization', () => {
    render(settings());

    const card = container.querySelector('[data-testid="unknown-pixel-action-card"]')!;
    const radios = card.querySelectorAll<HTMLInputElement>('input[type="radio"]');

    expect(Array.from(radios, (radio) => radio.name)).toEqual([
      'unknown-pixel-action',
      'unknown-pixel-action',
    ]);
    expect(Array.from(radios, (radio) => radio.value)).toEqual([
      'detect-only',
      'neutralize-high-confidence',
    ]);
  });

  it.each([
    ['detect-only', true, false],
    ['neutralize-high-confidence', false, true],
  ] as const)(
    'reflects %s as the controlled unknown-pixel action',
    (action, detect, neutralize) => {
      render(settings({ unknownPixelAction: action }));

      expect(input('unknown-pixel-detect-only').checked).toBe(detect);
      expect(input('unknown-pixel-neutralize').checked).toBe(neutralize);
    },
  );

  it('patches only unknownPixelAction when neutralization is selected', () => {
    const onPatch = render(settings({ unknownPixelAction: 'detect-only' }));

    act(() => {
      input('unknown-pixel-neutralize').click();
    });

    expect(onPatch).toHaveBeenCalledOnce();
    expect(onPatch).toHaveBeenLastCalledWith({
      unknownPixelAction: 'neutralize-high-confidence',
    });
  });

  it('offers exactly the two committed ad-blocking modes', () => {
    render(settings());

    const adCard = container.querySelector('[data-testid="ad-blocking-card"]')!;
    const radios = adCard.querySelectorAll<HTMLInputElement>('input[type="radio"]');

    expect(radios).toHaveLength(2);
    expect(Array.from(radios, (radio) => radio.name)).toEqual([
      'ad-blocking-mode',
      'ad-blocking-mode',
    ]);
    expect(Array.from(radios, (radio) => radio.value)).toEqual(['off', 'webmail']);
    expect(adCard.querySelector('input[value="all-sites"]')).toBeNull();
  });

  it.each([
    ['off', true, false],
    ['webmail', false, true],
  ] as const)(
    'reflects %s as the controlled checked mode',
    (adBlockingMode, offChecked, webmailChecked) => {
      render(settings({ adBlockingMode }));

      expect(input('ad-blocking-off').checked).toBe(offChecked);
      expect(input('ad-blocking-webmail').checked).toBe(webmailChecked);
    },
  );

  it('patches only adBlockingMode when the ad choice changes', () => {
    const onPatch = render(settings({ adBlockingMode: 'off' }));

    act(() => {
      input('ad-blocking-webmail').click();
    });

    expect(onPatch).toHaveBeenCalledOnce();
    expect(onPatch).toHaveBeenLastCalledWith({ adBlockingMode: 'webmail' });
  });

  it('keeps tracker controls independent from the ad-blocking mode', () => {
    const onPatch = render(
      settings({
        adBlockingMode: 'webmail',
        aggressiveness: 'balanced',
        blockLinkTrackers: true,
      }),
    );

    act(() => {
      input('link-trackers-toggle').click();
      input('agg-strict').click();
    });

    expect(onPatch).toHaveBeenNthCalledWith(1, { blockLinkTrackers: false });
    expect(onPatch).toHaveBeenNthCalledWith(2, { aggressiveness: 'strict' });
    expect(onPatch).not.toHaveBeenCalledWith(expect.objectContaining({ adBlockingMode: 'off' }));
  });

  it('keeps unknown-pixel action independent from sensitivity and ad blocking', () => {
    const onPatch = render(
      settings({
        unknownPixelAction: 'detect-only',
        aggressiveness: 'strict',
        adBlockingMode: 'webmail',
      }),
    );

    act(() => {
      input('unknown-pixel-neutralize').click();
    });

    expect(onPatch).toHaveBeenCalledOnce();
    expect(onPatch).toHaveBeenLastCalledWith({
      unknownPixelAction: 'neutralize-high-confidence',
    });
    expect(onPatch).not.toHaveBeenCalledWith(expect.objectContaining({ aggressiveness: 'strict' }));
    expect(onPatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ adBlockingMode: 'webmail' }),
    );
  });

  it('provides localized legends and full clickable labels for both mode radios', () => {
    render(settings());

    const trackerCard = container.querySelector('[data-testid="tracker-protection-card"]')!;
    const unknownPixelCard = container.querySelector<HTMLFieldSetElement>(
      '[data-testid="unknown-pixel-action-card"]',
    )!;
    const adCard = container.querySelector<HTMLFieldSetElement>(
      '[data-testid="ad-blocking-card"]',
    )!;

    expect(trackerCard.querySelector('legend')?.textContent).toContain('[settings_aggressiveness]');
    expect(unknownPixelCard.querySelector('legend')?.textContent).toContain(
      '[shield_unknown_pixel_action_title]',
    );
    expect(input('unknown-pixel-neutralize').labels?.[0]?.textContent).toContain(
      '[shield_unknown_pixel_neutralize_description]',
    );
    expect(unknownPixelCard.textContent).toContain('[shield_unknown_pixel_limitations]');
    expect(adCard.querySelector('legend')?.textContent).toContain('[shield_ad_blocking_title]');
    expect(input('ad-blocking-off').labels?.[0]?.textContent).toContain('[shield_ad_blocking_off]');
    expect(input('ad-blocking-off').labels?.[0]?.textContent).toContain(
      '[shield_ad_blocking_off_description]',
    );
    expect(input('ad-blocking-webmail').labels?.[0]?.textContent).toContain(
      '[shield_ad_blocking_webmail]',
    );
    expect(input('ad-blocking-webmail').labels?.[0]?.textContent).toContain(
      '[shield_ad_blocking_webmail_description]',
    );
  });
});
