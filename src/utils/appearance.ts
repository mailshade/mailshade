import type { Settings } from '../core/types';
import { DEFAULT_SETTINGS, getSettings, SETTINGS_STORAGE_KEY } from '../core/settings';

type AppearanceSettings = Pick<Settings, 'theme' | 'reduceMotion'>;

export interface InitializeAppearanceOptions {
  /**
   * Keep listening after the initial read. Options disables this because its
   * React settings controller coordinates live events with optimistic writes.
   */
  live?: boolean;
}

function normalizeAppearance(value: unknown): AppearanceSettings {
  const candidate =
    value && typeof value === 'object' ? (value as Partial<AppearanceSettings>) : {};
  const theme =
    candidate.theme === 'light' || candidate.theme === 'dark' || candidate.theme === 'auto'
      ? candidate.theme
      : DEFAULT_SETTINGS.theme;

  return {
    theme,
    reduceMotion:
      typeof candidate.reduceMotion === 'boolean'
        ? candidate.reduceMotion
        : DEFAULT_SETTINGS.reduceMotion,
  };
}

/** Apply persisted visual preferences to an extension page. */
export function applyAppearance(
  settings: AppearanceSettings,
  root: HTMLElement = document.documentElement,
): void {
  root.dataset.theme = settings.theme;
  root.dataset.reduceMotion = settings.reduceMotion ? 'true' : 'false';
  root.style.colorScheme = settings.theme === 'auto' ? 'light dark' : settings.theme;
}

/**
 * Apply the initial appearance before an owned extension surface renders and
 * keep it synchronized while that surface remains open.
 *
 * The listener is installed before the asynchronous initial read. A storage
 * event increments `changeRevision`, so a slower, older read can never repaint
 * over a newer change from another extension page.
 */
export async function initializeAppearance(
  root: HTMLElement = document.documentElement,
  options: InitializeAppearanceOptions = {},
): Promise<() => void> {
  let disposed = false;
  let changeRevision = 0;
  const onChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (disposed || areaName !== 'sync') return;
    const change = changes[SETTINGS_STORAGE_KEY];
    if (!change) return;
    changeRevision += 1;
    applyAppearance(normalizeAppearance(change.newValue), root);
  };

  const storageChanges = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined;
  let listenerInstalled = false;
  try {
    storageChanges?.addListener(onChanged);
    listenerInstalled = Boolean(storageChanges?.addListener);
  } catch {
    // Non-extension test hosts may expose an incomplete chrome.storage stub.
  }

  const revisionAtReadStart = changeRevision;
  const initialSettings = await getSettings().catch(() => DEFAULT_SETTINGS);
  if (!disposed && changeRevision === revisionAtReadStart) {
    applyAppearance(normalizeAppearance(initialSettings), root);
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (!listenerInstalled) return;
    try {
      storageChanges?.removeListener(onChanged);
    } catch {
      // The page or its lightweight test harness may already be torn down.
    }
  };
  if (options.live === false) dispose();
  return dispose;
}
