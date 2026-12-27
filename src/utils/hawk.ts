import HawkCatcher from '@hawk.so/javascript';
import { SETTINGS_STORAGE_KEY } from '../core/settings';

// Wiring sentinel: '@hawk.so/javascript' ships its ESM bundle already
// minified (the class is renamed to `Le`), so `grep -c HawkCatcher` on
// our built chunks would always be 0 — even with the SDK fully bundled.
// We assign the literal to globalThis at module load so esbuild cannot
// tree-shake it; this lets scripts/check-hawk-wiring.sh prove hawk.ts
// reached every entrypoint chunk by grepping for the SDK name.
(globalThis as { __mailshadeHawkSdk__?: string }).__mailshadeHawkSdk__ = 'HawkCatcher';

export type HawkScope = 'background' | 'popup' | 'options' | 'report' | 'onboarding' | 'content';

let hawk: HawkCatcher | null = null;
let telemetryAllowed = false;
let storageListenerAttached = false;
let telemetryStateVersion = 0;
let configuredToken = '';
let configuredScope: HawkScope | null = null;

function maskString(s: string): string {
  return (
    s
      .replace(/(https?|chrome-extension|file|blob|ws|wss|ftp):\/\/[^\s'"<>(){}\[\],;]+/g, '<url>')
      .replace(
        /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.(?:xn--[\p{L}\p{N}-]+|[\p{L}]{2,})/gu,
        '<email>',
      )
      .replace(/(polar_[A-Za-z0-9]{6})[A-Za-z0-9]+/g, '$1***')
      // Polar license keys: XXXX-XXXX-XXXX-XXXX (4 groups × 4 uppercase chars/digits).
      // UUID segments are 8-4-4-4-12 chars and won't match this 4×4 pattern.
      .replace(/\b[A-Z0-9]{4}(?:-[A-Z0-9]{4}){3,}\b/g, '[REDACTED:license]')
  );
}

function maskAll(v: unknown): unknown {
  if (typeof v === 'string') return maskString(v);
  if (Array.isArray(v)) return v.map(maskAll);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = maskAll(val);
    }
    return out;
  }
  return v;
}

type ChromeStorageArea = {
  get(keys: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
};

type StorageChange = {
  newValue?: unknown;
};

type ChromeStorageApi = {
  local?: ChromeStorageArea;
  sync?: ChromeStorageArea;
  onChanged?: {
    addListener(listener: (changes: Record<string, StorageChange>, areaName: string) => void): void;
  };
};

function getChromeStorage(): ChromeStorageApi | undefined {
  return (globalThis as { chrome?: { storage?: ChromeStorageApi } }).chrome?.storage;
}

async function readTelemetryOptIn(): Promise<boolean> {
  const storage = getChromeStorage();
  const sync = storage?.sync;
  if (sync?.get) {
    try {
      const data = await sync.get(SETTINGS_STORAGE_KEY);
      const settings = data?.[SETTINGS_STORAGE_KEY] as { telemetryEnabled?: unknown } | undefined;
      if (typeof settings?.telemetryEnabled === 'boolean') return settings.telemetryEnabled;
    } catch {
      // A failed primary read cannot safely revive a legacy opt-in that may
      // predate an explicit telemetryEnabled=false choice.
      return false;
    }
  }
  const local = storage?.local;
  if (!local?.get) return false;
  try {
    const data = await local.get('crashReportsOptIn');
    return data?.crashReportsOptIn === true;
  } catch {
    return false;
  }
}

function createHawkIfNeeded(): void {
  if (hawk || !telemetryAllowed || !configuredToken || !configuredScope) return;
  hawk = new HawkCatcher({
    token: configuredToken,
    release: `mailshade@${import.meta.env.VITE_APP_VERSION}`,
    context: { scope: configuredScope },
    // Use one product-level identity instead of Hawk's generated persistent
    // browser identifier. Crash reports must not distinguish installations.
    user: { id: 'mailshade-crash-report' },
    // A crash stack is sufficient for diagnostics. Console capture and
    // automatic fetch/navigation/click breadcrumbs can contain extension UI
    // state that is unrelated to the error, so do not collect them at all.
    consoleTracking: false,
    breadcrumbs: false,
    beforeSend(event) {
      if (!telemetryAllowed) return false;
      return maskAll(event) as typeof event;
    },
  });
}

function attachTelemetryListener(): void {
  if (storageListenerAttached) return;
  const onChanged = getChromeStorage()?.onChanged;
  if (!onChanged?.addListener) return;
  onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') return;
    const change = changes[SETTINGS_STORAGE_KEY];
    if (!change) return;
    const next = change.newValue as { telemetryEnabled?: unknown } | undefined;
    // storage.clear() reports an undefined newValue. Treat absent settings as
    // the privacy-safe default immediately, rather than leaving a prior opt-in
    // alive until the next page reload.
    telemetryStateVersion += 1;
    telemetryAllowed = next?.telemetryEnabled === true;
    createHawkIfNeeded();
  });
  storageListenerAttached = true;
}

export async function initHawk(scope: HawkScope): Promise<void> {
  // @hawk.so/javascript is browser-window-only: its processor and global
  // handlers dereference `window`. Service workers deliberately do not
  // instantiate it; UI entrypoints still provide opt-in crash reports.
  if (scope === 'background') return;
  const token = import.meta.env.VITE_HAWK_TOKEN;
  if (!token || import.meta.env.MODE !== 'production') return;
  configuredToken = token;
  configuredScope = scope;
  attachTelemetryListener();
  const initialStateVersion = telemetryStateVersion;
  const initialOptIn = await readTelemetryOptIn();
  // A storage event that arrived during the async initial read is newer than
  // that snapshot and must win (especially an opt-out/clear event).
  if (telemetryStateVersion === initialStateVersion) telemetryAllowed = initialOptIn;
  createHawkIfNeeded();
}

export function reportError(e: Error, ctx?: Record<string, unknown>): void {
  if (telemetryAllowed) hawk?.send(e, ctx as Parameters<HawkCatcher['send']>[1]);
}
