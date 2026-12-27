/**
 * Onboarding step 1 — Welcome.
 * Spec — docs/02-screens-ui.md §6.
 */

import { useT } from '../../../utils/i18n-react';

export interface WelcomeProps {
  onContinue: () => void;
}

export default function Welcome({ onContinue }: WelcomeProps) {
  const t = useT();
  return (
    <section
      data-testid="onboarding-step-welcome"
      className="flex flex-col items-center gap-6 text-center"
    >
      <img src="/icon.svg" alt="" className="h-16 w-16 rounded-2xl" aria-hidden="true" />
      <h1 className="text-3xl font-semibold">{t('onboarding_welcome_title')}</h1>
      <p className="max-w-md text-base text-text-secondary">{t('onboarding_welcome_subtitle')}</p>
      <button
        type="button"
        onClick={onContinue}
        data-testid="onboarding-cta-get-started"
        className="rounded-md bg-accent px-6 py-3 text-sm font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover"
      >
        {t('onboarding_get_started')}
      </button>
    </section>
  );
}
