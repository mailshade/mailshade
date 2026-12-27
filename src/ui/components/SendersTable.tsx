/**
 * Report top-senders table. Free: top 10. Pro: top 30.
 *
 * Gating is light v0 — table truncates input row count, no row-level
 * blur/lock; full license enforcement lands in phase1-w3-t3.
 */

import { formatNumber, formatRelativeTime } from '../../utils/i18n';
import { useT } from '../../utils/i18n-react';

export interface SendersTableRow {
  emailDomain: string;
  vendor?: string;
  count: number;
  lastSeen: number;
}

export interface SendersTableProps {
  rows: SendersTableRow[];
  freeTier: boolean;
  blockedDomains?: ReadonlySet<string>;
  onBlock?: (emailDomain: string) => void | Promise<void>;
}

const FREE_LIMIT = 10;
const PRO_LIMIT = 30;

export function SendersTable({ rows, freeTier, blockedDomains, onBlock }: SendersTableProps) {
  const t = useT();
  const limit = freeTier ? FREE_LIMIT : PRO_LIMIT;
  const sliced = rows.slice(0, limit);
  const truncated = rows.length > limit;

  return (
    <section data-testid="senders-table">
      <h2 className="mb-3 text-xs font-semibold uppercase text-text-secondary">
        {t('top_senders')}
      </h2>
      <div className="rounded-lg border border-border-subtle bg-bg-elevated">
        <table className="w-full text-sm">
          <thead className="border-b border-border-subtle">
            <tr className="text-start text-xs uppercase text-text-secondary">
              <th className="px-4 py-2 text-start">{t('table_sender')}</th>
              <th className="px-4 py-2 text-start">{t('table_trackers')}</th>
              <th className="px-4 py-2 text-start">{t('table_last_seen')}</th>
              <th className="px-4 py-2 text-start">{t('table_action')}</th>
            </tr>
          </thead>
          <tbody>
            {sliced.map((row) => (
              <tr
                key={row.emailDomain}
                className="border-b border-border-subtle last:border-0"
                data-testid="senders-row"
              >
                <td className="px-4 py-3">
                  <span className="text-accent">●</span> {row.vendor ?? row.emailDomain}
                </td>
                <td className="px-4 py-3 font-semibold tabular-nums">{formatNumber(row.count)}</td>
                <td className="px-4 py-3 text-text-secondary">
                  {formatRelativeTime(row.lastSeen)}
                </td>
                <td className="px-4 py-3">
                  {!freeTier && onBlock ? (
                    <button
                      type="button"
                      disabled={blockedDomains?.has(row.emailDomain)}
                      onClick={() => void onBlock(row.emailDomain)}
                      className="rounded border border-border-subtle px-2 py-1 text-xs text-text-primary disabled:cursor-default disabled:opacity-60"
                      data-testid={`block-sender-${row.emailDomain}`}
                    >
                      {blockedDomains?.has(row.emailDomain)
                        ? t('action_blocked')
                        : t('action_block')}
                    </button>
                  ) : (
                    <span className="text-text-tertiary" aria-label={t('pro_badge_label')}>
                      —
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {sliced.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-text-secondary">
                  {t('empty_no_trackers_yet')}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {truncated && freeTier ? (
        <p className="mt-2 text-xs text-text-tertiary" data-testid="senders-free-truncated">
          {t('free_tier_senders_truncated', [formatNumber(FREE_LIMIT)])}
        </p>
      ) : null}
    </section>
  );
}
