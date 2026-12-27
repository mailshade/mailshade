/**
 * Local-only Chrome Web Store review-prompt state and eligibility.
 *
 * A confirmed tracker found in the local inbox history qualifies the user.
 * The existing eligibility marker survives routine history retention.
 */

import { db } from './db';
import { getStoredLicense } from './license';
import { SerialOperationCoordinator } from './serialOperationCoordinator';
import { isConfirmedTrackerEvent } from './types';

export const REVIEW_PROMPT_STORAGE_KEY = 'mailshade.reviewPrompt';
export const REVIEW_PROMPT_MAX_IMPRESSIONS = 2;
export const REVIEW_PROMPT_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;

export type ReviewPromptAction = 'later' | 'never' | 'review';

export interface ReviewPromptState {
  eligibleAt?: number;
  impressions: number;
  lastShownAt?: number;
  nextPromptAt?: number;
  dismissedPermanently: boolean;
  reviewOpenedAt?: number;
}

export interface ReviewPromptClaim {
  show: boolean;
}

const DEFAULT_STATE: ReviewPromptState = {
  impressions: 0,
  dismissedPermanently: false,
};

const stateOperations = new SerialOperationCoordinator();

function getLocalStorage(): chrome.storage.StorageArea | undefined {
  if (typeof chrome === 'undefined') return undefined;
  return chrome.storage?.local;
}

function finiteTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function sanitizeState(value: unknown): ReviewPromptState {
  const candidate = value && typeof value === 'object' ? (value as Partial<ReviewPromptState>) : {};
  const impressions =
    typeof candidate.impressions === 'number' && Number.isFinite(candidate.impressions)
      ? Math.max(0, Math.floor(candidate.impressions))
      : 0;

  return {
    impressions,
    dismissedPermanently: candidate.dismissedPermanently === true,
    ...(finiteTimestamp(candidate.eligibleAt) ? { eligibleAt: candidate.eligibleAt } : {}),
    ...(finiteTimestamp(candidate.lastShownAt) ? { lastShownAt: candidate.lastShownAt } : {}),
    ...(finiteTimestamp(candidate.nextPromptAt) ? { nextPromptAt: candidate.nextPromptAt } : {}),
    ...(finiteTimestamp(candidate.reviewOpenedAt)
      ? { reviewOpenedAt: candidate.reviewOpenedAt }
      : {}),
  };
}

async function readState(storage: chrome.storage.StorageArea): Promise<ReviewPromptState> {
  const stored = await storage.get(REVIEW_PROMPT_STORAGE_KEY);
  return sanitizeState(stored?.[REVIEW_PROMPT_STORAGE_KEY]);
}

function writeState(storage: chrome.storage.StorageArea, state: ReviewPromptState): Promise<void> {
  return storage.set({ [REVIEW_PROMPT_STORAGE_KEY]: state });
}

function isSuppressed(state: ReviewPromptState, now: number): boolean {
  return Boolean(
    state.dismissedPermanently ||
    state.reviewOpenedAt ||
    state.impressions >= REVIEW_PROMPT_MAX_IMPRESSIONS ||
    (state.nextPromptAt && state.nextPromptAt > now),
  );
}

function resolveReviewPrompt(now: number, isImpression: boolean): Promise<ReviewPromptClaim> {
  return stateOperations.run(async () => {
    const storage = getLocalStorage();
    if (!storage) return { show: false };

    const state = await readState(storage);
    if (isSuppressed(state, now)) return { show: false };

    let eligibleAt = state.eligibleAt;
    if (!eligibleAt) {
      const license = await getStoredLicense();
      const installedAt = finiteTimestamp(license?.installedAt);
      if (!installedAt || installedAt > now) return { show: false };

      const tracker = await db.events
        .where('timestamp')
        .between(installedAt, now, true, true)
        .and(isConfirmedTrackerEvent)
        .first();
      if (!tracker) return { show: false };
      eligibleAt = now;
    }

    if (!isImpression) return { show: true };

    const next: ReviewPromptState = {
      ...state,
      eligibleAt,
      impressions: state.impressions + 1,
      lastShownAt: now,
      nextPromptAt: now + REVIEW_PROMPT_SNOOZE_MS,
    };
    await writeState(storage, next);
    return { show: true };
  });
}

/** Check eligibility without spending an impression on an offscreen prompt. */
export function checkReviewPrompt(now = Date.now()): Promise<ReviewPromptClaim> {
  return resolveReviewPrompt(now, false);
}

/** Competing visible popups can claim at most one impression per snooze. */
export function claimReviewPrompt(now = Date.now()): Promise<ReviewPromptClaim> {
  return resolveReviewPrompt(now, true);
}

/** Persist the user's explicit choice. All actions are local-only. */
export function recordReviewPromptAction(
  action: ReviewPromptAction,
  now: number = Date.now(),
): Promise<void> {
  return stateOperations.run(async () => {
    const storage = getLocalStorage();
    if (!storage) return;
    const state = await readState(storage);

    if (action === 'review') {
      await writeState(storage, {
        ...state,
        dismissedPermanently: true,
        reviewOpenedAt: now,
      });
      return;
    }
    if (action === 'never') {
      await writeState(storage, { ...state, dismissedPermanently: true });
      return;
    }
    if (action === 'later') {
      await writeState(storage, {
        ...state,
        nextPromptAt: Math.max(state.nextPromptAt ?? 0, now + REVIEW_PROMPT_SNOOZE_MS),
      });
    }
  });
}

/** Exposed for focused state tests and privacy-export diagnostics. */
export async function getReviewPromptState(): Promise<ReviewPromptState> {
  const storage = getLocalStorage();
  return storage ? readState(storage) : { ...DEFAULT_STATE };
}
