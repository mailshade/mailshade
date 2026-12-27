import { INBOX_AD_RULESET_BY_CLIENT, INBOX_AD_RULESET_IDS } from '../../core/inboxAdRules';
import { hostPatternsForClient } from '../../core/onboarding';
import type { ActiveTabHealth } from '../../core/tabHealthProtocol';
import type { Settings } from '../../core/types';

export type ShieldStatus =
  | 'checking'
  | 'off'
  | 'enabled'
  | 'inactive'
  | 'other-tab'
  | 'unavailable';

/** Read-only status: a synced preference or a healthy content script is not a DNR grant. */
export async function readShieldStatus(
  settings: Settings | null,
  health: ActiveTabHealth | null,
): Promise<ShieldStatus> {
  if (!settings) return 'checking';
  try {
    const rulesets = await chrome.declarativeNetRequest.getEnabledRulesets();
    if (settings.adBlockingMode === 'off') {
      // Settings can be saved before Chrome completes (or rejects) disabling
      // the rules. Never present user intent as a verified network state.
      return rulesets.some((id) => INBOX_AD_RULESET_IDS.includes(id)) ? 'unavailable' : 'off';
    }
    if (!health) return 'checking';
    if (health.state === 'unsupported') return 'other-tab';
    if (health.state === 'unavailable') return 'unavailable';
    const active = rulesets.includes(INBOX_AD_RULESET_BY_CLIENT[health.client]);
    if (
      health.state === 'disabled' ||
      health.state === 'permission-required' ||
      !settings.clients[health.client]
    ) {
      return active ? 'unavailable' : 'inactive';
    }
    const granted = await chrome.permissions.contains({
      origins: hostPatternsForClient(health.client),
    });
    if (!granted) return active ? 'unavailable' : 'inactive';
    return active ? 'enabled' : 'inactive';
  } catch {
    return 'unavailable';
  }
}
