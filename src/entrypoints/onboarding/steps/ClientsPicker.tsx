/**
 * Onboarding step 2 — pick mail clients + chrome.permissions.request.
 *
 * Every checked client is included in one user-gesture-bound
 * chrome.permissions.request. Newly accepted clients and any selected
 * clients that were already fully granted get persisted into settings.
 *
 * If any of the requested clients deny permission we stop on this step and
 * show a warning. A second Continue click proceeds with whatever was
 * actually granted (which may be the empty set — that's still a valid
 * outcome, the user can flip toggles later in Settings).
 *
 * Spec — docs/02-screens-ui.md §6.
 */

import { useRef, useState } from 'react';
import { useT } from '../../../utils/i18n-react';
import type { ClientId } from '../../../core/types';
import {
  type ClientPermissionSnapshot,
  hostPatternsForClient,
  requestClientsPermissions,
  restoreClientPermission,
  snapshotClientPermission,
} from '../../../core/onboarding';
import { getSettings, requestSettingsUpdate } from '../../../core/settings';
import { ClientName, MAIL_CLIENT_IDS } from '../../../ui/components/ClientName';

export interface ClientsPickerProps {
  onBack: () => void;
  onContinue: (grantedClients: ClientId[]) => void;
}

function snapshotIsFullyGranted(client: ClientId, snapshot: ClientPermissionSnapshot): boolean {
  const origins = new Set(snapshot.grantedOrigins);
  return hostPatternsForClient(client).every((origin) => origins.has(origin));
}

export default function ClientsPicker({ onBack, onContinue }: ClientsPickerProps) {
  const t = useT();
  const [checked, setChecked] = useState<Record<ClientId, boolean>>({
    gmail: false,
    outlook: false,
    office365: false,
    superhuman: false,
    yahoo: false,
    protonmail: false,
  });
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [partialDenialGranted, setPartialDenialGranted] = useState<ClientId[] | null>(null);
  const [submissionFailed, setSubmissionFailed] = useState(false);

  const toggle = (id: ClientId) => {
    if (submittingRef.current) return;
    setPartialDenialGranted(null);
    setSubmissionFailed(false);
    setChecked((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const anyChecked = MAIL_CLIENT_IDS.some((id) => checked[id]);

  const handleContinue = async () => {
    if (submittingRef.current) return;

    // Second click after a partial denial — proceed with what was granted.
    if (partialDenialGranted !== null) {
      onContinue(partialDenialGranted);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setSubmissionFailed(false);
    const requested = MAIL_CLIENT_IDS.filter((id) => checked[id]);
    let before = new Map<ClientId, Awaited<ReturnType<typeof snapshotClientPermission>>>();
    let permissionRequestSucceeded = false;

    try {
      // Dispatch every contains() first, then request() before the first await.
      // This preserves rollback state without moving Chrome's prompt outside
      // the Continue click's user-activation task.
      const snapshotsPending = Promise.all(
        requested.map(async (id) => [id, await snapshotClientPermission(id)] as const),
      );
      const requestPending = requestClientsPermissions(requested);
      const [entries, granted] = await Promise.all([snapshotsPending, requestPending]);
      before = new Map(entries);
      permissionRequestSucceeded = granted;
      const grantedClients: ClientId[] = granted
        ? requested
        : requested.filter((id) => {
            const snapshot = before.get(id);
            return snapshot ? snapshotIsFullyGranted(id, snapshot) : false;
          });

      if (grantedClients.length > 0) {
        const patch: Partial<Record<ClientId, boolean>> = {};
        for (const id of grantedClients) patch[id] = true;
        await requestSettingsUpdate({ clients: patch });
      }

      if (grantedClients.length < requested.length) {
        setPartialDenialGranted(grantedClients);
        return;
      }
      onContinue(grantedClients);
    } catch {
      // Keep the local host grants and synced settings intent transactional:
      // if persistence fails, restore only permission components created by
      // this click and preserve everything that predated onboarding. The
      // background persists intent before applying runtime effects, so an RPC
      // can reject after clients=true is already durable; keep that grant.
      if (permissionRequestSucceeded) {
        const persistedClients = await getSettings()
          .then((settings) => settings.clients)
          .catch(() => null);
        await Promise.allSettled(
          requested.map((id) => {
            if (persistedClients?.[id] === true) return Promise.resolve(true);
            const snapshot = before.get(id);
            return snapshot ? restoreClientPermission(id, snapshot) : Promise.resolve(false);
          }),
        );
      }
      setPartialDenialGranted(null);
      setSubmissionFailed(true);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <section
      data-testid="onboarding-step-clients"
      className="flex flex-col items-center gap-6 text-center"
    >
      <h1 className="text-2xl font-semibold">{t('onboarding_clients_title')}</h1>
      <p className="max-w-lg text-sm text-text-secondary">{t('onboarding_clients_subtitle')}</p>
      <p
        id="onboarding-data-disclosure"
        data-testid="onboarding-data-disclosure"
        className="max-w-lg rounded-md border border-border-subtle bg-bg-elevated p-3 text-start text-xs text-text-secondary"
      >
        {t('onboarding_clients_data_disclosure')}
      </p>

      <ul className="grid w-full max-w-md grid-cols-1 gap-2 sm:grid-cols-2">
        {MAIL_CLIENT_IDS.map((id) => (
          <li key={id}>
            <label
              data-testid={`onboarding-client-${id}`}
              className={
                'flex items-center gap-3 rounded-md border border-border-subtle bg-bg-elevated px-3 py-2 text-start ' +
                (submitting
                  ? 'cursor-not-allowed opacity-60'
                  : 'cursor-pointer hover:border-accent')
              }
            >
              <input
                type="checkbox"
                checked={checked[id]}
                disabled={submitting}
                onChange={() => toggle(id)}
                data-testid={`onboarding-client-checkbox-${id}`}
                className="h-4 w-4 accent-accent"
              />
              <span className="text-sm font-medium text-text-primary">
                <ClientName client={id} />
              </span>
            </label>
          </li>
        ))}
      </ul>

      {partialDenialGranted !== null || submissionFailed ? (
        <p data-testid="onboarding-permission-warning" className="max-w-md text-xs text-amber-500">
          {t('onboarding_clients_permission_denied')}
        </p>
      ) : null}
      {submitting ? (
        <p
          id="onboarding-permission-status"
          data-testid="onboarding-permission-status"
          role="status"
          aria-live="polite"
          className="max-w-md text-xs text-text-secondary"
        >
          {t('onboarding_clients_permission_waiting')}
        </p>
      ) : null}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          disabled={submitting}
          data-testid="onboarding-back"
          className="rounded-md border border-border-subtle px-4 py-2 text-sm font-medium text-text-secondary hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('onboarding_step_back')}
        </button>
        <button
          type="button"
          onClick={handleContinue}
          disabled={!anyChecked || submitting}
          data-testid="onboarding-continue"
          aria-describedby={
            submitting
              ? 'onboarding-data-disclosure onboarding-permission-status'
              : 'onboarding-data-disclosure'
          }
          className="rounded-md bg-accent px-6 py-2 text-sm font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? t('onboarding_step_waiting_permission') : t('onboarding_step_continue')}
        </button>
      </div>
    </section>
  );
}
