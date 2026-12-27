/**
 * Onboarding step 4 — "First action".
 *
 * On any CTA click we call onFinish(action) so the parent App can
 * markFirstRunComplete + ensure the trial is seeded before navigating
 * the user away (selected inbox or the report dashboard).
 *
 * Spec — docs/02-screens-ui.md §6.
 */

import type { ClientId } from '../../../core/types';
import { useT } from '../../../utils/i18n-react';

export type FirstActionChoice = 'open-inbox' | 'view-dashboard';

export interface FirstActionProps {
  primaryClient?: ClientId;
  finishing: boolean;
  onBack: () => void;
  onChooseClients: () => void;
  onFinish: (choice: FirstActionChoice) => void;
}

export default function FirstAction({
  primaryClient,
  finishing,
  onBack,
  onChooseClients,
  onFinish,
}: FirstActionProps) {
  const t = useT();
  return (
    <section
      data-testid="onboarding-step-first-action"
      aria-busy={finishing}
      className="flex flex-col items-center gap-6 text-center"
    >
      <h1 className="text-2xl font-semibold">
        {primaryClient
          ? t('onboarding_first_action_title')
          : t('onboarding_first_action_inactive_title')}
      </h1>
      <p className="max-w-lg text-sm text-text-secondary">
        {primaryClient
          ? t('onboarding_first_action_subtitle')
          : t('onboarding_first_action_inactive_body')}
      </p>

      {primaryClient ? (
        <ol
          data-testid="onboarding-first-steps"
          className="max-w-lg list-decimal space-y-3 pl-5 text-left text-sm text-text-secondary"
        >
          <li>{t('onboarding_first_step_inbox')}</li>
          <li>{t('onboarding_first_step_popup')}</li>
          <li>{t('onboarding_first_step_report')}</li>
        </ol>
      ) : (
        <button
          type="button"
          disabled={finishing}
          onClick={onChooseClients}
          data-testid="onboarding-cta-choose-clients"
          className="rounded-md bg-accent px-6 py-3 text-sm font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t('onboarding_clients_title')}
        </button>
      )}

      <div className="flex flex-col items-center gap-3 sm:flex-row">
        {primaryClient ? (
          <button
            type="button"
            disabled={finishing}
            onClick={() => onFinish('open-inbox')}
            data-testid="onboarding-cta-open-inbox"
            className="rounded-md bg-accent px-6 py-3 text-sm font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            {t('onboarding_open_inbox_cta')}
          </button>
        ) : null}
        <button
          type="button"
          disabled={finishing}
          onClick={() => onFinish('view-dashboard')}
          data-testid="onboarding-cta-view-dashboard"
          className="rounded-md border border-border-subtle px-6 py-3 text-sm font-semibold text-text-primary hover:border-accent disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t('onboarding_view_dashboard_cta')}
        </button>
      </div>

      <button
        type="button"
        disabled={finishing}
        onClick={onBack}
        data-testid="onboarding-back"
        className="text-xs text-text-secondary hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-60"
      >
        {t('onboarding_step_back')}
      </button>
    </section>
  );
}
