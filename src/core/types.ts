/**
 * Core data types for Mailshade.
 * Спецификация — docs/08-data-model.md
 */

import type { CheckoutProvider, CheckoutResume } from './checkoutActivation';
import type { CheckoutPrice } from './billingCheckout';
import type { LocalePreference } from './locales';

export type ClientId = 'gmail' | 'outlook' | 'office365' | 'superhuman' | 'yahoo' | 'protonmail';

/**
 * Ad blocking intentionally remains scoped to webmail in the first Shield
 * release. Do not persist an all-sites value before that separate permission,
 * privacy, and compatibility model exists.
 */
export type AdBlockingMode = 'off' | 'webmail';

/**
 * Unknown-pixel DOM neutralization is an explicit opt-in. Detection remains the
 * safe migration default and is independent from sensitivity and ad blocking.
 */
export type UnknownPixelAction = 'detect-only' | 'neutralize-high-confidence';

/** How an image URL reached the rendered message DOM. */
export type ImageDelivery = 'direct' | 'gmail-proxy' | 'provider-proxy' | 'unknown';

export type VendorCategory = 'marketing' | 'sales' | 'crm' | 'analytics' | 'support' | 'other';

export interface SenderRef {
  name: string;
  email: string;
  emailDomain: string;
  vendor?: string;
}

/**
 * Opaque provider identifiers used to bind a detection to one message or
 * thread. They intentionally contain no subject or message-body text.
 */
export interface MessageContext {
  messageId?: string;
  threadId?: string;
}

export interface BlockedEvent {
  id: string;
  timestamp: number;
  type: 'pixel' | 'link';
  /** Why the DOM signal was classified; absent only on legacy stored rows. */
  evidenceKind?: 'known-pixel-endpoint' | 'heuristic-pixel' | 'known-link-redirect';
  /** Heuristic pixels remain distinguishable from sourced matches. */
  confidence?: 'confirmed' | 'suspected';
  /** DOM neutralization is not a claim that the first network request was prevented. */
  outcome?: 'detected' | 'dom-neutralized';
  /** Provider proxies remain detection-only because upstream fetches are not attributable. */
  delivery?: ImageDelivery;
  /** Tracker origin only; paths/query identifiers are deliberately not persisted. */
  url: string;
  domain: string;
  trackerVendor?: string;
  client: ClientId;
  tabId: number;
  sender?: SenderRef;
  message?: MessageContext;
  /** One mounted/opened DOM view. Stable across polls, new on a later view. */
  occurrenceId?: string;
}

/**
 * Reporting confidence after fail-closed normalization.
 *
 * Older stored rows can be missing `confidence`, and malformed rows can pair
 * `confidence: "confirmed"` with missing or heuristic evidence. Neither case
 * is proof of a tracker, so every consumer must present and aggregate it as
 * suspected instead of silently upgrading it.
 */
export type ReportedEventConfidence = 'confirmed' | 'suspected';

export function reportedEventConfidence(
  event: Pick<BlockedEvent, 'type' | 'confidence' | 'evidenceKind'>,
): ReportedEventConfidence {
  const evidenceMatchesType =
    (event.type === 'pixel' && event.evidenceKind === 'known-pixel-endpoint') ||
    (event.type === 'link' && event.evidenceKind === 'known-link-redirect');
  return event.confidence === 'confirmed' && evidenceMatchesType ? 'confirmed' : 'suspected';
}

export function isConfirmedTrackerEvent(
  event: Pick<BlockedEvent, 'type' | 'confidence' | 'evidenceKind'>,
): boolean {
  return reportedEventConfidence(event) === 'confirmed';
}

/**
 * Presentation-safe image delivery. Legacy or malformed pixel rows are shown
 * as unknown; links do not carry image-delivery metadata.
 */
export function reportedImageDelivery(
  event: Pick<BlockedEvent, 'type' | 'delivery'>,
): ImageDelivery | undefined {
  if (event.type !== 'pixel') return undefined;
  switch (event.delivery as unknown) {
    case 'direct':
    case 'gmail-proxy':
    case 'provider-proxy':
      return event.delivery as ImageDelivery;
    default:
      return 'unknown';
  }
}

export interface SenderStat {
  emailDomain: string;
  vendor?: string;
  totalEvents: number;
  pixelEvents: number;
  linkEvents: number;
  uniqueSenders: number;
  firstSeen: number;
  lastSeen: number;
  last7days: number;
  last30days: number;
  last90days: number;
}

export interface TrackerVendor {
  domain: string;
  /** Optional path prefix for tracker endpoints hosted on a multipurpose domain. */
  pathPrefix?: string;
  /** Match the path prefix only at a DNR separator or end-of-string boundary. */
  pathBoundary?: boolean;
  vendor: string;
  category: VendorCategory;
  icon?: string;
}

export interface Settings {
  clients: Record<ClientId, boolean>;
  /** Independent from email-tracker protection and opt-in for existing users. */
  adBlockingMode: AdBlockingMode;
  /** Independent opt-in action for high-confidence, directly delivered images. */
  unknownPixelAction: UnknownPixelAction;
  aggressiveness: 'strict' | 'balanced' | 'permissive';
  blockLinkTrackers: boolean;
  showInPageIndicator: boolean;
  showLinkWarning: boolean;
  /** Suppress detections/UI/link warnings; known-domain DNR blocks remain active. */
  whitelistedSenders: string[];
  /** Force strict heuristic detection for matching sender domains. */
  blockedSenders: string[];
  /** Higher-priority DNR allow rules for tracker request domains. */
  whitelistedDomains: string[];
  defaultDateRange: '7d' | '30d' | '90d' | 'all';
  theme: 'light' | 'dark' | 'auto';
  locale: LocalePreference;
  reduceMotion: boolean;
  showToasts: boolean;
  telemetryEnabled: boolean;
  shortcuts: {
    openPopup: string;
    openReport: string;
  };
}

export type SettingsPatch = Omit<Partial<Settings>, 'clients' | 'shortcuts'> & {
  clients?: Partial<Settings['clients']>;
  shortcuts?: Partial<Settings['shortcuts']>;
};

export type SettingsListField = 'blockedSenders' | 'whitelistedSenders' | 'whitelistedDomains';
export type SettingsListOperation = 'add' | 'remove';

export interface SettingsListMutation {
  field: SettingsListField;
  operation: SettingsListOperation;
  value: string;
}

export interface LicenseState {
  licenseProvider?: 'lemonsqueezy';
  installedAt: number;
  trialEndsAt: number;
  trialMinDaysSeen?: number;
  trialDismissedUpgradePrompt?: number;
  licenseKey?: string;
  licenseProductId?: string;
  licenseCustomerId?: string;
  licenseActivatedAt?: number;
  licenseLastValidatedAt?: number;
  licenseExpiresAt?: number | null;
  licenseIsLifetime?: boolean;
  licenseIsFounder?: boolean;
  licenseRevoked?: boolean;
  /** Fixed end of the local history recovery/export window after deactivation/revocation. */
  historyRetentionGraceEndsAt?: number;
}

export interface EventFilter {
  client?: ClientId;
  clients?: ClientId[];
  emailDomain?: string;
  type?: 'pixel' | 'link';
  from?: number;
  to?: number;
  limit?: number;
}

export interface ReportFilter {
  from: number;
  to: number;
  client?: ClientId;
  clients?: ClientId[];
  bySenderLimit?: number;
}

export interface MailshadeDataExport {
  mailshade: {
    version: 1;
    exportedAt: string;
    extensionVersion: string;
    events: BlockedEvent[];
    senderStats: SenderStat[];
    settings: Settings;
    /** Raw extension-owned Chrome storage, included for complete portability. */
    storage: {
      sync: Record<string, unknown>;
      local: Record<string, unknown>;
    };
  };
}

export interface Report {
  /** Confirmed tracker events only; suspected/legacy rows are excluded. */
  totalBlocked: number;
  /** Suspected signals kept visible but excluded from every confirmed KPI. */
  suspectedCount: number;
  /** Distinct sender domains among confirmed events only. */
  uniqueSenders: number;
  /** Confirmed known-link redirects only. */
  linkTrackers: number;
  /** Percentage change between confirmed-event windows only. */
  vsPrevious?: number;
  /** Confirmed-event day buckets only. */
  byDay: Array<{ day: string; count: number }>;
  /** Confirmed-event sender rows only. */
  bySender: Array<{
    emailDomain: string;
    vendor?: string;
    count: number;
    lastSeen: number;
  }>;
  /** All evidence rows, each retaining its confidence qualifier. */
  recentActivity: BlockedEvent[];
}

export type RuntimeMessage =
  | { type: 'event:report'; event: BlockedEvent }
  | { type: 'event:list'; filter: EventFilter }
  | { type: 'report:get'; filter: ReportFilter }
  | { type: 'sender:block'; emailDomain: string }
  | { type: 'sender:whitelist'; emailDomain: string }
  | { type: 'domain:whitelist'; domain: string }
  | { type: 'sender:resolve'; tabId: number }
  | { type: 'link:unwrap'; url: string }
  | { type: 'tab-health:get' }
  | { type: 'settings:get' }
  | { type: 'settings:update'; patch: SettingsPatch }
  | ({ type: 'settings:list:mutate' } & SettingsListMutation)
  | { type: 'review-prompt:check' }
  | { type: 'review-prompt:claim' }
  | { type: 'review-prompt:act'; action: 'later' | 'never' | 'review' }
  | { type: 'onboarding:complete'; selectedClients: ClientId[] }
  | { type: 'license:get' }
  | { type: 'license:activate'; key: string; provider?: CheckoutProvider }
  | { type: 'license:deactivate' }
  | {
      type: 'billing:checkout';
      plan: 'founders' | 'lifetime' | 'annual' | 'monthly';
      resume?: CheckoutResume;
      price?: CheckoutPrice;
    }
  | { type: 'billing:activate'; checkoutId: string }
  | { type: 'billing:portal' }
  | { type: 'export:csv'; filter: ReportFilter }
  | { type: 'data:export' }
  | { type: 'data:clear-history' }
  | { type: 'data:clear-all' };

/**
 * Best-effort background-to-extension-UI notifications. Unlike
 * `RuntimeMessage`, these are broadcasts and have no response contract.
 *
 * `license: null` is an explicit tombstone: all extension-owned license and
 * trial state was removed. Receivers apply it directly for immediate,
 * revision-safe state convergence; passive `license:get` reads remain
 * non-initializing.
 */
export type RuntimeNotification =
  | { type: 'blockedEvent:new'; event: BlockedEvent }
  | { type: 'license:changed'; license: LicenseState | null }
  | { type: 'data:changed'; scope: 'history' | 'all' };

/**
 * Link-unwrapper result (src/core/linkUnwrapper.ts).
 * `mode` tells the caller whether the URL was matched and decoded.
 */
export type LinkUnwrapMode = 'param' | 'base64-path' | 'pass-through';

/**
 * How confidently Mailshade recognised a redirect URL.
 *
 * `known` is backed by a vendor-specific pattern and may be recorded as a
 * confirmed tracker event. `heuristic` is deliberately warning-only: it is a
 * high-confidence opaque redirect shape, but is not attributed or counted.
 */
export type LinkRecognition = 'known' | 'heuristic' | 'none';

export interface UnwrappedLink {
  original: string;
  real: string;
  vendor: string | undefined;
  pattern: string | undefined;
  mode: LinkUnwrapMode;
  recognition: LinkRecognition;
}
