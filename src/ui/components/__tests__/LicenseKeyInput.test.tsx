/**
 * LicenseKeyInput — React render.
 *
 * Drives the public state-machine: idle → loading → (valid|invalid|revoked|network-error).
 * Uses the injected `activate` prop so we don't have to mock chrome.runtime.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { LicenseKeyInput } from '../LicenseKeyInput';
import type { LicenseState } from '../../../core/types';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(node: React.ReactNode, seller: 'polar' | 'lemonsqueezy' | '' = 'polar') {
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
  if (seller) selectSeller(seller);
}

const SELLER_LABELS = {
  sellerLabel: 'Seller on your receipt',
  sellerPlaceholder: 'Select seller',
};

const MESSAGES = {
  loading: 'Validating…',
  valid: 'Activated!',
  invalid: 'Invalid key',
  revoked: 'Revoked',
  networkError: 'Network error',
};

function makeLicense(over: Partial<LicenseState> = {}): LicenseState {
  return {
    installedAt: 1,
    trialEndsAt: 1 + 14 * 86400000,
    licenseKey: 'XXXX-YYYY',
    ...over,
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function clickActivate() {
  const btn = container.querySelector('[data-testid="license-activate-btn"]') as HTMLButtonElement;
  act(() => btn.click());
}

function selectSeller(value: 'polar' | 'lemonsqueezy') {
  const select = container.querySelector('[data-testid="license-seller"]') as HTMLSelectElement;
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function typeKey(value: string) {
  const input = container.querySelector('[data-testid="license-key-field"]') as HTMLInputElement;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('LicenseKeyInput', () => {
  it('renders an input and an activate button', () => {
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={async () => null}
      />,
    );
    const input = container.querySelector('[data-testid="license-key-field"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.labels).toHaveLength(1);
    expect(input.labels?.[0]?.textContent).toBe('key');
    expect(input.className).toContain('focus-visible:outline-2');
    const btn = container.querySelector(
      '[data-testid="license-activate-btn"]',
    ) as HTMLButtonElement;
    expect(btn.textContent).toBe('Activate');
  });

  it('sends no key until a seller is selected, then uses that seller', async () => {
    const activate = vi.fn(async () => makeLicense());
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={activate}
      />,
      '',
    );
    typeKey('AAAA-1111');
    const field = container.querySelector('[data-testid="license-key-field"]')!;
    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    clickActivate();
    expect(activate).not.toHaveBeenCalled();
    const seller = container.querySelector('[data-testid="license-seller"]') as HTMLSelectElement;
    expect(seller.labels?.[0]?.textContent).toBe('Seller on your receipt');

    selectSeller('lemonsqueezy');
    clickActivate();
    await flush();
    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledWith('AAAA-1111', 'lemonsqueezy');
  });

  it('shows the invalid message when the key fails the pattern', async () => {
    const activate = vi.fn(async () => null);
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={activate}
      />,
    );
    typeKey('not a valid key!!');
    clickActivate();
    await flush();
    const msg = container.querySelector('[data-testid="license-state-msg"]')!;
    const input = container.querySelector('[data-testid="license-key-field"]')!;
    expect(msg.getAttribute('data-state')).toBe('invalid');
    expect(msg.textContent).toBe('Invalid key');
    expect(msg.getAttribute('role')).toBe('alert');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(msg.id);
    expect(activate).not.toHaveBeenCalled();
  });

  it('runs through loading → valid on success', async () => {
    let resolveFn: ((v: LicenseState) => void) | undefined;
    const promise = new Promise<LicenseState>((res) => {
      resolveFn = res;
    });
    const activate = vi.fn(() => promise);
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={activate}
      />,
    );
    typeKey('ABCD-1234');
    clickActivate();
    await flush();
    let msg = container.querySelector('[data-testid="license-state-msg"]')!;
    expect(msg.getAttribute('data-state')).toBe('loading');
    expect(msg.textContent).toBe('Validating…');
    expect(msg.getAttribute('role')).toBe('status');
    expect(
      container.querySelector('[data-testid="license-key-field"]')?.getAttribute('aria-invalid'),
    ).toBe('false');
    expect(activate).toHaveBeenCalledWith('ABCD-1234', 'polar');

    await act(async () => {
      resolveFn!(makeLicense());
      await Promise.resolve();
    });
    msg = container.querySelector('[data-testid="license-state-msg"]')!;
    expect(msg.getAttribute('data-state')).toBe('valid');
    expect(msg.getAttribute('role')).toBe('status');
  });

  it('clears a terminal error after the user edits the key', async () => {
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={async () => null}
      />,
    );
    typeKey('not valid!');
    clickActivate();
    await flush();
    expect(container.querySelector('[data-testid="license-state-msg"]')).not.toBeNull();

    typeKey('ABCD-1234');

    expect(container.querySelector('[data-testid="license-state-msg"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="license-key-field"]')?.getAttribute('aria-invalid'),
    ).toBe('false');
  });

  it('shows the revoked message when the response carries licenseRevoked=true', async () => {
    const activate = vi.fn(async () => makeLicense({ licenseRevoked: true }));
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={activate}
      />,
    );
    typeKey('AAAA-1111');
    clickActivate();
    await flush();
    const msg = container.querySelector('[data-testid="license-state-msg"]')!;
    expect(msg.getAttribute('data-state')).toBe('revoked');
  });

  it('shows the invalid message when the response is null (Polar 404)', async () => {
    const activate = vi.fn(async () => null);
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={activate}
      />,
    );
    typeKey('ZZZZ-9999');
    clickActivate();
    await flush();
    const msg = container.querySelector('[data-testid="license-state-msg"]')!;
    expect(msg.getAttribute('data-state')).toBe('invalid');
  });

  it('shows network-error when activate rejects', async () => {
    const activate = vi.fn(async () => {
      throw new Error('offline');
    });
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={activate}
      />,
    );
    typeKey('AAAA-1111');
    clickActivate();
    await flush();
    const msg = container.querySelector('[data-testid="license-state-msg"]')!;
    expect(msg.getAttribute('data-state')).toBe('network-error');
  });

  it('shows network-error for an error response from the default runtime activation', async () => {
    const sendMessage = vi.fn(
      (_message: unknown, callback?: (response: { error: string }) => void): undefined => {
        callback?.({ error: 'license-validation-unavailable' });
        return undefined;
      },
    );
    vi.stubGlobal('chrome', {
      permissions: {
        request: vi.fn((_options: unknown, callback?: (granted: boolean) => void): undefined => {
          callback?.(true);
          return undefined;
        }),
      },
      runtime: { sendMessage },
    });
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
      />,
    );

    typeKey('AAAA-1111');
    clickActivate();
    await flush();

    expect(sendMessage).toHaveBeenCalledWith(
      { type: 'license:activate', key: 'AAAA-1111', provider: 'polar' },
      expect.any(Function),
    );
    const msg = container.querySelector('[data-testid="license-state-msg"]')!;
    expect(msg.getAttribute('data-state')).toBe('network-error');
  });

  it('fires onActivated with the LicenseState on a valid response', async () => {
    const onActivated = vi.fn();
    const expected = makeLicense();
    const activate = vi.fn(async () => expected);
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={activate}
        onActivated={onActivated}
      />,
    );
    typeKey('AAAA-1111');
    clickActivate();
    await flush();
    expect(onActivated).toHaveBeenCalledWith(expected);
  });

  it('uppercases input on type so lowercase pastes still match the pattern', async () => {
    const activate = vi.fn(async () => makeLicense());
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={activate}
      />,
    );
    typeKey('aaaa-1111');
    clickActivate();
    await flush();
    expect(activate).toHaveBeenCalledWith('AAAA-1111', 'polar');
  });

  it('treats Enter inside the field as a click', async () => {
    const activate = vi.fn(async () => makeLicense());
    render(
      <LicenseKeyInput
        {...SELLER_LABELS}
        placeholder="key"
        activateLabel="Activate"
        messages={MESSAGES}
        activate={activate}
      />,
    );
    typeKey('AAAA-1111');
    const input = container.querySelector('[data-testid="license-key-field"]') as HTMLInputElement;
    act(() => {
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      input.dispatchEvent(ev);
    });
    await flush();
    expect(activate).toHaveBeenCalledWith('AAAA-1111', 'polar');
  });
});
