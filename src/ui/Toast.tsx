/**
 * Toast — transient notifications. ToastProvider + useToast hook.
 *
 * Behaviour (per phase1-w4-t1 DoD):
 *   - FIFO queue, ≤ 3 visible at any time
 *   - 4 s auto-dismiss + manual close button
 *   - role="status" + aria-live="polite" for non-error variants
 *   - role="alert"  + aria-live="assertive" for error variant
 *
 * Variants:
 *   - blocked              — a tracker was blocked (success)
 *   - link-opened-directly — link warning override
 *   - whitelisted          — sender whitelisted
 *   - error                — something went wrong
 *
 * Usage:
 *   const toast = useToast();
 *   toast.show({ variant: 'blocked', message: 'Blocked 3 trackers' });
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export type ToastVariant = 'blocked' | 'link-opened-directly' | 'whitelisted' | 'error';

export interface ToastInput {
  message: string;
  variant?: ToastVariant;
  closeLabel?: string;
  durationMs?: number;
}

interface ToastEntry extends Required<Omit<ToastInput, 'durationMs' | 'closeLabel'>> {
  id: number;
  /**
   * An explicit per-toast override is stable. When omitted, the provider's
   * current localized default is resolved at render time so visible toasts
   * follow a runtime locale switch.
   */
  closeLabel?: string;
  durationMs: number;
}

export interface ToastApi {
  show: (input: ToastInput) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const DEFAULT_DURATION_MS = 4000;
const MAX_VISIBLE = 3;

export interface ToastProviderProps {
  children: ReactNode;
  defaultCloseLabel: string;
  regionLabel: string;
  defaultDurationMs?: number;
  enabled?: boolean;
}

export function ToastProvider({
  children,
  defaultCloseLabel,
  regionLabel,
  defaultDurationMs = DEFAULT_DURATION_MS,
  enabled = true,
}: ToastProviderProps) {
  const [queue, setQueue] = useState<ToastEntry[]>([]);
  const seqRef = useRef(1);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setQueue((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const show = useCallback(
    (input: ToastInput): number => {
      if (!enabled) return 0;
      const id = seqRef.current++;
      const entry: ToastEntry = {
        id,
        message: input.message,
        variant: input.variant ?? 'blocked',
        closeLabel: input.closeLabel,
        durationMs: input.durationMs ?? defaultDurationMs,
      };
      setQueue((prev) => [...prev, entry]);
      const t = setTimeout(() => {
        dismiss(id);
      }, entry.durationMs);
      timersRef.current.set(id, t);
      return id;
    },
    [defaultDurationMs, dismiss, enabled],
  );

  useEffect(() => {
    if (enabled) return;
    for (const timer of timersRef.current.values()) clearTimeout(timer);
    timersRef.current.clear();
    setQueue([]);
  }, [enabled]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  const visible = queue.slice(0, MAX_VISIBLE);

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        data-testid="toast-region"
        role="region"
        aria-label={regionLabel}
        className="pointer-events-none fixed bottom-4 end-4 z-50 flex w-80 max-w-[90vw] flex-col gap-2"
      >
        {visible.map((entry) => (
          <ToastItem
            key={entry.id}
            entry={entry}
            defaultCloseLabel={defaultCloseLabel}
            onDismiss={dismiss}
          />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function variantStyles(variant: ToastVariant): string {
  switch (variant) {
    case 'error':
      return 'border-danger/40 bg-danger/10 text-danger';
    case 'whitelisted':
      return 'border-success/40 bg-success/10 text-success';
    case 'link-opened-directly':
      return 'border-warn/40 bg-warn/10 text-warn';
    case 'blocked':
    default:
      return 'border-border-subtle bg-bg-elevated text-text-primary';
  }
}

interface ToastItemProps {
  entry: ToastEntry;
  defaultCloseLabel: string;
  onDismiss: (id: number) => void;
}

function ToastItem({ entry, defaultCloseLabel, onDismiss }: ToastItemProps) {
  const isError = entry.variant === 'error';
  return (
    <div
      data-testid="toast-item"
      data-variant={entry.variant}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      className={`pointer-events-auto flex items-start justify-between gap-2 rounded-md border px-3 py-2 text-sm shadow ${variantStyles(entry.variant)}`}
    >
      <span data-testid="toast-message" className="flex-1">
        {entry.message}
      </span>
      <button
        type="button"
        data-testid="toast-dismiss"
        aria-label={entry.closeLabel ?? defaultCloseLabel}
        onClick={() => onDismiss(entry.id)}
        className="text-text-secondary hover:text-text-primary"
      >
        ✕
      </button>
    </div>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within a <ToastProvider>');
  }
  return ctx;
}
