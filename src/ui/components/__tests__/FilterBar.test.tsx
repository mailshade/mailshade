import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FilterBar, type FilterValue } from '../FilterBar';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: string) => key,
      getUILanguage: () => 'en',
    },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function Harness({ pro = false }: { pro?: boolean }) {
  const [value, setValue] = useState<FilterValue>({ range: '7d', clients: [] });
  return <FilterBar value={value} onChange={setValue} pro={pro} />;
}

function render(node: React.ReactNode) {
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
}

describe('FilterBar', () => {
  it('locks extended history ranges on Free', () => {
    render(<Harness />);
    for (const value of ['30d', '90d', 'all', 'custom']) {
      expect(
        container.querySelector<HTMLInputElement>(`[data-testid="filter-range-${value}"]`)
          ?.disabled,
      ).toBe(true);
    }
  });

  it('turns an all-clients selection into an actual five-client selection', () => {
    render(<Harness pro />);
    const gmail = container.querySelector<HTMLInputElement>('[data-testid="filter-client-gmail"]')!;
    act(() => gmail.click());
    expect(gmail.checked).toBe(false);
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="filter-client-outlook"]')?.checked,
    ).toBe(true);
  });

  it('shows real date inputs for a Pro custom range', () => {
    render(<Harness pro />);
    const custom = container.querySelector<HTMLInputElement>(
      '[data-testid="filter-range-custom"]',
    )!;
    act(() => custom.click());
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="filter-custom-from"]')?.value,
    ).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="filter-custom-to"]')?.value,
    ).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('keeps every translated range label in the regular DOM', () => {
    render(<Harness pro />);
    const choices = container.querySelector('[data-testid="filter-range"]')!;
    expect(choices.querySelectorAll('option')).toHaveLength(0);
    expect(choices.querySelectorAll('input[type="radio"]')).toHaveLength(6);
  });
});
