/**
 * Early content-runtime recovery for already-open supported inboxes.
 *
 * Persistent dynamic registrations at `document_start` are the only safe way
 * to arm the Window-capture link interceptor before page scripts. Executing a
 * content bundle in an already-loaded document cannot provide that ordering,
 * so catch-up and popup repair never use `scripting.executeScript`. They probe
 * the exact top-frame runtime and, when it is missing, reload that matching tab
 * once so Chrome can apply the persistent registration at document_start.
 */

import {
  CONTENT_SCRIPT_DEFINITIONS,
  settingsEnableContentScript,
  type ContentScriptDefinition,
} from './contentScripts';
import { getSettings } from './settings';
import {
  CONTENT_HEALTH_PROBE_TYPE,
  isContentHealthReady,
  type ContentHealthProbe,
} from './tabHealthProtocol';
import type { Settings } from './types';

const PROBE_TIMEOUT_MS = 750;
const REPAIR_READY_TIMEOUT_MS = 5_000;
const REPAIR_READY_POLL_MS = 100;
const RELOAD_COOLDOWN_MS = 30_000;
const RELOAD_GUARD_STORAGE_PREFIX = 'mailshade.runtime-reload-guard.';

interface ReloadAttempt {
  requestedAt: number;
  url: string;
}

type RuntimeProbeStatus = 'ready' | 'missing' | 'invalid';
type ReloadRequestResult = 'requested' | 'already-requested' | 'failed';

interface ReloadNavigationBarrier {
  promise: Promise<boolean>;
  markRequested(): void;
  cancel(): void;
}

let attached = false;
const reloadAttempts = new Map<number, ReloadAttempt>();
const runtimeOperations = new Set<number>();
let authorizationEpoch = 0;
let authorizationListenersAttached = false;
const authorizationListenerCleanups: Array<() => void> = [];

export function urlMatches(url: string, patterns: string[]): boolean {
  const urlWithoutFragment = url.split('#')[0] ?? url;
  return patterns.some((pattern) => {
    const regex = new RegExp(
      '^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$',
    );
    return regex.test(urlWithoutFragment);
  });
}

/**
 * Verify completed supported documents. A normal registered navigation is
 * already ready; a registration race gets one guarded reload, never a late
 * bundle evaluation.
 */
export function attachTabInjector(): void {
  if (attached) return;
  if (typeof chrome === 'undefined' || !chrome.tabs?.onUpdated) return;
  attached = true;
  ensureAuthorizationEpochListeners();

  chrome.tabs.onUpdated.addListener(async (tabId, change, tab) => {
    if (change.status !== 'complete' || !tab.url) return;

    const definitions = CONTENT_SCRIPT_DEFINITIONS.filter((candidate) =>
      urlMatches(tab.url as string, candidate.matches),
    );
    for (const definition of definitions) {
      if (!(await isDefinitionActive(definition).catch(() => false))) continue;
      // Probe sequentially: runtime recovery is intentionally exclusive per
      // tab, and both the base and opt-in runtime need their own health check.
      await ensureEarlyRuntime(tabId, definition).catch(() => undefined);
    }
  });

  chrome.tabs.onRemoved?.addListener((tabId) => {
    reloadAttempts.delete(tabId);
    void Promise.all(
      CONTENT_SCRIPT_DEFINITIONS.map((definition) =>
        clearPersistedReloadGuard(tabId, definition.id),
      ),
    );
  });
}

/** Reset module state — only for tests. */
export function _resetAttachedForTests(): void {
  attached = false;
  reloadAttempts.clear();
  runtimeOperations.clear();
  for (const cleanup of authorizationListenerCleanups.splice(0)) cleanup();
  authorizationListenersAttached = false;
  authorizationEpoch = 0;
}

/**
 * Bring enabled/granted already-open tabs onto the safe document_start path.
 * Ready documents stay untouched; missing runtimes reload at most once per
 * tab/URL during the cooldown window.
 */
export async function injectIntoOpenTabs(settings?: Settings): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;

  const currentSettings = settings ?? (await getSettings());
  for (const definition of CONTENT_SCRIPT_DEFINITIONS) {
    if (!(await isDefinitionActive(definition, currentSettings))) continue;
    const tabs = await chrome.tabs.query({ url: definition.matches }).catch(() => []);
    for (const tab of tabs) {
      if (typeof tab.id !== 'number') continue;
      await ensureEarlyRuntime(tab.id, definition, currentSettings).catch(() => undefined);
    }
  }
}

/**
 * Stop runtimes in documents that are no longer enabled/granted. The message
 * is sent to every tab because a revoked host grant can hide tab URLs from the
 * extension; each isolated-world runtime ignores ids that are not its own.
 */
export async function teardownInactiveContentScripts(settings: Settings): Promise<void> {
  if (
    typeof chrome === 'undefined' ||
    typeof chrome.tabs?.query !== 'function' ||
    typeof chrome.tabs?.sendMessage !== 'function'
  ) {
    return;
  }

  const runtimeIds: string[] = [];
  for (const definition of CONTENT_SCRIPT_DEFINITIONS) {
    if (!(await isDefinitionActive(definition, settings))) runtimeIds.push(definition.id);
  }
  if (runtimeIds.length === 0) return;

  const tabs = await chrome.tabs.query({}).catch(() => []);
  await Promise.all(
    tabs.map(async (tab) => {
      if (typeof tab.id !== 'number') return;
      const tabId = tab.id;
      await chrome.tabs
        .sendMessage(tabId, { type: 'content:teardown', runtimeIds })
        .catch(() => undefined);
      await Promise.all(runtimeIds.map((runtimeId) => clearReloadGuard(tabId, runtimeId)));
    }),
  );
}

/** Apply the newest client state to both existing and future documents. */
export async function reconcileOpenTabContentScripts(settings: Settings): Promise<void> {
  await teardownInactiveContentScripts(settings);
  await injectIntoOpenTabs(settings);
}

/**
 * Attempt one safe self-repair for a known active tab.
 *
 * The boundary independently re-checks enabled intent, persistent permission,
 * and exact URL before reloading. Success requires the freshly loaded document
 * to acknowledge the expected top-frame runtime; merely issuing reload is not
 * reported as a repaired state.
 */
export async function repairContentScriptInTab(
  tabId: number,
  definition: ContentScriptDefinition,
  settings?: Settings,
): Promise<boolean> {
  if (
    !Number.isInteger(tabId) ||
    tabId < 0 ||
    typeof chrome === 'undefined' ||
    typeof chrome.tabs?.get !== 'function'
  ) {
    return false;
  }
  if (runtimeOperations.has(tabId)) return false;
  runtimeOperations.add(tabId);
  try {
    return await repairContentScriptInTabExclusive(tabId, definition, settings);
  } finally {
    runtimeOperations.delete(tabId);
  }
}

async function repairContentScriptInTabExclusive(
  tabId: number,
  definition: ContentScriptDefinition,
  settings?: Settings,
): Promise<boolean> {
  const currentSettings = settings ?? (await getSettings().catch(() => undefined));
  if (!currentSettings || !settingsEnableContentScript(definition, currentSettings)) return false;
  if (!(await hasPersistentDefinitionPermission(definition))) return false;

  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (
    typeof tab?.url !== 'string' ||
    tab.discarded === true ||
    tab.status === 'loading' ||
    !urlMatches(tab.url, definition.matches)
  ) {
    return false;
  }

  const navigation = armReloadNavigationBarrier(tabId, definition, tab.url);
  const reload = await requestEarlyReload(tabId, definition, tab.url, navigation.markRequested);
  if (reload !== 'requested') {
    navigation.cancel();
    return false;
  }
  if (!(await navigation.promise)) return false;
  return waitForEarlyRuntime(tabId, definition, tab.url);
}

/**
 * Check only stored/runtime-granted origins. activeTab's tab-specific grant is
 * intentionally non-persistent and is not part of permissions.getAll().
 */
export async function hasPersistentDefinitionPermission(
  definition: ContentScriptDefinition,
): Promise<boolean> {
  if (typeof chrome === 'undefined' || typeof chrome.permissions?.getAll !== 'function') {
    return false;
  }
  const permissions = await chrome.permissions.getAll().catch(() => undefined);
  if (!permissions) return false;
  const grantedOrigins = new Set(permissions.origins ?? []);
  return definition.matches.every((origin) => grantedOrigins.has(origin));
}

/** Exact top-frame runtime probe shared with health/lifecycle tests. */
export async function probeContentRuntime(tabId: number, runtimeId: string): Promise<boolean> {
  return (await probeContentRuntimeStatus(tabId, runtimeId)) === 'ready';
}

async function ensureEarlyRuntime(
  tabId: number,
  definition: ContentScriptDefinition,
  settings?: Settings,
): Promise<void> {
  if (typeof chrome.tabs?.get !== 'function') return;
  // Keep probe, guard updates, and reload request exclusive per tab. An old
  // document ACK must never clear a newer hash-route repair for the same tab.
  if (runtimeOperations.has(tabId)) return;
  runtimeOperations.add(tabId);
  try {
    await ensureEarlyRuntimeExclusive(tabId, definition, settings);
  } finally {
    runtimeOperations.delete(tabId);
  }
}

async function ensureEarlyRuntimeExclusive(
  tabId: number,
  definition: ContentScriptDefinition,
  settings?: Settings,
): Promise<void> {
  if (!(await isDefinitionActive(definition, settings))) return;

  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (
    typeof tab?.url !== 'string' ||
    tab.discarded === true ||
    tab.status === 'loading' ||
    !urlMatches(tab.url, definition.matches)
  ) {
    return;
  }

  if ((await probeContentRuntimeStatus(tabId, definition.id)) === 'ready') {
    await clearReloadGuard(tabId, definition.id);
    return;
  }

  // Revalidate after the asynchronous probe so a concurrent disable or grant
  // revocation never turns into an unsolicited tab reload.
  if (!(await isDefinitionActive(definition))) return;
  const current = await chrome.tabs.get(tabId).catch(() => undefined);
  if (
    typeof current?.url !== 'string' ||
    current.discarded === true ||
    current.status === 'loading' ||
    !urlMatches(current.url, definition.matches)
  ) {
    return;
  }
  await requestEarlyReload(tabId, definition, current.url);
}

async function requestEarlyReload(
  tabId: number,
  definition: ContentScriptDefinition,
  url: string,
  onBeforeReload?: () => void,
): Promise<ReloadRequestResult> {
  if (typeof chrome.tabs?.reload !== 'function') return 'failed';
  ensureAuthorizationEpochListeners();
  const runtimeId = definition.id;

  const previous = reloadAttempts.get(tabId);
  const now = Date.now();
  if (
    previous?.url === stripFragment(url) &&
    now - previous.requestedAt >= 0 &&
    now - previous.requestedAt < RELOAD_COOLDOWN_MS
  ) {
    return 'already-requested';
  }

  const persisted = await readPersistedReloadGuard(tabId, runtimeId);
  if (!persisted.ok) return 'failed';
  if (
    persisted.requestedAt !== undefined &&
    now - persisted.requestedAt >= 0 &&
    now - persisted.requestedAt < RELOAD_COOLDOWN_MS
  ) {
    return 'already-requested';
  }
  const attempt: ReloadAttempt = { requestedAt: now, url: stripFragment(url) };
  reloadAttempts.set(tabId, attempt);
  const guardPersisted = await writePersistedReloadGuard(tabId, runtimeId, now);
  if (!guardPersisted) {
    if (reloadAttempts.get(tabId) === attempt) reloadAttempts.delete(tabId);
    return 'failed';
  }

  // The permission/settings snapshot can change while session storage is
  // writing. Revalidate live state and the exact document immediately before
  // the user-visible reload, then remove the guard if authorization vanished.
  const finalAuthorizationEpoch = authorizationEpoch;
  const stillActive = await isDefinitionActive(definition).catch(() => false);
  const current = stillActive ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined;
  const activeAfterTabRead = stillActive
    ? await isDefinitionActive(definition).catch(() => false)
    : false;
  const latest = activeAfterTabRead
    ? await chrome.tabs.get(tabId).catch(() => undefined)
    : undefined;
  if (
    !stillActive ||
    !activeAfterTabRead ||
    authorizationEpoch !== finalAuthorizationEpoch ||
    typeof current?.url !== 'string' ||
    current.discarded === true ||
    current.status === 'loading' ||
    !urlMatches(current.url, definition.matches) ||
    stripFragment(current.url) !== stripFragment(url) ||
    typeof latest?.url !== 'string' ||
    latest.discarded === true ||
    latest.status === 'loading' ||
    !urlMatches(latest.url, definition.matches) ||
    stripFragment(latest.url) !== stripFragment(url)
  ) {
    if (reloadAttempts.get(tabId) === attempt) reloadAttempts.delete(tabId);
    await clearPersistedReloadGuard(tabId, runtimeId);
    return 'failed';
  }
  try {
    onBeforeReload?.();
    await chrome.tabs.reload(tabId);
    return 'requested';
  } catch {
    if (reloadAttempts.get(tabId) === attempt) reloadAttempts.delete(tabId);
    await clearPersistedReloadGuard(tabId, runtimeId);
    return 'failed';
  }
}

async function waitForEarlyRuntime(
  tabId: number,
  definition: ContentScriptDefinition,
  expectedUrl: string,
): Promise<boolean> {
  const deadline = Date.now() + REPAIR_READY_TIMEOUT_MS;
  while (true) {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (
      typeof tab?.url !== 'string' ||
      tab.discarded === true ||
      tab.status === 'loading' ||
      !urlMatches(tab.url, definition.matches) ||
      stripFragment(tab.url) !== stripFragment(expectedUrl)
    ) {
      return false;
    }

    const status = await probeContentRuntimeStatus(tabId, definition.id);
    if (status === 'ready') {
      await clearReloadGuard(tabId, definition.id);
      return true;
    }
    if (status === 'invalid' || Date.now() >= deadline) return false;
    await delay(Math.min(REPAIR_READY_POLL_MS, Math.max(0, deadline - Date.now())));
  }
}

function armReloadNavigationBarrier(
  tabId: number,
  definition: ContentScriptDefinition,
  expectedUrl: string,
): ReloadNavigationBarrier {
  const onUpdated = chrome.tabs?.onUpdated;
  if (
    typeof onUpdated?.addListener !== 'function' ||
    typeof onUpdated.removeListener !== 'function'
  ) {
    return { promise: Promise.resolve(false), markRequested: () => {}, cancel: () => {} };
  }

  let resolveBarrier: (value: boolean) => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let reloadRequested = false;
  let loadingSeen = false;
  const finish = (value: boolean): void => {
    if (settled) return;
    settled = true;
    if (timer !== undefined) clearTimeout(timer);
    onUpdated.removeListener(listener);
    resolveBarrier(value);
  };
  const listener = (
    updatedTabId: number,
    change: chrome.tabs.TabChangeInfo,
    tab: chrome.tabs.Tab,
  ): void => {
    if (updatedTabId !== tabId || !reloadRequested) return;
    if (change.status === 'loading') {
      loadingSeen = true;
      return;
    }
    if (change.status !== 'complete' || !loadingSeen) return;
    const completedUrl = tab.url;
    finish(
      typeof completedUrl === 'string' &&
        tab.discarded !== true &&
        urlMatches(completedUrl, definition.matches) &&
        stripFragment(completedUrl) === stripFragment(expectedUrl),
    );
  };
  const promise = new Promise<boolean>((resolve) => {
    resolveBarrier = resolve;
  });
  onUpdated.addListener(listener);
  return {
    promise,
    markRequested: () => {
      if (reloadRequested || settled) return;
      reloadRequested = true;
      timer = setTimeout(() => finish(false), REPAIR_READY_TIMEOUT_MS);
    },
    cancel: () => finish(false),
  };
}

async function probeContentRuntimeStatus(
  tabId: number,
  runtimeId: string,
): Promise<RuntimeProbeStatus> {
  if (typeof chrome.tabs?.sendMessage !== 'function') return 'missing';
  const probe: ContentHealthProbe = { type: CONTENT_HEALTH_PROBE_TYPE, runtimeId };
  try {
    const response = await settleBeforeTimeout(
      chrome.tabs.sendMessage(tabId, probe, { frameId: 0 }),
      PROBE_TIMEOUT_MS,
    );
    if (isContentHealthReady(response, runtimeId)) return 'ready';
    return response === undefined ? 'missing' : 'invalid';
  } catch {
    return 'missing';
  }
}

async function isDefinitionActive(
  definition: ContentScriptDefinition,
  settings?: Settings,
): Promise<boolean> {
  const current = settings ?? (await getSettings());
  return settingsEnableContentScript(definition, current) && hasDefinitionPermission(definition);
}

async function hasDefinitionPermission(definition: ContentScriptDefinition): Promise<boolean> {
  if (typeof chrome.permissions?.contains !== 'function') return false;
  return chrome.permissions.contains({ origins: definition.matches }).catch(() => false);
}

function stripFragment(url: string): string {
  return url.split('#')[0] ?? url;
}

function reloadGuardStorageKey(tabId: number, runtimeId: string): string {
  return `${RELOAD_GUARD_STORAGE_PREFIX}${tabId}.${runtimeId}`;
}

function sessionStorageArea(): chrome.storage.StorageArea | undefined {
  return (globalThis as { chrome?: typeof chrome }).chrome?.storage?.session;
}

function ensureAuthorizationEpochListeners(): void {
  if (authorizationListenersAttached || typeof chrome === 'undefined') return;
  authorizationListenersAttached = true;
  const bump = (): void => {
    authorizationEpoch += 1;
  };
  const permissionEvents = [chrome.permissions?.onAdded, chrome.permissions?.onRemoved];
  for (const event of permissionEvents) {
    if (typeof event?.addListener !== 'function') continue;
    event.addListener(bump);
    authorizationListenerCleanups.push(() =>
      (
        event as unknown as {
          removeListener?: (callback: () => void) => void;
        }
      ).removeListener?.(bump),
    );
  }
  const storageEvent = chrome.storage?.onChanged;
  if (typeof storageEvent?.addListener === 'function') {
    const onStorageChanged = (
      _changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void => {
      if (areaName === 'sync') bump();
    };
    storageEvent.addListener(onStorageChanged);
    authorizationListenerCleanups.push(() => storageEvent.removeListener?.(onStorageChanged));
  }
}

async function readPersistedReloadGuard(
  tabId: number,
  runtimeId: string,
): Promise<{ ok: true; requestedAt?: number } | { ok: false }> {
  const storage = sessionStorageArea();
  if (!storage) return { ok: false };
  const key = reloadGuardStorageKey(tabId, runtimeId);
  try {
    const result = await storage.get(key);
    const value = result?.[key];
    return {
      ok: true,
      ...(typeof value === 'number' && Number.isFinite(value) ? { requestedAt: value } : {}),
    };
  } catch {
    return { ok: false };
  }
}

async function writePersistedReloadGuard(
  tabId: number,
  runtimeId: string,
  requestedAt: number,
): Promise<boolean> {
  const storage = sessionStorageArea();
  if (!storage) return false;
  const key = reloadGuardStorageKey(tabId, runtimeId);
  try {
    await storage.set({ [key]: requestedAt });
    return true;
  } catch {
    return false;
  }
}

async function clearPersistedReloadGuard(tabId: number, runtimeId: string): Promise<void> {
  const storage = sessionStorageArea();
  if (!storage) return;
  await storage.remove(reloadGuardStorageKey(tabId, runtimeId)).catch(() => undefined);
}

async function clearReloadGuard(tabId: number, runtimeId: string): Promise<void> {
  reloadAttempts.delete(tabId);
  await clearPersistedReloadGuard(tabId, runtimeId);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function settleBeforeTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, milliseconds);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}
