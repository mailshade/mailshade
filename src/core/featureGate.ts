/**
 * Feature gating — single source of truth for "is this user Pro?" and
 * the per-feature limits that flow from that.
 *
 * Spec: docs/03-pricing-tiers.md + docs/09-edge-cases-risks.md row
 * "License re-check / offline grace".
 *
 * Pure functions over a LicenseState — no I/O, safe to call from
 * popup, content scripts, background, and React render paths.
 */

import type { LicenseState, ReportFilter, Settings } from './types';
import { isTrialActive } from './license';

const FREE_REPORT_HISTORY_DAYS = 7;
const FREE_TOP_SENDERS = 10;
const PRO_TOP_SENDERS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * True iff the stored license entitles the user to Pro features RIGHT NOW.
 * Independent of trial — a paid license that is not revoked and has not
 * expired counts as Pro even after the trial window.
 */
export function hasActiveLicense(license: LicenseState, now: number = Date.now()): boolean {
  if (!license.licenseKey) return false;
  if (license.licenseRevoked) return false;
  if (license.licenseIsLifetime) return true;
  const expires = license.licenseExpiresAt;
  // `null` is a valid lifetime marker for the Polar API; treat as no expiry.
  if (expires === null) return true;
  if (expires === undefined) return false;
  return expires > now;
}

/**
 * Pro = active trial OR active paid license.
 * The trial flips off at trialEndsAt + 1ms; the license flips off when
 * revoked, expired, or absent.
 */
export function isPro(license: LicenseState | null | undefined, now: number = Date.now()): boolean {
  if (!license) return false;
  return isTrialActive(license, now) || hasActiveLicense(license, now);
}

/**
 * How many days of history the user can see in the Report dashboard.
 * Pro: Infinity (everything in IndexedDB), Free: 7 days.
 */
export function reportHistoryDays(
  license: LicenseState | null | undefined,
  now: number = Date.now(),
): number {
  return isPro(license, now) ? Number.POSITIVE_INFINITY : FREE_REPORT_HISTORY_DAYS;
}

/** CSV is a Pro report feature. The JSON privacy export is intentionally
 * separate and is available to every user so access to personal data is
 * never tied to a paid entitlement. */
export function csvExportEnabled(
  license: LicenseState | null | undefined,
  now: number = Date.now(),
): boolean {
  return isPro(license, now);
}

/**
 * Apply report limits at the trusted background boundary. UI controls also
 * communicate these limits, but callers cannot bypass them with a hand-made
 * runtime message.
 */
export function constrainReportFilter(
  filter: ReportFilter,
  license: LicenseState | null | undefined,
  now: number = Date.now(),
): ReportFilter {
  const historyDays = reportHistoryDays(license, now);
  const earliest = Number.isFinite(historyDays) ? now - historyDays * DAY_MS : 0;
  const requestedFrom = Number.isFinite(filter.from) ? filter.from : earliest;
  const requestedTo = Number.isFinite(filter.to) ? filter.to : now;
  const to = Math.max(earliest, Math.min(now, Math.max(0, requestedTo)));
  const from = Math.min(to, Math.max(earliest, requestedFrom, 0));
  const limit = topSendersLimit(license, now);
  const requestedLimit =
    typeof filter.bySenderLimit === 'number' && Number.isFinite(filter.bySenderLimit)
      ? Math.max(0, Math.floor(filter.bySenderLimit ?? limit))
      : limit;

  return {
    ...filter,
    from,
    to,
    bySenderLimit: Math.min(requestedLimit, limit),
  };
}

/**
 * Top-N senders shown in the senders table.
 */
export function topSendersLimit(
  license: LicenseState | null | undefined,
  now: number = Date.now(),
): number {
  return isPro(license, now) ? PRO_TOP_SENDERS : FREE_TOP_SENDERS;
}

/**
 * Per-sender controls (block / whitelist toggles, exports filtered by
 * sender). Pro-only — phase 2 actually wires the UI; this gate is the
 * pure decision point.
 */
export function senderListEnabled(
  license: LicenseState | null | undefined,
  now: number = Date.now(),
): boolean {
  return isPro(license, now);
}

/**
 * Content scripts receive an entitlement-aware view of settings from the
 * background. Sender lists stay stored when a trial or subscription ends so
 * they come back after re-activation, but they must not keep changing runtime
 * behaviour while the Pro entitlement is inactive.
 */
export function constrainContentSettings(
  settings: Settings,
  license: LicenseState | null | undefined,
  now: number = Date.now(),
): Settings {
  if (senderListEnabled(license, now)) return settings;
  return {
    ...settings,
    whitelistedSenders: [],
    blockedSenders: [],
  };
}
