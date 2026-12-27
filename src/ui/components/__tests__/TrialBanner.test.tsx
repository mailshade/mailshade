/**
 * TrialBanner — vanilla DOM contract.
 *
 * Each state branch ('active' / '3-days-left' / 'expired' / 'pro') must
 * map to a distinct test-id (or null for Pro). We only assert on the
 * data-testid + textContent — copy comes from the i18n stub so we
 * don't rebrand-couple the unit test.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrialBanner } from '../TrialBanner';

function stubChrome(): { tabsCreate: ReturnType<typeof vi.fn> } {
  const tabsCreate = vi.fn();
  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: string, subs?: string | string[]) => {
        const list = Array.isArray(subs) ? subs : subs ? [subs] : [];
        return list.length ? `${key}:${list.join(',')}` : key;
      },
      getUILanguage: () => 'en',
    },
    runtime: { getURL: (p: string) => `chrome-extension://test${p}` },
    tabs: { create: tabsCreate },
  });
  return { tabsCreate };
}

beforeEach(() => {
  stubChrome();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TrialBanner', () => {
  it('returns null when state="pro"', () => {
    expect(TrialBanner({ daysLeft: 0, state: 'pro' })).toBeNull();
  });

  it('renders the active variant with day count substitution', () => {
    const node = TrialBanner({ daysLeft: 11, state: 'active' });
    expect(node).not.toBeNull();
    expect(node!.getAttribute('data-testid')).toBe('trial-banner');
    expect(node!.getAttribute('data-state')).toBe('active');
    expect(node!.textContent).toContain('11');
  });

  it('renders the 3-days-left founder-pricing variant', () => {
    const node = TrialBanner({ daysLeft: 3, state: '3-days-left' });
    expect(node).not.toBeNull();
    expect(node!.getAttribute('data-testid')).toBe('trial-banner-3d');
    expect(node!.textContent).toContain('3');
    const btn = node!.querySelector('[data-testid="trial-upgrade"]');
    expect(btn).not.toBeNull();
    expect(btn!.getAttribute('data-variant')).toBe('founder');
  });

  it('renders the expired CTA copy', () => {
    const node = TrialBanner({ daysLeft: 0, state: 'expired' });
    expect(node).not.toBeNull();
    expect(node!.getAttribute('data-testid')).toBe('trial-banner-expired');
    expect(node!.textContent).toContain('trial_expired_cta');
    expect(node!.querySelector('[data-testid="trial-export-json"]')?.textContent).toBe(
      'privacy_export_button',
    );
    expect(node!.querySelector('[data-testid="trial-expired-actions"]')?.className).toContain(
      'flex-wrap',
    );
  });

  it('expired Export JSON button opens the privacy section', () => {
    const { tabsCreate } = stubChrome();
    const node = TrialBanner({ daysLeft: 0, state: 'expired' });
    const btn = node!.querySelector<HTMLButtonElement>('[data-testid="trial-export-json"]')!;

    btn.click();

    expect(tabsCreate).toHaveBeenCalledWith({
      url: 'chrome-extension://test/options.html#privacy',
    });
  });

  it('Upgrade button opens chrome-extension://.../options.html#upgrade', () => {
    const { tabsCreate } = stubChrome();
    const node = TrialBanner({ daysLeft: 11, state: 'active' });
    const btn = node!.querySelector<HTMLButtonElement>('[data-testid="trial-upgrade"]')!;
    btn.click();
    expect(tabsCreate).toHaveBeenCalledWith({
      url: 'chrome-extension://test/options.html#upgrade',
    });
  });
});
