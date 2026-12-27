/**
 * Senders section (Pro) — whitelist/blocked sender domain lists.
 *
 * When isPro=false the section renders the lists in read-only state and
 * shows an UpsellNotice that links to #upgrade. When isPro=true the user
 * can add/remove domains; the parent routes semantic mutations through the
 * background's serialized settings writer.
 *
 * Removal is gated by a <ConfirmDialog> so an accidental click cannot
 * silently drop a row. <EmptyState> renders when a list is empty so the
 * surface communicates "0 yet" rather than a blank ul.
 *
 * DoD note (phase1-w3-t5):
 *   "toggling whitelist persists across reload" — guaranteed by
 *   semantic list mutations are persisted through chrome.storage.sync.
 */

import { useId, useState, type FormEvent } from 'react';
import { useT } from '../../../utils/i18n-react';
import { SectionShell, UpsellNotice } from '../../../ui/components/SettingsSection';
import { ConfirmDialog } from '../../../ui/ConfirmDialog';
import { EmptyState } from '../../../ui/EmptyState';
import { useToast } from '../../../ui/Toast';
import type { Settings, SettingsListMutation } from '../../../core/types';

function normalizeDomain(input: string): string | undefined {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(trimmed)) return undefined;
  return trimmed;
}

interface DomainListProps {
  title: string;
  testid: string;
  values: ReadonlyArray<string>;
  onAdd: (v: string) => void;
  onRequestRemove: (v: string) => void;
  addPlaceholder: string;
  addLabel: string;
  removeLabel: string;
  emptyTitle: string;
  emptyBody: string;
  invalidLabel: string;
  readOnly?: boolean;
}

function DomainList(props: DomainListProps) {
  const {
    title,
    testid,
    values,
    onAdd,
    onRequestRemove,
    addPlaceholder,
    addLabel,
    removeLabel,
    emptyTitle,
    emptyBody,
    invalidLabel,
    readOnly,
  } = props;
  const [draft, setDraft] = useState('');
  // Keep only the validation condition in state. The current `invalidLabel`
  // prop then repaints an existing error when the runtime locale changes.
  const [hasError, setHasError] = useState(false);
  const inputId = useId();
  const errorId = `${inputId}-error`;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = normalizeDomain(draft);
    if (!normalized) {
      setHasError(true);
      return;
    }
    setHasError(false);
    setDraft('');
    onAdd(normalized);
  };

  return (
    <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
      <p className="text-sm font-medium text-text-primary">{title}</p>
      {!readOnly ? (
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={submit}>
          <label className="sr-only" htmlFor={inputId}>
            {`${title}: ${addPlaceholder}`}
          </label>
          <input
            id={inputId}
            type="text"
            data-testid={`${testid}-input`}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (hasError) setHasError(false);
            }}
            placeholder={addPlaceholder}
            aria-invalid={hasError}
            aria-describedby={hasError ? errorId : undefined}
            className="flex-1 min-w-[14rem] rounded border border-border-strong bg-bg-primary px-3 py-1.5 text-sm text-text-primary focus-visible:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
          <button
            type="submit"
            data-testid={`${testid}-add`}
            className="rounded bg-accent px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover"
          >
            {addLabel}
          </button>
        </form>
      ) : null}
      {hasError ? (
        <p
          id={errorId}
          role="alert"
          data-testid={`${testid}-error`}
          className="mt-2 text-xs text-danger"
        >
          {invalidLabel}
        </p>
      ) : null}
      {values.length === 0 ? (
        <div className="mt-3" data-testid={`${testid}-empty`}>
          <EmptyState
            variant="no-senders-yet"
            title={emptyTitle}
            body={emptyBody}
            testId={`${testid}-empty-state`}
          />
        </div>
      ) : (
        <ul className="mt-3 space-y-1" data-testid={`${testid}-list`}>
          {values.map((v) => (
            <li
              key={v}
              data-testid={`${testid}-item`}
              className="flex items-center justify-between rounded border border-border-subtle bg-bg-primary px-3 py-1.5 text-sm"
            >
              <span className="font-mono text-text-primary">{v}</span>
              {!readOnly ? (
                <button
                  type="button"
                  onClick={() => onRequestRemove(v)}
                  data-testid={`${testid}-remove-${v}`}
                  aria-label={`${removeLabel}: ${v}`}
                  className="text-xs text-text-secondary hover:text-danger"
                >
                  {removeLabel}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface SendersSectionProps {
  settings: Settings;
  isPro: boolean;
  onListMutation: (mutation: SettingsListMutation) => void;
  onUpgradeClick: () => void;
}

interface PendingRemoval {
  list: 'whitelist' | 'blocked';
  value: string;
}

export default function SendersSection({
  settings,
  isPro,
  onListMutation,
  onUpgradeClick,
}: SendersSectionProps) {
  const t = useT();
  const toast = useToast();
  const readOnly = !isPro;
  const [pending, setPending] = useState<PendingRemoval | null>(null);

  const addWhitelist = (v: string) => {
    onListMutation({ field: 'whitelistedSenders', operation: 'add', value: v });
    toast.show({ variant: 'whitelisted', message: t('toast_sender_whitelisted', [v]) });
  };
  const removeWhitelist = (v: string) => {
    onListMutation({ field: 'whitelistedSenders', operation: 'remove', value: v });
  };
  const addBlock = (v: string) => {
    onListMutation({ field: 'blockedSenders', operation: 'add', value: v });
    toast.show({ variant: 'blocked', message: t('toast_sender_blocked', [v]) });
  };
  const removeBlock = (v: string) => {
    onListMutation({ field: 'blockedSenders', operation: 'remove', value: v });
  };

  const handleConfirmRemove = () => {
    if (!pending) return;
    if (pending.list === 'whitelist') removeWhitelist(pending.value);
    else removeBlock(pending.value);
    setPending(null);
  };

  return (
    <SectionShell id="senders" title={t('section_senders')} description={t('senders_intro')}>
      {readOnly ? (
        <UpsellNotice
          message={t('upsell_senders_body')}
          ctaLabel={t('upsell_cta_upgrade')}
          onCta={onUpgradeClick}
        />
      ) : null}
      <DomainList
        title={t('senders_whitelist_title')}
        testid="whitelist"
        values={settings.whitelistedSenders}
        onAdd={addWhitelist}
        onRequestRemove={(v) => setPending({ list: 'whitelist', value: v })}
        addPlaceholder={t('senders_domain_placeholder')}
        addLabel={t('senders_add')}
        removeLabel={t('senders_remove')}
        emptyTitle={t('empty_no_senders_title')}
        emptyBody={t('empty_no_senders_whitelist_body')}
        invalidLabel={t('senders_invalid_domain')}
        readOnly={readOnly}
      />
      <DomainList
        title={t('senders_blocked_title')}
        testid="blocked-senders"
        values={settings.blockedSenders}
        onAdd={addBlock}
        onRequestRemove={(v) => setPending({ list: 'blocked', value: v })}
        addPlaceholder={t('senders_domain_placeholder')}
        addLabel={t('senders_add')}
        removeLabel={t('senders_remove')}
        emptyTitle={t('empty_no_senders_title')}
        emptyBody={t('empty_no_senders_blocked_body')}
        invalidLabel={t('senders_invalid_domain')}
        readOnly={readOnly}
      />
      <ConfirmDialog
        open={pending !== null}
        destructive
        title={t('confirm_sender_remove_title')}
        body={pending ? t('confirm_sender_remove_body', [pending.value]) : ''}
        confirmLabel={t('senders_remove')}
        cancelLabel={t('confirm_cancel_label')}
        onConfirm={handleConfirmRemove}
        onCancel={() => setPending(null)}
      />
    </SectionShell>
  );
}
