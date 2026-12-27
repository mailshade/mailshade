import { useEffect, useState } from 'react';
import {
  acknowledgeHistoryRetentionDisclosure,
  isHistoryRetentionDisclosurePending,
} from '../../core/historyRetentionDisclosure';
import { useT } from '../../utils/i18n-react';

export function HistoryRetentionDisclosure() {
  const t = useT();
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void isHistoryRetentionDisclosurePending()
      .then((next) => {
        if (active) setPending(next);
      })
      .catch(() => {
        // A failed local read must not replace the rest of Settings.
      });
    return () => {
      active = false;
    };
  }, []);

  if (!pending) return null;

  const dismiss = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await acknowledgeHistoryRetentionDisclosure();
      setPending(false);
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  return (
    <section
      data-testid="history-retention-disclosure"
      aria-labelledby="history-retention-disclosure-title"
      aria-describedby="history-retention-disclosure-body"
      className="mb-5 rounded-md border border-warn/50 bg-warn/10 p-4 text-text-primary"
    >
      <h2 id="history-retention-disclosure-title" className="text-base font-semibold">
        {t('history_retention_disclosure_title')}
      </h2>
      <p id="history-retention-disclosure-body" className="mt-1 text-sm text-text-secondary">
        {t('history_retention_disclosure_body')}
      </p>
      <button
        type="button"
        data-testid="history-retention-disclosure-dismiss"
        disabled={saving}
        aria-busy={saving ? 'true' : undefined}
        onClick={() => void dismiss()}
        className="mt-3 rounded border border-border-strong bg-bg-elevated px-3 py-1.5 text-sm font-semibold text-text-primary hover:bg-bg-secondary disabled:cursor-wait disabled:opacity-60"
      >
        {t('history_retention_disclosure_dismiss')}
      </button>
      {failed ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {t('history_retention_disclosure_error')}
        </p>
      ) : null}
    </section>
  );
}
