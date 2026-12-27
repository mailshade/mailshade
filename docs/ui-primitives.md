# UI primitives — `src/ui/`

Reusable React components consumed by the report / options / onboarding
surfaces. Each component ships with a vitest spec under
`src/ui/__tests__/` covering the happy path + a11y attributes.

The popup (`src/entrypoints/popup/`) is intentionally vanilla DOM (no
React, ~150 KB bundle budget) and ships its own equivalents:
`EmptyToday`, `Kpi`, `SenderRow`. Primitives below are React-only.

## EmptyState

`<EmptyState variant title body? action? testId?>`

Variants:

- `all-clear` — popup-style reassurance ("Nothing today, we're watching.")
- `no-senders-yet` — options whitelist / blocklist with no entries
- `no-events-7d` — report 7-day window came back empty

a11y: `role="status"` + `aria-live="polite"`, distinct icon per variant.

Call sites:

- `src/entrypoints/report/App.tsx` — `no-events-7d` shown when
  `report.totalBlocked === 0 && report.recentActivity.length === 0`.
- `src/entrypoints/options/sections/Senders.tsx` — `no-senders-yet`
  shown when the whitelist or blocked list is empty.

## Toast (`<ToastProvider>` + `useToast()`)

`<ToastProvider defaultCloseLabel defaultDurationMs>` wraps the tree.
`useToast()` returns `{ show, dismiss }`.

Variants — `'blocked' | 'link-opened-directly' | 'whitelisted' | 'error'`.

Behaviour:

- FIFO queue, ≤ 3 visible
- 4 s auto-dismiss, manual dismiss via the ✕ button
- `role="status"` + `aria-live="polite"` for non-error variants
- `role="alert"` + `aria-live="assertive"` for error

Call sites:

- `src/entrypoints/options/App.tsx` — provider wraps the page
- `src/entrypoints/options/sections/Privacy.tsx` — success/error toasts
  on reset
- `src/entrypoints/options/sections/Senders.tsx` — `whitelisted` /
  `blocked` toasts on add
- `src/entrypoints/onboarding/App.tsx` — provider + `whitelisted` toast
  on clients-enabled, `error` toast on finish failure

## ConfirmDialog

`<ConfirmDialog open title body confirmLabel cancelLabel onConfirm onCancel destructive? testId?>`

a11y:

- `role="alertdialog"` + `aria-modal="true"` + `aria-labelledby` +
  `aria-describedby`
- Focus auto-lands on the **cancel** button (safer default for
  destructive flows)
- Focus-trap: `Tab` cycles, `Shift+Tab` cycles back, focus cannot
  escape the dialog while open
- `Escape` cancels
- `Enter` does **not** confirm (an explicit click is required)

Call sites:

- `src/entrypoints/options/sections/Privacy.tsx` — wipe gate
- `src/entrypoints/options/sections/Senders.tsx` — remove-domain gate

## Tooltip

`<Tooltip label side? testId>{trigger}</Tooltip>`

The trigger is cloned with `onFocus` / `onBlur` / `onMouseEnter` /
`onMouseLeave` / `aria-describedby` injected. Body has
`role="tooltip"`. Escape dismisses while focused. Existing handlers on
the trigger element are preserved (chained).

Call sites:

- `src/entrypoints/report/App.tsx` — one tooltip per KPI card
  (blocked / senders / link trackers / vs prev)

## LoadingSkeleton

`<LoadingSkeleton variant label rows? columns? testId?>`

Variants — `chart | table | kpi | text`.

- `chart` — 12-bar layout sized to match the Recharts `AreaChart`
  (260 px tall)
- `table` — header bar + `rows × columns` grid (defaults: 5×3)
- `kpi` — single tile sized to match `KpiCard`
- `text` — generic single-line shimmer

a11y: `role="status"` + `aria-busy="true"` + caller-supplied
`aria-label`.

Call sites:

- `src/entrypoints/report/App.tsx` — `kpi` × 4 + `chart` + `table` while
  `report === null`. Layout matches the eventual rendered surface so the
  swap is layout-shift-free.

## DoD recap

`grep -E '<EmptyState|<Toast|<ConfirmDialog|<Tooltip|<LoadingSkeleton' src/entrypoints` ≥ 12 distinct hits — currently 17 JSX occurrences (excluding doc comments).
