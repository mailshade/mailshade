/**
 * Tiny wrappers around browser.runtime.sendMessage used by the popup
 * and report entrypoints. Centralises the message types so callers do
 * not duplicate the `{ type: ... }` literal in five places.
 */

import type { LicenseState, RuntimeMessage } from '../core/types';

async function send<T>(msg: RuntimeMessage): Promise<T | undefined> {
  try {
    return (await browser.runtime.sendMessage(msg)) as T | undefined;
  } catch {
    return undefined;
  }
}

export async function fetchLicense(): Promise<LicenseState | null | undefined> {
  return send<LicenseState | null>({ type: 'license:get' });
}

export async function activateLicense(key: string): Promise<LicenseState | undefined> {
  return send<LicenseState>({ type: 'license:activate', key });
}

export async function deactivateLicense(): Promise<LicenseState | null | undefined> {
  return send<LicenseState | null>({ type: 'license:deactivate' });
}
