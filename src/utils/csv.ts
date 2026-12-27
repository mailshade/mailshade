/**
 * RFC 4180 CSV serialisation for BlockedEvent[] + download helper.
 *
 * Spec: docs/02-screens-ui.md §2 (Export CSV button); column order is
 * pinned by task phase1-w2-t6 — `time,sender_name,sender_email,
 * tracker_domain,tracker_vendor,type,client,evidence_kind,confidence,outcome`,
 * with `delivery` appended after the pinned fields.
 */

import { reportedEventConfidence, reportedImageDelivery, type BlockedEvent } from '../core/types';

const CRLF = '\r\n';

const HEADER_FIELDS = [
  'time',
  'sender_name',
  'sender_email',
  'tracker_domain',
  'tracker_vendor',
  'type',
  'client',
  'evidence_kind',
  'confidence',
  'outcome',
  'delivery',
] as const;

const NEEDS_QUOTE_RX = /[",\r\n]/;
const FORMULA_MARKERS = new Set(['=', '+', '-', '@']);

/**
 * Spreadsheet applications may execute CSV cells beginning with a formula
 * marker, including after leading whitespace/control characters. Prefixing
 * an apostrophe preserves the visible text while forcing Excel/Sheets to
 * treat attacker-controlled sender/vendor fields as data.
 */
function neutralizeSpreadsheetFormula(field: string): string {
  let offset = 0;
  while (offset < field.length) {
    const character = field.charAt(offset);
    if (field.charCodeAt(offset) > 0x20 && !/\s/u.test(character)) break;
    offset += 1;
  }
  return FORMULA_MARKERS.has(field[offset] ?? '') ? `'${field}` : field;
}

function quote(field: string | undefined): string {
  const s = neutralizeSpreadsheetFormula(field ?? '');
  if (!NEEDS_QUOTE_RX.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

function toIsoTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return '';
  return new Date(timestamp).toISOString();
}

function rowFor(event: BlockedEvent): string {
  const cells = [
    toIsoTime(event.timestamp),
    event.sender?.name,
    event.sender?.email,
    event.domain,
    event.trackerVendor,
    event.type,
    event.client,
    event.evidenceKind,
    reportedEventConfidence(event),
    event.outcome,
    reportedImageDelivery(event),
  ];
  return cells.map(quote).join(',');
}

export function serializeEvents(events: BlockedEvent[]): string {
  const header = HEADER_FIELDS.join(',');
  if (events.length === 0) return header + CRLF;
  const body = events.map(rowFor).join(CRLF);
  return header + CRLF + body + CRLF;
}

export function downloadCsv(events: BlockedEvent[], filename: string): void {
  const csv = serializeEvents(events);
  downloadCsvText(csv, filename);
}

export function downloadCsvText(csv: string, filename: string): void {
  downloadText(csv, filename, 'text/csv;charset=utf-8');
}

export function downloadJson(value: unknown, filename: string): void {
  downloadText(JSON.stringify(value, null, 2), filename, 'application/json;charset=utf-8');
}

function downloadText(text: string, filename: string, type: string): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
