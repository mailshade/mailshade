/**
 * Clients section — per-client enable toggle.
 */

import { useEffect, useRef, useState } from 'react';
import { useT } from '../../../utils/i18n-react';
import { SectionShell } from '../../../ui/components/SettingsSection';
import { ClientName, MAIL_CLIENT_IDS } from '../../../ui/components/ClientName';
import type { ClientId, Settings, SettingsPatch } from '../../../core/types';
import { getSettings } from '../../../core/settings';
import {
  hasClientPermission,
  removeClientPermission,
  requestClientPermission,
  restoreClientPermission,
  snapshotClientPermission,
} from '../../../core/onboarding';

export interface ClientsSectionProps {
  settings: Settings;
  onPatch: (patch: SettingsPatch) => void | boolean | Promise<unknown>;
}

interface PermissionChangeEventLike {
  addListener: (listener: () => void) => void;
  removeListener?: (listener: () => void) => void;
}

async function persistedClientIntent(client: ClientId): Promise<boolean | null> {
  try {
    return (await getSettings()).clients[client];
  } catch {
    return null;
  }
}

export default function ClientsSection({ settings, onPatch }: ClientsSectionProps) {
  const t = useT();
  const permissionMutationRef = useRef(false);
  const permissionRefreshRevisionRef = useRef(0);
  const [permissionMutationInFlight, setPermissionMutationInFlight] = useState(false);
  const [localGrants, setLocalGrants] = useState<Record<ClientId, boolean>>({
    gmail: false,
    outlook: false,
    office365: false,
    superhuman: false,
    yahoo: false,
    protonmail: false,
  });

  useEffect(() => {
    let cancelled = false;
    const refreshLocalGrants = async () => {
      const revision = ++permissionRefreshRevisionRef.current;
      const entries = await Promise.all(
        MAIL_CLIENT_IDS.map(async (client) => [client, await hasClientPermission(client)] as const),
      );
      if (cancelled || revision !== permissionRefreshRevisionRef.current) return;
      setLocalGrants(Object.fromEntries(entries) as Record<ClientId, boolean>);
    };
    const handlePermissionsChanged = () => {
      void refreshLocalGrants();
    };
    const permissions =
      typeof chrome === 'undefined'
        ? undefined
        : (chrome.permissions as unknown as {
            onAdded?: PermissionChangeEventLike;
            onRemoved?: PermissionChangeEventLike;
          });

    permissions?.onAdded?.addListener(handlePermissionsChanged);
    permissions?.onRemoved?.addListener(handlePermissionsChanged);
    void refreshLocalGrants();

    return () => {
      cancelled = true;
      permissionRefreshRevisionRef.current += 1;
      permissions?.onAdded?.removeListener?.(handlePermissionsChanged);
      permissions?.onRemoved?.removeListener?.(handlePermissionsChanged);
    };
  }, []);

  const anyEnabled = MAIL_CLIENT_IDS.some(
    (client) => settings.clients[client] && localGrants[client],
  );

  const handleToggle = async (client: ClientId, enabled: boolean): Promise<void> => {
    // Host access and settings intent form one logical mutation. Do not let a
    // later click overtake an in-flight remove/request: a late permission
    // callback could otherwise revoke access after a newer enable completed.
    // The ref closes the same-task double-click window before React rerenders.
    if (permissionMutationRef.current) return;
    permissionMutationRef.current = true;
    setPermissionMutationInFlight(true);

    try {
      if (enabled) {
        // Start both calls before the first await: Chrome sees request()
        // directly inside the click's user-activation task, while the earlier
        // contains() calls capture host state to restore if persistence fails.
        const snapshotPending = snapshotClientPermission(client);
        const requestPending = requestClientPermission(client);
        const [before, granted] = await Promise.all([snapshotPending, requestPending]);
        if (!granted) return;
        const saved = await onPatch({ clients: { [client]: true } });
        if (saved === false) {
          // The background writes settings before applying runtime state. A
          // later runtime failure can therefore return false even though intent
          // is already persisted. Keep the valid grant in that case.
          if ((await persistedClientIntent(client)) === true) {
            setLocalGrants((current) => ({ ...current, [client]: true }));
            return;
          }
          await restoreClientPermission(client, before);
          return;
        }
        setLocalGrants((current) => ({ ...current, [client]: true }));
      } else {
        // Disable while the host grant still exists. This lets the background
        // reach every open tab and tear down existing observers/listeners before
        // Chrome removes access to that origin.
        const saved = await onPatch({ clients: { [client]: false } });
        // If persistence succeeded but a later runtime step failed, finish the
        // user's explicit access revocation. When storage cannot be read or
        // still says enabled, preserve the grant and allow a retry.
        if (saved === false && (await persistedClientIntent(client)) !== false) return;
        await removeClientPermission(client);
        setLocalGrants((current) => ({ ...current, [client]: false }));
      }
    } finally {
      permissionMutationRef.current = false;
      setPermissionMutationInFlight(false);
    }
  };

  return (
    <SectionShell id="clients" title={t('section_clients')} description={t('clients_intro')}>
      {!anyEnabled && (
        <div
          data-testid="clients-setup-banner"
          className="warning-surface mb-4 flex items-start gap-2 rounded-md border px-4 py-3 text-sm"
          role="status"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-base leading-none">
            {'⚠'}
          </span>
          <span>{t('clients_setup_incomplete_hint')}</span>
        </div>
      )}
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <ul className="space-y-3" aria-busy={permissionMutationInFlight}>
          {MAIL_CLIENT_IDS.map((c) => {
            const active = Boolean(settings.clients[c] && localGrants[c]);
            const needsLocalGrant = Boolean(settings.clients[c] && !localGrants[c]);
            return (
              <li key={c}>
                <label className="flex items-center gap-3 text-sm text-text-primary">
                  <input
                    type="checkbox"
                    data-testid={`client-toggle-${c}`}
                    checked={active}
                    disabled={permissionMutationInFlight}
                    onChange={(e) => void handleToggle(c, e.target.checked)}
                  />
                  <span>
                    <ClientName client={c} />
                    {needsLocalGrant ? (
                      <span
                        className="warning-text-muted ms-2 text-xs"
                        data-testid={`client-local-grant-needed-${c}`}
                      >
                        {t('client_local_grant_needed')}
                      </span>
                    ) : null}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </div>
    </SectionShell>
  );
}
