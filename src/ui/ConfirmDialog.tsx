/**
 * ConfirmDialog — destructive-action gate.
 *
 * Behaviour (per phase1-w4-t1 DoD):
 *   - role="alertdialog" + aria-modal + aria-labelledby + aria-describedby
 *   - Focus trap inside the dialog (Tab cycles, Shift+Tab cycles back)
 *   - ESC = cancel
 *   - Primary (destructive) action requires explicit click; Enter does
 *     NOT confirm so a stray keypress can’t wipe data.
 *   - Initial focus lands on the cancel button (safer default).
 *
 * The dialog renders through a body portal and makes the remaining body
 * children inert while open, so assistive technology cannot reach the
 * background application.
 */

import { useCallback, useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  body?: string | ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  destructive?: boolean;
  testId?: string;
}

const FOCUSABLE_SELECTORS =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  destructive = false,
  testId,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const bodyId = useId();

  const handleKey = useCallback(
    (e: KeyboardEvent) => {
      if (!open) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
        return;
      }
      if (e.key === 'Tab') {
        const root = dialogRef.current;
        if (!root) return;
        const focusables = Array.from(
          root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTORS),
        ).filter((el) => !el.hasAttribute('aria-hidden'));
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (active === first || !root.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (active === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    },
    [open, onCancel],
  );

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const backdrop = backdropRef.current;
    const background = Array.from(document.body.children)
      .filter((node): node is HTMLElement => node instanceof HTMLElement && node !== backdrop)
      .map((node) => ({
        node,
        inert: node.inert,
        ariaHidden: node.getAttribute('aria-hidden'),
      }));

    for (const item of background) {
      item.node.inert = true;
      item.node.setAttribute('aria-hidden', 'true');
    }
    document.addEventListener('keydown', handleKey);
    // Auto-focus cancel — safer default for destructive actions.
    queueMicrotask(() => {
      cancelRef.current?.focus();
    });
    return () => {
      document.removeEventListener('keydown', handleKey);
      for (const item of background) {
        item.node.inert = item.inert;
        if (item.ariaHidden === null) item.node.removeAttribute('aria-hidden');
        else item.node.setAttribute('aria-hidden', item.ariaHidden);
      }
      queueMicrotask(() => {
        if (previouslyFocused?.isConnected) previouslyFocused.focus();
      });
    };
  }, [open, handleKey]);

  const confirmClass = useMemo(
    () =>
      destructive
        ? 'rounded bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500'
        : 'rounded bg-accent px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover',
    [destructive],
  );

  if (!open) return null;

  return createPortal(
    <div
      ref={backdropRef}
      data-testid={testId ?? 'confirm-dialog-backdrop'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => {
        // Click on backdrop = cancel. The inner dialog stops propagation.
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={body ? bodyId : undefined}
        data-testid="confirm-dialog"
        className="w-full max-w-sm rounded-lg border border-border-subtle bg-bg-primary p-5 text-text-primary shadow-lg"
      >
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        {body ? (
          <div id={bodyId} className="mt-2 text-sm text-text-secondary">
            {body}
          </div>
        ) : null}
        <div className="mt-4 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            data-testid="confirm-dialog-cancel"
            onClick={onCancel}
            className="rounded border border-border-strong px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-secondary"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            data-testid="confirm-dialog-confirm"
            onClick={onConfirm}
            className={confirmClass}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
