/**
 * Report filter bar: date-range choices + client multi-select + Export CSV.
 * Filter state is fully controlled by parent; this component only emits
 * onChange. Debounce is the parent's responsibility.
 */

import { useT } from '../../utils/i18n-react';
import type { ClientId } from '../../core/types';
import { ClientName, MAIL_CLIENT_IDS } from './ClientName';

export type RangeKey = 'today' | '7d' | '30d' | '90d' | 'all' | 'custom';

export interface FilterValue {
  range: RangeKey;
  clients: ClientId[]; // empty == all
  customFrom?: string;
  customTo?: string;
}

export interface FilterBarProps {
  value: FilterValue;
  onChange: (next: FilterValue) => void;
  exportButton?: React.ReactNode;
  pro?: boolean;
}

function dateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function FilterBar({ value, onChange, exportButton, pro = false }: FilterBarProps) {
  const t = useT();

  const toggleClient = (id: ClientId) => {
    const selected = value.clients.length === 0 ? [...MAIL_CLIENT_IDS] : [...value.clients];
    const isOn = selected.includes(id);
    const next = isOn ? selected.filter((c) => c !== id) : [...selected, id];
    onChange({ ...value, clients: next.length === MAIL_CLIENT_IDS.length ? [] : next });
  };

  const onRangeChange = (range: RangeKey) => {
    if (range !== 'custom') {
      onChange({ ...value, range });
      return;
    }
    const to = new Date();
    const from = new Date(to);
    from.setDate(from.getDate() - 29);
    onChange({
      ...value,
      range,
      customFrom: value.customFrom ?? dateInputValue(from),
      customTo: value.customTo ?? dateInputValue(to),
    });
  };

  const today = dateInputValue(new Date());
  const proSuffix = ` — ${t('pro_badge_label')}`;
  const rangeChoices: ReadonlyArray<{ id: RangeKey; label: string }> = [
    { id: 'today', label: t('range_today') },
    { id: '7d', label: t('range_last_7_days') },
    { id: '30d', label: t('range_last_30_days') },
    { id: '90d', label: t('range_last_90_days') },
    { id: 'all', label: t('range_all') },
    { id: 'custom', label: t('range_custom') },
  ];

  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-lg border border-border-subtle bg-bg-elevated p-3"
      data-testid="filter-bar"
    >
      <fieldset className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
        <legend className="sr-only">{t('filter_range_label')}</legend>
        <span aria-hidden="true">{t('filter_range_label')}</span>
        <div className="flex flex-wrap gap-1" data-testid="filter-range">
          {rangeChoices.map((range) => {
            const locked = !pro && !['today', '7d'].includes(range.id);
            return (
              <label
                key={range.id}
                aria-disabled={locked}
                className={
                  'flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs ' +
                  (locked ? 'cursor-not-allowed opacity-60 ' : 'cursor-pointer ') +
                  (value.range === range.id
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border-strong bg-bg-primary text-text-primary')
                }
              >
                <input
                  type="radio"
                  name="report-range"
                  value={range.id}
                  checked={value.range === range.id}
                  disabled={locked}
                  onChange={() => onRangeChange(range.id)}
                  data-testid={`filter-range-${range.id}`}
                />
                <span>
                  {range.label}
                  {locked ? proSuffix : ''}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {value.range === 'custom' && pro ? (
        <div className="flex items-center gap-2 text-xs text-text-secondary">
          <label className="flex items-center gap-1">
            <span>{t('custom_from_label')}</span>
            <input
              type="date"
              value={value.customFrom ?? ''}
              max={value.customTo ?? today}
              onChange={(e) => onChange({ ...value, customFrom: e.target.value })}
              data-testid="filter-custom-from"
              className="rounded-md border border-border-strong bg-bg-primary px-2 py-1.5 text-sm text-text-primary"
            />
          </label>
          <label className="flex items-center gap-1">
            <span>{t('custom_to_label')}</span>
            <input
              type="date"
              value={value.customTo ?? ''}
              min={value.customFrom}
              max={today}
              onChange={(e) => onChange({ ...value, customTo: e.target.value })}
              data-testid="filter-custom-to"
              className="rounded-md border border-border-strong bg-bg-primary px-2 py-1.5 text-sm text-text-primary"
            />
          </label>
        </div>
      ) : null}

      <fieldset className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
        <legend className="sr-only">{t('filter_clients_label')}</legend>
        <span>{t('filter_clients_label')}</span>
        {MAIL_CLIENT_IDS.map((id) => {
          const checked = value.clients.length === 0 || value.clients.includes(id);
          return (
            <label
              key={id}
              className="flex items-center gap-1 rounded border border-border-subtle px-2 py-1 text-text-primary"
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggleClient(id)}
                data-testid={`filter-client-${id}`}
              />
              <ClientName client={id} />
            </label>
          );
        })}
      </fieldset>

      <div className="ms-auto">{exportButton}</div>
    </div>
  );
}
