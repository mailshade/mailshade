/**
 * Onboarding state wrapper around chrome.storage.local.
 *
 * Kept out of `Settings` so the onboarding flow can finalise independently
 * of the synced settings record (which lives in chrome.storage.sync). The
 * `mailshade.onboarding` key stores `{ firstRunCompletedAt, selectedClients }`
 * — the value `firstRunCompletedAt > 0` is the post-onboarding sentinel the
 * options/popup pages will eventually key off.
 *
 * Spec — docs/02-screens-ui.md §6 / phase1-w3-t4.
 */

import { getLicense } from './license';
import type { ClientId, LicenseState, Settings } from './types';

const STORAGE_KEY = 'mailshade.onboarding';

export interface OnboardingState {
  firstRunCompletedAt: number;
  selectedClients: ClientId[];
}

export const DEFAULT_ONBOARDING_STATE: OnboardingState = {
  firstRunCompletedAt: 0,
  selectedClients: [],
};

const CLIENT_HOST_PATTERNS: Record<ClientId, string[]> = {
  gmail: ['https://mail.google.com/*'],
  outlook: ['https://outlook.live.com/*'],
  office365: ['https://outlook.office.com/*', 'https://outlook.office365.com/*'],
  superhuman: ['https://mail.superhuman.com/*'],
  yahoo: ['https://mail.yahoo.com/*'],
  protonmail: ['https://mail.proton.me/*'],
};

export function hostPatternsForClient(client: ClientId): string[] {
  return CLIENT_HOST_PATTERNS[client] ?? [];
}

function getLocalStorage(): chrome.storage.StorageArea | undefined {
  if (typeof chrome === 'undefined') return undefined;
  return chrome.storage?.local;
}

export async function getOnboardingState(): Promise<OnboardingState> {
  const storage = getLocalStorage();
  if (!storage) return { ...DEFAULT_ONBOARDING_STATE, selectedClients: [] };
  const result = await storage.get(STORAGE_KEY);
  const stored = result?.[STORAGE_KEY] as Partial<OnboardingState> | undefined;
  if (!stored) return { ...DEFAULT_ONBOARDING_STATE, selectedClients: [] };
  return {
    firstRunCompletedAt:
      typeof stored.firstRunCompletedAt === 'number' ? stored.firstRunCompletedAt : 0,
    selectedClients: Array.isArray(stored.selectedClients) ? [...stored.selectedClients] : [],
  };
}

export async function markFirstRunComplete(
  selectedClients: ClientId[],
  now: number = Date.now(),
): Promise<OnboardingState> {
  const next: OnboardingState = {
    firstRunCompletedAt: now,
    selectedClients: [...selectedClients],
  };
  const storage = getLocalStorage();
  if (storage) await storage.set({ [STORAGE_KEY]: next });
  return next;
}

export async function resetOnboardingState(): Promise<OnboardingState> {
  const fresh: OnboardingState = { ...DEFAULT_ONBOARDING_STATE, selectedClients: [] };
  const storage = getLocalStorage();
  if (storage) await storage.set({ [STORAGE_KEY]: fresh });
  return fresh;
}

export interface OnboardingCompletionResult {
  onboarding: OnboardingState;
  license: LicenseState;
}

function isOnboardingCompletionResult(value: unknown): value is OnboardingCompletionResult {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<OnboardingCompletionResult>;
  return (
    typeof candidate.onboarding?.firstRunCompletedAt === 'number' &&
    Array.isArray(candidate.onboarding.selectedClients) &&
    typeof candidate.license?.installedAt === 'number' &&
    typeof candidate.license.trialEndsAt === 'number'
  );
}

/**
 * Complete onboarding in the background's data-mutation barrier. The direct
 * fallback is limited to unit/non-extension environments without messaging.
 */
export async function requestOnboardingCompletion(
  selectedClients: ClientId[],
): Promise<OnboardingCompletionResult> {
  const runtime =
    typeof chrome === 'undefined'
      ? undefined
      : (
          chrome as unknown as {
            runtime?: {
              lastError?: { message?: string };
              sendMessage?: (
                message: unknown,
                callback?: (response: unknown) => void,
              ) => void | Promise<unknown>;
            };
          }
        ).runtime;
  if (!runtime?.sendMessage) {
    const onboarding = await markFirstRunComplete(selectedClients);
    const license = await getLicense();
    return { onboarding, license };
  }

  return new Promise<OnboardingCompletionResult>((resolve, reject) => {
    let settled = false;
    const accept = (response: unknown) => {
      if (settled) return;
      if (!isOnboardingCompletionResult(response)) {
        settled = true;
        reject(new Error('invalid-onboarding-completion-response'));
        return;
      }
      settled = true;
      resolve(response);
    };

    try {
      const pending = runtime.sendMessage!(
        { type: 'onboarding:complete', selectedClients },
        (response) => {
          if (settled) return;
          const message = runtime.lastError?.message;
          if (message) {
            settled = true;
            reject(new Error(message));
            return;
          }
          accept(response);
        },
      );
      if (pending) {
        void pending.then(accept, (error: unknown) => {
          if (settled) return;
          settled = true;
          reject(error);
        });
      }
    } catch (error) {
      settled = true;
      reject(error);
    }
  });
}

interface PermissionsLike {
  request: (
    opts: { origins?: string[]; permissions?: string[] },
    cb?: (granted: boolean) => void,
  ) => void | Promise<boolean>;
  remove?: (
    opts: { origins?: string[]; permissions?: string[] },
    cb?: (removed: boolean) => void,
  ) => void | Promise<boolean>;
  contains?: (
    opts: { origins?: string[]; permissions?: string[] },
    cb?: (granted: boolean) => void,
  ) => void | Promise<boolean>;
}

/**
 * Best-effort wrapper around chrome.permissions.request. Returns the same
 * boolean Chrome resolves with (granted/denied). Returns `false` when
 * chrome.permissions is unavailable (test harness, non-Chromium build).
 */
export async function requestClientPermission(client: ClientId): Promise<boolean> {
  return requestClientsPermissions([client]);
}

/** Live profile-local host grant; never inferred from synced settings. */
export async function hasClientPermission(client: ClientId): Promise<boolean> {
  const api =
    typeof chrome !== 'undefined'
      ? (chrome as unknown as { permissions?: PermissionsLike }).permissions
      : undefined;
  if (!api) return false;
  const origins = hostPatternsForClient(client);
  return origins.length > 0 && containsPermission(api, { origins });
}

export interface ClientPermissionSnapshot {
  grantedOrigins: string[];
}

/**
 * Capture the exact permission state before a user-gesture request. Callers
 * can restore this snapshot if the corresponding settings write fails,
 * without revoking access that existed before the click.
 */
export async function snapshotClientPermission(
  client: ClientId,
): Promise<ClientPermissionSnapshot> {
  const api =
    typeof chrome !== 'undefined'
      ? (chrome as unknown as { permissions?: PermissionsLike }).permissions
      : undefined;
  const origins = hostPatternsForClient(client);
  if (!api) {
    return { grantedOrigins: [] };
  }
  const originEntries = await Promise.all(
    origins.map(
      async (origin) => [origin, await containsPermission(api, { origins: [origin] })] as const,
    ),
  );
  return {
    grantedOrigins: originEntries.filter(([, granted]) => granted).map(([origin]) => origin),
  };
}

/**
 * Remove only permission components acquired after `snapshot` was taken.
 * This is intentionally separate from removeClientPermission(), whose
 * disable-client semantics remove the selected client's host access.
 */
export async function restoreClientPermission(
  client: ClientId,
  snapshot: ClientPermissionSnapshot,
): Promise<boolean> {
  const api =
    typeof chrome !== 'undefined'
      ? (chrome as unknown as { permissions?: PermissionsLike }).permissions
      : undefined;
  if (!api || typeof api.remove !== 'function') return false;

  const previouslyGrantedOrigins = new Set(snapshot.grantedOrigins);
  const origins = hostPatternsForClient(client).filter(
    (origin) => !previouslyGrantedOrigins.has(origin),
  );
  if (origins.length === 0) return true;
  return invokePermissionMethod(api.remove.bind(api), { origins });
}

/** True only when at least one synced client intent also has a local host grant. */
export async function hasAnyActiveClient(settings: Settings): Promise<boolean> {
  const enabled = (Object.keys(settings.clients) as ClientId[]).filter(
    (client) => settings.clients[client],
  );
  const grants = await Promise.all(enabled.map(hasClientPermission));
  return grants.some(Boolean);
}

/**
 * Request every selected inbox origin in one user-gesture-bound Chrome call.
 * Chrome treats the prompt atomically, so the returned client set is either
 * the full selection or empty; no later request depends on a consumed gesture.
 */
export async function requestClientsPermissions(clients: readonly ClientId[]): Promise<boolean> {
  const api =
    typeof chrome !== 'undefined'
      ? (chrome as unknown as { permissions?: PermissionsLike }).permissions
      : undefined;
  if (!api) return false;
  const uniqueClients = [...new Set(clients)];
  const origins = [...new Set(uniqueClients.flatMap(hostPatternsForClient))];
  if (origins.length === 0) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const ret = api.request({ origins }, (granted: boolean) => resolve(Boolean(granted)));
      // If the host returns a Promise (MV3 promise form), forward its
      // resolution — Chrome's typings overload both signatures.
      if (ret && typeof (ret as Promise<boolean>).then === 'function') {
        (ret as Promise<boolean>).then(
          (granted) => resolve(Boolean(granted)),
          () => resolve(false),
        );
      }
    } catch {
      resolve(false);
    }
  });
}

export async function removeClientPermission(client: ClientId): Promise<boolean> {
  const api =
    typeof chrome !== 'undefined'
      ? (chrome as unknown as { permissions?: PermissionsLike }).permissions
      : undefined;
  if (!api || typeof api.remove !== 'function') return false;
  const remove = api.remove;
  const origins = hostPatternsForClient(client);
  if (origins.length === 0) return false;
  return invokePermissionMethod(remove.bind(api), { origins });
}

function invokePermissionMethod(
  method: PermissionsLike['request'],
  options: { origins?: string[]; permissions?: string[] },
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      const ret = method(options, (result: boolean) => resolve(Boolean(result)));
      if (ret && typeof (ret as Promise<boolean>).then === 'function') {
        (ret as Promise<boolean>).then(
          (result) => resolve(Boolean(result)),
          () => resolve(false),
        );
      }
    } catch {
      resolve(false);
    }
  });
}

async function containsPermission(
  api: PermissionsLike,
  options: { origins?: string[]; permissions?: string[] },
): Promise<boolean> {
  if (typeof api.contains !== 'function') return false;
  return invokePermissionMethod(api.contains.bind(api), options);
}
