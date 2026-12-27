/**
 * Last-N events log. Free tier shows the most recent 50 within the 7-day
 * window the backend already returns; Pro shows the full 50.
 */

import { formatDate } from '../../utils/i18n';
import { useT } from '../../utils/i18n-react';
import {
  reportedEventConfidence,
  reportedImageDelivery,
  type BlockedEvent,
} from '../../core/types';
import { ClientName } from './ClientName';

export interface RecentActivityLogProps {
  events: BlockedEvent[];
  freeTier: boolean;
}

const MAX_ROWS = 50;

export function RecentActivityLog({ events, freeTier }: RecentActivityLogProps) {
  const t = useT();
  const sliced = events.slice(0, MAX_ROWS);

  return (
    <section data-testid="activity-log">
      <h2 className="mb-3 text-xs font-semibold uppercase text-text-secondary">
        {t('recent_activity_title')}
      </h2>
      <div className="rounded-lg border border-border-subtle bg-bg-elevated">
        <table className="w-full text-sm">
          <thead className="border-b border-border-subtle">
            <tr className="text-start text-xs uppercase text-text-secondary">
              <th className="px-4 py-2 text-start">{t('log_time')}</th>
              <th className="px-4 py-2 text-start">{t('log_sender')}</th>
              <th className="px-4 py-2 text-start">{t('log_tracker')}</th>
              <th className="px-4 py-2 text-start">{t('log_client')}</th>
            </tr>
          </thead>
          <tbody>
            {sliced.map((e) => {
              const confidence = reportedEventConfidence(e);
              const delivery =
                e.type === 'pixel' && confidence === 'suspected'
                  ? reportedImageDelivery(e)
                  : undefined;
              const outcome =
                delivery === undefined
                  ? undefined
                  : e.outcome === 'dom-neutralized' && delivery === 'direct'
                    ? 'dom-neutralized'
                    : 'detected';
              return (
                <tr
                  key={e.id}
                  className="border-b border-border-subtle last:border-0"
                  data-testid="activity-row"
                  data-confidence={confidence}
                  data-outcome={outcome}
                  data-delivery={delivery}
                >
                  <td className="px-4 py-2 text-text-secondary">
                    {formatDate(e.timestamp, { timeStyle: 'short', dateStyle: 'short' })}
                  </td>
                  <td className="px-4 py-2">
                    {e.sender?.name ?? e.sender?.emailDomain ?? t('log_sender_unknown')}
                  </td>
                  <td className="px-4 py-2 text-text-secondary">
                    <span>{e.trackerVendor ?? e.domain}</span>{' '}
                    <span
                      className="whitespace-nowrap text-xs text-text-tertiary"
                      data-testid="activity-confidence"
                    >
                      {confidence === 'confirmed'
                        ? t('confidence_confirmed')
                        : t('confidence_suspected')}
                    </span>
                    {outcome && delivery ? (
                      <span
                        className="mt-1 flex flex-wrap gap-1 text-xs"
                        data-testid="activity-inspection"
                      >
                        <span
                          className="rounded border border-border-subtle px-1.5 py-0.5 text-text-secondary"
                          data-testid="activity-outcome"
                        >
                          {outcome === 'dom-neutralized'
                            ? t('activity_action_dom_neutralized')
                            : t('activity_action_detected')}
                        </span>
                        <span
                          className="rounded border border-border-subtle px-1.5 py-0.5 text-text-secondary"
                          data-testid="activity-delivery"
                        >
                          {delivery === 'direct'
                            ? t('activity_delivery_direct')
                            : delivery === 'gmail-proxy'
                              ? t('activity_delivery_gmail_proxy')
                              : delivery === 'provider-proxy'
                                ? t('activity_delivery_provider_proxy')
                                : t('activity_delivery_unknown')}
                        </span>
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-2 text-text-tertiary">
                    <ClientName client={e.client} />
                  </td>
                </tr>
              );
            })}
            {sliced.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-text-secondary">
                  {t('empty_no_activity_yet')}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {freeTier ? (
        <p className="mt-2 text-xs text-text-tertiary" data-testid="activity-free-notice">
          {t('free_tier_activity_window')}
        </p>
      ) : null}
    </section>
  );
}
