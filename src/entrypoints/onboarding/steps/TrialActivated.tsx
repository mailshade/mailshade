/**
 * Onboarding step 3 — "Trial activated".
 * Spec — docs/02-screens-ui.md §6.
 */

import { useT } from '../../../utils/i18n-react';

export interface TrialActivatedProps {
  onBack: () => void;
  onContinue: () => void;
}

export default function TrialActivated({ onBack, onContinue }: TrialActivatedProps) {
  const t = useT();
  return (
    <section
      data-testid="onboarding-step-trial"
      className="flex flex-col items-center gap-6 text-center"
    >
      <span
        className="flex h-16 w-16 items-center justify-center rounded-full bg-accent text-3xl text-[var(--text-on-accent)]"
        aria-hidden
      >
        {'✓'}
      </span>
      <h1 className="text-2xl font-semibold">{t('onboarding_trial_title')}</h1>
      <p className="max-w-lg text-sm text-text-secondary">{t('onboarding_trial_body')}</p>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          data-testid="onboarding-back"
          className="rounded-md border border-border-subtle px-4 py-2 text-sm font-medium text-text-secondary hover:text-text-primary"
        >
          {t('onboarding_step_back')}
        </button>
        <button
          type="button"
          onClick={onContinue}
          data-testid="onboarding-continue"
          className="rounded-md bg-accent px-6 py-2 text-sm font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover"
        >
          {t('onboarding_step_continue')}
        </button>
      </div>
    </section>
  );
}
