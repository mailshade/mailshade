/**
 * Settings wrapper around chrome.storage.sync.
 * Schema — docs/04-technical-architecture.md §10, src/core/types.ts.
 */

import type {
  AdBlockingMode,
  ClientId,
  Settings,
  SettingsListField,
  SettingsListMutation,
  SettingsPatch,
  UnknownPixelAction,
} from './types';
import { isLocalePreference } from './locales';

export const SETTINGS_STORAGE_KEY = 'mailshade.settings';

export function isAdBlockingMode(value: unknown): value is AdBlockingMode {
  return value === 'off' || value === 'webmail';
}

function normalizeAdBlockingMode(value: unknown): AdBlockingMode {
  return isAdBlockingMode(value) ? value : 'off';
}

export function isUnknownPixelAction(value: unknown): value is UnknownPixelAction {
  return value === 'detect-only' || value === 'neutralize-high-confidence';
}

function normalizeUnknownPixelAction(value: unknown): UnknownPixelAction {
  return isUnknownPixelAction(value) ? value : 'detect-only';
}

const CLIENT_IDS: readonly ClientId[] = [
  'gmail',
  'outlook',
  'office365',
  'superhuman',
  'yahoo',
  'protonmail',
];

export const DEFAULT_SETTINGS: Settings = {
  clients: CLIENT_IDS.reduce(
    (acc, id) => {
      acc[id] = false;
      return acc;
    },
    {} as Record<ClientId, boolean>,
  ),
  adBlockingMode: 'off',
  unknownPixelAction: 'detect-only',
  aggressiveness: 'balanced',
  blockLinkTrackers: true,
  showInPageIndicator: true,
  showLinkWarning: true,
  whitelistedSenders: [],
  blockedSenders: [],
  whitelistedDomains: [],
  defaultDateRange: '7d',
  theme: 'auto',
  locale: 'auto',
  reduceMotion: false,
  showToasts: true,
  telemetryEnabled: false,
  shortcuts: {
    openPopup: 'Alt+M',
    openReport: 'Alt+Shift+M',
  },
};

function getSyncStorage(): chrome.storage.StorageArea | undefined {
  if (typeof chrome === 'undefined') return undefined;
  return chrome.storage?.sync;
}

/**
 * Merge a partial patch without dropping nested settings.
 *
 * Kept as a pure helper so UI surfaces can apply the same change
 * optimistically while the serialized storage write is still pending.
 */
export function mergeSettings(current: Settings, patch: SettingsPatch): Settings {
  return {
    ...current,
    ...patch,
    adBlockingMode:
      patch.adBlockingMode === undefined
        ? normalizeAdBlockingMode(current.adBlockingMode)
        : normalizeAdBlockingMode(patch.adBlockingMode),
    unknownPixelAction:
      patch.unknownPixelAction === undefined
        ? normalizeUnknownPixelAction(current.unknownPixelAction)
        : normalizeUnknownPixelAction(patch.unknownPixelAction),
    clients: { ...current.clients, ...(patch.clients ?? {}) },
    shortcuts: { ...current.shortcuts, ...(patch.shortcuts ?? {}) },
  };
}

// A settings change is a read-modify-write transaction. Serializing mutations
// prevents two quick UI actions from reading the same old value and lets the
// last action deterministically win.
let mutationQueue: Promise<void> = Promise.resolve();

function enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(operation, operation);
  mutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Run a sync-storage operation behind every settings mutation already in
 * flight and ahead of every mutation queued afterwards. Data deletion uses
 * this barrier so a delayed read-modify-write cannot restore settings after
 * chrome.storage.sync.clear() has completed.
 */
export function runSettingsMutationExclusive<T>(operation: () => Promise<T>): Promise<T> {
  return enqueueMutation(operation);
}

export async function getSettings(): Promise<Settings> {
  const storage = getSyncStorage();
  if (!storage) return { ...DEFAULT_SETTINGS };
  const result = await storage.get(SETTINGS_STORAGE_KEY);
  const stored = result?.[SETTINGS_STORAGE_KEY] as Partial<Settings> | undefined;
  if (!stored) return { ...DEFAULT_SETTINGS };
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    adBlockingMode: normalizeAdBlockingMode(stored.adBlockingMode),
    unknownPixelAction: normalizeUnknownPixelAction(stored.unknownPixelAction),
    locale: isLocalePreference(stored.locale) ? stored.locale : DEFAULT_SETTINGS.locale,
    clients: { ...DEFAULT_SETTINGS.clients, ...(stored.clients ?? {}) },
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts, ...(stored.shortcuts ?? {}) },
  };
}

export function updateSettings(patch: SettingsPatch): Promise<Settings> {
  return enqueueMutation(async () => {
    const current = await getSettings();
    const next = mergeSettings(current, patch);
    const storage = getSyncStorage();
    if (storage) await storage.set({ [SETTINGS_STORAGE_KEY]: next });
    return next;
  });
}

const SETTINGS_LIST_FIELDS: readonly SettingsListField[] = [
  'blockedSenders',
  'whitelistedSenders',
  'whitelistedDomains',
];

function normalizeListValue(value: string): string {
  return value.trim().toLowerCase();
}

function assertSettingsListMutation(
  mutation: SettingsListMutation,
): asserts mutation is SettingsListMutation {
  if (
    !SETTINGS_LIST_FIELDS.includes(mutation.field) ||
    (mutation.operation !== 'add' && mutation.operation !== 'remove')
  ) {
    throw new Error('invalid-settings-list-mutation');
  }
}

/**
 * Apply a list intent to the supplied snapshot. Options uses this for the
 * immediate optimistic repaint; the background applies the same intent to a
 * fresh storage snapshot before persisting it.
 */
export function applySettingsListMutation(
  current: Settings,
  mutation: SettingsListMutation,
): Settings {
  assertSettingsListMutation(mutation);
  const value = normalizeListValue(mutation.value);
  if (!value) return current;

  const values = current[mutation.field];
  const nextValues =
    mutation.operation === 'add'
      ? values.includes(value)
        ? values
        : [...values, value]
      : values.filter((entry) => entry !== value);
  if (nextValues === values || nextValues.length === values.length) return current;
  return { ...current, [mutation.field]: nextValues };
}

/**
 * Apply a semantic list operation inside the serialized read-modify-write
 * transaction. The full array is always derived from current storage, never
 * from a potentially stale render snapshot.
 */
export function mutateSettingsList(mutation: SettingsListMutation): Promise<Settings> {
  return enqueueMutation(async () => {
    const current = await getSettings();
    const next = applySettingsListMutation(current, mutation);
    if (next === current) return current;
    const storage = getSyncStorage();
    if (storage) await storage.set({ [SETTINGS_STORAGE_KEY]: next });
    return next;
  });
}

export function appendUniqueSetting(field: SettingsListField, value: string): Promise<Settings> {
  return mutateSettingsList({ field, operation: 'add', value });
}

function isSettingsResponse(value: unknown): value is Settings {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Settings>;
  return (
    typeof candidate.theme === 'string' &&
    typeof candidate.reduceMotion === 'boolean' &&
    typeof candidate.clients === 'object' &&
    candidate.clients !== null &&
    typeof candidate.shortcuts === 'object' &&
    candidate.shortcuts !== null
  );
}

function requestBackgroundSettingsMutation(
  message: unknown,
  fallback: () => Promise<Settings>,
): Promise<Settings> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return fallback();
  }
  return new Promise<Settings>((resolve, reject) => {
    const sendMessage = chrome.runtime.sendMessage as unknown as (
      message: unknown,
      callback: (response: unknown) => void,
    ) => void | Promise<unknown>;
    const acceptResponse = (response: unknown) => {
      if (isSettingsResponse(response)) {
        resolve(response);
        return;
      }
      const message =
        response &&
        typeof response === 'object' &&
        'error' in response &&
        typeof response.error === 'string'
          ? response.error
          : 'invalid-settings-response';
      reject(new Error(message));
    };

    try {
      const pending = sendMessage.call(chrome.runtime, message, (response) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          reject(new Error(lastError.message));
          return;
        }
        acceptResponse(response);
      });
      // Promise-returning implementations (and lightweight test doubles) are
      // supported too; the first callback/promise result wins harmlessly.
      if (pending) {
        void pending.then(
          (response) => {
            if (response !== undefined) acceptResponse(response);
          },
          (error: unknown) => reject(error),
        );
      }
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * Route user-surface writes through the background service worker, which is
 * the extension's single settings-writer context. The direct fallback keeps
 * these helpers usable in unit tests and non-extension environments.
 */
export function requestSettingsUpdate(patch: SettingsPatch): Promise<Settings> {
  return requestBackgroundSettingsMutation({ type: 'settings:update', patch }, () =>
    updateSettings(patch),
  );
}

export function requestSettingsListMutation(mutation: SettingsListMutation): Promise<Settings> {
  return requestBackgroundSettingsMutation({ type: 'settings:list:mutate', ...mutation }, () =>
    mutateSettingsList(mutation),
  );
}

export function requestWhitelistedDomain(domain: string): Promise<Settings> {
  return requestBackgroundSettingsMutation({ type: 'domain:whitelist', domain }, () =>
    appendUniqueSetting('whitelistedDomains', domain),
  );
}

export function resetSettings(): Promise<Settings> {
  return enqueueMutation(async () => {
    const storage = getSyncStorage();
    const fresh: Settings = {
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients },
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
    };
    if (storage) await storage.set({ [SETTINGS_STORAGE_KEY]: fresh });
    return fresh;
  });
}
