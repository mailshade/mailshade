/** Tracker-domain network allow rules, available on every plan. */

import { useId, useState, type FormEvent } from 'react';
import { useT } from '../../../utils/i18n-react';
import { SectionShell } from '../../../ui/components/SettingsSection';
import type { Settings, SettingsListMutation } from '../../../core/types';

function normalizeDomain(input: string): string | undefined {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(trimmed)) return undefined;
  return trimmed;
}

export interface DomainsSectionProps {
  settings: Settings;
  onListMutation: (mutation: SettingsListMutation) => void;
}

export default function DomainsSection({ settings, onListMutation }: DomainsSectionProps) {
  const t = useT();
  const [draft, setDraft] = useState('');
  // Store semantic state, not translated copy. `useT()` rerenders this
  // section on a runtime locale change, so an already-visible validation
  // error is immediately rendered from the newly active catalog.
  const [hasError, setHasError] = useState(false);
  const inputId = useId();
  const errorId = `${inputId}-error`;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = normalizeDomain(draft);
    if (!value) {
      setHasError(true);
      return;
    }
    setHasError(false);
    setDraft('');
    onListMutation({
      field: 'whitelistedDomains',
      operation: 'add',
      value,
    });
  };

  return (
    <SectionShell id="domains" title={t('section_domains')} description={t('domains_intro')}>
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <form className="flex flex-wrap gap-2" onSubmit={submit}>
          <label className="sr-only" htmlFor={inputId}>
            {t('domains_placeholder')}
          </label>
          <input
            id={inputId}
            type="text"
            data-testid="domains-input"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (hasError) setHasError(false);
            }}
            placeholder={t('domains_placeholder')}
            aria-invalid={hasError}
            aria-describedby={hasError ? errorId : undefined}
            className="flex-1 min-w-[14rem] rounded border border-border-strong bg-bg-primary px-3 py-1.5 text-sm text-text-primary focus-visible:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
          <button
            type="submit"
            data-testid="domains-add"
            className="rounded bg-accent px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover"
          >
            {t('senders_add')}
          </button>
        </form>
        {hasError ? (
          <p
            id={errorId}
            role="alert"
            data-testid="domains-error"
            className="mt-2 text-xs text-danger"
          >
            {t('senders_invalid_domain')}
          </p>
        ) : null}
        <ul className="mt-3 space-y-1" data-testid="domains-list">
          {settings.whitelistedDomains.length === 0 ? (
            <li className="text-xs text-text-secondary">{t('domains_empty')}</li>
          ) : (
            settings.whitelistedDomains.map((v) => (
              <li
                key={v}
                data-testid="domains-item"
                className="flex items-center justify-between rounded border border-border-subtle bg-bg-primary px-3 py-1.5 text-sm"
              >
                <span className="font-mono text-text-primary">{v}</span>
                <button
                  type="button"
                  onClick={() =>
                    onListMutation({
                      field: 'whitelistedDomains',
                      operation: 'remove',
                      value: v,
                    })
                  }
                  className="text-xs text-text-secondary hover:text-danger"
                >
                  {t('senders_remove')}
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </SectionShell>
  );
}
