/**
 * Badge logic — reflect "setup incomplete" state in the toolbar action.
 *
 * Shows an amber "!" badge when no email client is enabled so users who
 * closed onboarding early have an obvious re-entry point.
 */

import type { Settings } from './types';
import { t } from '../utils/i18n';
import { hasAnyActiveClient } from './onboarding';

const BADGE_AMBER = '#f59e0b';
const DEFAULT_TITLE = 'Mailshade (Alt+M)';

export function hasAnyClientEnabled(settings: Settings): boolean {
  return Object.values(settings.clients).some(Boolean);
}

/**
 * Apply badge text + color + title to chrome.action based on whether at
 * least one mail client is enabled.  Safe to call from the service worker
 * (chrome.action is always available in MV3).
 */
let badgeUpdateVersion = 0;

export async function applyBadgeForSettings(settings: Settings): Promise<void> {
  badgeUpdateVersion += 1;
  const updateVersion = badgeUpdateVersion;
  const anyEnabled = await hasAnyActiveClient(settings);
  if (updateVersion !== badgeUpdateVersion) return;

  if (anyEnabled) {
    chrome.action.setBadgeText({ text: '' });
    chrome.action.setTitle({ title: DEFAULT_TITLE });
  } else {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: BADGE_AMBER });
    try {
      chrome.action.setTitle({ title: t('badge_setup_incomplete_title') });
    } catch {
      // i18n unavailable in tests — use literal fallback
      chrome.action.setTitle({ title: 'Mailshade — setup incomplete. Click to set up.' });
    }
  }
}
