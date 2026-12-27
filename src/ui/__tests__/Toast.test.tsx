/**
 * Toast / ToastProvider / useToast — queue, auto-dismiss, a11y.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { ToastProvider, useToast } from '../Toast';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function render(node: React.ReactNode) {
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
}

interface TriggerProps {
  onReady: (api: ReturnType<typeof useToast>) => void;
}

function CaptureApi({ onReady }: TriggerProps) {
  const api = useToast();
  React.useEffect(() => {
    onReady(api);
  }, [api, onReady]);
  return null;
}

describe('ToastProvider + useToast', () => {
  it('renders a toast and auto-dismisses after 4s', () => {
    let api: ReturnType<typeof useToast> | null = null;
    render(
      <ToastProvider defaultCloseLabel="Dismiss" regionLabel="Notifications">
        <CaptureApi onReady={(a) => (api = a)} />
      </ToastProvider>,
    );
    act(() => {
      api!.show({ message: 'Blocked 3 trackers', variant: 'blocked' });
    });
    expect(container.querySelector('[data-testid="toast-item"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="toast-message"]')?.textContent).toBe(
      'Blocked 3 trackers',
    );
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(container.querySelector('[data-testid="toast-item"]')).toBeNull();
  });

  it('caps visible toasts at 3 (FIFO)', () => {
    let api: ReturnType<typeof useToast> | null = null;
    render(
      <ToastProvider defaultCloseLabel="Dismiss" regionLabel="Notifications">
        <CaptureApi onReady={(a) => (api = a)} />
      </ToastProvider>,
    );
    act(() => {
      api!.show({ message: 'one' });
      api!.show({ message: 'two' });
      api!.show({ message: 'three' });
      api!.show({ message: 'four' });
      api!.show({ message: 'five' });
    });
    const items = container.querySelectorAll('[data-testid="toast-item"]');
    expect(items.length).toBe(3);
    expect(items[0]!.querySelector('[data-testid="toast-message"]')?.textContent).toBe('one');
  });

  it('error variant uses role=alert + aria-live=assertive', () => {
    let api: ReturnType<typeof useToast> | null = null;
    render(
      <ToastProvider defaultCloseLabel="Dismiss" regionLabel="Notifications">
        <CaptureApi onReady={(a) => (api = a)} />
      </ToastProvider>,
    );
    act(() => {
      api!.show({ message: 'boom', variant: 'error' });
    });
    const t = container.querySelector('[data-testid="toast-item"]');
    expect(t?.getAttribute('role')).toBe('alert');
    expect(t?.getAttribute('aria-live')).toBe('assertive');
  });

  it('non-error variant uses role=status + aria-live=polite', () => {
    let api: ReturnType<typeof useToast> | null = null;
    render(
      <ToastProvider defaultCloseLabel="Dismiss" regionLabel="Notifications">
        <CaptureApi onReady={(a) => (api = a)} />
      </ToastProvider>,
    );
    act(() => {
      api!.show({ message: 'ok', variant: 'whitelisted' });
    });
    const t = container.querySelector('[data-testid="toast-item"]');
    expect(t?.getAttribute('role')).toBe('status');
    expect(t?.getAttribute('aria-live')).toBe('polite');
    const region = container.querySelector('[data-testid="toast-region"]');
    expect(region?.getAttribute('role')).toBe('region');
    expect(region?.getAttribute('aria-label')).toBe('Notifications');
  });

  it.each([
    ['error', 'border-danger/40 bg-danger/10 text-danger'],
    ['whitelisted', 'border-success/40 bg-success/10 text-success'],
    ['link-opened-directly', 'border-warn/40 bg-warn/10 text-warn'],
  ] as const)('uses theme-aware semantic colours for %s', (variant, classes) => {
    let api: ReturnType<typeof useToast> | null = null;
    render(
      <ToastProvider defaultCloseLabel="Dismiss" regionLabel="Notifications">
        <CaptureApi onReady={(a) => (api = a)} />
      </ToastProvider>,
    );
    act(() => {
      api!.show({ message: variant, variant });
    });

    const item = container.querySelector<HTMLElement>('[data-testid="toast-item"]')!;
    for (const className of classes.split(' '))
      expect(item.classList.contains(className)).toBe(true);
  });

  it('updates localized provider labels for a visible toast without replacing an explicit override', () => {
    let api: ReturnType<typeof useToast> | null = null;
    const capture = (next: ReturnType<typeof useToast>) => {
      api = next;
    };
    render(
      <ToastProvider defaultCloseLabel="Dismiss" regionLabel="Notifications">
        <CaptureApi onReady={capture} />
      </ToastProvider>,
    );
    act(() => {
      api!.show({ message: 'default label' });
      api!.show({ message: 'custom label', closeLabel: 'Close this alert' });
    });

    act(() => {
      root.render(
        <ToastProvider defaultCloseLabel="Закрыть" regionLabel="Уведомления">
          <CaptureApi onReady={capture} />
        </ToastProvider>,
      );
    });

    const region = container.querySelector('[data-testid="toast-region"]');
    const dismissButtons = container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="toast-dismiss"]',
    );
    expect(region?.getAttribute('role')).toBe('region');
    expect(region?.getAttribute('aria-label')).toBe('Уведомления');
    expect(dismissButtons[0]?.getAttribute('aria-label')).toBe('Закрыть');
    expect(dismissButtons[1]?.getAttribute('aria-label')).toBe('Close this alert');
  });

  it('manual close removes the toast immediately', () => {
    let api: ReturnType<typeof useToast> | null = null;
    render(
      <ToastProvider defaultCloseLabel="Dismiss" regionLabel="Notifications">
        <CaptureApi onReady={(a) => (api = a)} />
      </ToastProvider>,
    );
    act(() => {
      api!.show({ message: 'closeme' });
    });
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="toast-dismiss"]');
    expect(btn).toBeTruthy();
    act(() => {
      btn!.click();
    });
    expect(container.querySelector('[data-testid="toast-item"]')).toBeNull();
  });

  it('suppresses notifications when the persisted preference is disabled', () => {
    let api: ReturnType<typeof useToast> | null = null;
    render(
      <ToastProvider defaultCloseLabel="Dismiss" regionLabel="Notifications" enabled={false}>
        <CaptureApi onReady={(a) => (api = a)} />
      </ToastProvider>,
    );
    act(() => {
      expect(api!.show({ message: 'hidden' })).toBe(0);
    });
    expect(container.querySelector('[data-testid="toast-item"]')).toBeNull();
  });

  it('useToast outside a provider throws', () => {
    expect(() => {
      render(<CaptureApi onReady={() => {}} />);
    }).toThrow();
  });
});
