/**
 * Report KPI card — larger than popup Kpi, supports a delta vs previous
 * period (▲/▼ + percent), green/red coloring (less is good — inverted).
 */

import { formatNumber } from '../../utils/i18n';
import { useT } from '../../utils/i18n-react';

export interface KpiCardProps {
  value: number;
  label: string;
  deltaPct?: number;
  suffix?: string;
}

export interface ComparisonKpiCardProps {
  deltaPct?: number;
  label: string;
}

export function KpiCard({ value, label, deltaPct, suffix }: KpiCardProps) {
  const t = useT();
  const hasDelta = typeof deltaPct === 'number' && Number.isFinite(deltaPct);
  // less trackers = better. positive delta (more trackers) -> red.
  const deltaTone = hasDelta && deltaPct! < 0 ? 'text-emerald-500' : 'text-rose-500';
  const arrow = hasDelta ? (deltaPct! >= 0 ? '▲' : '▼') : '';
  const deltaLabel = hasDelta
    ? t('kpi_delta_with_value', [`${arrow} ${formatNumber(Math.abs(deltaPct!))}%`])
    : null;

  return (
    <div
      className="rounded-lg border border-border-subtle bg-bg-secondary p-4"
      role="group"
      aria-label={label}
      data-testid="kpi-card"
    >
      <div className="text-3xl font-bold tabular-nums" data-testid="kpi-card-value">
        {formatNumber(value)}
        {suffix ?? ''}
      </div>
      <div className="mt-1 text-[11px] font-semibold uppercase text-text-secondary">{label}</div>
      {hasDelta ? (
        <div className={`mt-2 text-xs font-semibold ${deltaTone}`} data-testid="kpi-delta">
          {deltaLabel}
        </div>
      ) : null}
    </div>
  );
}

export function ComparisonKpiCard({ deltaPct, label }: ComparisonKpiCardProps) {
  const t = useT();
  const hasDelta = typeof deltaPct === 'number' && Number.isFinite(deltaPct);
  const arrow = hasDelta ? (deltaPct > 0 ? '▲' : deltaPct < 0 ? '▼' : '↔') : '';
  const valueTone = !hasDelta
    ? 'text-text-primary'
    : deltaPct < 0
      ? 'text-emerald-500'
      : deltaPct > 0
        ? 'text-rose-500'
        : 'text-text-primary';

  return (
    <div
      className="rounded-lg border border-border-subtle bg-bg-secondary p-4"
      role="group"
      aria-label={label}
      data-testid="kpi-card"
    >
      <div className={`text-3xl font-bold tabular-nums ${valueTone}`} data-testid="kpi-card-value">
        {hasDelta ? `${arrow} ${formatNumber(Math.abs(deltaPct))}%` : '—'}
      </div>
      <div className="mt-1 text-[11px] font-semibold uppercase text-text-secondary">{label}</div>
      {!hasDelta ? (
        <div className="mt-2 text-xs font-semibold text-text-secondary" data-testid="kpi-no-prior">
          {t('kpi_no_prior_data')}
        </div>
      ) : null}
    </div>
  );
}
