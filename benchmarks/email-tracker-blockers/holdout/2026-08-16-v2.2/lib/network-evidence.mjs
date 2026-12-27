import { Buffer } from 'node:buffer';
import { assertExactKeys, sha256Bytes } from './canonical.mjs';

const RAW_URL_MAX_BYTES = 16384;
const HOSTNAME_MAX_BYTES = 253;
const HOSTNAME_LABEL_MAX = 127;
const PATHNAME_MAX_BYTES = 4096;
const PATHNAME_SEGMENT_MAX = 256;
const QUERY_KEY_MAX = 256;
const OVERFLOW_SHA256 = sha256Bytes(Buffer.from('mailshade.redacted-overflow.v1', 'utf8'));

function boundedUtf8(value, maximum) {
  const bytes = Buffer.byteLength(value, 'utf8');
  return { capped: Math.min(bytes, maximum + 1), oversize: bytes > maximum };
}

function boundedCount(value, separator, maximum) {
  if (!value) return { capped: 0, oversize: false };
  let count = separator === '/' ? 0 : 1;
  let inSegment = false;
  for (let index = 0; index < value.length; index += 1) {
    const current = value[index];
    if (current === separator) {
      if (separator === '/' && inSegment) { count += 1; inSegment = false; }
      else if (separator !== '/') count += 1;
    } else if (separator === '/') inSegment = true;
    if (count > maximum) return { capped: maximum + 1, oversize: true };
  }
  if (separator === '/' && inSegment) count += 1;
  return { capped: Math.min(count, maximum + 1), oversize: count > maximum };
}

function pathnameMetadata(pathname) {
  const bytes = boundedUtf8(pathname, PATHNAME_MAX_BYTES);
  const segments = bytes.oversize ? { capped: PATHNAME_SEGMENT_MAX + 1, oversize: true } : boundedCount(pathname, '/', PATHNAME_SEGMENT_MAX);
  return {
    pathname_bytes_capped: bytes.capped,
    pathname_oversize: bytes.oversize,
    pathname_segments_capped: segments.capped,
    pathname_segments_oversize: segments.oversize,
    pathname_sha256: bytes.oversize ? OVERFLOW_SHA256 : sha256Bytes(Buffer.from(pathname, 'utf8'))
  };
}

function hostnameMetadata(hostname) {
  const normalized = hostname.toLowerCase();
  const bytes = boundedUtf8(normalized, HOSTNAME_MAX_BYTES);
  const labels = bytes.oversize ? { capped: HOSTNAME_LABEL_MAX + 1, oversize: true } : boundedCount(normalized, '.', HOSTNAME_LABEL_MAX);
  return {
    hostname_bytes_capped: bytes.capped,
    hostname_oversize: bytes.oversize,
    hostname_label_count_capped: labels.capped,
    hostname_labels_oversize: labels.oversize,
    hostname_sha256: bytes.oversize ? OVERFLOW_SHA256 : sha256Bytes(Buffer.from(normalized, 'utf8'))
  };
}

function portClass(url) {
  if (!url.port) return 'default-or-unspecified';
  if ((url.protocol === 'http:' || url.protocol === 'ws:') && url.port === '80') return 'default-or-unspecified';
  if ((url.protocol === 'https:' || url.protocol === 'wss:') && url.port === '443') return 'default-or-unspecified';
  return 'non-default';
}

const METHOD_CLASSES = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const RESOURCE_TYPE_CLASSES = new Set(['document', 'stylesheet', 'image', 'media', 'font', 'script', 'texttrack', 'xhr', 'fetch', 'eventsource', 'websocket', 'manifest']);

export function safeMethodClass(value) {
  return typeof value === 'string' && METHOD_CLASSES.has(value.toUpperCase()) ? value.toUpperCase() : 'OTHER';
}

export function safeResourceTypeClass(value) {
  return typeof value === 'string' && RESOURCE_TYPE_CLASSES.has(value) ? value : 'other';
}

function schemeClass(protocol) {
  if (protocol === 'http:') return 'http';
  if (protocol === 'https:') return 'https';
  if (protocol === 'ws:') return 'ws';
  if (protocol === 'wss:') return 'wss';
  return 'other';
}

export function safeUnknownUrl(raw) {
  const rawString = typeof raw === 'string' ? raw : '';
  const rawBytes = boundedUtf8(rawString, RAW_URL_MAX_BYTES);
  if (rawBytes.oversize) {
    return {
      scheme: 'unparseable', raw_url_bytes_capped: rawBytes.capped, raw_url_oversize: true,
      ...hostnameMetadata(''), port_class: 'unparseable', ...pathnameMetadata(''),
      query_key_count_capped: QUERY_KEY_MAX + 1, query_keys_oversize: true, query_keys_sha256: OVERFLOW_SHA256
    };
  }
  try {
    const url = new URL(rawString);
    const queryKeySet = new Set();
    let queryKeysOversize = false;
    for (const key of url.searchParams.keys()) {
      queryKeySet.add(key);
      if (queryKeySet.size > QUERY_KEY_MAX) { queryKeysOversize = true; break; }
    }
    const queryKeys = queryKeysOversize ? [] : [...queryKeySet].sort();
    return {
      scheme: schemeClass(url.protocol),
      raw_url_bytes_capped: rawBytes.capped,
      raw_url_oversize: false,
      ...hostnameMetadata(url.hostname),
      port_class: portClass(url),
      ...pathnameMetadata(url.pathname),
      query_key_count_capped: queryKeysOversize ? QUERY_KEY_MAX + 1 : queryKeys.length,
      query_keys_oversize: queryKeysOversize,
      query_keys_sha256: queryKeysOversize ? OVERFLOW_SHA256 : sha256Bytes(Buffer.from(JSON.stringify(queryKeys), 'utf8'))
    };
  } catch {
    const emptyQueryKeys = [];
    return {
      scheme: 'unparseable',
      raw_url_bytes_capped: rawBytes.capped,
      raw_url_oversize: false,
      ...hostnameMetadata(''),
      port_class: 'unparseable',
      ...pathnameMetadata(''),
      query_key_count_capped: 0,
      query_keys_oversize: false,
      query_keys_sha256: sha256Bytes(Buffer.from(JSON.stringify(emptyQueryKeys), 'utf8'))
    };
  }
}

export function validateSafeUrlRecord(value, label) {
  assertExactKeys(value, ['scheme', 'raw_url_bytes_capped', 'raw_url_oversize', 'hostname_bytes_capped', 'hostname_oversize', 'hostname_label_count_capped', 'hostname_labels_oversize', 'hostname_sha256', 'port_class', 'pathname_bytes_capped', 'pathname_oversize', 'pathname_segments_capped', 'pathname_segments_oversize', 'pathname_sha256', 'query_key_count_capped', 'query_keys_oversize', 'query_keys_sha256'], label);
  if (!['http', 'https', 'ws', 'wss', 'other', 'unparseable'].includes(value.scheme)) throw new Error(`${label}.scheme is invalid`);
  if (!Number.isInteger(value.raw_url_bytes_capped) || value.raw_url_bytes_capped < 0 || value.raw_url_bytes_capped > RAW_URL_MAX_BYTES + 1 || typeof value.raw_url_oversize !== 'boolean' || value.raw_url_oversize !== (value.raw_url_bytes_capped === RAW_URL_MAX_BYTES + 1)) throw new Error(`${label}.raw URL bound is invalid`);
  if (!Number.isInteger(value.hostname_bytes_capped) || value.hostname_bytes_capped < 0 || value.hostname_bytes_capped > HOSTNAME_MAX_BYTES + 1 || typeof value.hostname_oversize !== 'boolean' || value.hostname_oversize !== (value.hostname_bytes_capped === HOSTNAME_MAX_BYTES + 1)) throw new Error(`${label}.hostname byte bound is invalid`);
  if (!Number.isInteger(value.hostname_label_count_capped) || value.hostname_label_count_capped < 0 || value.hostname_label_count_capped > HOSTNAME_LABEL_MAX + 1 || typeof value.hostname_labels_oversize !== 'boolean' || value.hostname_labels_oversize !== (value.hostname_label_count_capped === HOSTNAME_LABEL_MAX + 1)) throw new Error(`${label}.hostname label bound is invalid`);
  if (!/^[0-9a-f]{64}$/.test(value.hostname_sha256)) throw new Error(`${label}.hostname_sha256 is invalid`);
  if (!['default-or-unspecified', 'non-default', 'unparseable'].includes(value.port_class)) throw new Error(`${label}.port_class is invalid`);
  if (!Number.isInteger(value.pathname_bytes_capped) || value.pathname_bytes_capped < 0 || value.pathname_bytes_capped > PATHNAME_MAX_BYTES + 1 || typeof value.pathname_oversize !== 'boolean' || value.pathname_oversize !== (value.pathname_bytes_capped === PATHNAME_MAX_BYTES + 1)) throw new Error(`${label}.pathname byte bound is invalid`);
  if (!Number.isInteger(value.pathname_segments_capped) || value.pathname_segments_capped < 0 || value.pathname_segments_capped > PATHNAME_SEGMENT_MAX + 1 || typeof value.pathname_segments_oversize !== 'boolean' || value.pathname_segments_oversize !== (value.pathname_segments_capped === PATHNAME_SEGMENT_MAX + 1)) throw new Error(`${label}.pathname segment bound is invalid`);
  if (!/^[0-9a-f]{64}$/.test(value.pathname_sha256)) throw new Error(`${label}.pathname_sha256 is invalid`);
  if (!Number.isInteger(value.query_key_count_capped) || value.query_key_count_capped < 0 || value.query_key_count_capped > QUERY_KEY_MAX + 1 || typeof value.query_keys_oversize !== 'boolean' || value.query_keys_oversize !== (value.query_key_count_capped === QUERY_KEY_MAX + 1)) throw new Error(`${label}.query-key bound is invalid`);
  if (!/^[0-9a-f]{64}$/.test(value.query_keys_sha256)) throw new Error(`${label}.query_keys_sha256 is invalid`);
  return value;
}

export function safeUrlRecordHasOverflow(value) {
  return value.raw_url_oversize || value.hostname_oversize || value.hostname_labels_oversize || value.pathname_oversize || value.pathname_segments_oversize || value.query_keys_oversize;
}
