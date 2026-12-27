/**
 * DNR pixel blocking scoped to the mail clients the user enabled.
 *
 * The packaged `pixels` ruleset is a read-only template and stays disabled.
 * We clone its rules into the dynamic ruleset with only the enabled inbox
 * initiator domains. That makes the Clients setting real: no inbox opt-in
 * means no network blocking, DOM inspection, or reporting for that inbox.
 */

import type { Settings } from './types';
import { enabledInitiatorDomains, scopeClientsToGrantedHosts } from './clientScope';

export const BUNDLED_RULESET_IDS = ['pixels', 'links'] as const;
export const DEFAULT_ENABLED_RULESET_IDS: readonly BundledRulesetId[] = [];

export type BundledRulesetId = (typeof BUNDLED_RULESET_IDS)[number];

const RULE_BUCKET_SIZE = 5_000;
const BLOCK_RULE_OFFSET = 10_000;
const GMAIL_PROXY_BLOCK_RULE_OFFSET = 15_000;
const ALLOW_RULE_OFFSET = 20_000;
const GMAIL_PROXY_ALLOW_RULE_OFFSET = 25_000;
const OWNED_RULE_MAX = 29_999;

const GMAIL_PROXY_REGEX_PREFIX = String.raw`/(?:proxy|meips)/[A-Za-z0-9_=-]+#https?://`;
const DNR_SEPARATOR_REGEX = String.raw`(?:$|[^A-Za-z0-9_.%\-])`;
// A host-only source filter uses DNR's broad `^` separator, but an embedded
// URL needs a stricter authority boundary. In particular, `@` or `:` after the
// apparent host can make that text userinfo for an unrelated benign host.
const EMBEDDED_HOST_BOUNDARY_REGEX = String.raw`(?:$|[/?#])`;

export interface DynamicPixelRule {
  id: number;
  priority: number;
  action: { type: 'block' | 'allow' };
  condition: {
    urlFilter?: string;
    regexFilter?: string;
    isUrlFilterCaseSensitive?: boolean;
    requestDomains?: string[];
    resourceTypes: string[];
    initiatorDomains: string[];
  };
}

interface TemplatePixelRule {
  id: number;
  priority?: number;
  action: { type: string };
  condition: {
    urlFilter?: string;
    isUrlFilterCaseSensitive?: boolean;
    resourceTypes?: string[];
  };
}

export class DNRUnavailableError extends Error {
  override readonly name = 'DNRUnavailableError';
  constructor(message = 'chrome.declarativeNetRequest is not available in this context') {
    super(message);
  }
}

interface DNRApi {
  updateEnabledRulesets(options: {
    enableRulesetIds?: string[];
    disableRulesetIds?: string[];
  }): Promise<void>;
  getEnabledRulesets(): Promise<string[]>;
  updateDynamicRules?(options: {
    removeRuleIds: number[];
    addRules: DynamicPixelRule[];
  }): Promise<void>;
  getDynamicRules?(): Promise<DynamicPixelRule[]>;
}

let templateRulesPromise: Promise<TemplatePixelRule[]> | null = null;
let syncQueue: Promise<void> = Promise.resolve();

function getDNR(): DNRApi {
  const dnr = (globalThis as { chrome?: { declarativeNetRequest?: DNRApi } }).chrome
    ?.declarativeNetRequest;
  if (
    !dnr ||
    typeof dnr.updateEnabledRulesets !== 'function' ||
    typeof dnr.getEnabledRulesets !== 'function'
  ) {
    throw new DNRUnavailableError();
  }
  return dnr;
}

function getDynamicDNR(): Required<Pick<DNRApi, 'updateDynamicRules' | 'getDynamicRules'>> &
  DNRApi {
  const dnr = getDNR();
  if (typeof dnr.updateDynamicRules !== 'function' || typeof dnr.getDynamicRules !== 'function') {
    throw new DNRUnavailableError('chrome.declarativeNetRequest dynamic rules are unavailable');
  }
  return dnr as Required<Pick<DNRApi, 'updateDynamicRules' | 'getDynamicRules'>> & DNRApi;
}

export async function getEnabledRulesetIds(): Promise<string[]> {
  const ids = await getDNR().getEnabledRulesets();
  return Array.isArray(ids) ? [...ids] : [];
}

/** Static templates must never block clients independently of settings. */
export async function disableBundledRulesets(): Promise<void> {
  const dnr = getDNR();
  const current = new Set(await dnr.getEnabledRulesets());
  const toDisable = BUNDLED_RULESET_IDS.filter((id) => current.has(id));
  if (toDisable.length === 0) return;
  await dnr.updateEnabledRulesets({ disableRulesetIds: [...toDisable] });
}

export async function setRulesetEnabled(
  rulesetId: BundledRulesetId,
  enabled: boolean,
): Promise<void> {
  const dnr = getDNR();
  const current = new Set(await dnr.getEnabledRulesets());
  const isEnabled = current.has(rulesetId);
  if (enabled === isEnabled) return;
  if (enabled) await dnr.updateEnabledRulesets({ enableRulesetIds: [rulesetId] });
  else await dnr.updateEnabledRulesets({ disableRulesetIds: [rulesetId] });
}

function normalizeDomain(value: string): string | null {
  const raw = value
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, '');
  if (!raw || raw.length > 253 || !/^[a-z0-9.-]+$/.test(raw) || !raw.includes('.')) return null;
  return raw;
}

interface ParsedTemplateFilter {
  host: string;
  path: string;
  requiresBoundary: boolean;
}

/**
 * Parse the deliberately narrow filter grammar emitted by
 * scripts/generate-tracker-rules.mjs. Unsupported future filters keep their
 * direct DNR protection but do not get a broader proxy fallback.
 */
function parseTemplateFilter(filter: string): ParsedTemplateFilter | null {
  if (!filter.startsWith('||')) return null;
  let body = filter.slice(2);
  const requiresBoundary = body.endsWith('^');
  if (requiresBoundary) body = body.slice(0, -1);

  const slash = body.indexOf('/');
  const host = (slash === -1 ? body : body.slice(0, slash)).toLowerCase();
  const path = slash === -1 ? '' : body.slice(slash);
  if (
    !host ||
    host.startsWith('.') ||
    host.endsWith('.') ||
    host.includes('..') ||
    !/^[a-z0-9.-]+$/.test(host) ||
    (!path && !requiresBoundary)
  ) {
    return null;
  }
  return { host, path, requiresBoundary };
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

/**
 * Gmail keeps the original image URL after the fragment in its `ci*` proxy
 * URL. Chrome DNR matches the complete GURL (including that fragment), while
 * the fragment is never transmitted to Google's HTTP endpoint. Matching the
 * embedded URL therefore blocks only known tracker proxies and leaves normal
 * Gmail-proxied images alone.
 */
export function gmailProxyRegexForTemplateUrlFilter(filter: string): string | null {
  const parsed = parseTemplateFilter(filter);
  if (!parsed) return null;
  const host = escapeRegexLiteral(parsed.host);
  const path = escapeRegexLiteral(parsed.path);
  const originalHost = String.raw`(?:[a-z0-9-]+\.)*${host}`;
  const boundary = parsed.path
    ? parsed.requiresBoundary
      ? DNR_SEPARATOR_REGEX
      : ''
    : EMBEDDED_HOST_BOUNDARY_REGEX;
  return `${GMAIL_PROXY_REGEX_PREFIX}${originalHost}${path}${boundary}`;
}

function gmailProxyRegexForWhitelistedDomain(domain: string): string {
  const host = escapeRegexLiteral(domain);
  return `${GMAIL_PROXY_REGEX_PREFIX}(?:[a-z0-9-]+\\.)*${host}(?:[/?#]|$)`;
}

/** Pure transformation used by both production sync and contract tests. */
export function buildDynamicPixelRules(
  templates: readonly TemplatePixelRule[],
  settings: Settings,
): DynamicPixelRule[] {
  const initiatorDomains = enabledInitiatorDomains(settings);
  if (initiatorDomains.length === 0) return [];

  const blockTemplates = templates.filter(
    (rule) =>
      Number.isInteger(rule.id) &&
      rule.id > 0 &&
      rule.id < RULE_BUCKET_SIZE &&
      rule.action?.type === 'block' &&
      typeof rule.condition?.urlFilter === 'string',
  );
  const blockRules = blockTemplates.map<DynamicPixelRule>((rule) => ({
    id: BLOCK_RULE_OFFSET + rule.id,
    priority: rule.priority ?? 1,
    action: { type: 'block' },
    condition: {
      urlFilter: rule.condition.urlFilter,
      isUrlFilterCaseSensitive: rule.condition.isUrlFilterCaseSensitive ?? false,
      resourceTypes: rule.condition.resourceTypes?.length
        ? [...rule.condition.resourceTypes]
        : ['image', 'ping'],
      initiatorDomains: [...initiatorDomains],
    },
  }));

  const gmailProxyBlockRules = settings.clients.gmail
    ? blockTemplates.flatMap<DynamicPixelRule>((rule) => {
        const regexFilter = gmailProxyRegexForTemplateUrlFilter(rule.condition.urlFilter!);
        if (!regexFilter) return [];
        return [
          {
            id: GMAIL_PROXY_BLOCK_RULE_OFFSET + rule.id,
            priority: rule.priority ?? 1,
            action: { type: 'block' },
            condition: {
              regexFilter,
              isUrlFilterCaseSensitive: rule.condition.isUrlFilterCaseSensitive ?? false,
              requestDomains: ['googleusercontent.com'],
              resourceTypes: ['image'],
              initiatorDomains: ['mail.google.com'],
            },
          },
        ];
      })
    : [];

  const whitelisted = [
    ...new Set(settings.whitelistedDomains.map(normalizeDomain).filter((v): v is string => !!v)),
  ]
    .sort()
    // The 20,001…24,999 and 25,001…29,999 buckets hold direct and Gmail-proxy
    // allow rules respectively. Sync storage limits make this ceiling
    // unreachable in normal use, but the explicit cap prevents malformed
    // imported data from escaping the owned range.
    .slice(0, RULE_BUCKET_SIZE - 1);
  const allowRules = whitelisted.map<DynamicPixelRule>((domain, index) => ({
    id: ALLOW_RULE_OFFSET + index + 1,
    priority: 2,
    action: { type: 'allow' },
    condition: {
      requestDomains: [domain],
      resourceTypes: ['image', 'ping'],
      initiatorDomains: [...initiatorDomains],
    },
  }));

  const gmailProxyAllowRules = settings.clients.gmail
    ? whitelisted.map<DynamicPixelRule>((domain, index) => ({
        id: GMAIL_PROXY_ALLOW_RULE_OFFSET + index + 1,
        priority: 2,
        action: { type: 'allow' },
        condition: {
          regexFilter: gmailProxyRegexForWhitelistedDomain(domain),
          isUrlFilterCaseSensitive: false,
          requestDomains: ['googleusercontent.com'],
          resourceTypes: ['image'],
          initiatorDomains: ['mail.google.com'],
        },
      }))
    : [];

  return [...blockRules, ...gmailProxyBlockRules, ...allowRules, ...gmailProxyAllowRules];
}

async function loadTemplateRules(): Promise<TemplatePixelRule[]> {
  if (templateRulesPromise) return templateRulesPromise;
  templateRulesPromise = (async () => {
    const runtime = (globalThis as { chrome?: { runtime?: { getURL?: (path: string) => string } } })
      .chrome?.runtime;
    if (typeof runtime?.getURL !== 'function') throw new Error('chrome.runtime.getURL unavailable');
    const response = await fetch(runtime.getURL('rules/pixels.json'));
    if (!response.ok)
      throw new Error(`Unable to load pixel rule template: HTTP ${response.status}`);
    const value = (await response.json()) as unknown;
    if (!Array.isArray(value)) throw new Error('Pixel rule template is not an array');
    return value as TemplatePixelRule[];
  })();
  try {
    return await templateRulesPromise;
  } catch (error) {
    templateRulesPromise = null;
    throw error;
  }
}

function isOwnedRule(rule: DynamicPixelRule): boolean {
  return rule.id > BLOCK_RULE_OFFSET && rule.id <= OWNED_RULE_MAX;
}

function ruleFingerprint(rule: DynamicPixelRule): string {
  return JSON.stringify({
    id: rule.id,
    priority: rule.priority,
    action: rule.action.type,
    urlFilter: rule.condition.urlFilter ?? '',
    regexFilter: rule.condition.regexFilter ?? '',
    isUrlFilterCaseSensitive: rule.condition.isUrlFilterCaseSensitive ?? false,
    requestDomains: [...(rule.condition.requestDomains ?? [])].sort(),
    resourceTypes: [...rule.condition.resourceTypes].sort(),
    initiatorDomains: [...rule.condition.initiatorDomains].sort(),
  });
}

async function syncBlockingRulesOnce(settings: Settings): Promise<void> {
  await disableBundledRulesets();
  const dnr = getDynamicDNR();
  const existing = (await dnr.getDynamicRules()).filter(isOwnedRule);
  let desired: DynamicPixelRule[];
  try {
    const permissionScopedSettings = await scopeClientsToGrantedHosts(settings);
    desired = buildDynamicPixelRules(await loadTemplateRules(), permissionScopedSettings);
  } catch (error) {
    // Fail closed with respect to scope: never leave rules for a previously
    // enabled inbox active when the current template cannot be loaded.
    if (existing.length > 0) {
      await dnr.updateDynamicRules({
        removeRuleIds: existing.map((rule) => rule.id),
        addRules: [],
      });
    }
    throw error;
  }

  const currentFingerprints = existing.map(ruleFingerprint).sort();
  const desiredFingerprints = desired.map(ruleFingerprint).sort();
  if (JSON.stringify(currentFingerprints) === JSON.stringify(desiredFingerprints)) return;
  await dnr.updateDynamicRules({
    removeRuleIds: existing.map((rule) => rule.id),
    addRules: desired,
  });
}

/**
 * Sync storage is not an authority for host access: another Chrome instance
 * can sync `clients.gmail=true` into a profile that never granted Gmail.
 * Dynamic rules must therefore be derived from both the setting and the live
 * optional host grant. Missing/failed permission checks disable the client.
 */
/** Serialize every settings/permission snapshot without poisoning later syncs. */
export function syncBlockingRules(settings: Settings): Promise<void> {
  const next = syncQueue.then(() => syncBlockingRulesOnce(settings));
  syncQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function getActiveRuleCount(): Promise<number> {
  const dnr = getDynamicDNR();
  const [dynamic, staticIds] = await Promise.all([dnr.getDynamicRules(), dnr.getEnabledRulesets()]);
  return dynamic.length + staticIds.length;
}

/** Test-only reset for the module-level template and sync cache. */
export function _resetBlockEngineForTests(): void {
  templateRulesPromise = null;
  syncQueue = Promise.resolve();
}
