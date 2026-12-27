/**
 * License-key input on the Upgrade section.
 *
 * Flow:
 *   1. User selects the seller and enters the key from the receipt.
 *   2. Activate validates the key with the selected seller.
 *   3. Response shape:
 *        - LicenseState with licenseKey set → success state.
 *        - LicenseState with licenseRevoked=true → check the seller and key.
 *        - null → "Invalid license key".
 *        - throw / rejected → "Network error".
 *
 * State is local; the parent re-reads license via license:get once the
 * onActivated callback fires (the parent owns the global license object).
 */

import { useCallback, useId, useState } from 'react';
import type { CheckoutProvider } from '../../core/checkoutActivation';
import type { LicenseState } from '../../core/types';
import { requestPaidPermissions } from '../../core/paidPermissions';

export type LicenseInputState =
  | 'idle'
  | 'loading'
  | 'valid'
  | 'invalid'
  | 'revoked'
  | 'network-error';

export interface LicenseKeyInputProps {
  placeholder: string;
  activateLabel: string;
  helperLabel?: string;
  sellerLabel: string;
  sellerPlaceholder: string;
  /** i18n strings for each result line. */
  messages: {
    loading: string;
    valid: string;
    invalid: string;
    revoked: string;
    networkError: string;
  };
  /** Injected for testability — defaults to chrome.runtime.sendMessage. */
  activate?: (key: string, provider: CheckoutProvider) => Promise<LicenseState | null>;
  /** Fired after a successful activation with the new LicenseState. */
  onActivated?: (license: LicenseState) => void;
}

const KEY_PATTERN = /^[A-Z0-9-]+$/;

async function defaultActivate(
  key: string,
  provider: CheckoutProvider,
): Promise<LicenseState | null> {
  if (!(await requestPaidPermissions('license', provider))) {
    throw new Error('license permission denied');
  }
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('chrome.runtime unavailable');
  }
  return new Promise((resolve, reject) => {
    type ActivationResponse = LicenseState | null | { error?: unknown };
    const acceptResponse = (response: ActivationResponse) => {
      if (
        response &&
        typeof response === 'object' &&
        'error' in response &&
        typeof response.error === 'string'
      ) {
        reject(new Error(response.error));
        return;
      }
      resolve(response as LicenseState | null);
    };
    try {
      const ret = (
        chrome.runtime.sendMessage as (
          msg: unknown,
          cb?: (response: ActivationResponse) => void,
        ) => Promise<ActivationResponse> | undefined
      )({ type: 'license:activate', key, provider }, (response: ActivationResponse) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message ?? 'sendMessage failed'));
          return;
        }
        acceptResponse(response);
      });
      if (ret && typeof ret.then === 'function') {
        ret.then(acceptResponse, reject);
      }
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function LicenseKeyInput({
  placeholder,
  activateLabel,
  helperLabel,
  sellerLabel,
  sellerPlaceholder,
  messages,
  activate = defaultActivate,
  onActivated,
}: LicenseKeyInputProps) {
  const [value, setValue] = useState('');
  const [provider, setProvider] = useState<CheckoutProvider | ''>('');
  const [state, setState] = useState<LicenseInputState>('idle');
  const inputId = useId();
  const sellerId = `${inputId}-seller`;
  const messageId = `${inputId}-message`;

  const onSubmit = useCallback(async () => {
    if (!provider || state === 'loading') return;
    const key = value.trim().toUpperCase();
    if (!key || !KEY_PATTERN.test(key)) {
      setState('invalid');
      return;
    }
    setState('loading');
    try {
      const result = await activate(key, provider);
      if (!result) {
        setState('invalid');
        return;
      }
      if (result.licenseRevoked) {
        setState('revoked');
        return;
      }
      if (!result.licenseKey) {
        setState('invalid');
        return;
      }
      setState('valid');
      onActivated?.(result);
    } catch {
      setState('network-error');
    }
  }, [activate, onActivated, provider, state, value]);

  const message = (() => {
    switch (state) {
      case 'loading':
        return messages.loading;
      case 'valid':
        return messages.valid;
      case 'invalid':
        return messages.invalid;
      case 'revoked':
        return messages.revoked;
      case 'network-error':
        return messages.networkError;
      default:
        return null;
    }
  })();

  const messageTone = (() => {
    if (state === 'valid') return 'text-success';
    if (state === 'invalid' || state === 'revoked' || state === 'network-error')
      return 'text-danger';
    return 'text-text-secondary';
  })();
  const isError = state === 'invalid' || state === 'revoked' || state === 'network-error';

  return (
    <div data-testid="license-key-input" className="space-y-2">
      <div>
        <label
          htmlFor={sellerId}
          className="block text-xs font-medium uppercase tracking-wide text-text-secondary"
        >
          {sellerLabel}
        </label>
        <select
          id={sellerId}
          data-testid="license-seller"
          value={provider}
          required
          disabled={state === 'loading'}
          onChange={(event) => {
            const seller = event.currentTarget.value;
            setProvider(seller === 'polar' || seller === 'lemonsqueezy' ? seller : '');
            setState('idle');
          }}
          className="mt-1 w-full max-w-xs rounded border border-border-strong bg-bg-primary px-3 py-2 text-sm text-text-primary focus-visible:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <option value="" disabled>
            {sellerPlaceholder}
          </option>
          <option value="lemonsqueezy">{'Lemon Squeezy'}</option>
          <option value="polar">{'Polar'}</option>
        </select>
      </div>
      <label
        htmlFor={inputId}
        className="block text-xs font-medium uppercase tracking-wide text-text-secondary"
      >
        {helperLabel ?? placeholder}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={inputId}
          type="text"
          data-testid="license-key-field"
          value={value}
          disabled={state === 'loading'}
          onChange={(e) => {
            setValue(e.target.value.toUpperCase());
            if (state !== 'idle' && state !== 'loading') setState('idle');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void onSubmit();
            }
          }}
          placeholder={placeholder}
          pattern="[A-Z0-9-]+"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={isError}
          aria-describedby={message ? messageId : undefined}
          className="flex-1 min-w-0 rounded border border-border-strong bg-bg-primary px-3 py-2 text-sm font-mono text-text-primary focus-visible:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        />
        <button
          type="button"
          data-testid="license-activate-btn"
          disabled={!provider || state === 'loading'}
          onClick={() => {
            void onSubmit();
          }}
          className="rounded bg-accent px-4 py-2 text-sm font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover disabled:opacity-60"
        >
          {activateLabel}
        </button>
      </div>
      {message ? (
        <p
          id={messageId}
          role={isError ? 'alert' : 'status'}
          data-testid="license-state-msg"
          data-state={state}
          className={`text-xs ${messageTone}`}
        >
          {message}
        </p>
      ) : null}
    </div>
  );
}
