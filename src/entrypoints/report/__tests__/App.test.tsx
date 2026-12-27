/**
 * Report App — KPI cards, ActivityChart wiring, FilterBar debounce
 * roundtrip, SendersTable Free/Pro limits, ExportCsvButton wiring.
 *
 * Recharts ResponsiveContainer is mocked because happy-dom does not
 * report a non-zero size, which would prevent its children from
 * rendering. We assert ActivityChart receives byDay via data-points.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';

vi.mock('recharts', async () => {
  const actual = await vi.importActual<typeof import('recharts')>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) =>
      React.createElement('div', { 'data-testid': 'recharts-host' }, children),
  };
});

import App from '../App';
import * as csv from '../../../utils/csv';
import type { LicenseState, Report, RuntimeMessage, Settings } from '../../../core/types';
import { DEFAULT_SETTINGS } from '../../../core/settings';

function mkReport(overrides: Partial<Report> = {}): Report {
  const byDay = Array.from({ length: 30 }, (_, i) => ({
    day: `2026-04-${String(i + 1).padStart(2, '0')}`,
    count: i + 1,
  }));
  const bySender = Array.from({ length: 20 }, (_, i) => ({
    emailDomain: `sender${i}.com`,
    vendor: `Vendor${i}`,
    count: 50 - i,
    lastSeen: Date.now() - i * 60_000,
  }));
  return {
    totalBlocked: 87,
    suspectedCount: 0,
    uniqueSenders: 34,
    linkTrackers: 18,
    vsPrevious: -24,
    byDay,
    bySender,
    recentActivity: Array.from({ length: 12 }, (_, i) => ({
      id: `evt-${i}`,
      timestamp: Date.now() - i * 60_000,
      type: 'pixel' as const,
      evidenceKind: 'known-pixel-endpoint' as const,
      confidence: 'confirmed' as const,
      outcome: 'detected' as const,
      url: `https://x${i}.io/track.gif`,
      domain: `x${i}.io`,
      trackerVendor: `Vendor${i}`,
      client: (i % 2 === 0 ? 'gmail' : 'outlook') as 'gmail' | 'outlook',
      tabId: i,
      sender: { name: `Sender ${i}`, email: `s${i}@x.io`, emailDomain: `x${i}.io` },
    })),
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function stubChrome(
  report: Report,
  license: LicenseState | null | Promise<LicenseState | null>,
  settings: Settings | Promise<Settings> = DEFAULT_SETTINGS,
) {
  const listeners: Array<(message: unknown) => unknown> = [];
  const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
    if (msg.type === 'report:get') return report;
    if (msg.type === 'license:get') return license;
    if (msg.type === 'settings:get') return settings;
    if (msg.type === 'export:csv') return 'time,sender_name\r\n2026-01-01T00:00:00Z,Sender\r\n';
    return undefined;
  });
  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: string, subs?: string | string[]) => {
        const list = Array.isArray(subs) ? subs : subs ? [subs] : [];
        return list.length ? `${key}:${list.join(',')}` : key;
      },
      getUILanguage: () => 'en',
    },
    runtime: {
      sendMessage,
      openOptionsPage: vi.fn(),
      getURL: (p: string) => `chrome-extension://test${p}`,
      onMessage: {
        addListener: (listener: (message: unknown) => unknown) => listeners.push(listener),
        removeListener: (listener: (message: unknown) => unknown) => {
          const index = listeners.indexOf(listener);
          if (index >= 0) listeners.splice(index, 1);
        },
      },
    },
    tabs: { create: vi.fn() },
  });
  vi.stubGlobal('browser', (globalThis as unknown as { chrome: unknown }).chrome);
  return { sendMessage, listeners };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function render(
  report: Report,
  license: LicenseState | null | Promise<LicenseState | null>,
  settings?: Settings | Promise<Settings>,
) {
  const stubs = stubChrome(report, license, settings);
  await act(async () => {
    root = createRoot(container);
    root.render(React.createElement(App));
  });
  // initial debounced fetch
  await act(async () => {
    vi.advanceTimersByTime(300);
    await Promise.resolve();
    await Promise.resolve();
  });
  return stubs;
}

describe('Report App', () => {
  it('renders 4 KPI cards', async () => {
    await render(mkReport(), null);
    const cards = container.querySelectorAll('[data-testid="kpi-card"]');
    expect(cards.length).toBe(4);
    const values = container.querySelectorAll('[data-testid="kpi-card-value"]');
    expect(values[0]?.textContent).toBe('87');
    expect(values[1]?.textContent).toBe('34');
    expect(values[2]?.textContent).toBe('18');
    expect(values[3]?.textContent).toBe('▼ 24%');
  });

  it('renders suspected signals in a separate summary outside confirmed KPI cards', async () => {
    await render(
      mkReport({ totalBlocked: 0, uniqueSenders: 0, linkTrackers: 0, suspectedCount: 3 }),
      null,
    );

    const values = container.querySelectorAll('[data-testid="kpi-card-value"]');
    expect(
      Array.from(values)
        .slice(0, 3)
        .map((node) => node.textContent),
    ).toEqual(['0', '0', '0']);
    expect(container.querySelector('[data-testid="suspected-summary"]')?.textContent).toBe(
      'suspected_signals_with_value:3',
    );
  });

  it('does not invent a percentage when the previous period has no data', async () => {
    await render(mkReport({ vsPrevious: undefined }), null);
    const values = container.querySelectorAll('[data-testid="kpi-card-value"]');
    expect(values[3]?.textContent).toBe('—');
    expect(container.querySelector('[data-testid="kpi-no-prior"]')?.textContent).toBe(
      'kpi_no_prior_data',
    );
  });

  it('renders an unchanged comparison as neutral instead of an increase', async () => {
    await render(mkReport({ vsPrevious: 0 }), null);
    const values = container.querySelectorAll<HTMLElement>('[data-testid="kpi-card-value"]');
    expect(values[3]?.textContent).toBe('↔ 0%');
    expect(values[3]?.className).toContain('text-text-primary');
    expect(values[3]?.className).not.toContain('text-rose-500');
  });

  it('passes byDay (30 buckets) into ActivityChart', async () => {
    await render(mkReport(), null);
    const chart = container.querySelector('[data-testid="activity-chart"]');
    expect(chart).not.toBeNull();
    expect(chart!.getAttribute('data-points')).toBe('30');
  });

  it('refreshes the current report for blocked-event and data-clear notifications', async () => {
    const stubs = await render(mkReport(), null);
    const reportCalls = () =>
      stubs.sendMessage.mock.calls.filter(
        ([message]) => (message as RuntimeMessage).type === 'report:get',
      ).length;
    const licenseCallsBefore = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'license:get',
    ).length;
    const before = reportCalls();

    for (const listener of stubs.listeners) {
      listener({ type: 'blockedEvent:new', event: mkReport().recentActivity[0] });
      listener({ type: 'data:changed', scope: 'history' });
    }
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(reportCalls()).toBe(before + 2);
    const licenseCallsAfter = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'license:get',
    ).length;
    expect(licenseCallsAfter).toBe(licenseCallsBefore);
  });

  it('re-fires report:get when the filter range changes', async () => {
    const stubs = await render(mkReport(), {
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: 'PRO-KEY',
      licenseIsLifetime: true,
    });
    const callsBefore = stubs.sendMessage.mock.calls.filter(
      (c) => (c[0] as RuntimeMessage).type === 'report:get',
    ).length;
    const range = container.querySelector<HTMLInputElement>('[data-testid="filter-range-30d"]');
    expect(range).not.toBeNull();
    await act(async () => {
      range!.click();
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      await Promise.resolve();
    });
    const callsAfter = stubs.sendMessage.mock.calls.filter(
      (c) => (c[0] as RuntimeMessage).type === 'report:get',
    ).length;
    expect(callsAfter).toBeGreaterThan(callsBefore);
  });

  it('SendersTable shows only top-10 rows in Free tier', async () => {
    await render(mkReport(), null);
    const rows = container.querySelectorAll('[data-testid="senders-row"]');
    expect(rows.length).toBe(10);
  });

  it('Pro CSV export downloads the complete background-generated payload', async () => {
    const spy = vi.spyOn(csv, 'downloadCsvText');
    await render(mkReport(), {
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: 'PRO-KEY',
      licenseIsLifetime: true,
    });
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="export-csv-button"]');
    expect(btn).not.toBeNull();
    await act(async () => {
      btn!.click();
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const args = spy.mock.calls[0]!;
    expect(args[0]).toContain('2026-01-01T00:00:00Z');
    expect(args[1]).toBe('mailshade-export.csv');
    spy.mockRestore();
  });

  it('downgrades an open report on a deleted-license tombstone without license:get', async () => {
    const stubs = await render(mkReport(), {
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: 'PRO-KEY',
      licenseIsLifetime: true,
    });
    const range30 = container.querySelector<HTMLInputElement>('[data-testid="filter-range-30d"]');
    await act(async () => {
      range30!.click();
    });
    expect(range30!.checked).toBe(true);
    const readsBefore = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'license:get',
    ).length;

    await act(async () => {
      for (const listener of stubs.listeners) {
        listener({ type: 'license:changed', license: null });
      }
    });

    expect(
      container.querySelector<HTMLInputElement>('[data-testid="filter-range-7d"]')?.checked,
    ).toBe(true);
    const readsAfter = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'license:get',
    ).length;
    expect(readsAfter).toBe(readsBefore);
  });

  it('does not let delayed initial hydration overwrite a newer license tombstone', async () => {
    const delayedLicense = deferred<LicenseState | null>();
    const stubs = await render(mkReport(), delayedLicense.promise, {
      ...DEFAULT_SETTINGS,
      defaultDateRange: '30d',
    });
    await act(async () => {
      for (const listener of stubs.listeners) {
        listener({ type: 'license:changed', license: null });
      }
      delayedLicense.resolve({
        installedAt: 1,
        trialEndsAt: 0,
        licenseKey: 'STALE-PRO',
        licenseIsLifetime: true,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="export-csv-button"]')?.disabled,
    ).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="filter-range-7d"]')?.checked,
    ).toBe(true);
    const lastReportRequest = stubs.sendMessage.mock.calls
      .map(([message]) => message as RuntimeMessage)
      .filter((message) => message.type === 'report:get')
      .at(-1);
    expect(lastReportRequest?.type).toBe('report:get');
    if (lastReportRequest?.type === 'report:get') {
      expect(lastReportRequest.filter.to - lastReportRequest.filter.from).toBeLessThanOrEqual(
        7 * 24 * 60 * 60 * 1_000,
      );
    }
  });

  it('clamps and refreshes an open Pro report when the trial naturally expires', async () => {
    const now = Date.now();
    const stubs = await render(mkReport(), {
      installedAt: now - 1_000,
      trialEndsAt: now + 1_000,
    });
    const range30 = container.querySelector<HTMLInputElement>('[data-testid="filter-range-30d"]');
    await act(async () => {
      range30!.click();
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });
    expect(range30!.checked).toBe(true);
    const reportsBefore = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'report:get',
    ).length;

    await act(async () => {
      vi.advanceTimersByTime(701);
      await Promise.resolve();
    });
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="filter-range-7d"]')?.checked,
    ).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      await Promise.resolve();
    });
    const reportsAfter = stubs.sendMessage.mock.calls.filter(
      ([message]) => (message as RuntimeMessage).type === 'report:get',
    ).length;
    expect(reportsAfter).toBeGreaterThan(reportsBefore);
  });

  it('ignores an older in-flight report after a clear refresh completes', async () => {
    const stubs = await render(mkReport(), {
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: 'PRO-KEY',
      licenseIsLifetime: true,
    });
    const delayedOldReport = deferred<Report>();
    const fresh = mkReport({ totalBlocked: 1 });
    const stale = mkReport({ totalBlocked: 999 });
    const baseImplementation = stubs.sendMessage.getMockImplementation()!;
    let delayNextReport = true;
    stubs.sendMessage.mockImplementation((message: RuntimeMessage) => {
      if (message.type === 'report:get') {
        if (delayNextReport) {
          delayNextReport = false;
          return delayedOldReport.promise;
        }
        return Promise.resolve(fresh);
      }
      return baseImplementation(message);
    });

    await act(async () => {
      container.querySelector<HTMLInputElement>('[data-testid="filter-range-30d"]')!.click();
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });
    for (const listener of stubs.listeners) {
      listener({ type: 'data:changed', scope: 'history' });
    }
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      container.querySelectorAll<HTMLElement>('[data-testid="kpi-card-value"]')[0]?.textContent,
    ).toBe('1');

    await act(async () => {
      delayedOldReport.resolve(stale);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      container.querySelectorAll<HTMLElement>('[data-testid="kpi-card-value"]')[0]?.textContent,
    ).toBe('1');
  });

  it('does not restore stale blocked senders after an all-data clear', async () => {
    const delayedOldSettings = deferred<Settings>();
    const stubs = await render(
      mkReport(),
      {
        installedAt: 1,
        trialEndsAt: 0,
        licenseKey: 'PRO-KEY',
        licenseIsLifetime: true,
      },
      delayedOldSettings.promise,
    );
    const baseImplementation = stubs.sendMessage.getMockImplementation()!;
    stubs.sendMessage.mockImplementation((message: RuntimeMessage) => {
      if (message.type === 'settings:get') return Promise.resolve(DEFAULT_SETTINGS);
      return baseImplementation(message);
    });

    for (const listener of stubs.listeners) {
      listener({ type: 'data:changed', scope: 'all' });
    }
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });
    delayedOldSettings.resolve({
      ...DEFAULT_SETTINGS,
      blockedSenders: ['sender0.com'],
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const block = container.querySelector<HTMLButtonElement>(
      '[data-testid="block-sender-sender0.com"]',
    );
    expect(block).not.toBeNull();
    expect(block?.disabled).toBe(false);
  });

  it('refreshes effective blocked senders when an open report becomes Pro', async () => {
    const stubs = await render(mkReport(), {
      installedAt: 1,
      trialEndsAt: 0,
    });
    const baseImplementation = stubs.sendMessage.getMockImplementation()!;
    stubs.sendMessage.mockImplementation((message: RuntimeMessage) => {
      if (message.type === 'settings:get') {
        return Promise.resolve({
          ...DEFAULT_SETTINGS,
          blockedSenders: ['sender0.com'],
        });
      }
      return baseImplementation(message);
    });

    await act(async () => {
      for (const listener of stubs.listeners) {
        listener({
          type: 'license:changed',
          license: {
            installedAt: 1,
            trialEndsAt: 0,
            licenseKey: 'NEW-PRO',
            licenseIsLifetime: true,
          },
        });
      }
      await Promise.resolve();
      await Promise.resolve();
    });

    const block = container.querySelector<HTMLButtonElement>(
      '[data-testid="block-sender-sender0.com"]',
    );
    expect(block).not.toBeNull();
    expect(block?.disabled).toBe(true);
  });
});
