/**
 * chrome.contextMenus wiring for Mailshade — phase1-w3-t5
 * (round-trip closed by phase1-w4-fix-contextmenu-resolver).
 *
 * Two menu items registered on install:
 *   - 'mailshade-block-sender'      → push to settings.blockedSenders
 *   - 'mailshade-whitelist-sender'  → push to settings.whitelistedSenders
 *
 * Design choice (sender resolution): chrome.contextMenus.onClicked does
 * NOT carry mouse coordinates. We try two paths, in order:
 *
 *   1. info.linkUrl — when the user right-clicks a `mailto:foo@bar.com`
 *      link (common in Gmail / ProtonMail thread headers), the URL is in
 *      info.linkUrl. We parse the email and pass its domain straight to
 *      updateSettings — zero round-trips, works even if the content
 *      script is asleep.
 *
 *   2. content-script round-trip — for clicks on a sender ROW (not a
 *      link), we send `{type:'content:resolveSenderAtElement'}` to the
 *      active tab. Each `src/entrypoints/content-<client>.ts` caches the
 *      last right-clicked element via a capture-phase `contextmenu`
 *      listener and replies with `{ok:true, emailDomain}` (or
 *      `{ok:false, reason}` when there is no cached target, no row, or
 *      no extractable sender). On failure we log via console.warn and
 *      no-op — better than mutating settings with a wrong domain.
 *
 * Idempotency: registerContextMenus() calls chrome.contextMenus.removeAll
 * before create, so re-running it on SW wake never throws
 * "duplicate id".
 *
 * SW-restart gotcha: chrome.contextMenus.create state survives the SW
 * lifecycle once registered (it lives in extension state, not SW
 * memory), so calling registerContextMenus from onInstalled is enough —
 * we do NOT need to re-register on every onActivated/wake.
 */

import type { ClientId, Settings } from './types';
import { appendUniqueSetting } from './settings';
import { getStoredLicense } from './license';
import { senderListEnabled } from './featureGate';
import { t } from '../utils/i18n';

export const MENU_ID_BLOCK = 'mailshade-block-sender';
export const MENU_ID_WHITELIST = 'mailshade-whitelist-sender';
export const CONTEXT_MENU_DOCUMENT_PATTERNS = [
  'https://mail.google.com/*',
  'https://outlook.live.com/*',
  'https://outlook.office.com/*',
  'https://outlook.office365.com/*',
  'https://mail.superhuman.com/*',
  'https://mail.yahoo.com/*',
  'https://mail.proton.me/*',
] as const;

export interface ContextMenuClickInfo {
  menuItemId: string | number;
  /** Frame where the context menu was opened (Chrome 35+). */
  frameId?: number;
  linkUrl?: string;
  pageUrl?: string;
  selectionText?: string;
}

export interface ContextMenuClickTab {
  id?: number;
  url?: string;
}

interface ContextMenusApi {
  create: (props: chrome.contextMenus.CreateProperties) => void;
  removeAll: (cb?: () => void) => void;
  onClicked: {
    addListener: (fn: (info: ContextMenuClickInfo, tab?: ContextMenuClickTab) => void) => void;
  };
}

interface TabsApi {
  sendMessage: <T>(tabId: number, msg: unknown, options?: { frameId?: number }) => Promise<T>;
}

interface ChromeLike {
  contextMenus?: ContextMenusApi;
  tabs?: TabsApi;
}

function getChrome(): ChromeLike | undefined {
  return typeof chrome === 'undefined' ? undefined : (chrome as unknown as ChromeLike);
}

function localizedMessage(resolveMessage: () => string, fallback: string): string {
  try {
    const v = resolveMessage();
    return v && v.length > 0 ? v : fallback;
  } catch {
    return fallback;
  }
}

let registrationQueue: Promise<void> = Promise.resolve();
let latestRegistrationRequest = 0;

/**
 * Register both menu items. Calls are serialized and coalesced so rapid
 * locale revisions cannot interleave removeAll/create operations.
 */
export function registerContextMenus(): Promise<void> {
  const api = getChrome()?.contextMenus;
  if (!api) return Promise.resolve();
  const request = ++latestRegistrationRequest;
  const operation = registrationQueue.then(async () => {
    if (request !== latestRegistrationRequest) return;
    await new Promise<void>((resolve) => {
      api.removeAll(resolve);
    });
    if (request !== latestRegistrationRequest) return;
    api.create({
      id: MENU_ID_BLOCK,
      title: localizedMessage(() => t('contextmenu_block_sender'), 'Block all from this sender'),
      contexts: ['link', 'page'],
      documentUrlPatterns: [...CONTEXT_MENU_DOCUMENT_PATTERNS],
    });
    api.create({
      id: MENU_ID_WHITELIST,
      title: localizedMessage(() => t('contextmenu_whitelist_sender'), 'Add sender to whitelist'),
      contexts: ['link', 'page'],
      documentUrlPatterns: [...CONTEXT_MENU_DOCUMENT_PATTERNS],
    });
  });
  registrationQueue = operation.catch(() => undefined);
  return operation;
}

/**
 * Extract the email domain from a `mailto:` URL. Returns undefined when
 * the URL is not a mailto or the local-part is malformed.
 */
export function emailDomainFromMailto(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!/^mailto:/i.test(trimmed)) return undefined;
  const addr = trimmed.slice('mailto:'.length).split('?')[0] ?? '';
  const at = addr.indexOf('@');
  if (at < 0 || at === addr.length - 1) return undefined;
  const domain = addr.slice(at + 1).toLowerCase();
  return domain.length > 0 ? domain : undefined;
}

/**
 * Reply shape from `content:resolveSenderAtElement`. Each content
 * entrypoint (src/entrypoints/content-{gmail,outlook,...}.ts) registers
 * the chrome.runtime.onMessage handler that produces it.
 *
 * - `no-target`  → no cached right-click (or the cache is older than ~5s)
 * - `no-row`     → the cached element is not inside an inbox row
 * - `no-sender`  → row found but extractSender returned null
 */
type ResolveSenderReply =
  | { ok: true; emailDomain: string }
  | { ok: false; reason: 'no-target' | 'no-row' | 'no-sender' };

/**
 * Look up the active-tab sender via the content script.
 * Returns undefined when the tab has no adapter / the round-trip fails;
 * on a structured `{ok:false}` reply logs via console.warn so the
 * failure is greppable in production logs.
 */
async function resolveSenderViaContentScript(
  tabId: number | undefined,
  frameId?: number,
): Promise<string | undefined> {
  const tabs = getChrome()?.tabs;
  if (!tabs || tabId === undefined) return undefined;
  let reply: ResolveSenderReply | undefined;
  try {
    const message = { type: 'content:resolveSenderAtElement' };
    reply =
      frameId === undefined
        ? await tabs.sendMessage<ResolveSenderReply | undefined>(tabId, message)
        : await tabs.sendMessage<ResolveSenderReply | undefined>(tabId, message, { frameId });
  } catch {
    return undefined;
  }
  if (!reply || typeof reply !== 'object') return undefined;
  if (reply.ok === true) {
    const domain = reply.emailDomain.trim().toLowerCase();
    return domain.length > 0 ? domain : undefined;
  }
  console.warn('[contextMenus] sender resolver replied not-ok', { reason: reply.reason });
  return undefined;
}

/**
 * Append `domain` to one of the Settings string-array fields if not
 * already present. Returns the new Settings (or the existing one if no
 * change was needed).
 */
async function appendDomain(
  field: 'blockedSenders' | 'whitelistedSenders',
  domain: string,
): Promise<Settings> {
  return appendUniqueSetting(field, domain);
}

/**
 * Handle a click on either menu item. Resolves the sender via:
 *   1) info.linkUrl mailto: parse, OR
 *   2) content-script `content:resolveSenderAtElement` round-trip.
 * Returns the resolved domain (for tests), or undefined when nothing
 * could be resolved.
 */
export async function handleContextMenuClick(
  info: ContextMenuClickInfo,
  tab?: ContextMenuClickTab,
): Promise<string | undefined> {
  const id = typeof info.menuItemId === 'string' ? info.menuItemId : '';
  if (id !== MENU_ID_BLOCK && id !== MENU_ID_WHITELIST) return undefined;
  if (!senderListEnabled(await getStoredLicense())) return undefined;

  let domain = emailDomainFromMailto(info.linkUrl);
  if (!domain) {
    domain = await resolveSenderViaContentScript(tab?.id, info.frameId);
  }
  if (!domain) return undefined;

  const field = id === MENU_ID_BLOCK ? 'blockedSenders' : 'whitelistedSenders';
  await appendDomain(field, domain);
  return domain;
}

/**
 * Attach the click listener. Pair with registerContextMenus().
 * Safe no-op when chrome.contextMenus is not available.
 *
 * Also stashes `handleContextMenuClick` on globalThis under
 * `__mailshadeHandleContextMenuClick` — a single assignment that lets
 * the Playwright spec at tests/e2e/contextmenu-resolver.spec.ts
 * synthesise a chrome.contextMenus.onClicked event from a `sw.evaluate`.
 * Chrome doesn't allow Playwright to dispatch a real onClicked event,
 * and forbidden_paths keeps us from wiring an alternate entry through
 * background.ts. Production callers never reference this global.
 */
export type ContextMenuTaskRunner = <T>(operation: () => Promise<T>) => Promise<T>;

export function attachContextMenuListener(
  runTask: ContextMenuTaskRunner = (operation) => operation(),
): void {
  type G = { __mailshadeHandleContextMenuClick?: typeof handleContextMenuClick };
  (globalThis as unknown as G).__mailshadeHandleContextMenuClick = handleContextMenuClick;
  const api = getChrome()?.contextMenus;
  if (!api) return;
  api.onClicked.addListener((info, tab) => {
    void runTask(() => handleContextMenuClick(info, tab)).catch((err: unknown) => {
      console.error('[contextMenus] click handler failed', err);
    });
  });
}

/**
 * Active-tab client detector — useful for filtering future menu items by
 * supported mail clients. Currently exported as a hook for tests.
 */
export function detectClientFromUrl(url: string | undefined): ClientId | undefined {
  if (!url) return undefined;
  if (/mail\.google\.com/.test(url)) return 'gmail';
  if (/outlook\.live\.com/.test(url)) return 'outlook';
  if (/outlook\.office(365)?\.com/.test(url)) return 'office365';
  if (/mail\.superhuman\.com/.test(url)) return 'superhuman';
  if (/mail\.yahoo\.com/.test(url)) return 'yahoo';
  if (/mail\.proton\.me/.test(url)) return 'protonmail';
  return undefined;
}
