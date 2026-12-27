import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../utils/i18n-react', () => ({
  useT: () => (key: string) => key,
}));

vi.mock('../../../utils/i18n', () => ({
  formatDate: () => '',
  formatNumber: (value: number) => String(value),
  formatRelativeTime: () => '',
}));

import { RecentActivityLog } from '../RecentActivityLog';
import { SendersTable } from '../SendersTable';
import type { BlockedEvent } from '../../../core/types';

describe('report table alignment', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  });

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('aligns every sender and activity header explicitly to the text start', () => {
    act(() => {
      root.render(
        <>
          <SendersTable rows={[]} freeTier />
          <RecentActivityLog events={[]} freeTier />
        </>,
      );
    });

    const tables = container.querySelectorAll('table');
    expect(tables).toHaveLength(2);
    for (const table of tables) {
      const headers = table.querySelectorAll('thead th');
      expect(headers).toHaveLength(4);
      for (const header of headers) expect(header.classList).toContain('text-start');
    }
  });

  it('labels suspected and legacy activity without presenting it as confirmed', () => {
    const base: BlockedEvent = {
      id: 'suspected-1x1',
      timestamp: 1,
      type: 'pixel',
      evidenceKind: 'heuristic-pixel',
      confidence: 'suspected',
      outcome: 'detected',
      url: 'https://unknown.invalid/',
      domain: 'unknown.invalid',
      client: 'gmail',
      tabId: 1,
    };

    act(() => {
      root.render(
        <RecentActivityLog
          events={[base, { ...base, id: 'legacy', confidence: undefined }]}
          freeTier={false}
        />,
      );
    });

    const rows = container.querySelectorAll<HTMLElement>('[data-testid="activity-row"]');
    expect(rows).toHaveLength(2);
    expect(Array.from(rows, (row) => row.dataset.confidence)).toEqual(['suspected', 'suspected']);
    expect(
      Array.from(
        container.querySelectorAll('[data-testid="activity-confidence"]'),
        (label) => label.textContent,
      ),
    ).toEqual(['confidence_suspected', 'confidence_suspected']);
  });

  it('shows fail-closed action and delivery badges only for suspected pixels', () => {
    const suspected: BlockedEvent = {
      id: 'neutralized-direct',
      timestamp: 1,
      type: 'pixel',
      evidenceKind: 'heuristic-pixel',
      confidence: 'suspected',
      outcome: 'dom-neutralized',
      delivery: 'direct',
      url: 'https://unknown.invalid/',
      domain: 'unknown.invalid',
      client: 'gmail',
      tabId: 1,
    };
    const confirmed: BlockedEvent = {
      ...suspected,
      id: 'confirmed-known',
      evidenceKind: 'known-pixel-endpoint',
      confidence: 'confirmed',
      outcome: 'detected',
    };

    act(() => {
      root.render(
        <RecentActivityLog
          events={[
            suspected,
            {
              ...suspected,
              id: 'gmail-detected',
              outcome: 'detected',
              delivery: 'gmail-proxy',
            },
            {
              ...suspected,
              id: 'provider-cannot-claim-action',
              delivery: 'provider-proxy',
            },
            { ...suspected, id: 'legacy-unknown', outcome: undefined, delivery: undefined },
            confirmed,
          ]}
          freeTier={false}
        />,
      );
    });

    const rows = container.querySelectorAll<HTMLElement>('[data-testid="activity-row"]');
    expect(Array.from(rows, (row) => row.dataset.outcome)).toEqual([
      'dom-neutralized',
      'detected',
      'detected',
      'detected',
      undefined,
    ]);
    expect(Array.from(rows, (row) => row.dataset.delivery)).toEqual([
      'direct',
      'gmail-proxy',
      'provider-proxy',
      'unknown',
      undefined,
    ]);
    expect(
      Array.from(
        container.querySelectorAll('[data-testid="activity-outcome"]'),
        (badge) => badge.textContent,
      ),
    ).toEqual([
      'activity_action_dom_neutralized',
      'activity_action_detected',
      'activity_action_detected',
      'activity_action_detected',
    ]);
    expect(
      Array.from(
        container.querySelectorAll('[data-testid="activity-delivery"]'),
        (badge) => badge.textContent,
      ),
    ).toEqual([
      'activity_delivery_direct',
      'activity_delivery_gmail_proxy',
      'activity_delivery_provider_proxy',
      'activity_delivery_unknown',
    ]);
    expect(container.textContent).not.toContain('blocked');
  });
});
