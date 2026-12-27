/**
 * Runtime registration for opt-in mail-client content scripts.
 *
 * The scripts are built as WXT unlisted entrypoints, then registered here only
 * after the user grants the matching optional host permission.
 */

import { hostPatternsForClient } from './onboarding';
import { getSettings } from './settings';
import type { ClientId, Settings } from './types';

export interface ContentScriptDefinition {
  id: string;
  client: ClientId;
  js: string;
  matches: string[];
  /** Match every eligible frame, rather than only the top-level document. */
  allFrames?: boolean;
  /** Include about:/data:/blob: frames created by a matching mail origin. */
  matchOriginAsFallback?: boolean;
  /** Install only for the explicit high-confidence unknown-pixel action. */
  requiresUnknownPixelNeutralization?: boolean;
}

export const CONTENT_SCRIPT_DEFINITIONS: readonly ContentScriptDefinition[] = [
  {
    id: 'mailshade-content-gmail',
    client: 'gmail',
    js: 'content-gmail.js',
    matches: hostPatternsForClient('gmail'),
  },
  {
    id: 'mailshade-content-outlook',
    client: 'outlook',
    js: 'content-outlook.js',
    matches: hostPatternsForClient('outlook'),
    allFrames: true,
    matchOriginAsFallback: true,
  },
  {
    id: 'mailshade-content-office365',
    client: 'office365',
    js: 'content-outlook.js',
    matches: hostPatternsForClient('office365'),
    allFrames: true,
    matchOriginAsFallback: true,
  },
  {
    id: 'mailshade-content-superhuman',
    client: 'superhuman',
    js: 'content-superhuman.js',
    matches: hostPatternsForClient('superhuman'),
  },
  {
    id: 'mailshade-content-yahoo',
    client: 'yahoo',
    js: 'content-yahoo.js',
    matches: hostPatternsForClient('yahoo'),
  },
  {
    id: 'mailshade-content-protonmail',
    client: 'protonmail',
    js: 'content-protonmail.js',
    matches: hostPatternsForClient('protonmail'),
    allFrames: true,
    matchOriginAsFallback: true,
  },
  {
    id: 'mailshade-unknown-pixel-gmail',
    client: 'gmail',
    js: 'content-unknown-pixels.js',
    matches: hostPatternsForClient('gmail'),
    requiresUnknownPixelNeutralization: true,
  },
  {
    id: 'mailshade-unknown-pixel-outlook',
    client: 'outlook',
    js: 'content-unknown-pixels.js',
    matches: hostPatternsForClient('outlook'),
    allFrames: true,
    matchOriginAsFallback: true,
    requiresUnknownPixelNeutralization: true,
  },
  {
    id: 'mailshade-unknown-pixel-office365',
    client: 'office365',
    js: 'content-unknown-pixels.js',
    matches: hostPatternsForClient('office365'),
    allFrames: true,
    matchOriginAsFallback: true,
    requiresUnknownPixelNeutralization: true,
  },
  {
    id: 'mailshade-unknown-pixel-superhuman',
    client: 'superhuman',
    js: 'content-unknown-pixels.js',
    matches: hostPatternsForClient('superhuman'),
    requiresUnknownPixelNeutralization: true,
  },
  {
    id: 'mailshade-unknown-pixel-yahoo',
    client: 'yahoo',
    js: 'content-unknown-pixels.js',
    matches: hostPatternsForClient('yahoo'),
    requiresUnknownPixelNeutralization: true,
  },
  {
    id: 'mailshade-unknown-pixel-protonmail',
    client: 'protonmail',
    js: 'content-unknown-pixels.js',
    matches: hostPatternsForClient('protonmail'),
    allFrames: true,
    matchOriginAsFallback: true,
    requiresUnknownPixelNeutralization: true,
  },
];

/** Runtime registry id owned by the content bundle for a supported client. */
export function contentScriptRuntimeId(client: ClientId): string {
  return CONTENT_SCRIPT_DEFINITIONS.find(
    (definition) => definition.client === client && !definition.requiresUnknownPixelNeutralization,
  )!.id;
}

/** Runtime registry id owned by the opt-in neutralizer for a client. */
export function unknownPixelContentScriptRuntimeId(client: ClientId): string {
  return CONTENT_SCRIPT_DEFINITIONS.find(
    (definition) => definition.client === client && definition.requiresUnknownPixelNeutralization,
  )!.id;
}

/** Pure intent gate shared by registration and already-open-tab recovery. */
export function settingsEnableContentScript(
  definition: ContentScriptDefinition,
  settings: Settings,
): boolean {
  if (!settings.clients[definition.client]) return false;
  return (
    !definition.requiresUnknownPixelNeutralization ||
    settings.unknownPixelAction === 'neutralize-high-confidence'
  );
}

const ALL_REGISTRATION_IDS = CONTENT_SCRIPT_DEFINITIONS.map((d) => d.id);

function hasChromeScripting(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.scripting?.registerContentScripts === 'function' &&
    typeof chrome.scripting.getRegisteredContentScripts === 'function' &&
    typeof chrome.scripting.unregisterContentScripts === 'function'
  );
}

async function hasHostPermission(origins: string[]): Promise<boolean> {
  if (origins.length === 0) return false;
  if (typeof chrome === 'undefined' || typeof chrome.permissions?.contains !== 'function') {
    return false;
  }
  try {
    return await chrome.permissions.contains({ origins });
  } catch {
    return false;
  }
}

function toRegisteredScript(
  def: ContentScriptDefinition,
): chrome.scripting.RegisteredContentScript {
  return {
    id: def.id,
    js: [def.js],
    matches: def.matches,
    runAt: 'document_start',
    allFrames: def.allFrames ?? false,
    matchOriginAsFallback: def.matchOriginAsFallback ?? false,
    persistAcrossSessions: true,
  };
}

function sameRegistration(
  actual: chrome.scripting.RegisteredContentScript,
  expected: chrome.scripting.RegisteredContentScript,
): boolean {
  return (
    actual.runAt === expected.runAt &&
    actual.allFrames === expected.allFrames &&
    Boolean(actual.matchOriginAsFallback) === Boolean(expected.matchOriginAsFallback) &&
    actual.persistAcrossSessions === expected.persistAcrossSessions &&
    sameStringArray(actual.js, expected.js) &&
    sameStringArray(actual.matches, expected.matches)
  );
}

function sameStringArray(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

export async function desiredContentScripts(
  settings: Settings,
): Promise<chrome.scripting.RegisteredContentScript[]> {
  const desired: chrome.scripting.RegisteredContentScript[] = [];
  for (const def of CONTENT_SCRIPT_DEFINITIONS) {
    if (!settingsEnableContentScript(def, settings)) continue;
    if (!(await hasHostPermission(def.matches))) continue;
    desired.push(toRegisteredScript(def));
  }
  return desired;
}

// Boot, storage, and permission events can race. Keep every requested state in
// order: collapsing callers into one in-flight promise loses a later revoke or
// enable snapshot. A failed operation must not poison subsequent syncs.
let syncQueue: Promise<void> = Promise.resolve();

export async function syncContentScriptRegistrations(settings?: Settings): Promise<string[]> {
  if (!hasChromeScripting()) return [];
  const next = syncQueue.then(() => doSync(settings));
  syncQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function doSync(settings?: Settings): Promise<string[]> {
  const desired = await desiredContentScripts(settings ?? (await getSettings()));
  const desiredById = new Map(desired.map((script) => [script.id, script]));
  const existing = await chrome.scripting.getRegisteredContentScripts({
    ids: ALL_REGISTRATION_IDS,
  });

  const staleIds = existing
    .filter((script) => {
      const expected = desiredById.get(script.id);
      return !expected || !sameRegistration(script, expected);
    })
    .map((script) => script.id);

  if (staleIds.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: staleIds });
  }

  const stillRegistered = new Set(
    existing.filter((script) => !staleIds.includes(script.id)).map((script) => script.id),
  );
  const toRegister = desired.filter((script) => !stillRegistered.has(script.id));
  if (toRegister.length > 0) {
    try {
      await chrome.scripting.registerContentScripts(toRegister);
    } catch (err) {
      // Defensive: if a script was registered between our getRegisteredContentScripts
      // call and registerContentScripts (e.g. by Chrome itself rehydrating
      // persistAcrossSessions state mid-flight), retry once after unregistering
      // the conflicting ids. This catches "Duplicate script ID" without
      // swallowing real errors.
      const msg = err instanceof Error ? err.message : String(err);
      if (!/Duplicate script ID/i.test(msg)) throw err;
      const conflictIds = toRegister.map((s) => s.id);
      await chrome.scripting.unregisterContentScripts({ ids: conflictIds }).catch(() => undefined);
      await chrome.scripting.registerContentScripts(toRegister);
    }
  }

  return desired.map((script) => script.id);
}
