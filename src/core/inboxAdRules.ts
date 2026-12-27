/**
 * Mailshade Shield network-only ad blocking for explicitly enabled webmail.
 *
 * Each client owns a packaged static ruleset with its initiator domains baked
 * into every rule. Keeping one ruleset per client lets the background enable
 * exactly the clients that also have a live optional host grant, without
 * consuming Chrome 119's small dynamic-rule budget or broadening permissions.
 */

import { scopeClientsToGrantedHosts } from './clientScope';
import type { ClientId, Settings } from './types';

export const INBOX_AD_RULESET_BY_CLIENT: Readonly<Record<ClientId, string>> = {
  gmail: 'inbox-ads-gmail',
  outlook: 'inbox-ads-outlook',
  office365: 'inbox-ads-office365',
  superhuman: 'inbox-ads-superhuman',
  yahoo: 'inbox-ads-yahoo',
  protonmail: 'inbox-ads-protonmail',
};

export const INBOX_AD_RULESET_IDS = Object.freeze(Object.values(INBOX_AD_RULESET_BY_CLIENT));

interface DNRApi {
  getEnabledRulesets(): Promise<string[]>;
  updateEnabledRulesets(options: {
    enableRulesetIds?: string[];
    disableRulesetIds?: string[];
  }): Promise<void>;
}

let syncQueue: Promise<void> = Promise.resolve();

function getDNR(): DNRApi {
  const dnr = (globalThis as { chrome?: { declarativeNetRequest?: DNRApi } }).chrome
    ?.declarativeNetRequest;
  if (
    !dnr ||
    typeof dnr.getEnabledRulesets !== 'function' ||
    typeof dnr.updateEnabledRulesets !== 'function'
  ) {
    throw new Error('chrome.declarativeNetRequest ruleset API unavailable');
  }
  return dnr;
}

/** Pure selection after the caller has constrained clients to live grants. */
export function desiredInboxAdRulesetIds(settings: Settings): string[] {
  if (settings.adBlockingMode !== 'webmail') return [];
  return (Object.keys(INBOX_AD_RULESET_BY_CLIENT) as ClientId[])
    .filter((client) => settings.clients[client])
    .map((client) => INBOX_AD_RULESET_BY_CLIENT[client]);
}

async function disableOwnedRulesetsBestEffort(dnr: DNRApi, enabled: readonly string[]) {
  const owned = enabled.filter((id) => INBOX_AD_RULESET_IDS.includes(id));
  if (owned.length === 0) return;
  await dnr.updateEnabledRulesets({ disableRulesetIds: owned });
}

async function disableAllOwnedRulesetsBestEffort(dnr: DNRApi): Promise<void> {
  await dnr.updateEnabledRulesets({ disableRulesetIds: [...INBOX_AD_RULESET_IDS] });
}

async function syncInboxAdRulesOnce(settings: Settings): Promise<void> {
  const dnr = getDNR();
  let current: string[];
  try {
    current = await dnr.getEnabledRulesets();
  } catch (error) {
    // A failed read cannot prove which persisted static rulesets are active.
    // Disable every Shield-owned id directly so an old ad block never survives
    // an Off toggle or permission removal merely because inspection failed.
    await disableAllOwnedRulesetsBestEffort(dnr).catch(() => undefined);
    throw error;
  }
  const currentOwned = new Set(current.filter((id) => INBOX_AD_RULESET_IDS.includes(id)));

  let desired: string[];
  try {
    const permissionScoped = await scopeClientsToGrantedHosts(settings);
    desired = desiredInboxAdRulesetIds(permissionScoped);
  } catch (error) {
    // Unknown permission state is a no-op product surface: remove every ad
    // ruleset while leaving tracker DNR and content scripts untouched.
    await disableOwnedRulesetsBestEffort(dnr, [...currentOwned]);
    throw error;
  }

  const desiredSet = new Set(desired);
  const enableRulesetIds = desired.filter((id) => !currentOwned.has(id));
  const disableRulesetIds = [...currentOwned].filter((id) => !desiredSet.has(id));
  if (enableRulesetIds.length === 0 && disableRulesetIds.length === 0) return;

  try {
    await dnr.updateEnabledRulesets({ enableRulesetIds, disableRulesetIds });
  } catch (error) {
    // Fail open for advertising if Chrome rejects an update. A second,
    // best-effort call clears only Shield-owned rulesets and never touches the
    // tracker templates or dynamic tracker rules.
    const possiblyEnabled = [...new Set([...currentOwned, ...enableRulesetIds])];
    await disableOwnedRulesetsBestEffort(dnr, possiblyEnabled).catch(() => undefined);
    throw error;
  }
}

/** Serialize toggles and permission changes without poisoning later syncs. */
export function syncInboxAdRules(settings: Settings): Promise<void> {
  const next = syncQueue.then(() => syncInboxAdRulesOnce(settings));
  syncQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function _resetInboxAdRulesForTests(): void {
  syncQueue = Promise.resolve();
}
