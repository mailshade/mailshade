/**
 * ConfirmDialog — alertdialog, focus-trap, ESC=cancel, explicit confirm.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { ConfirmDialog } from '../ConfirmDialog';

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

const baseProps = {
  title: 'Wipe data?',
  body: 'This cannot be undone.',
  confirmLabel: 'Wipe',
  cancelLabel: 'Cancel',
};

describe('ConfirmDialog', () => {
  it('renders nothing when open=false', () => {
    render(<ConfirmDialog open={false} {...baseProps} onConfirm={() => {}} onCancel={() => {}} />);
    expect(document.body.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
  });

  it('renders role=alertdialog with aria-labelledby/describedby', () => {
    render(<ConfirmDialog open {...baseProps} onConfirm={() => {}} onCancel={() => {}} />);
    const d = document.body.querySelector('[data-testid="confirm-dialog"]');
    expect(d?.getAttribute('role')).toBe('alertdialog');
    expect(d?.getAttribute('aria-modal')).toBe('true');
    expect(d?.getAttribute('aria-labelledby')).toBeTruthy();
    expect(d?.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('ESC fires onCancel', async () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog open {...baseProps} onConfirm={() => {}} onCancel={onCancel} />);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('clicking confirm fires onConfirm (explicit)', () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog open {...baseProps} onConfirm={onConfirm} onCancel={() => {}} />);
    act(() => {
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-confirm"]')!
        .click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('Enter inside the dialog does NOT auto-confirm', async () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog open {...baseProps} onConfirm={onConfirm} onCancel={() => {}} />);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('Tab cycles focus inside the dialog (focus-trap)', async () => {
    render(<ConfirmDialog open {...baseProps} onConfirm={() => {}} onCancel={() => {}} />);
    const cancel = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="confirm-dialog-cancel"]',
    )!;
    const confirm = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="confirm-dialog-confirm"]',
    )!;
    // Auto-focused on cancel
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(cancel);
    // Forward Tab from last focusable should wrap back to first
    confirm.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    });
    expect(document.activeElement).toBe(cancel);
    // Shift+Tab on first focusable wraps to last
    cancel.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }));
    });
    expect(document.activeElement).toBe(confirm);
  });

  it('destructive prop swaps the confirm button visual class', () => {
    render(
      <ConfirmDialog open {...baseProps} destructive onConfirm={() => {}} onCancel={() => {}} />,
    );
    const btn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="confirm-dialog-confirm"]',
    );
    expect(btn?.className).toMatch(/rose-600/);
  });

  it('inerts the background and restores focus plus prior attributes on close', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open';
    opener.setAttribute('aria-hidden', 'false');
    document.body.appendChild(opener);
    opener.focus();

    render(<ConfirmDialog open {...baseProps} onConfirm={() => {}} onCancel={() => {}} />);
    await act(async () => Promise.resolve());

    expect(container.inert).toBe(true);
    expect(container.getAttribute('aria-hidden')).toBe('true');
    expect(opener.inert).toBe(true);
    expect(opener.getAttribute('aria-hidden')).toBe('true');

    act(() => {
      root.render(
        <ConfirmDialog open={false} {...baseProps} onConfirm={() => {}} onCancel={() => {}} />,
      );
    });
    await act(async () => Promise.resolve());

    expect(container.inert).toBe(false);
    expect(container.hasAttribute('aria-hidden')).toBe(false);
    expect(opener.inert).toBe(false);
    expect(opener.getAttribute('aria-hidden')).toBe('false');
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
