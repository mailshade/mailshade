/**
 * Keep synced client intent separate from profile-local host grants.
 *
 * chrome.storage.sync can travel between devices; chrome.permissions cannot.
 * Copying local permission state into settings.clients causes profiles to
 * toggle one another and can even revive an explicitly disabled client. Live
 * grants are therefore gates in contentScripts/blockEngine/tabInjector only.
 */

import { getSettings } from './settings';
import type { Settings } from './types';

/**
 * Return the user's synced enablement intent without mutating it from a local
 * grant snapshot. The legacy name is retained for call-site compatibility.
 */
export async function reconcilePermissionsAndSettings(): Promise<Settings> {
  return getSettings();
}
