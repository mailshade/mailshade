/**
 * StepIndicator — React render via createRoot.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { StepIndicator } from '../StepIndicator';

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

describe('StepIndicator', () => {
  it('renders exactly `total` dots with the current one marked active', () => {
    render(<StepIndicator current={1} total={4} />);
    const dots = container.querySelectorAll('[data-testid="step-dot"]');
    expect(dots.length).toBe(4);
    expect(dots[0]?.getAttribute('data-active')).toBe('false');
    expect(dots[1]?.getAttribute('data-active')).toBe('true');
    expect(dots[2]?.getAttribute('data-active')).toBe('false');
    expect(dots[3]?.getAttribute('data-active')).toBe('false');
  });

  it('exposes a progressbar role with 1-based aria-valuenow / aria-valuemax', () => {
    render(<StepIndicator current={2} total={4} label="Onboarding progress" />);
    const bar = container.querySelector('[data-testid="step-indicator"]');
    expect(bar).not.toBeNull();
    expect(bar!.getAttribute('role')).toBe('progressbar');
    expect(bar!.getAttribute('aria-valuemin')).toBe('1');
    expect(bar!.getAttribute('aria-valuemax')).toBe('4');
    expect(bar!.getAttribute('aria-valuenow')).toBe('3');
    expect(bar!.getAttribute('aria-label')).toBe('Onboarding progress');
  });

  it('clamps a current index past the end back into range', () => {
    render(<StepIndicator current={42} total={3} />);
    const dots = container.querySelectorAll('[data-testid="step-dot"]');
    expect(dots.length).toBe(3);
    expect(dots[2]?.getAttribute('data-active')).toBe('true');
  });
});
