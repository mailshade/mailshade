/**
 * Reports section — defaultDateRange + a CTA into the report dashboard.
 */

import { useT } from '../../../utils/i18n-react';
import { SectionShell } from '../../../ui/components/SettingsSection';
import type { Settings, SettingsPatch } from '../../../core/types';

const RANGES: ReadonlyArray<{ id: Settings['defaultDateRange']; key: string }> = [
  { id: '7d', key: 'range_last_7_days' },
  { id: '30d', key: 'range_last_30_days' },
  { id: '90d', key: 'range_last_90_days' },
  { id: 'all', key: 'range_all' },
];

export interface ReportsSectionProps {
  settings: Settings;
  onPatch: (patch: SettingsPatch) => void;
  isPro: boolean;
}

export default function ReportsSection({ settings, onPatch, isPro }: ReportsSectionProps) {
  const t = useT();
  const selectedRange = isPro ? settings.defaultDateRange : '7d';
  return (
    <SectionShell id="reports" title={t('section_reports')} description={t('reports_intro')}>
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <fieldset>
          <legend className="text-sm font-medium text-text-primary">
            {t('settings_default_range')}
          </legend>
          <div className="mt-2 flex flex-wrap gap-2" data-testid="default-range-select">
            {RANGES.map((range) => {
              const locked = range.id !== '7d' && !isPro;
              return (
                <label
                  key={range.id}
                  aria-disabled={locked}
                  className={
                    'flex items-center gap-2 rounded border px-3 py-1.5 text-sm ' +
                    (locked ? 'cursor-not-allowed opacity-60 ' : 'cursor-pointer ') +
                    (selectedRange === range.id
                      ? 'border-accent bg-accent/10 text-accent'
                      : 'border-border-subtle text-text-primary')
                  }
                >
                  <input
                    type="radio"
                    name="default-date-range"
                    value={range.id}
                    checked={selectedRange === range.id}
                    disabled={locked}
                    onChange={() => onPatch({ defaultDateRange: range.id })}
                    data-testid={`default-range-${range.id}`}
                  />
                  <span data-testid={`default-range-label-${range.id}`}>
                    {t(range.key)}
                    {locked ? ` — ${t('pro_badge_label')}` : ''}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      </div>
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <a
          href="/report.html"
          target="_blank"
          rel="noopener"
          data-testid="open-report-link"
          className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:text-accent-hover"
        >
          {t('cta_open_full_report')}
        </a>
      </div>
    </SectionShell>
  );
}
