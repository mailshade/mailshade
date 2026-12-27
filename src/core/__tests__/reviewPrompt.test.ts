/**
 * Review-prompt eligibility and local-state regression tests.
 * Dexie and the license reader are mocked because happy-dom has no IndexedDB.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BlockedEvent } from '../types';

const mocks = vi.hoisted(() => ({
  getStoredLicense: vi.fn(),
  first: vi.fn(),
  between: vi.fn(),
  where: vi.fn(),
}));

vi.mock('../license', () => ({ getStoredLicense: mocks.getStoredLicense }));
vi.mock('../db', () => ({
  db: {
    events: { where: mocks.where },
  },
}));

import {
  checkReviewPrompt,
  claimReviewPrompt,
  getReviewPromptState,
  recordReviewPromptAction,
  REVIEW_PROMPT_MAX_IMPRESSIONS,
  REVIEW_PROMPT_SNOOZE_MS,
  REVIEW_PROMPT_STORAGE_KEY,
} from '../reviewPrompt';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 6, 20, 12, 0, 0, 0).getTime();

interface FakeStorage {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
}

function makeFakeStorage(): { area: FakeStorage; backing: Map<string, unknown> } {
  const backing = new Map<string, unknown>();
  return {
    backing,
    area: {
      get: vi.fn(async (key) => (backing.has(key) ? { [key]: backing.get(key) } : {})),
      set: vi.fn(async (items) => {
        for (const [key, value] of Object.entries(items)) backing.set(key, value);
      }),
    },
  };
}

type EventEvidence = Pick<BlockedEvent, 'timestamp' | 'type' | 'confidence' | 'evidenceKind'>;
const confirmedPixel: EventEvidence = {
  timestamp: NOW,
  type: 'pixel',
  confidence: 'confirmed',
  evidenceKind: 'known-pixel-endpoint',
};

let local: ReturnType<typeof makeFakeStorage>;
let activity: EventEvidence[];

beforeEach(() => {
  local = makeFakeStorage();
  vi.stubGlobal('chrome', { storage: { local: local.area } });
  mocks.getStoredLicense.mockResolvedValue({
    installedAt: NOW,
    trialEndsAt: NOW + DAY_MS,
  });
  activity = [confirmedPixel];
  mocks.first.mockImplementation(
    async (from: number, to: number, match: (event: EventEvidence) => boolean) =>
      activity.find((event) => event.timestamp >= from && event.timestamp <= to && match(event)),
  );
  mocks.between.mockImplementation((from: number, to: number) => ({
    and: (match: (event: EventEvidence) => boolean) => ({
      first: () => mocks.first(from, to, match),
    }),
  }));
  mocks.where.mockReturnValue({ between: mocks.between });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('evaluates eligibility without changing storage until a visible popup claims it', async () => {
  await expect(checkReviewPrompt(NOW)).resolves.toEqual({ show: true });
  expect(local.area.set).not.toHaveBeenCalled();
  await expect(claimReviewPrompt(NOW + 1)).resolves.toEqual({ show: true });
  await expect(checkReviewPrompt(NOW + 2)).resolves.toEqual({ show: false });
});

describe('claimReviewPrompt', () => {
  it.each([undefined, NOW + 1])(
    'skips activity for an invalid install timestamp (%s)',
    async (installedAt) => {
      mocks.getStoredLicense.mockResolvedValue({ installedAt });
      await expect(claimReviewPrompt(NOW)).resolves.toEqual({ show: false });
      expect(mocks.first).not.toHaveBeenCalled();
    },
  );

  it('ignores suspected, legacy, mismatched, pre-install and future events', async () => {
    activity = [
      { ...confirmedPixel, confidence: 'suspected', evidenceKind: 'heuristic-pixel' },
      { timestamp: NOW, type: 'pixel' },
      { ...confirmedPixel, type: 'link' },
      { ...confirmedPixel, timestamp: NOW - 1 },
      { ...confirmedPixel, timestamp: NOW + 1 },
    ];
    await expect(claimReviewPrompt(NOW)).resolves.toEqual({ show: false });
    expect(local.area.set).not.toHaveBeenCalled();
  });

  it('qualifies on the first known link detected on install day', async () => {
    activity = [{ ...confirmedPixel, type: 'link', evidenceKind: 'known-link-redirect' }];
    await expect(claimReviewPrompt(NOW)).resolves.toEqual({ show: true });
    expect(mocks.first).toHaveBeenCalledOnce();
  });

  it('claims and persists the first eligible impression before returning', async () => {
    await expect(claimReviewPrompt(NOW)).resolves.toEqual({ show: true });
    await expect(getReviewPromptState()).resolves.toMatchObject({
      eligibleAt: NOW,
      impressions: 1,
      lastShownAt: NOW,
      nextPromptAt: NOW + REVIEW_PROMPT_SNOOZE_MS,
      dismissedPermanently: false,
    });
  });

  it('allows only one of two simultaneous claims to show', async () => {
    const claims = await Promise.all([claimReviewPrompt(NOW), claimReviewPrompt(NOW)]);
    expect(claims).toEqual([{ show: true }, { show: false }]);
    expect((await getReviewPromptState()).impressions).toBe(1);
  });

  it('uses cached eligibility after the 14-day snooze and stops at the lifetime cap', async () => {
    await expect(claimReviewPrompt(NOW)).resolves.toEqual({ show: true });
    mocks.getStoredLicense.mockClear();
    mocks.first.mockClear();

    await expect(claimReviewPrompt(NOW + REVIEW_PROMPT_SNOOZE_MS - 1)).resolves.toEqual({
      show: false,
    });
    await expect(claimReviewPrompt(NOW + REVIEW_PROMPT_SNOOZE_MS)).resolves.toEqual({ show: true });
    await expect(claimReviewPrompt(NOW + 2 * REVIEW_PROMPT_SNOOZE_MS)).resolves.toEqual({
      show: false,
    });
    expect((await getReviewPromptState()).impressions).toBe(REVIEW_PROMPT_MAX_IMPRESSIONS);
    expect(mocks.getStoredLicense).not.toHaveBeenCalled();
    expect(mocks.first).not.toHaveBeenCalled();
  });

  it('fails closed when local storage is unavailable', async () => {
    vi.stubGlobal('chrome', undefined);
    await expect(claimReviewPrompt(NOW)).resolves.toEqual({ show: false });
  });
});

describe('recordReviewPromptAction', () => {
  it('extends the cooldown when the user chooses Not now', async () => {
    await claimReviewPrompt(NOW);
    await recordReviewPromptAction('later', NOW + DAY_MS);
    expect((await getReviewPromptState()).nextPromptAt).toBe(
      NOW + DAY_MS + REVIEW_PROMPT_SNOOZE_MS,
    );
  });

  it('permanently suppresses the prompt when requested', async () => {
    await claimReviewPrompt(NOW);
    await recordReviewPromptAction('never', NOW + 1);
    expect(await getReviewPromptState()).toMatchObject({ dismissedPermanently: true });
    await expect(claimReviewPrompt(NOW + REVIEW_PROMPT_SNOOZE_MS)).resolves.toEqual({
      show: false,
    });
  });

  it('records opening the review page as a terminal state', async () => {
    await claimReviewPrompt(NOW);
    await recordReviewPromptAction('review', NOW + 123);
    expect(await getReviewPromptState()).toMatchObject({
      dismissedPermanently: true,
      reviewOpenedAt: NOW + 123,
    });
  });

  it('sanitizes malformed stored state instead of trusting it', async () => {
    local.backing.set(REVIEW_PROMPT_STORAGE_KEY, {
      eligibleAt: NOW,
      impressions: -4.8,
      dismissedPermanently: 'yes',
      nextPromptAt: Number.NaN,
    });

    await expect(claimReviewPrompt(NOW)).resolves.toEqual({ show: true });
    expect(await getReviewPromptState()).toMatchObject({
      eligibleAt: NOW,
      impressions: 1,
      dismissedPermanently: false,
    });
  });
});
