/**
 * Privacy section — telemetry toggle + "everything stays on this device"
 * statement + a button to wipe local data.
 *
 * Destructive wipe is gated by a <ConfirmDialog>; success/error feedback
 * surfaces through useToast().
 */

import { useState } from 'react';
import { useT } from '../../../utils/i18n-react';
import { SectionShell } from '../../../ui/components/SettingsSection';
import { ConfirmDialog } from '../../../ui/ConfirmDialog';
import { useToast } from '../../../ui/Toast';
import type { Settings, SettingsPatch } from '../../../core/types';

export interface PrivacySectionProps {
  settings: Settings;
  onPatch: (patch: SettingsPatch) => void;
  onExport: () => Promise<void> | void;
  onClearHistory: () => Promise<void> | void;
  onClearAll: () => Promise<void> | void;
}

type ConfirmAction = 'history' | 'all' | null;

export default function PrivacySection({
  settings,
  onPatch,
  onExport,
  onClearHistory,
  onClearAll,
}: PrivacySectionProps) {
  const t = useT();
  const toast = useToast();
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);

  const handleConfirm = async () => {
    const action = confirmAction;
    setConfirmAction(null);
    try {
      if (action === 'history') {
        await onClearHistory();
        toast.show({ variant: 'whitelisted', message: t('toast_clear_history_success') });
      } else if (action === 'all') {
        await onClearAll();
        toast.show({ variant: 'whitelisted', message: t('toast_clear_all_success') });
      }
    } catch {
      toast.show({ variant: 'error', message: t('toast_wipe_error') });
    }
  };

  const handleExport = async () => {
    try {
      await onExport();
      toast.show({ variant: 'whitelisted', message: t('toast_export_success') });
    } catch {
      toast.show({ variant: 'error', message: t('toast_export_error') });
    }
  };

  const confirmTitle =
    confirmAction === 'history' ? t('confirm_clear_history_title') : t('confirm_wipe_title');
  const confirmBody =
    confirmAction === 'history' ? t('confirm_clear_history_body') : t('confirm_wipe_body');
  const confirmLabel =
    confirmAction === 'history' ? t('privacy_clear_history_button') : t('privacy_clear_all_button');

  return (
    <SectionShell id="privacy" title={t('section_privacy')} description={t('privacy_intro')}>
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <p className="text-sm text-text-primary">{t('privacy_local_only')}</p>
        <label className="mt-3 flex items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            data-testid="telemetry-toggle"
            checked={settings.telemetryEnabled}
            onChange={(e) => onPatch({ telemetryEnabled: e.target.checked })}
          />
          {t('settings_telemetry')}
        </label>
      </div>
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <p className="text-sm font-medium text-text-primary">{t('privacy_export_title')}</p>
        <p className="mt-1 text-sm text-text-secondary">{t('privacy_export_explainer')}</p>
        <button
          type="button"
          data-testid="export-data-btn"
          onClick={() => void handleExport()}
          className="mt-3 rounded border border-border-strong bg-bg-primary px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-secondary"
        >
          {t('privacy_export_button')}
        </button>
      </div>
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <p className="text-sm font-medium text-text-primary">{t('privacy_clear_history_title')}</p>
        <p className="mt-1 text-sm text-text-secondary">{t('privacy_clear_history_explainer')}</p>
        <button
          type="button"
          data-testid="clear-history-btn"
          onClick={() => setConfirmAction('history')}
          className="mt-3 rounded border border-danger bg-bg-primary px-3 py-1.5 text-xs font-semibold text-danger hover:bg-danger/10"
        >
          {t('privacy_clear_history_button')}
        </button>
      </div>
      <div className="rounded-md border border-danger/50 bg-bg-elevated p-4">
        <p className="text-sm font-medium text-text-primary">{t('privacy_clear_all_title')}</p>
        <p className="mt-1 text-sm text-text-secondary">{t('privacy_clear_all_explainer')}</p>
        <button
          type="button"
          data-testid="wipe-data-btn"
          onClick={() => setConfirmAction('all')}
          className="mt-3 rounded border border-danger bg-bg-primary px-3 py-1.5 text-xs font-semibold text-danger hover:bg-danger/10"
        >
          {t('privacy_clear_all_button')}
        </button>
      </div>
      <ConfirmDialog
        open={confirmAction !== null}
        destructive
        title={confirmTitle}
        body={confirmBody}
        confirmLabel={confirmLabel}
        cancelLabel={t('confirm_cancel_label')}
        onConfirm={() => {
          void handleConfirm();
        }}
        onCancel={() => setConfirmAction(null)}
      />
    </SectionShell>
  );
}
