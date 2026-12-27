/** Shared mapping from user-enabled webmail clients to DNR initiator domains. */

import { hostPatternsForClient } from './onboarding';
import type { ClientId, Settings } from './types';

export const CLIENT_INITIATOR_DOMAINS: Readonly<Record<ClientId, readonly string[]>> = {
  gmail: ['mail.google.com'],
  outlook: ['outlook.live.com'],
  office365: ['outlook.office.com', 'outlook.office365.com'],
  superhuman: ['mail.superhuman.com'],
  yahoo: ['mail.yahoo.com'],
  protonmail: ['mail.proton.me'],
};

export function enabledInitiatorDomains(settings: Settings): string[] {
  return (Object.keys(CLIENT_INITIATOR_DOMAINS) as ClientId[])
    .filter((client) => settings.clients[client])
    .flatMap((client) => CLIENT_INITIATOR_DOMAINS[client]);
}

/**
 * Sync storage expresses intent, not host authority. Another Chrome profile
 * can receive `clients.gmail=true` through sync without ever granting Gmail,
 * so every network owner must scope its rules to live optional permissions.
 */
export async function scopeClientsToGrantedHosts(settings: Settings): Promise<Settings> {
  const permissions = typeof chrome !== 'undefined' ? chrome.permissions : undefined;
  const contains = permissions?.contains;
  const clients = { ...settings.clients };

  if (!permissions || typeof contains !== 'function') {
    for (const client of Object.keys(clients) as ClientId[]) clients[client] = false;
    return { ...settings, clients };
  }

  for (const client of Object.keys(clients) as ClientId[]) {
    if (!clients[client]) continue;
    const origins = hostPatternsForClient(client);
    try {
      clients[client] = origins.length > 0 && Boolean(await permissions.contains({ origins }));
    } catch {
      clients[client] = false;
    }
  }

  return { ...settings, clients };
}
