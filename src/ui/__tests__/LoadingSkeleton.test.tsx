/**
 * LoadingSkeleton — variants + a11y.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { LoadingSkeleton } from '../LoadingSkeleton';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(node: React.ReactNode) {
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
}

describe('LoadingSkeleton', () => {
  it.each(['chart', 'table', 'kpi', 'text'] as const)(
    'renders the %s variant with role=status and aria-busy=true',
    (variant) => {
      render(<LoadingSkeleton variant={variant} label={`Loading ${variant}`} />);
      const el = container.querySelector(`[data-testid="skeleton-${variant}"]`);
      expect(el).toBeTruthy();
      expect(el?.getAttribute('role')).toBe('status');
      expect(el?.getAttribute('aria-busy')).toBe('true');
      expect(el?.getAttribute('aria-label')).toBe(`Loading ${variant}`);
    },
  );

  it('table variant honours rows + columns props', () => {
    render(<LoadingSkeleton variant="table" label="x" rows={4} columns={2} />);
    const rows = container.querySelectorAll('[data-testid="skeleton-table-row"]');
    expect(rows.length).toBe(4);
    expect(rows[0]!.children.length).toBe(2);
  });

  it('chart variant renders 12 vertical bars (matching daily window)', () => {
    render(<LoadingSkeleton variant="chart" label="loading" />);
    const el = container.querySelector('[data-testid="skeleton-chart"]')!;
    expect(el.children.length).toBe(12);
  });
});
