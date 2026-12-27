/**
 * Recharts implementation of the activity chart. Split into its own
 * module so React.lazy() can pull it (and its ~200 KB Recharts deps)
 * into a separate chunk that report.html does NOT eagerly preload.
 *
 * Do NOT import this file directly from a static path that the report
 * entry reaches — that would bring Recharts back into the report chunk.
 * Reach it through src/ui/components/ActivityChart.tsx (which uses
 * React.lazy).
 */

import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useT } from '../../utils/i18n-react';
import { formatNumber, getLocale } from '../../utils/i18n';

export interface ActivityChartRechartsProps {
  data: Array<{ day: string; count: number }>;
  height?: number;
}

export default function ActivityChartRecharts({ data, height = 220 }: ActivityChartRechartsProps) {
  const t = useT();
  const locale = getLocale();
  const formatDay = (value: string | number): string => {
    const day = String(value);
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(day)
      ? new Date(`${day}T00:00:00.000Z`)
      : new Date(day);
    if (Number.isNaN(parsed.getTime())) return day;
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(parsed);
  };

  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data}>
        <defs>
          <linearGradient id="ms-area-1" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.6} />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <XAxis
          dataKey="day"
          stroke="var(--text-secondary)"
          fontSize={11}
          tickFormatter={formatDay}
        />
        <YAxis
          stroke="var(--text-secondary)"
          fontSize={11}
          allowDecimals={false}
          tickFormatter={(value) => formatNumber(Number(value))}
        />
        <Tooltip
          labelFormatter={(label) => formatDay(String(label))}
          formatter={(value) => [formatNumber(Number(value)), t('kpi_trackers_blocked')]}
          contentStyle={{
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 8,
            color: 'var(--text-primary)',
            fontSize: 12,
          }}
        />
        <Area
          type="monotone"
          dataKey="count"
          stroke="var(--chart-1)"
          strokeWidth={2}
          fill="url(#ms-area-1)"
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
