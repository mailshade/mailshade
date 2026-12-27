/**
 * Tiny step-progress widget for the onboarding flow.
 *
 * Renders `total` dots; the dot at `current` (0-indexed) is highlighted.
 * Visual only — navigation is the parent's concern.
 *
 * Spec — docs/02-screens-ui.md §6.
 */

export interface StepIndicatorProps {
  current: number;
  total: number;
  label?: string;
}

export function StepIndicator({ current, total, label }: StepIndicatorProps) {
  const safeTotal = Math.max(1, Math.floor(total));
  const safeCurrent = Math.min(Math.max(0, Math.floor(current)), safeTotal - 1);
  const dots = Array.from({ length: safeTotal }, (_, i) => i);

  return (
    <div
      className="flex items-center justify-center gap-2"
      role="progressbar"
      aria-valuemin={1}
      aria-valuemax={safeTotal}
      aria-valuenow={safeCurrent + 1}
      aria-label={label}
      data-testid="step-indicator"
    >
      {dots.map((i) => {
        const isActive = i === safeCurrent;
        return (
          <span
            key={i}
            data-testid="step-dot"
            data-active={isActive ? 'true' : 'false'}
            className={
              isActive
                ? 'h-2 w-6 rounded-full bg-accent transition-all'
                : 'h-2 w-2 rounded-full bg-border-subtle transition-all'
            }
            aria-hidden
          />
        );
      })}
    </div>
  );
}
