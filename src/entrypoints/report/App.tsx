/**
 * Standalone Report dashboard. Spec: docs/02-screens-ui.md §2.
 *
 * Composition:
 *   FilterBar  (date range + client multiselect + ExportCsvButton)
 *   4× KpiCard (blocked / senders / link / vs-prev delta)
 *   ActivityChart (Recharts AreaChart bound to report.byDay)
 *   SendersTable  (Free: top 10, Pro: top 30 + sender controls)
 *   RecentActivityLog (last 50 events)
 *
 * Filter changes are debounced 200 ms before re-firing report:get.
 * Report limits and CSV entitlement are also enforced in the background.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../../utils/i18n-react';
import type {
  LicenseState,
  Report,
  ReportFilter,
  RuntimeNotification,
  Settings,
} from '../../core/types';
import { ComparisonKpiCard, KpiCard } from '../../ui/components/KpiCard';
import { ActivityChart } from '../../ui/components/ActivityChart';
import { FilterBar, type FilterValue, type RangeKey } from '../../ui/components/FilterBar';
import { SendersTable } from '../../ui/components/SendersTable';
import { RecentActivityLog } from '../../ui/components/RecentActivityLog';
import { ExportCsvButton } from '../../ui/components/ExportCsvButton';
import { TrialBannerReact, type TrialBannerState } from '../../ui/components/TrialBanner';
import { EmptyState } from '../../ui/EmptyState';
import { LoadingSkeleton } from '../../ui/LoadingSkeleton';
import { Tooltip } from '../../ui/Tooltip';
import { isPro as isProGate } from '../../core/featureGate';
import { daysLeftInTrial, trialStateLabel } from '../../core/license';
import { fetchLicense as fetchLicenseRpc } from '../../utils/popupBridge';
import { downloadCsvText } from '../../utils/csv';
import { useEntitlementClock } from '../../utils/useEntitlementClock';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEBOUNCE_MS = 200;
const REPORT_SENDER_LIMIT = 30;

function rangeToBounds(
  range: RangeKey,
  now: number,
  customFrom?: string,
  customTo?: string,
): { from: number; to: number } | null {
  const to = now;
  switch (range) {
    case 'today': {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      return { from: start.getTime(), to };
    }
    case '7d':
      return { from: now - 7 * DAY_MS, to };
    case '30d':
      return { from: now - 30 * DAY_MS, to };
    case '90d':
      return { from: now - 90 * DAY_MS, to };
    case 'all':
      return { from: 0, to };
    case 'custom': {
      if (!customFrom || !customTo) return null;
      const customStart = new Date(`${customFrom}T00:00:00`).getTime();
      const customEnd = new Date(`${customTo}T23:59:59.999`).getTime();
      if (!Number.isFinite(customStart) || !Number.isFinite(customEnd)) return null;
      return {
        from: Math.min(customStart, customEnd),
        to: Math.min(now, Math.max(customStart, customEnd)),
      };
    }
  }
}

function toReportFilter(current: FilterValue, now: number): ReportFilter | null {
  const bounds = rangeToBounds(current.range, now, current.customFrom, current.customTo);
  if (!bounds) return null;
  const allSelected = current.clients.length === 0 || current.clients.length >= 6;
  return {
    ...bounds,
    bySenderLimit: REPORT_SENDER_LIMIT,
    ...(allSelected ? {} : { clients: current.clients }),
  };
}

function isSettings(value: unknown): value is Settings {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Settings>;
  return (
    Array.isArray(candidate.blockedSenders) &&
    typeof candidate.defaultDateRange === 'string' &&
    typeof candidate.theme === 'string'
  );
}

function ReportHeader({ title }: { title: string }) {
  return (
    <header className="mb-6 flex items-center justify-between">
      <div className="flex items-center gap-3">
        <img src="/icon.svg" alt="" className="h-9 w-9 rounded-lg" aria-hidden="true" />
        <h1 className="text-xl font-semibold">{title}</h1>
      </div>
    </header>
  );
}

export default function App() {
  const t = useT();
  const [report, setReport] = useState<Report | null>(null);
  const [license, setLicense] = useState<LicenseState | null>(null);
  const licenseRef = useRef<LicenseState | null>(null);
  const licenseRevisionRef = useRef(0);
  const entitlementRevision = useEntitlementClock(license);
  const [ready, setReady] = useState(false);
  const [filter, setFilter] = useState<FilterValue>({ range: '7d', clients: [] });
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const [blockedDomains, setBlockedDomains] = useState<ReadonlySet<string>>(new Set());
  const [exportError, setExportError] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reportRequestRevisionRef = useRef(0);
  const settingsRequestRevisionRef = useRef(0);

  const fetchReport = useCallback(async (current: FilterValue) => {
    const requestRevision = ++reportRequestRevisionRef.current;
    const reqFilter = toReportFilter(current, Date.now());
    if (!reqFilter) return;
    const r = (await browser.runtime.sendMessage({
      type: 'report:get',
      filter: reqFilter,
    })) as Report | undefined;
    if (r && requestRevision === reportRequestRevisionRef.current) setReport(r);
  }, []);

  const refreshCurrentEffectiveFilter = useCallback(() => {
    const current = filterRef.current;
    const effective =
      !isProGate(licenseRef.current) && current.range !== 'today' && current.range !== '7d'
        ? { ...current, range: '7d' as const }
        : current;
    filterRef.current = effective;
    if (effective !== current) setFilter(effective);
    void fetchReport(effective);
  }, [fetchReport]);

  const refreshEffectiveSettings = useCallback(async () => {
    const requestRevision = ++settingsRequestRevisionRef.current;
    const settingsResult = await (
      browser.runtime.sendMessage({ type: 'settings:get' }) as Promise<unknown>
    ).catch(() => undefined);
    if (requestRevision === settingsRequestRevisionRef.current && isSettings(settingsResult)) {
      setBlockedDomains(new Set(settingsResult.blockedSenders));
    }
  }, []);

  // Single effect: debounce-on-filter-change AND initial fetch. The
  // 200 ms wait on mount is acceptable for a full-tab dashboard.
  useEffect(() => {
    if (!ready) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void fetchReport(filter);
    }, DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [filter, fetchReport, ready]);

  useEffect(() => {
    const licenseRevisionAtStart = licenseRevisionRef.current;
    const settingsRevisionAtStart = settingsRequestRevisionRef.current;
    void (async () => {
      try {
        const [lic, settingsResult] = await Promise.all([
          fetchLicenseRpc(),
          (browser.runtime.sendMessage({ type: 'settings:get' }) as Promise<unknown>).catch(
            () => undefined,
          ),
        ]);
        const licenseSnapshotIsCurrent = licenseRevisionRef.current === licenseRevisionAtStart;
        if (lic && licenseSnapshotIsCurrent) {
          licenseRef.current = lic;
          setLicense(lic);
        }
        if (
          settingsRevisionAtStart === settingsRequestRevisionRef.current &&
          isSettings(settingsResult)
        ) {
          setBlockedDomains(new Set(settingsResult.blockedSenders));
          const requestedRange = settingsResult.defaultDateRange;
          const effectiveLicense = licenseSnapshotIsCurrent ? lic : licenseRef.current;
          const allowedRange = isProGate(effectiveLicense) ? requestedRange : '7d';
          setFilter((current) => {
            const next = { ...current, range: allowedRange };
            filterRef.current = next;
            return next;
          });
        }
      } finally {
        setReady(true);
      }
    })();
    const onMessage = (msg: unknown): undefined => {
      const m = msg as Partial<RuntimeNotification>;
      if (m && m.type === 'license:changed') {
        const next = m.license ?? null;
        licenseRevisionRef.current += 1;
        licenseRef.current = next;
        setLicense(next);
        void refreshEffectiveSettings();
        // Entitlement changes affect both the allowed range and the trusted
        // top-sender limit, even when the visible range is already seven days.
        refreshCurrentEffectiveFilter();
      } else if (m && (m.type === 'data:changed' || m.type === 'blockedEvent:new')) {
        if (m.type === 'data:changed' && m.scope === 'all') {
          void refreshEffectiveSettings();
        }
        refreshCurrentEffectiveFilter();
      }
      return undefined;
    };
    try {
      browser.runtime.onMessage.addListener(onMessage);
    } catch {
      // test harness without onMessage — skip.
    }
    return () => {
      try {
        browser.runtime.onMessage.removeListener(onMessage);
      } catch {
        // ignore
      }
    };
  }, [refreshCurrentEffectiveFilter, refreshEffectiveSettings]);

  const nowMs = Date.now();
  const isPro = isProGate(license, nowMs);
  const freeTier = !isPro;
  const previousEntitlementRef = useRef<boolean | null>(null);

  useEffect(() => {
    const previous = previousEntitlementRef.current;
    previousEntitlementRef.current = isPro;
    if (previous !== true || isPro || !ready) return;
    void refreshEffectiveSettings();
    refreshCurrentEffectiveFilter();
  }, [entitlementRevision, isPro, ready, refreshCurrentEffectiveFilter, refreshEffectiveSettings]);

  const handleExport = useCallback(async () => {
    const reqFilter = toReportFilter(filter, Date.now());
    if (!reqFilter) throw new Error('invalid-custom-range');
    setExportError(false);
    const result = (await browser.runtime.sendMessage({
      type: 'export:csv',
      filter: reqFilter,
    })) as string | { error?: string } | undefined;
    if (typeof result !== 'string') {
      setExportError(true);
      throw new Error(result?.error ?? 'export-failed');
    }
    downloadCsvText(result, 'mailshade-export.csv');
  }, [filter]);

  const handleBlockSender = useCallback(async (emailDomain: string) => {
    const result = (await browser.runtime.sendMessage({
      type: 'sender:block',
      emailDomain,
    })) as Settings | { error?: string } | undefined;
    if (!result || !('blockedSenders' in result)) return;
    setBlockedDomains(new Set(result.blockedSenders));
  }, []);

  const bannerProps = (() => {
    const moment = nowMs;
    let state: TrialBannerState;
    let daysLeft = 0;
    if (!license) {
      state = 'expired';
    } else if (isProGate(license, moment)) {
      if (license.licenseKey && !license.licenseRevoked) {
        state = 'pro';
      } else {
        state = trialStateLabel(license, moment);
        daysLeft = daysLeftInTrial(license, moment);
      }
    } else {
      state = 'expired';
    }
    return { state, daysLeft };
  })();

  if (!ready || !report) {
    return (
      <div className="mx-auto max-w-[1200px] p-8 text-text-primary">
        <ReportHeader title={t('report_title')} />
        <section
          className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4"
          data-testid="report-skeleton-kpis"
        >
          <LoadingSkeleton variant="kpi" label={t('skeleton_kpi_loading')} />
          <LoadingSkeleton variant="kpi" label={t('skeleton_kpi_loading')} />
          <LoadingSkeleton variant="kpi" label={t('skeleton_kpi_loading')} />
          <LoadingSkeleton variant="kpi" label={t('skeleton_kpi_loading')} />
        </section>
        <section className="mb-6">
          <LoadingSkeleton variant="chart" label={t('skeleton_chart_loading')} />
        </section>
        <section className="mb-6">
          <LoadingSkeleton
            variant="table"
            label={t('skeleton_table_loading')}
            rows={8}
            columns={3}
          />
        </section>
      </div>
    );
  }

  const isEmpty = report.totalBlocked === 0 && report.recentActivity.length === 0;

  return (
    <div className="mx-auto max-w-[1200px] p-8 text-text-primary">
      <ReportHeader title={t('report_title')} />

      <section className="mb-4">
        <TrialBannerReact daysLeft={bannerProps.daysLeft} state={bannerProps.state} />
      </section>

      <section className="mb-6">
        <FilterBar
          value={filter}
          onChange={setFilter}
          pro={isPro}
          exportButton={
            <ExportCsvButton
              locked={!isPro}
              onExport={handleExport}
              onError={() => setExportError(true)}
            />
          }
        />
        {exportError ? (
          <p className="mt-2 text-xs text-danger" role="alert">
            {t('export_csv_error')}
          </p>
        ) : null}
      </section>

      <section className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Tooltip label={t('tooltip_kpi_blocked')}>
          <span data-testid="kpi-tooltip-blocked" tabIndex={0} className="block">
            <KpiCard value={report.totalBlocked} label={t('kpi_tracker_events')} />
          </span>
        </Tooltip>
        <Tooltip label={t('tooltip_kpi_senders')}>
          <span data-testid="kpi-tooltip-senders" tabIndex={0} className="block">
            <KpiCard value={report.uniqueSenders} label={t('kpi_senders_unique')} />
          </span>
        </Tooltip>
        <Tooltip label={t('tooltip_kpi_link_trackers')}>
          <span data-testid="kpi-tooltip-link-trackers" tabIndex={0} className="block">
            <KpiCard value={report.linkTrackers} label={t('kpi_link_trackers')} />
          </span>
        </Tooltip>
        <Tooltip label={t('tooltip_kpi_vs_prev')}>
          <span data-testid="kpi-tooltip-vs-prev" tabIndex={0} className="block">
            <ComparisonKpiCard label={t('kpi_vs_prev_period')} deltaPct={report.vsPrevious} />
          </span>
        </Tooltip>
      </section>

      {report.suspectedCount > 0 ? (
        <p
          className="mb-6 rounded-md border border-border-subtle bg-bg-secondary px-4 py-3 text-sm text-text-secondary"
          data-testid="suspected-summary"
        >
          {t('suspected_signals_with_value', [String(report.suspectedCount)])}
        </p>
      ) : null}

      {isEmpty ? (
        <section className="mb-6">
          <EmptyState
            variant="no-events-7d"
            title={t('empty_no_events_7d_title')}
            body={t('empty_no_events_7d_body')}
          />
        </section>
      ) : (
        <>
          <section className="mb-6">
            <h2 className="mb-3 text-xs font-semibold uppercase text-text-secondary">
              {t('activity_over_time')}
            </h2>
            <ActivityChart data={report.byDay} />
          </section>

          <section className="mb-6">
            <SendersTable
              rows={report.bySender}
              freeTier={freeTier}
              blockedDomains={blockedDomains}
              onBlock={handleBlockSender}
            />
          </section>

          <section className="mb-6">
            <RecentActivityLog events={report.recentActivity} freeTier={freeTier} />
          </section>
        </>
      )}
    </div>
  );
}
