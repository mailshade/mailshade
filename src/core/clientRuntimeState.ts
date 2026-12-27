/**
 * Atomic fail-closed synchronization of client runtime controls.
 *
 * Network blocking must be ready before a content runtime can claim a tracker
 * was blocked. If any phase fails, both dynamic registrations and DNR rules
 * are rolled back and every open content runtime is torn down.
 */

import { syncBlockingRules } from './blockEngine';
import { syncContentScriptRegistrations } from './contentScripts';
import { injectIntoOpenTabs, teardownInactiveContentScripts } from './tabInjector';
import type { ClientId, Settings } from './types';

export interface ClientRuntimeStateDependencies {
  syncRules(settings: Settings): Promise<void>;
  syncRegistrations(settings: Settings): Promise<unknown>;
  teardownInactive(settings: Settings): Promise<void>;
  injectActive(settings: Settings): Promise<void>;
}

const DEFAULT_DEPENDENCIES: ClientRuntimeStateDependencies = {
  syncRules: syncBlockingRules,
  syncRegistrations: syncContentScriptRegistrations,
  teardownInactive: teardownInactiveContentScripts,
  injectActive: injectIntoOpenTabs,
};

export async function applyClientRuntimeState(
  settings: Settings,
  dependencies: ClientRuntimeStateDependencies = DEFAULT_DEPENDENCIES,
): Promise<void> {
  await dependencies.teardownInactive(settings);
  try {
    // Register only after DNR is active. A content script must never report a
    // DOM tracker as blocked while its corresponding network rule failed.
    await dependencies.syncRules(settings);
    await dependencies.syncRegistrations(settings);
    // A document can start between the first teardown and registration
    // removal. Teardown once more after the registry is final so a just-created
    // disabled runtime cannot survive in the current page.
    await dependencies.teardownInactive(settings);
    await dependencies.injectActive(settings);
  } catch (error) {
    const inactive = withAllClientsDisabled(settings);
    await Promise.allSettled([
      dependencies.syncRegistrations(inactive),
      dependencies.syncRules(inactive),
    ]);
    await dependencies.teardownInactive(inactive);
    throw error;
  }
}

function withAllClientsDisabled(settings: Settings): Settings {
  const clients = { ...settings.clients };
  for (const client of Object.keys(clients) as ClientId[]) clients[client] = false;
  return { ...settings, clients };
}
