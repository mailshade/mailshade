/**
 * Tooltip — hover + focus reveal + aria-describedby wiring.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { Tooltip } from '../Tooltip';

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

describe('Tooltip', () => {
  it('does not render the body until the trigger gets focus or hover', () => {
    render(
      <Tooltip label="hello">
        <button data-testid="trig">trigger</button>
      </Tooltip>,
    );
    expect(container.querySelector('[data-testid="tooltip-body"]')).toBeNull();
  });

  it('reveals on focus and wires aria-describedby', async () => {
    render(
      <Tooltip label="hello">
        <button data-testid="trig">trigger</button>
      </Tooltip>,
    );
    const trig = container.querySelector<HTMLButtonElement>('[data-testid="trig"]')!;
    await act(async () => {
      trig.focus();
    });
    const body = container.querySelector('[data-testid="tooltip-body"]');
    expect(body).toBeTruthy();
    expect(body?.getAttribute('role')).toBe('tooltip');
    const describedBy = trig.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(body?.getAttribute('id')).toBe(describedBy);
  });

  it('hides on blur', async () => {
    render(
      <Tooltip label="hello">
        <button data-testid="trig">trigger</button>
      </Tooltip>,
    );
    const trig = container.querySelector<HTMLButtonElement>('[data-testid="trig"]')!;
    await act(async () => {
      trig.focus();
    });
    expect(container.querySelector('[data-testid="tooltip-body"]')).toBeTruthy();
    await act(async () => {
      trig.blur();
    });
    expect(container.querySelector('[data-testid="tooltip-body"]')).toBeNull();
  });

  it('Escape on the trigger dismisses the tooltip', async () => {
    render(
      <Tooltip label="hello">
        <button data-testid="trig">trigger</button>
      </Tooltip>,
    );
    const trig = container.querySelector<HTMLButtonElement>('[data-testid="trig"]')!;
    await act(async () => {
      trig.focus();
    });
    expect(container.querySelector('[data-testid="tooltip-body"]')).toBeTruthy();
    await act(async () => {
      trig.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="tooltip-body"]')).toBeNull();
  });

  it('preserves the trigger’s existing onFocus handler', async () => {
    const onFocus = vi.fn();
    render(
      <Tooltip label="hello">
        <button data-testid="trig" onFocus={onFocus}>
          trigger
        </button>
      </Tooltip>,
    );
    const trig = container.querySelector<HTMLButtonElement>('[data-testid="trig"]')!;
    await act(async () => {
      trig.focus();
    });
    expect(onFocus).toHaveBeenCalledTimes(1);
  });
});
