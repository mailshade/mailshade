/**
 * RFC 4180 compliance tests for serializeEvents() + smoke test for
 * downloadCsv() via happy-dom.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serializeEvents, downloadCsv } from '../csv';
import type { BlockedEvent } from '../../core/types';

function mkEvent(overrides: Partial<BlockedEvent> = {}): BlockedEvent {
  return {
    id: 'evt-1',
    timestamp: 1_700_000_000_000, // 2023-11-14T22:13:20.000Z
    type: 'pixel',
    url: 'https://example.com/track.gif',
    domain: 'example.com',
    trackerVendor: 'Acme',
    client: 'gmail',
    tabId: 42,
    sender: {
      name: 'Marketing',
      email: 'hi@example.com',
      emailDomain: 'example.com',
    },
    ...overrides,
  };
}

describe('serializeEvents — RFC 4180', () => {
  it('starts with the exact header row', () => {
    const out = serializeEvents([mkEvent()]);
    const firstLine = out.split('\r\n')[0];
    expect(firstLine).toBe(
      'time,sender_name,sender_email,tracker_domain,tracker_vendor,type,client,evidence_kind,confidence,outcome,delivery',
    );
  });

  it('escapes embedded commas by quoting the cell', () => {
    const out = serializeEvents([
      mkEvent({
        sender: { name: 'Smith, John', email: 'js@x.io', emailDomain: 'x.io' },
      }),
    ]);
    expect(out).toContain(',"Smith, John",');
  });

  it('escapes embedded double quotes by doubling them', () => {
    const out = serializeEvents([
      mkEvent({
        sender: { name: 'He said "hi"', email: 'a@b.io', emailDomain: 'b.io' },
      }),
    ]);
    expect(out).toContain(',"He said ""hi""",');
  });

  it('preserves embedded newlines inside a quoted field', () => {
    const out = serializeEvents([
      mkEvent({
        sender: { name: 'Line1\nLine2', email: 'a@b.io', emailDomain: 'b.io' },
      }),
    ]);
    expect(out).toContain('"Line1\nLine2"');
  });

  it('uses CRLF as the row terminator', () => {
    const out = serializeEvents([mkEvent(), mkEvent({ id: 'evt-2' })]);
    const lines = out.split('\r\n');
    // header + 2 rows + trailing empty from final CRLF
    expect(lines.length).toBe(4);
    expect(lines[3]).toBe('');
  });

  it('empty array yields header-only output (terminated by CRLF)', () => {
    const out = serializeEvents([]);
    expect(out).toBe(
      'time,sender_name,sender_email,tracker_domain,tracker_vendor,type,client,evidence_kind,confidence,outcome,delivery\r\n',
    );
  });

  it('renders undefined fields as empty cells without crashing', () => {
    const out = serializeEvents([mkEvent({ trackerVendor: undefined, sender: undefined })]);
    const row = out.split('\r\n')[1];
    // Missing evidence cannot be upgraded, so the normalized confidence is
    // explicitly exported as suspected instead of an ambiguous empty cell.
    expect(row).toBe('2023-11-14T22:13:20.000Z,,,example.com,,pixel,gmail,,suspected,,unknown');
  });

  it('preserves unicode characters byte-for-byte', () => {
    const out = serializeEvents([
      mkEvent({
        sender: { name: 'Подписка 中文 🛡', email: 'u@x.io', emailDomain: 'x.io' },
      }),
    ]);
    expect(out).toContain('Подписка 中文 🛡');
  });

  it('embeds ISO-8601 UTC timestamps', () => {
    const out = serializeEvents([mkEvent({ timestamp: 1_700_000_000_000 })]);
    expect(out).toContain('2023-11-14T22:13:20.000Z');
  });

  it('exports evidence, confidence and outcome without implying a network block', () => {
    const out = serializeEvents([
      mkEvent({
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
        outcome: 'detected',
      }),
    ]);
    expect(out.split('\r\n')[1]).toMatch(/,heuristic-pixel,suspected,detected,unknown$/);
  });

  it('exports fail-closed normalized confidence for malformed evidence rows', () => {
    const heuristicClaimedConfirmed = serializeEvents([
      mkEvent({
        evidenceKind: 'heuristic-pixel',
        confidence: 'confirmed',
        outcome: 'detected',
      }),
    ]);
    const mismatchedKnownEvidence = serializeEvents([
      mkEvent({
        type: 'pixel',
        evidenceKind: 'known-link-redirect',
        confidence: 'confirmed',
        outcome: 'detected',
      }),
    ]);

    expect(heuristicClaimedConfirmed.split('\r\n')[1]).toMatch(
      /,heuristic-pixel,suspected,detected,unknown$/,
    );
    expect(mismatchedKnownEvidence.split('\r\n')[1]).toMatch(
      /,known-link-redirect,suspected,detected,unknown$/,
    );
  });

  it('appends inspectable image delivery after outcome without a network-block claim', () => {
    const out = serializeEvents([
      mkEvent({
        id: 'direct',
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
        outcome: 'dom-neutralized',
        delivery: 'direct',
      }),
      mkEvent({ id: 'gmail', outcome: 'detected', delivery: 'gmail-proxy' }),
      mkEvent({ id: 'provider', outcome: 'detected', delivery: 'provider-proxy' }),
      mkEvent({ id: 'legacy', outcome: 'detected', delivery: undefined }),
      mkEvent({ id: 'link', type: 'link', outcome: 'detected', delivery: 'direct' }),
    ]);
    const rows = out
      .split('\r\n')
      .slice(1, 6)
      .map((row) => row.split(',').slice(-2));

    expect(rows).toEqual([
      ['dom-neutralized', 'direct'],
      ['detected', 'gmail-proxy'],
      ['detected', 'provider-proxy'],
      ['detected', 'unknown'],
      ['detected', ''],
    ]);
    expect(out).not.toContain('network-blocked');
  });

  it.each(['=1+1', '+SUM(A1:A2)', '-2+3', '@HYPERLINK("https://evil.example")'])(
    'neutralizes spreadsheet formula prefixes in attacker-controlled cells: %s',
    (name) => {
      const out = serializeEvents([
        mkEvent({ sender: { name, email: 'safe@example.com', emailDomain: 'example.com' } }),
      ]);
      const row = out.split('\r\n')[1] ?? '';
      expect(row).toContain(`'${name.replace(/"/g, '""')}`);
    },
  );

  it('neutralizes formula markers hidden behind whitespace or control characters', () => {
    const out = serializeEvents([
      mkEvent({
        sender: { name: '\t =CMD()', email: 'safe@example.com', emailDomain: 'example.com' },
      }),
    ]);
    expect(out).toContain("'\t =CMD()");
  });
});

describe('downloadCsv', () => {
  beforeEach(() => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('builds an <a download> off-DOM, clicks it, and revokes the URL', () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    downloadCsv([mkEvent()], 'export.csv');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(
      (URL as unknown as { revokeObjectURL: ReturnType<typeof vi.fn> }).revokeObjectURL,
    ).toHaveBeenCalledWith('blob:mock');
    expect(document.body.querySelector('a')).toBeNull();
  });
});
