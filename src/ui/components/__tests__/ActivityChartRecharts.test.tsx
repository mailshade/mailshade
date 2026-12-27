import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../utils/i18n-react', () => ({
  useT: () => (key: string) =>
    key === 'kpi_trackers_blocked' ? 'Localized trackers blocked' : key,
}));

vi.mock('../../../utils/i18n', () => ({
  getLocale: () => 'ja-JP',
  formatNumber: (value: number) => `localized-number:${value}`,
}));

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  AreaChart: ({ children }: { children: React.ReactNode }) => (
    <>{Array.isArray(children) ? children.slice(1) : children}</>
  ),
  Area: () => null,
  XAxis: ({ tickFormatter }: { tickFormatter: (value: string) => string }) => (
    <output data-testid="x-axis">{tickFormatter('2026-07-24')}</output>
  ),
  YAxis: ({ tickFormatter }: { tickFormatter: (value: number) => string }) => (
    <output data-testid="y-axis">{tickFormatter(1234)}</output>
  ),
  Tooltip: ({
    labelFormatter,
    formatter,
  }: {
    labelFormatter: (value: string) => string;
    formatter: (value: number) => [string, string];
  }) => {
    const [value, name] = formatter(42);
    return (
      <output data-testid="tooltip">
        {labelFormatter('2026-07-24')}|{value}|{name}
      </output>
    );
  },
}));

import ActivityChartRecharts from '../ActivityChartRecharts';

describe('ActivityChartRecharts localization', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  });

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('localizes date/number axes and replaces the raw count dataKey in the tooltip', () => {
    act(() => {
      root.render(<ActivityChartRecharts data={[{ day: '2026-07-24', count: 42 }]} />);
    });

    const expectedDay = new Intl.DateTimeFormat('ja-JP', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date('2026-07-24T00:00:00.000Z'));

    expect(container.querySelector('[data-testid="x-axis"]')?.textContent).toBe(expectedDay);
    expect(container.querySelector('[data-testid="y-axis"]')?.textContent).toBe(
      'localized-number:1234',
    );
    expect(container.querySelector('[data-testid="tooltip"]')?.textContent).toBe(
      `${expectedDay}|localized-number:42|Localized trackers blocked`,
    );
    expect(container.textContent).not.toContain('|count');
  });
});
