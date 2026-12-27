/**
 * Active-tab health inspection for the popup.
 *
 * The caller supplies no tab id or URL. Background resolves the active tab,
 * recognizes one exact supported host, verifies both enabled intent and the
 * persistent host grant, then probes the top-frame content runtime. A missing
 * runtime gets one guarded repair attempt followed by an exact re-probe.
 */

import { CONTENT_SCRIPT_DEFINITIONS, type ContentScriptDefinition } from './contentScripts';
import { getSettings } from './settings';
import {
  hasPersistentDefinitionPermission,
  probeContentRuntime,
  repairContentScriptInTab,
  urlMatches,
} from './tabInjector';
import { type ActiveTabHealth } from './tabHealthProtocol';

/** Resolve and, when safe, repair the currently active supported inbox. */
export async function getActiveTabHealth(): Promise<ActiveTabHealth> {
  if (
    typeof chrome === 'undefined' ||
    typeof chrome.tabs?.query !== 'function' ||
    typeof chrome.permissions?.getAll !== 'function'
  ) {
    return { state: 'unavailable' };
  }

  const tab = await chrome.tabs
    .query({ active: true, currentWindow: true })
    .then((tabs) => tabs[0])
    .catch(() => undefined);
  if (typeof tab?.id !== 'number' || typeof tab.url !== 'string') {
    return { state: 'unsupported' };
  }

  const definition = definitionForSupportedUrl(tab.url);
  if (!definition) return { state: 'unsupported' };

  const settings = await getSettings().catch(() => undefined);
  if (!settings) return { state: 'unavailable', client: definition.client };
  if (!settings.clients[definition.client]) {
    return { state: 'disabled', client: definition.client };
  }

  const granted = await hasPersistentDefinitionPermission(definition);
  if (!granted) return { state: 'permission-required', client: definition.client };

  const initiallyReady = await probeContentRuntime(tab.id, definition.id);
  if (initiallyReady) {
    return (await definitionStillActiveInTab(tab.id, definition))
      ? { state: 'ready', client: definition.client }
      : { state: 'unavailable', client: definition.client };
  }

  // Exactly one high-level repair is permitted. tabInjector independently
  // revalidates current URL, setting, and persistent host grant immediately
  // before reloading onto the persistent document_start registration path.
  // Do not reuse the earlier settings snapshot: a disable can race the probe.
  // The repair boundary re-reads enabled intent and persistent permission.
  const attempted = await repairContentScriptInTab(tab.id, definition).catch(() => false);
  if (
    attempted &&
    (await probeContentRuntime(tab.id, definition.id)) &&
    (await definitionStillActiveInTab(tab.id, definition))
  ) {
    return { state: 'repaired', client: definition.client };
  }
  return { state: 'unavailable', client: definition.client };
}

async function definitionStillActiveInTab(
  tabId: number,
  definition: ContentScriptDefinition,
): Promise<boolean> {
  const latest = await getSettings().catch(() => undefined);
  if (!latest?.clients[definition.client]) return false;
  if (!(await hasPersistentDefinitionPermission(definition))) return false;
  const current = await chrome.tabs.get(tabId).catch(() => undefined);
  return (
    typeof current?.url === 'string' &&
    current.status === 'complete' &&
    current.discarded !== true &&
    urlMatches(current.url, definition.matches)
  );
}

/** Exact-origin recognition. Similar-looking suffixes and non-HTTPS URLs fail. */
export function definitionForSupportedUrl(url: string): ContentScriptDefinition | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== ''
  ) {
    return undefined;
  }
  return CONTENT_SCRIPT_DEFINITIONS.find((definition) =>
    urlMatches(parsed.href, definition.matches),
  );
}
