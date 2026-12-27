/**
 * EmptyState — variants + a11y attributes.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { EmptyState } from '../EmptyState';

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

describe('EmptyState', () => {
  it('renders title + body', () => {
    render(<EmptyState variant="all-clear" title="All clear" body="No tracking today." />);
    expect(container.textContent).toContain('All clear');
    expect(container.textContent).toContain('No tracking today.');
  });

  it('exposes role=status and aria-live=polite for screen readers', () => {
    render(<EmptyState variant="no-events-7d" title="Nothing here" />);
    const node = container.querySelector('[data-testid="empty-state-no-events-7d"]');
    expect(node?.getAttribute('role')).toBe('status');
    expect(node?.getAttribute('aria-live')).toBe('polite');
  });

  it('renders a different icon per variant', () => {
    render(<EmptyState variant="all-clear" title="A" />);
    const allClear = container.querySelector('[data-testid="empty-state-icon"]')?.textContent;
    act(() => root.unmount());
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    render(<EmptyState variant="no-senders-yet" title="B" />);
    const noSenders = container.querySelector('[data-testid="empty-state-icon"]')?.textContent;
    expect(allClear).not.toBe(noSenders);
  });

  it('renders an action slot when provided', () => {
    render(
      <EmptyState
        variant="no-senders-yet"
        title="Title"
        action={<button data-testid="cta">Add</button>}
      />,
    );
    expect(container.querySelector('[data-testid="cta"]')).toBeTruthy();
  });

  it('exposes the variant via data-variant for CSS hooks', () => {
    render(<EmptyState variant="no-senders-yet" title="X" />);
    const el = container.querySelector('[data-variant]');
    expect(el?.getAttribute('data-variant')).toBe('no-senders-yet');
  });

  it('uses the mapped all-clear surface only for the reassuring variant', () => {
    render(<EmptyState variant="all-clear" title="A" />);
    expect(container.querySelector('[data-variant="all-clear"]')?.className).toContain(
      'bg-bg-empty-good',
    );

    act(() => root.unmount());
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    render(<EmptyState variant="no-events-7d" title="B" />);
    expect(container.querySelector('[data-variant="no-events-7d"]')?.className).toContain(
      'bg-bg-secondary',
    );
  });
});
