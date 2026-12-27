/**
 * Service worker (background script).
 * Архитектура — docs/04-technical-architecture.md
 */

import type {
  BlockedEvent,
  ClientId,
  LicenseState,
  RuntimeMessage,
  Settings,
  SettingsListField,
  SettingsListMutation,
} from '../core/types';
import { recordEvent, getReport, listEvents } from '../core/reportEngine';
import { loadTrackerDb } from '../core/trackerDb';
import { initHawk } from '../utils/hawk';
import { getLicense, getStoredLicense, setLicense } from '../core/license';
import { refreshStoredLicense, validateLicense } from '../core/licensing';
import { activateCheckout, checkoutProvider, createCheckout } from '../core/billingCheckout';
import {
  acceptsCheckoutLicenseValidation,
  checkoutLicensePatch,
} from '../core/checkoutLicensePatch';
import { createBillingPortalUrl } from '../core/billingPortal';
import {
  clearPendingCheckoutActivation,
  clearCheckoutAttempt,
  findCheckoutAttempt,
  getOrStartCheckoutAttempt,
  loadPendingCheckoutActivation,
  openCheckoutTab,
  pendingMatchesCheckout,
  saveCheckoutAttempt,
  savePendingCheckoutActivation,
} from '../core/checkoutActivation';
import { attachContextMenuListener, registerContextMenus } from '../core/contextMenus';
import { markFirstRunComplete } from '../core/onboarding';
import { CONTENT_SCRIPT_DEFINITIONS } from '../core/contentScripts';
import { applyClientRuntimeState } from '../core/clientRuntimeState';
import { DataMutationCoordinator } from '../core/dataMutationCoordinator';
import { SerialOperationCoordinator } from '../core/serialOperationCoordinator';
import { SettingsRuntimeSyncCoordinator } from '../core/settingsRuntimeSync';
import { isCheckoutSuccessUrl, syncCheckoutSuccessBridge } from '../core/checkoutSuccessBridge';
import { reconcilePermissionsAndSettings } from '../core/permissionSync';
import { attachTabInjector, urlMatches } from '../core/tabInjector';
import { getActiveTabHealth } from '../core/tabHealth';
import {
  SETTINGS_STORAGE_KEY,
  getSettings,
  mutateSettingsList,
  updateSettings,
} from '../core/settings';
import { applyBadgeForSettings } from '../core/badge';
import { syncInboxAdRules } from '../core/inboxAdRules';
import { unwrapUrl } from '../core/linkUnwrapper';
import { serializeEvents } from '../utils/csv';
import {
  constrainContentSettings,
  constrainReportFilter,
  csvExportEnabled,
  hasActiveLicense,
  senderListEnabled,
} from '../core/featureGate';
import {
  clearAllStoredData,
  clearHistory,
  createDataExport,
  pruneHistoryForLicense,
} from '../core/dataManagement';
import {
  historyRetentionGraceEndsAt,
  historyRetentionGraceEndsAtFrom,
} from '../core/historyRetention';
import { activateLocale, initializeI18n, subscribeI18n } from '../utils/i18n';
import {
  checkReviewPrompt,
  claimReviewPrompt,
  recordReviewPromptAction,
} from '../core/reviewPrompt';
import { MAILSHADE_CWS_ITEM_ID, openMailshadeReviewPage } from '../core/reviewStore';
import { canonicalizeReportedEvent } from '../core/reportedEvent';
import { markHistoryRetentionDisclosureRequired } from '../core/historyRetentionDisclosure';

void initHawk('background').catch(() => {});

interface RuntimeSenderLike {
  tab?: { id?: number; url?: string };
  url?: string;
  origin?: string;
}

const settingsRuntimeSync = new SettingsRuntimeSyncCoordinator({
  applyRuntime: applyClientRuntimeState,
  applyLocale: async (settings) => {
    await initializeI18n({ syncDocument: false }).catch(() => undefined);
    await activateLocale(settings.locale).catch(() => undefined);
  },
  applyBadge: applyBadgeForSettings,
});
const inboxAdRuntimeSync = new SettingsRuntimeSyncCoordinator({
  applyRuntime: syncInboxAdRules,
  applyLocale: async () => undefined,
  applyBadge: async () => undefined,
});
const dataMutations = new DataMutationCoordinator();
const licenseOperations = new SerialOperationCoordinator();
const checkoutOperations = new SerialOperationCoordinator();

/**
 * Give tracker protection and Mailshade Shield the exact same revision-safe
 * settings snapshot while keeping their failure domains independent. Ad
 * blocking fails open and logs locally; it must never disable tracker
 * protection or reject an otherwise valid settings mutation.
 */
function requestSettingsEffects(loadSettings: () => Promise<Settings>): Promise<void> {
  const loaded = Promise.resolve().then(loadSettings);
  const trackerSync = settingsRuntimeSync.request(() => loaded);
  const inboxAdSync = inboxAdRuntimeSync
    .request(() => loaded)
    .catch((err: unknown) => {
      console.error('[background] Mailshade Shield ad-rule sync failed', err);
    });
  return Promise.all([trackerSync, inboxAdSync]).then(() => undefined);
}

export default defineBackground(() => {
  console.info('Mailshade background started', { id: browser.runtime.id });
  const i18nReady = initializeI18n({ syncDocument: false }).catch((err: unknown) => {
    console.error('[background] i18n initialization failed', err);
  });
  subscribeI18n(() => {
    void registerContextMenus().catch((err: unknown) => {
      console.error('[background] localized context-menu refresh failed', err);
    });
  });

  // Verify document_start runtimes after supported navigations. A registration
  // race gets one guarded reload; late executeScript cannot safely beat page
  // capture listeners. The attached flag makes this listener idempotent.
  try {
    attachTabInjector();
  } catch (err) {
    console.error('[background] attachTabInjector failed', err);
  }

  // Warm the tracker-vendor DB. Pixel rules are synchronized below only after
  // permissions and enabled-client settings have been reconciled.
  void loadTrackerDb().catch((err: unknown) => {
    console.error('[background] loadTrackerDb (boot) failed', err);
  });
  void dataMutations
    .run(async () => pruneHistoryForLicense(await getStoredLicense()))
    .catch((err: unknown) => {
      console.error('[background] history prune (boot) failed', err);
    });
  void syncCheckoutSuccessBridge().catch((err: unknown) => {
    console.error('[background] checkout bridge sync (boot) failed', err);
  });
  // Boot: load synced client intent, then gate runtime state with this
  // profile's live host grants. Local permissions never rewrite sync state.
  const bootReady = Promise.all([
    i18nReady,
    requestSettingsEffects(reconcilePermissionsAndSettings),
  ]).catch((err: unknown) => {
    console.error('[background] boot reconcile/sync failed', err);
  });

  // Diagnostic: surfaces Chrome 148+ master-toggle quirk where the UI shows
  // "auto-allow" but chrome.permissions.contains still returns false.
  // Visible via chrome://extensions → "service worker" link → SW console.
  void chrome.permissions.getAll().then((all) => {
    console.info('[mailshade.boot] chrome.permissions.getAll =>', all);
  });
  for (const def of CONTENT_SCRIPT_DEFINITIONS) {
    void chrome.permissions.contains({ origins: def.matches }).then((granted) => {
      console.info(`[mailshade.boot] permissions.contains ${def.client} =>`, granted, def.matches);
    });
  }
  void chrome.scripting
    .getRegisteredContentScripts({ ids: CONTENT_SCRIPT_DEFINITIONS.map((d) => d.id) })
    .then((scripts) =>
      console.info(
        '[mailshade.boot] registered scripts =>',
        scripts.map((s) => s.id),
      ),
    );

  // First install: open onboarding. Blocking remains off until a client is
  // explicitly enabled and its host permission is granted.
  // Context-menu registration also goes here — chrome.contextMenus.create
  // state persists across SW restarts, so onInstalled is the correct
  // place. Chrome DOES re-fire onInstalled on update; registerContextMenus
  // calls chrome.contextMenus.removeAll first, so re-runs never throw
  // "duplicate id".
  browser.runtime.onInstalled.addListener(async ({ reason, previousVersion }) => {
    const runtimeSync = requestSettingsEffects(reconcilePermissionsAndSettings);
    if (reason === 'install' || reason === 'update') {
      try {
        await browser.runtime.setUninstallURL?.(
          'https://mailshade.org/support/#uninstall-feedback',
        );
      } catch (err) {
        console.warn('[background] uninstall feedback registration failed', err);
      }
    }
    if (reason === 'install') {
      // This is the only lifecycle event that starts a fresh local trial.
      // Await persistence before opening onboarding so passive reads can stay
      // strictly non-initializing after a later privacy deletion.
      try {
        await dataMutations.run(() => getLicense());
      } catch (err) {
        console.error('[background] initial trial seed failed', err);
      }
      browser.tabs.create({ url: browser.runtime.getURL('/onboarding.html') });
    } else if (reason === 'update') {
      try {
        await markHistoryRetentionDisclosureRequired(previousVersion);
      } catch (err) {
        console.error('[background] retention disclosure marker failed', err);
      }
    }
    try {
      await i18nReady;
      await registerContextMenus();
    } catch (err) {
      console.error('[background] registerContextMenus (onInstalled) failed', err);
    }
    try {
      await Promise.all([runtimeSync, syncCheckoutSuccessBridge()]);
    } catch (err) {
      console.error('[background] reconcile/sync (onInstalled) failed', err);
    }
  });

  // onClicked listener must be attached on every SW wake (it's stored on
  // the SW, not in extension state). Idempotent because addListener is a
  // no-op if the same fn instance is added twice, and registerContextMenus
  // is bound once per module evaluation.
  try {
    attachContextMenuListener((operation) => dataMutations.run(operation));
  } catch (err) {
    console.error('[background] attachContextMenuListener failed', err);
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync' || !changes[SETTINGS_STORAGE_KEY]) return;
    void requestSettingsEffects(getSettings).catch((err: unknown) => {
      console.error('[background] settings runtime sync failed', err);
    });
  });

  // Local host permission changes immediately re-gate scripts and DNR rules;
  // they never rewrite the user's synced enablement intent.
  chrome.permissions.onAdded.addListener(() => {
    void Promise.all([
      requestSettingsEffects(reconcilePermissionsAndSettings),
      syncCheckoutSuccessBridge(),
    ]).catch((err: unknown) => {
      console.error('[background] permissions.onAdded reconcile failed', err);
    });
  });

  chrome.permissions.onRemoved.addListener(() => {
    void Promise.all([
      requestSettingsEffects(reconcilePermissionsAndSettings),
      syncCheckoutSuccessBridge(),
    ]).catch((err: unknown) => {
      console.error('[background] permissions.onRemoved reconcile failed', err);
    });
  });

  // Commands
  browser.commands.onCommand.addListener(async (command) => {
    if (command === 'open-report') {
      browser.tabs.create({ url: browser.runtime.getURL('/report.html') });
    }
  });

  // Messaging
  browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // A settings mutation arriving during boot must not be overwritten by the
    // initial permission reconciliation. Queue messages behind that one-time
    // boot barrier; the catch above resolves it even if reconciliation fails.
    bootReady
      .then(() => coordinateMessage(msg as RuntimeMessage, sender))
      .then(sendResponse)
      .catch((err: Error) => {
        console.error('Message handler error', err);
        sendResponse({ error: err.message });
      });
    return true;
  });

  // License re-validation alarm (every 24h). The handler short-circuits
  // when no key is stored, so a Free / trial user never makes a Polar
  // network call.
  browser.alarms.create('license-revalidate', { periodInMinutes: 60 * 24 });
  browser.alarms.create('history-prune', { periodInMinutes: 60 });
  browser.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === 'history-prune') {
      try {
        await dataMutations.run(async () => pruneHistoryForLicense(await getStoredLicense()));
      } catch (err) {
        console.error('[background] history prune failed', err);
      }
      return;
    }
    if (alarm.name !== 'license-revalidate') return;
    try {
      await dataMutations.run(() =>
        licenseOperations.run(async () => {
          const before = await getStoredLicense();
          if (!before?.licenseKey) return;
          const after = await refreshStoredLicense();
          if (!after) return;
          if (
            before.licenseRevoked !== after.licenseRevoked ||
            before.licenseLastValidatedAt !== after.licenseLastValidatedAt ||
            before.licenseExpiresAt !== after.licenseExpiresAt ||
            before.historyRetentionGraceEndsAt !== after.historyRetentionGraceEndsAt
          ) {
            broadcastLicenseChanged(after);
          }
          await pruneHistoryForLicense(after);
        }),
      );
    } catch (err) {
      console.error('[background] license revalidation failed', err);
    }
  });
});

function broadcastLicenseChanged(license: LicenseState | null): void {
  // `null` is an explicit deletion tombstone. Receivers apply it directly so
  // their UI updates immediately without an unnecessary background round-trip.
  const payload = { type: 'license:changed' as const, license };
  try {
    const result = (browser.runtime.sendMessage as (m: unknown) => Promise<unknown>)(payload);
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    // no listeners (e.g. popup closed) — broadcast is best-effort.
  }
}

function broadcastBlockedEvent(event: BlockedEvent): void {
  const payload = { type: 'blockedEvent:new' as const, event };
  try {
    const result = (browser.runtime.sendMessage as (m: unknown) => Promise<unknown>)(payload);
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    // no listeners open — best-effort live refresh signal.
  }
}

function broadcastDataChanged(scope: 'history' | 'all'): void {
  const payload = { type: 'data:changed' as const, scope };
  try {
    const result = (browser.runtime.sendMessage as (m: unknown) => Promise<unknown>)(payload);
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    // no open extension page — broadcast is best-effort.
  }
}

async function recordAndBroadcast(event: BlockedEvent): Promise<boolean> {
  const inserted = await recordEvent(event);
  if (inserted) broadcastBlockedEvent(event);
  return inserted;
}

function enrichEventFromSender(event: BlockedEvent, sender?: RuntimeSenderLike): BlockedEvent {
  return {
    ...event,
    tabId: sender?.tab?.id ?? -1,
  };
}

async function eventSenderIsAuthorized(
  event: BlockedEvent,
  sender?: RuntimeSenderLike,
  currentSettings?: Settings,
): Promise<boolean> {
  if (typeof sender?.tab?.id !== 'number') return false;
  const definition = CONTENT_SCRIPT_DEFINITIONS.find((item) => item.client === event.client);
  if (!definition) return false;

  const senderUrls = [sender.tab.url, sender.url, sender.origin].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  if (!senderUrls.some((value) => urlMatches(value, definition.matches))) return false;

  const [settings, granted] = await Promise.all([
    currentSettings ?? getSettings(),
    chrome.permissions.contains({ origins: definition.matches }).catch(() => false),
  ]);
  return Boolean(settings.clients[event.client] && granted);
}

async function mutateDomainList(mutation: SettingsListMutation): Promise<Settings> {
  let mutated!: Settings;
  await requestSettingsEffects(async () => {
    mutated = await mutateSettingsList(mutation);
    // A storage event from another settings source can supersede this
    // mutation while its runtime effects are being applied.
    return getSettings();
  });
  return getSettings().catch(() => mutated);
}

async function addDomainToList(field: SettingsListField, value: string): Promise<Settings> {
  return mutateDomainList({ field, operation: 'add', value });
}

function coordinateMessage(msg: RuntimeMessage, sender?: RuntimeSenderLike): Promise<unknown> {
  const operation = () => handleMessage(msg, sender);
  // Reserve semantic intent queues only after admission through the data
  // barrier. Checkout activation reserves its license intent before it waits
  // behind an older checkout; therefore a later deactivation can never jump
  // ahead and then be overwritten by that earlier activation.
  let coordinatedOperation = operation;
  if (msg.type === 'billing:activate') {
    coordinatedOperation = () => licenseOperations.run(() => checkoutOperations.run(operation));
  } else if (msg.type === 'billing:checkout') {
    coordinatedOperation = () => checkoutOperations.run(operation);
  } else if (
    msg.type === 'license:activate' ||
    msg.type === 'license:deactivate' ||
    msg.type === 'license:get'
  ) {
    coordinatedOperation = () => licenseOperations.run(operation);
  }
  return msg.type === 'data:clear-all' || msg.type === 'data:clear-history'
    ? dataMutations.runExclusive(coordinatedOperation)
    : dataMutations.run(coordinatedOperation);
}

async function handleMessage(msg: RuntimeMessage, sender?: RuntimeSenderLike): Promise<unknown> {
  switch (msg.type) {
    case 'event:report': {
      const settings = await getSettings();
      if (!(await eventSenderIsAuthorized(msg.event, sender, settings))) {
        return { ok: false, error: 'unauthorized-sender' as const };
      }
      const canonicalEvent = canonicalizeReportedEvent(msg.event, settings);
      if (!canonicalEvent) {
        return { ok: false, error: 'invalid-event' as const };
      }
      const event = enrichEventFromSender(canonicalEvent, sender);
      await recordAndBroadcast(event);
      return { ok: true };
    }
    case 'report:get': {
      const license = await getStoredLicense();
      return getReport(constrainReportFilter(msg.filter, license));
    }
    case 'event:list': {
      const license = await getStoredLicense();
      const constrained = constrainReportFilter(
        {
          from: msg.filter.from ?? 0,
          to: msg.filter.to ?? Date.now(),
          clients: msg.filter.clients,
          client: msg.filter.client,
        },
        license,
      );
      return listEvents({ ...msg.filter, from: constrained.from, to: constrained.to });
    }
    case 'tab-health:get': {
      // Only extension-owned UI may ask background to inspect the active tab.
      // The response itself is sanitized and never contains URL/title/error
      // strings, but keeping the operation internal also prevents content
      // scripts from using it as a cross-tab presence oracle.
      const extensionRoot = browser.runtime.getURL('/');
      if (!sender?.url?.startsWith(extensionRoot)) return { state: 'unavailable' as const };
      return getActiveTabHealth();
    }
    case 'settings:get': {
      const [settings, license] = await Promise.all([getSettings(), getStoredLicense()]);
      return constrainContentSettings(settings, license);
    }
    case 'review-prompt:check':
    case 'review-prompt:claim': {
      if (
        browser.runtime.id !== MAILSHADE_CWS_ITEM_ID ||
        !sender?.url?.startsWith('chrome-extension://')
      ) {
        return { show: false };
      }
      return msg.type === 'review-prompt:check' ? checkReviewPrompt() : claimReviewPrompt();
    }
    case 'review-prompt:act': {
      if (
        browser.runtime.id !== MAILSHADE_CWS_ITEM_ID ||
        !sender?.url?.startsWith('chrome-extension://')
      ) {
        return { ok: false, error: 'unauthorized-sender' as const };
      }
      if (msg.action === 'review') {
        await openMailshadeReviewPage();
      }
      await recordReviewPromptAction(msg.action);
      return { ok: true };
    }
    case 'settings:update': {
      let settings!: Settings;
      await requestSettingsEffects(async () => {
        settings = await updateSettings(msg.patch);
        // A sync-storage change from another profile can land between this
        // write and its callback. Apply the current snapshot, not the local
        // mutation's potentially superseded return value.
        return getSettings();
      });
      return settings;
    }
    case 'onboarding:complete': {
      if (!sender?.url?.startsWith('chrome-extension://')) {
        return { ok: false, error: 'unauthorized-sender' as const };
      }
      const validClients = new Set<ClientId>([
        'gmail',
        'outlook',
        'office365',
        'superhuman',
        'yahoo',
        'protonmail',
      ]);
      if (!msg.selectedClients.every((client) => validClients.has(client))) {
        return { ok: false, error: 'invalid-client' as const };
      }
      const selectedClients = [...new Set(msg.selectedClients)];
      const onboarding = await markFirstRunComplete(selectedClients);
      const license = await getLicense();
      return { onboarding, license };
    }
    case 'settings:list:mutate': {
      if (
        msg.field !== 'blockedSenders' &&
        msg.field !== 'whitelistedSenders' &&
        msg.field !== 'whitelistedDomains'
      ) {
        return { error: 'invalid-settings-list-field' };
      }
      if (msg.operation !== 'add' && msg.operation !== 'remove') {
        return { error: 'invalid-settings-list-operation' };
      }
      if (msg.field !== 'whitelistedDomains' && !senderListEnabled(await getStoredLicense())) {
        return { error: 'pro-required' };
      }
      return mutateDomainList(msg);
    }
    case 'sender:block': {
      if (!senderListEnabled(await getStoredLicense())) return { error: 'pro-required' };
      return addDomainToList('blockedSenders', msg.emailDomain);
    }
    case 'sender:whitelist': {
      if (!senderListEnabled(await getStoredLicense())) return { error: 'pro-required' };
      return addDomainToList('whitelistedSenders', msg.emailDomain);
    }
    case 'domain:whitelist':
      return addDomainToList('whitelistedDomains', msg.domain);
    case 'sender:resolve':
      return resolveSenderForTab(msg.tabId);
    case 'link:unwrap':
      return unwrapUrl(msg.url);
    case 'export:csv': {
      const license = await getStoredLicense();
      if (!csvExportEnabled(license)) return { error: 'pro-required' };
      const filter = constrainReportFilter(msg.filter, license);
      const events = await listEvents({
        from: filter.from,
        to: filter.to,
        client: filter.client,
        clients: filter.clients,
      });
      return serializeEvents(events);
    }
    case 'data:export':
      return createDataExport();
    case 'data:clear-history':
      await clearHistory();
      broadcastDataChanged('history');
      return { ok: true };
    case 'data:clear-all': {
      await clearAllStoredData();
      const settings = await getSettings();
      // Reserve the runtime-sync revision only after destructive storage work.
      // A permission/storage callback that overlaps deletion can read the old
      // snapshot, but it cannot make this post-clear defaults transaction stale.
      await requestSettingsEffects(() => Promise.resolve(settings));
      broadcastLicenseChanged(null);
      broadcastDataChanged('all');
      return { ok: true, settings };
    }
    case 'license:get': {
      const license = await getStoredLicense();
      if (
        license?.licenseKey &&
        !license.licenseRevoked &&
        typeof license.licenseExpiresAt === 'number' &&
        license.licenseExpiresAt <= Date.now()
      ) {
        const renewed = await refreshStoredLicense();
        if (renewed) broadcastLicenseChanged(renewed);
        return renewed;
      }
      return license;
    }
    case 'license:activate': {
      if (
        msg.provider !== undefined &&
        msg.provider !== 'polar' &&
        msg.provider !== 'lemonsqueezy'
      ) {
        throw new Error('invalid-license-provider');
      }
      const validated = await validateLicense(msg.key, Date.now(), msg.provider);
      if (!validated) throw new Error('license-validation-unavailable');
      if (!hasActiveLicense(validated)) return validated;
      const next = validated;
      broadcastLicenseChanged(next);
      return next;
    }
    case 'license:deactivate': {
      const existing = await getStoredLicense();
      if (!existing) {
        broadcastLicenseChanged(null);
        return null;
      }
      const now = Date.now();
      const recoveryEndsAt = hasActiveLicense(existing, now)
        ? historyRetentionGraceEndsAtFrom(now)
        : historyRetentionGraceEndsAt(existing, now);
      const next = await setLicense({
        licenseKey: undefined,
        licenseProvider: undefined,
        licenseRevoked: false,
        licenseLastValidatedAt: undefined,
        licenseProductId: undefined,
        licenseCustomerId: undefined,
        licenseActivatedAt: undefined,
        licenseExpiresAt: undefined,
        licenseIsLifetime: undefined,
        licenseIsFounder: undefined,
        historyRetentionGraceEndsAt: recoveryEndsAt,
      });
      broadcastLicenseChanged(next);
      return next;
    }
    case 'billing:checkout': {
      // Only extension-internal pages (popup/options/onboarding) initiate checkouts.
      if (!sender?.url?.startsWith('chrome-extension://')) {
        return { ok: false, error: 'unauthorized-sender' as const };
      }
      if (!(await syncCheckoutSuccessBridge())) {
        return { ok: false, error: 'checkout-success-permission-missing' as const };
      }
      const selectedAttempt = msg.resume && (await findCheckoutAttempt(msg.resume.checkoutId));
      if (
        msg.resume &&
        (!selectedAttempt || selectedAttempt.plan !== msg.plan || selectedAttempt.superseded)
      ) {
        return { ok: false, error: 'checkout-attempt-mismatch' };
      }
      const { attempt, retry } = selectedAttempt
        ? { attempt: selectedAttempt, retry: true }
        : await getOrStartCheckoutAttempt(msg.plan, checkoutProvider());
      if (attempt.checkoutId && !selectedAttempt) {
        return { ok: false, error: 'checkout-already-issued', checkoutId: attempt.checkoutId };
      }
      const confirmRecoveredCheckout = retry && !attempt.checkoutId && !attempt.quoteRejected;
      if (attempt.quoteRejected) {
        await saveCheckoutAttempt({ ...attempt, quoteRejected: false });
      }
      const result = await createCheckout({
        ...attempt,
        retry,
        requirePolarQuote: true,
        expectedCheckoutId: attempt.checkoutId,
        currency: attempt.checkoutId ? undefined : msg.price?.currency,
        expectedAmount: attempt.checkoutId ? undefined : msg.price?.amount,
      });
      if (!result.ok) {
        if (
          result.httpStatus === 409 &&
          (result.error === 'checkout-expired' ||
            result.error === 'checkout-price-changed' ||
            result.error === 'checkout-attempt-mismatch')
        ) {
          await saveCheckoutAttempt({ ...attempt, superseded: true });
        } else if (
          !attempt.checkoutId &&
          !confirmRecoveredCheckout &&
          result.httpStatus === 503 &&
          result.error === 'checkout-price-unavailable'
        ) {
          await saveCheckoutAttempt({ ...attempt, quoteRejected: true });
        }
        return result;
      }
      if (
        attempt.checkoutId &&
        (result.checkoutId !== attempt.checkoutId || result.provider !== attempt.provider)
      ) {
        return { ok: false, error: 'checkout-attempt-mismatch' };
      }

      const pending = { ...attempt, checkoutId: result.checkoutId, provider: result.provider };
      try {
        if (result.checkoutId) await saveCheckoutAttempt(pending);
        else await savePendingCheckoutActivation(pending);
        // A lost response may conceal a session from another quote or seller.
        if (confirmRecoveredCheckout) {
          return result.checkoutId
            ? { ok: false, error: 'checkout-already-issued', checkoutId: result.checkoutId }
            : { ok: false, error: 'checkout-id-missing' };
        }
        const tabResult = await openCheckoutTab(
          msg.plan,
          result.checkoutId,
          result.url,
          isCheckoutSuccessUrl(result.url),
          msg.resume?.action ? msg.resume : undefined,
        );
        return { ...result, ...tabResult };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    case 'billing:activate': {
      // Only the mailshade.org/upgrade-success content script sends this message.
      if (!isCheckoutSuccessUrl(sender?.url)) {
        return { ok: false, error: 'unauthorized-sender' as const };
      }
      const checkoutId = msg.checkoutId.trim();
      if (!checkoutId) return { ok: false, error: 'invalid-checkout-id' };
      const attempt = await findCheckoutAttempt(checkoutId);
      const pending = attempt ?? (await loadPendingCheckoutActivation());
      if (!pending) return { ok: false, error: 'no-pending-checkout' };
      if (!pendingMatchesCheckout(pending, checkoutId)) {
        return { ok: false, error: 'checkout-mismatch' };
      }

      const result = await activateCheckout({
        checkoutId,
        activationToken: pending.activationToken,
        provider: pending.provider,
      });
      if (!result.ok) return result;
      if (!result.key) return { ok: false, error: 'missing-key' as const };

      const validated = await validateLicense(result.key, Date.now(), pending.provider);
      if (!acceptsCheckoutLicenseValidation(result.key, validated)) {
        return { ok: false, error: 'license-validation-failed' };
      }

      const checkoutPatch = checkoutLicensePatch(pending, result, validated);
      const nextLicense =
        Object.keys(checkoutPatch).length > 0 ? await setLicense(checkoutPatch) : validated;

      if (attempt) await clearCheckoutAttempt(attempt.activationToken);
      else await clearPendingCheckoutActivation(pending);
      broadcastLicenseChanged(nextLicense);
      return { ok: true, license: nextLicense };
    }
    case 'billing:portal': {
      // Only extension-internal pages open the billing portal.
      if (!sender?.url?.startsWith('chrome-extension://')) {
        return { ok: false, error: 'unauthorized-sender' as const };
      }
      const license = await getStoredLicense();
      const result = await createBillingPortalUrl(license);
      await browser.tabs.create({ url: result.url });
      return result;
    }
    default:
      return { error: `unknown message type: ${(msg as { type: string }).type}` };
  }
}

async function resolveSenderForTab(tabId: number): Promise<unknown> {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'content:resolveSenderAtElement' });
  } catch {
    return { ok: false, reason: 'no-target' };
  }
}
