/**
 * Settings layout primitive — navigation + active-section panel.
 *
 * The Options page composes one <SettingsLayout> with a list of sections.
 * Each entry is rendered as a sidebar button; clicking selects the section
 * (controlled state lives in the parent so we can deep-link via
 * location.hash like #upgrade).
 *
 * Spec — docs/02-screens-ui.md §5.
 */

import type { ReactNode } from 'react';

export interface SectionDescriptor {
  id: string;
  /** Display label — already i18n-resolved by the parent. */
  label: string;
  /** Lock icon next to Pro-gated sections when isPro=false. */
  pro?: boolean;
  /** Hidden from the sidebar when true (used for legal/about pages). */
  hidden?: boolean;
}

export interface SettingsLayoutProps {
  sections: ReadonlyArray<SectionDescriptor>;
  activeId: string;
  onSelect: (id: string) => void;
  title: string;
  subtitle: string;
  proLabel: string;
  children: ReactNode;
}

export function SettingsLayout({
  sections,
  activeId,
  onSelect,
  title,
  subtitle,
  proLabel,
  children,
}: SettingsLayoutProps) {
  return (
    <div className="mx-auto flex min-h-screen max-w-6xl flex-col gap-5 p-4 sm:flex-row sm:gap-8 sm:p-6">
      <aside
        className="shrink-0 border-b border-border-subtle pb-4 sm:w-56 sm:border-b-0 sm:border-e sm:pb-0 sm:pe-4"
        aria-label={title}
        data-testid="settings-sidebar"
      >
        <div className="flex items-center gap-3">
          <img src="/icon.svg" alt="" className="h-9 w-9 rounded-lg" aria-hidden="true" />
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-text-primary">{title}</h1>
            <p className="mt-1 text-xs text-text-secondary">{subtitle}</p>
          </div>
        </div>
        <nav className="mt-4 flex flex-wrap gap-1 sm:mt-6 sm:flex-col">
          {sections
            .filter((s) => !s.hidden)
            .map((s) => {
              const isActive = s.id === activeId;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-current={isActive ? 'page' : undefined}
                  data-testid={`nav-${s.id}`}
                  data-active={isActive ? 'true' : 'false'}
                  onClick={() => onSelect(s.id)}
                  className={
                    'flex items-center justify-between rounded px-3 py-2 text-start text-sm transition-colors ' +
                    (isActive
                      ? 'bg-bg-elevated font-medium text-accent'
                      : 'text-text-primary hover:bg-bg-secondary')
                  }
                >
                  <span>{s.label}</span>
                  {s.pro ? (
                    <span
                      data-testid={`nav-pro-${s.id}`}
                      className="ms-2 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent"
                    >
                      {proLabel}
                    </span>
                  ) : null}
                </button>
              );
            })}
        </nav>
      </aside>
      <main className="flex-1 min-w-0" id={`section-${activeId}`} data-testid="settings-panel">
        {children}
      </main>
    </div>
  );
}

export interface SectionShellProps {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}

/**
 * Inner wrapper used by individual section components. Keeps the section
 * heading + intro text consistent across all 9 sections.
 */
export function SectionShell({ id, title, description, children }: SectionShellProps) {
  return (
    <section data-testid={`section-${id}`} className="text-text-primary">
      <header className="mb-4">
        <h2 className="text-xl font-semibold">{title}</h2>
        {description ? <p className="mt-1 text-sm text-text-secondary">{description}</p> : null}
      </header>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

export interface UpsellNoticeProps {
  message: string;
  ctaLabel: string;
  onCta: () => void;
}

/**
 * Shown inside Pro-gated sections when isPro=false.
 */
export function UpsellNotice({ message, ctaLabel, onCta }: UpsellNoticeProps) {
  return (
    <div
      data-testid="upsell-notice"
      className="rounded-md border border-accent/30 bg-accent/5 p-4 text-sm"
    >
      <p className="text-text-primary">{message}</p>
      <button
        type="button"
        onClick={onCta}
        data-testid="upsell-cta"
        className="mt-3 rounded bg-accent px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover"
      >
        {ctaLabel}
      </button>
    </div>
  );
}
