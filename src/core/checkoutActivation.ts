import { isCheckoutSuccessUrl } from './checkoutSuccessBridge';

export type CheckoutPlanId = 'founders' | 'lifetime' | 'annual' | 'monthly';
export type CheckoutProvider = 'polar' | 'lemonsqueezy';
export type CheckoutTabAction = 'focus' | 'reopen';
export interface CheckoutTabChoice {
  checkoutId: string;
  tabId: number;
  action: CheckoutTabAction;
}
export type CheckoutResume = CheckoutTabChoice | { checkoutId: string; action?: never };
type CheckoutTabResult =
  | { tabStatus: 'opened' | 'focused' }
  | { tabStatus: 'choose'; tabId: number };

export const CHECKOUT_ACTIVATION_STORAGE_KEY = 'mailshade.pendingCheckoutActivation';
export const CHECKOUT_ACTIVATION_TTL_MS = 48 * 60 * 60 * 1000;
export const CHECKOUT_ATTEMPTS_STORAGE_KEY = 'mailshade.checkoutAttempts';

export interface PendingCheckoutActivation {
  activationToken: string;
  checkoutId?: string;
  plan?: CheckoutPlanId;
  provider?: CheckoutProvider;
  createdAt: number;
}

interface CheckoutAttempt extends PendingCheckoutActivation {
  plan: CheckoutPlanId;
  provider: CheckoutProvider;
  superseded?: true;
  quoteRejected?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPendingCheckoutActivation(value: unknown): value is PendingCheckoutActivation {
  if (!isRecord(value)) return false;
  if (typeof value.activationToken !== 'string' || value.activationToken.length === 0) {
    return false;
  }
  if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt)) return false;
  if (value.checkoutId !== undefined && typeof value.checkoutId !== 'string') return false;
  if (
    value.provider !== undefined &&
    value.provider !== 'polar' &&
    value.provider !== 'lemonsqueezy'
  ) {
    return false;
  }
  if (
    value.plan !== undefined &&
    value.plan !== 'founders' &&
    value.plan !== 'lifetime' &&
    value.plan !== 'annual' &&
    value.plan !== 'monthly'
  ) {
    return false;
  }
  return true;
}

export function createCheckoutActivationToken(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(36);
    cryptoApi.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random()
    .toString(36)
    .slice(2)}`;
}

async function checkoutAttempts(now = Date.now()): Promise<CheckoutAttempt[]> {
  const stored = (await chrome.storage.local.get(CHECKOUT_ATTEMPTS_STORAGE_KEY))[
    CHECKOUT_ATTEMPTS_STORAGE_KEY
  ];
  if (!Array.isArray(stored)) return [];
  return stored.filter(
    (entry): entry is CheckoutAttempt =>
      isPendingCheckoutActivation(entry) &&
      entry.plan !== undefined &&
      entry.provider !== undefined &&
      now - entry.createdAt < CHECKOUT_ACTIVATION_TTL_MS,
  );
}

/** These operations run on the background checkout coordinator shared by all tabs. */
export async function getOrStartCheckoutAttempt(
  plan: CheckoutPlanId,
  provider: CheckoutProvider,
): Promise<{ attempt: CheckoutAttempt; retry: boolean }> {
  const now = Date.now();
  const attempts = await checkoutAttempts(now);
  const existing = attempts.find((attempt) => attempt.plan === plan && !attempt.superseded);
  if (existing) return { attempt: existing, retry: true };
  const attempt = {
    plan,
    provider,
    activationToken: createCheckoutActivationToken(),
    createdAt: now,
  };
  await chrome.storage.local.set({ [CHECKOUT_ATTEMPTS_STORAGE_KEY]: [...attempts, attempt] });
  return { attempt, retry: false };
}

export async function saveCheckoutAttempt(attempt: CheckoutAttempt): Promise<void> {
  const attempts = await checkoutAttempts();
  await chrome.storage.local.set({
    [CHECKOUT_ATTEMPTS_STORAGE_KEY]: attempts.map((entry) =>
      entry.activationToken === attempt.activationToken ? attempt : entry,
    ),
  });
}

export async function findCheckoutAttempt(
  checkoutId: string,
): Promise<CheckoutAttempt | undefined> {
  return (await checkoutAttempts()).find((attempt) => attempt.checkoutId === checkoutId);
}

export async function getIssuedCheckoutIds(): Promise<Partial<Record<CheckoutPlanId, string>>> {
  const ids: Partial<Record<CheckoutPlanId, string>> = {};
  for (const attempt of await checkoutAttempts()) {
    if (attempt.checkoutId && !attempt.superseded) ids[attempt.plan] = attempt.checkoutId;
  }
  return ids;
}

export async function clearCheckoutAttempt(token: string): Promise<void> {
  const attempts = await checkoutAttempts();
  await chrome.storage.local.set({
    [CHECKOUT_ATTEMPTS_STORAGE_KEY]: attempts.filter(
      (attempt) => attempt.activationToken !== token,
    ),
  });
}

/** Track only tabs opened by Mailshade, without access to their browsing URLs. */
export async function openCheckoutTab(
  plan: CheckoutPlanId,
  checkoutId: string | undefined,
  url: string,
  completion = false,
  choice?: CheckoutTabChoice,
): Promise<CheckoutTabResult> {
  const session = chrome.storage.session;
  if (!checkoutId || !session) {
    await chrome.tabs.create({ url });
    return { tabStatus: 'opened' };
  }

  const key = `mailshade.checkoutTab.${plan}`;
  const previous: unknown = (await session.get(key))[key];
  if (
    isRecord(previous) &&
    previous.checkoutId === checkoutId &&
    typeof previous.tabId === 'number'
  ) {
    const tab = await chrome.tabs.get(previous.tabId).catch(() => undefined);
    if (tab) {
      const action = choice?.tabId === previous.tabId ? choice.action : undefined;
      const completionVisible =
        tab.url &&
        isCheckoutSuccessUrl(tab.url) &&
        new URL(tab.url).searchParams.get('checkout_id') === checkoutId;
      const focus =
        completionVisible ||
        (completion
          ? previous.completion === true && tab.status === 'loading'
          : tab.url === url || action === 'focus');
      if (focus) {
        await chrome.tabs.update(previous.tabId, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        return { tabStatus: 'focused' };
      }
      // Hidden tab URLs cannot distinguish a live checkout from a different page.
      // Let the user choose without silently refocusing that page or opening a second payment tab.
      if (!completion && action !== 'reopen') return { tabStatus: 'choose', tabId: previous.tabId };
    }
  }

  const tab = await chrome.tabs.create({ url });
  if (tab.id !== undefined) await session.set({ [key]: { checkoutId, tabId: tab.id, completion } });
  return { tabStatus: 'opened' };
}

export async function savePendingCheckoutActivation(
  pending: PendingCheckoutActivation,
): Promise<void> {
  await chrome.storage.local.set({ [CHECKOUT_ACTIVATION_STORAGE_KEY]: pending });
}

export async function loadPendingCheckoutActivation(
  now: number = Date.now(),
): Promise<PendingCheckoutActivation | null> {
  const data = await chrome.storage.local.get(CHECKOUT_ACTIVATION_STORAGE_KEY);
  const pending = data[CHECKOUT_ACTIVATION_STORAGE_KEY];
  if (!isPendingCheckoutActivation(pending)) return null;
  if (now - pending.createdAt > CHECKOUT_ACTIVATION_TTL_MS) {
    await clearPendingCheckoutActivation(pending);
    return null;
  }
  return pending;
}

function isSamePendingCheckout(
  current: PendingCheckoutActivation,
  expected: PendingCheckoutActivation,
): boolean {
  return (
    current.activationToken === expected.activationToken &&
    current.checkoutId === expected.checkoutId &&
    current.plan === expected.plan &&
    current.provider === expected.provider &&
    current.createdAt === expected.createdAt
  );
}

/**
 * Remove the pending checkout only when it is still the operation the caller
 * observed. The expected-value guard prevents a late activation/failure from
 * deleting a newer checkout saved by another extension surface.
 *
 * Background checkout operations are also serialized, which closes the small
 * read/remove gap that chrome.storage.local cannot make transactional.
 */
export async function clearPendingCheckoutActivation(
  expected?: PendingCheckoutActivation,
): Promise<void> {
  if (expected) {
    const data = await chrome.storage.local.get(CHECKOUT_ACTIVATION_STORAGE_KEY);
    const current = data[CHECKOUT_ACTIVATION_STORAGE_KEY];
    if (!isPendingCheckoutActivation(current) || !isSamePendingCheckout(current, expected)) {
      return;
    }
  }
  await chrome.storage.local.remove(CHECKOUT_ACTIVATION_STORAGE_KEY);
}

export function pendingMatchesCheckout(
  pending: PendingCheckoutActivation,
  checkoutId: string,
): boolean {
  return !pending.checkoutId || pending.checkoutId === checkoutId;
}
