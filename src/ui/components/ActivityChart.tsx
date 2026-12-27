/**
 * Activity-over-time chart wrapper. Lazy-loads the Recharts implementation
 * via React.lazy so the ~200 KB Recharts dependency lands in a chunk that
 * report.html does NOT eagerly preload — keeping the report bundle budget
 * (≤ 280 KB raw) within reach.
 *
 * Report-only: do NOT import from popup. Popup is bundled without React,
 * a static import here would not break popup directly, but the lazy
 * chunk would still pull Recharts on first chart render.
 */

import { Suspense, lazy } from 'react';
import { useT } from '../../utils/i18n-react';

const ActivityChartRecharts = lazy(() => import('./ActivityChartRecharts'));

export interface ActivityChartProps {
  data: Array<{ day: string; count: number }>;
  height?: number;
}

export function ActivityChart({ data, height = 220 }: ActivityChartProps) {
  const t = useT();
  return (
    <div
      className="rounded-lg border border-border-subtle bg-bg-elevated p-3"
      data-testid="activity-chart"
      data-points={data.length}
    >
      <Suspense
        fallback={
          <div
            className="flex items-center justify-center text-xs text-text-secondary"
            style={{ height }}
            role="status"
          >
            {t('loading')}
          </div>
        }
      >
        <ActivityChartRecharts data={data} height={height} />
      </Suspense>
    </div>
  );
}
