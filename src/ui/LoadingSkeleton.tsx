/**
 * LoadingSkeleton — preserves layout while data is in-flight.
 *
 * Variants:
 *   - chart  — full-width rectangle sized to match the Recharts AreaChart.
 *   - table  — N rows × M columns, header bar on top.
 *   - kpi    — single tile matching KpiCard/Kpi visual footprint.
 *   - text   — generic 1-line shimmer (use for prose placeholders).
 *
 * a11y:
 *   - role="status" + aria-busy="true" so screen readers announce the
 *     loading state and skip the visual decoration.
 *   - aria-label comes from the caller so the announcement reflects
 *     what is loading (e.g. "Loading senders table").
 *
 * Layout-stability rule: the skeleton must match the rendered surface
 * area of the eventual content so swapping does not shift the layout.
 */

export type LoadingSkeletonVariant = 'chart' | 'table' | 'kpi' | 'text';

export interface LoadingSkeletonProps {
  variant: LoadingSkeletonVariant;
  label: string;
  rows?: number;
  columns?: number;
  testId?: string;
}

const SHIMMER = 'animate-pulse rounded bg-bg-elevated';

export function LoadingSkeleton({
  variant,
  label,
  rows = 5,
  columns = 3,
  testId,
}: LoadingSkeletonProps) {
  const tid = testId ?? `skeleton-${variant}`;
  const commonProps = {
    role: 'status' as const,
    'aria-busy': true as const,
    'aria-label': label,
    'data-testid': tid,
    'data-variant': variant,
  };

  if (variant === 'chart') {
    return (
      <div
        {...commonProps}
        className="flex h-[260px] w-full items-end gap-2 rounded-md border border-border-subtle bg-bg-secondary p-4"
      >
        {Array.from({ length: 12 }, (_, i) => (
          <div
            key={i}
            className={`${SHIMMER} flex-1`}
            style={{ height: `${40 + ((i * 37) % 60)}%` }}
          />
        ))}
      </div>
    );
  }

  if (variant === 'table') {
    return (
      <div
        {...commonProps}
        className="w-full rounded-md border border-border-subtle bg-bg-secondary p-3"
      >
        <div className={`${SHIMMER} mb-3 h-3 w-1/3`} data-testid="skeleton-table-header" />
        <div className="space-y-2" data-testid="skeleton-table-body">
          {Array.from({ length: rows }, (_, r) => (
            <div key={r} className="flex gap-2" data-testid="skeleton-table-row">
              {Array.from({ length: columns }, (_, c) => (
                <div key={c} className={`${SHIMMER} h-3 flex-1`} />
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (variant === 'kpi') {
    return (
      <div {...commonProps} className="rounded-lg border border-border-subtle bg-bg-secondary p-4">
        <div className={`${SHIMMER} h-7 w-1/2`} />
        <div className={`${SHIMMER} mt-2 h-3 w-3/4`} />
      </div>
    );
  }

  // text
  return <div {...commonProps} className={`${SHIMMER} h-3 w-full`} />;
}
