/**
 * Export CSV button — calls the shared csv util to download
 * a `mailshade-export.csv` of the currently filtered events.
 */

import { useState } from 'react';
import { useT } from '../../utils/i18n-react';
import { downloadCsv } from '../../utils/csv';
import type { BlockedEvent } from '../../core/types';

export interface ExportCsvButtonProps {
  events?: BlockedEvent[];
  filename?: string;
  onExported?: (count: number) => void;
  onExport?: () => Promise<number | void> | number | void;
  onError?: () => void;
  locked?: boolean;
}

export function ExportCsvButton({
  events = [],
  filename = 'mailshade-export.csv',
  onExported,
  onExport,
  onError,
  locked = false,
}: ExportCsvButtonProps) {
  const t = useT();
  const [exporting, setExporting] = useState(false);
  const disabled = locked || exporting || (!onExport && events.length === 0);

  const handleExport = async () => {
    if (disabled) return;
    setExporting(true);
    try {
      if (onExport) {
        const count = await onExport();
        if (typeof count === 'number') onExported?.(count);
      } else {
        downloadCsv(events, filename);
        onExported?.(events.length);
      }
    } catch {
      onError?.();
    } finally {
      setExporting(false);
    }
  };

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => void handleExport()}
      className="rounded-md border border-border-strong bg-bg-primary px-3 py-1.5 text-sm text-text-primary hover:bg-bg-secondary disabled:opacity-50"
      data-testid="export-csv-button"
    >
      {locked ? t('export_csv_pro') : exporting ? t('exporting_csv') : t('export_csv')}
    </button>
  );
}
