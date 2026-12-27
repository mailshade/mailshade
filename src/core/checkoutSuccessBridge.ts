/**
 * Runtime registration for the first-party checkout-success bridge.
 *
 * Access to mailshade.org is optional and requested only when the user starts
 * checkout. Keeping this script out of manifest.content_scripts avoids an
 * install-time host warning for a page Free users never need.
 */

export const CHECKOUT_SUCCESS_HOST_PERMISSION = 'https://mailshade.org/*';
// Chrome match patterns include the query string in the path match. The
// trailing wildcard is therefore required for ?checkout_id=...; the content
// bundle and background both enforce the exact pathname before doing work.
export const CHECKOUT_SUCCESS_MATCHES = ['https://mailshade.org/upgrade-success*'] as const;
export const CHECKOUT_SUCCESS_SCRIPT_ID = 'mailshade-checkout-success';

const CHECKOUT_SUCCESS_SCRIPT_FILE = 'content-scripts/mailshade-success.js';
let syncQueue: Promise<void> = Promise.resolve();

export function isCheckoutSuccessUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (
      url.origin === 'https://mailshade.org' &&
      (url.pathname === '/upgrade-success' || url.pathname === '/upgrade-success/')
    );
  } catch {
    return false;
  }
}

function registration(): chrome.scripting.RegisteredContentScript {
  return {
    id: CHECKOUT_SUCCESS_SCRIPT_ID,
    js: [CHECKOUT_SUCCESS_SCRIPT_FILE],
    matches: [...CHECKOUT_SUCCESS_MATCHES],
    runAt: 'document_idle',
    allFrames: false,
    persistAcrossSessions: true,
  };
}

function sameRegistration(actual: chrome.scripting.RegisteredContentScript): boolean {
  return (
    actual.runAt === 'document_idle' &&
    actual.allFrames === false &&
    actual.persistAcrossSessions === true &&
    actual.js?.length === 1 &&
    actual.js[0] === CHECKOUT_SUCCESS_SCRIPT_FILE &&
    actual.matches?.length === CHECKOUT_SUCCESS_MATCHES.length &&
    actual.matches.every((match, index) => match === CHECKOUT_SUCCESS_MATCHES[index])
  );
}

/** Register when the optional host grant exists; remove on revocation. */
export function syncCheckoutSuccessBridge(): Promise<boolean> {
  // Permission add/remove events can race with boot and checkout messages.
  // Serialize every reconciliation, but do not collapse callers: a revoke
  // queued behind an in-flight grant must re-read permission state and remove
  // the registration.
  const next = syncQueue.then(() => performSync());
  syncQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function performSync(): Promise<boolean> {
  if (
    typeof chrome === 'undefined' ||
    typeof chrome.permissions?.contains !== 'function' ||
    typeof chrome.scripting?.getRegisteredContentScripts !== 'function' ||
    typeof chrome.scripting?.registerContentScripts !== 'function' ||
    typeof chrome.scripting?.unregisterContentScripts !== 'function'
  ) {
    return false;
  }

  const [granted, existing] = await Promise.all([
    chrome.permissions.contains({ origins: [CHECKOUT_SUCCESS_HOST_PERMISSION] }),
    chrome.scripting.getRegisteredContentScripts({ ids: [CHECKOUT_SUCCESS_SCRIPT_ID] }),
  ]);

  if (!granted) {
    if (existing.length > 0) {
      await chrome.scripting.unregisterContentScripts({ ids: [CHECKOUT_SUCCESS_SCRIPT_ID] });
    }
    return false;
  }

  if (existing.length === 1 && sameRegistration(existing[0]!)) return true;
  if (existing.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: [CHECKOUT_SUCCESS_SCRIPT_ID] });
  }
  await chrome.scripting.registerContentScripts([registration()]);
  return true;
}
