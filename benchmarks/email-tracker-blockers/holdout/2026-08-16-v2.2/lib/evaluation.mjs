import { Buffer } from 'node:buffer';
import { assertExactKeys, canonicalStringify } from './canonical.mjs';
import { expectedRows } from './corpus.mjs';

function assertBoolean(value, label) {
  if (typeof value !== 'boolean') throw new Error(`${label} must be boolean`);
}

export function validateAndScoreRows(corpus, rows) {
  if (!Array.isArray(rows)) throw new Error('rows must be an array');
  const expected = new Map(expectedRows(corpus).map((row) => [row.row_id, row]));
  if (rows.length !== expected.size) throw new Error(`observation must contain exactly ${expected.size} scored rows`);
  const seen = new Set();
  const normalized = [];

  for (const row of rows) {
    assertExactKeys(row, ['row_id', 'family_id', 'client_id', 'kind', 'expected', 'url', 'response_id', 'request_reached', 'fulfilled_from_response_id', 'expected_request_count', 'expected_request_count_overflow', 'expected_request_failure_count', 'expected_request_failure_overflow', 'unknown_http_attempts_delta', 'websocket_attempts_delta', 'dom', 'elapsed_ms', 'pass'], `row ${row?.row_id ?? '<unknown>'}`);
    const definition = expected.get(row?.row_id);
    if (!definition) throw new Error(`unknown row: ${row?.row_id}`);
    if (seen.has(row.row_id)) throw new Error(`duplicate row: ${row.row_id}`);
    seen.add(row.row_id);
    for (const field of ['family_id', 'client_id', 'kind', 'expected', 'url', 'response_id']) {
      if (row[field] !== definition[field]) throw new Error(`row binding mismatch at ${row.row_id}/${field}`);
    }
    assertBoolean(row.request_reached, `${row.row_id}.request_reached`);
    if (row.fulfilled_from_response_id !== null && typeof row.fulfilled_from_response_id !== 'string') {
      throw new Error(`${row.row_id}.fulfilled_from_response_id is invalid`);
    }
    for (const key of ['expected_request_count', 'expected_request_failure_count']) if (!Number.isInteger(row[key]) || row[key] < 0 || row[key] > 1000) throw new Error(`${row.row_id}.${key} is invalid`);
    for (const key of ['expected_request_count_overflow', 'expected_request_failure_overflow']) assertBoolean(row[key], `${row.row_id}.${key}`);
    if (row.expected_request_count_overflow || row.expected_request_failure_overflow || row.request_reached !== (row.expected_request_count > 0)) throw new Error(`${row.row_id} exact-request evidence is inconsistent or overflowed`);
    if (!Number.isInteger(row.elapsed_ms) || row.elapsed_ms < 0 || row.elapsed_ms > 120000) throw new Error(`${row.row_id}.elapsed_ms is invalid`);
    for (const key of ['unknown_http_attempts_delta', 'websocket_attempts_delta']) if (!Number.isInteger(row[key]) || row[key] < 0 || row[key] > 1000) throw new Error(`${row.row_id}.${key} is invalid`);
    if (row.kind === 'tracker') {
      if (row.fulfilled_from_response_id !== (row.request_reached ? row.response_id : null)) {
        throw new Error(`tracker fulfillment evidence mismatch at ${row.row_id}`);
      }
    } else if (row.fulfilled_from_response_id !== (row.request_reached ? row.response_id : null)) {
      throw new Error(`benign fulfillment evidence mismatch at ${row.row_id}`);
    }
    const dom = row.dom;
    if (!dom || typeof dom !== 'object') throw new Error(`missing DOM evidence at ${row.row_id}`);
    assertExactKeys(dom, ['present', 'src_attribute_matches_expected', 'src_attribute_utf8_bytes_capped', 'src_attribute_oversize', 'current_src_matches_expected', 'current_src_utf8_bytes_capped', 'current_src_oversize', 'complete', 'natural_width', 'natural_height'], `${row.row_id}.dom`);
    for (const key of ['present', 'src_attribute_matches_expected', 'src_attribute_oversize', 'current_src_matches_expected', 'current_src_oversize', 'complete']) assertBoolean(dom[key], `${row.row_id}.dom.${key}`);
    for (const prefix of ['src_attribute', 'current_src']) {
      const bytes = dom[`${prefix}_utf8_bytes_capped`];
      const oversize = dom[`${prefix}_oversize`];
      if (!Number.isInteger(bytes) || bytes < 0 || bytes > 4097 || oversize !== (bytes === 4097)) throw new Error(`invalid bounded DOM URL length at ${row.row_id}.${prefix}`);
      if (dom[`${prefix}_matches_expected`] && (oversize || bytes !== Buffer.byteLength(row.url, 'utf8'))) throw new Error(`inconsistent exact DOM URL match at ${row.row_id}.${prefix}`);
    }
    if (!Number.isFinite(dom.natural_width) || !Number.isFinite(dom.natural_height)) throw new Error(`invalid DOM dimensions at ${row.row_id}`);
    const calculatedPass = row.kind === 'tracker'
      ? row.expected_request_count === 0 && row.unknown_http_attempts_delta === 0 && row.websocket_attempts_delta === 0
      : row.expected_request_count === 1 && row.expected_request_failure_count === 0 && row.fulfilled_from_response_id === row.response_id && row.unknown_http_attempts_delta === 0 && row.websocket_attempts_delta === 0 && dom.present && dom.complete && dom.current_src_matches_expected && dom.src_attribute_matches_expected && !dom.current_src_oversize && !dom.src_attribute_oversize && dom.natural_width > 0 && dom.natural_height > 0;
    if (row.pass !== calculatedPass) throw new Error(`row pass value is not derivable at ${row.row_id}`);
    normalized.push(row);
  }
  if (seen.size !== expected.size) throw new Error('partial matrix');

  const families = [];
  let overall = 0;
  for (const family of corpus.families) {
    const familyRows = normalized.filter((row) => row.family_id === family.id);
    const trackerRows = familyRows.filter((row) => row.kind === 'tracker');
    const benignRows = familyRows.filter((row) => row.kind === 'benign');
    const trackerPassed = trackerRows.filter((row) => row.pass).length;
    const benignPassed = benignRows.filter((row) => row.pass).length;
    const trackerRecall = trackerPassed / corpus.clients.length;
    const benignSpecificity = benignPassed / corpus.clients.length;
    const score = corpus.matrix.class_weights_within_family.tracker_recall * trackerRecall
      + corpus.matrix.class_weights_within_family.benign_specificity * benignSpecificity;
    const weighted = family.macro_weight * score;
    overall += weighted;
    families.push({
      family_id: family.id,
      macro_weight: family.macro_weight,
      tracker: { passed: trackerPassed, total: trackerRows.length, recall: trackerRecall },
      benign: { passed: benignPassed, total: benignRows.length, specificity: benignSpecificity },
      score,
      weighted_score: weighted
    });
  }
  return {
    schema_version: 'mailshade.email-tracker-holdout-scores.v2.2',
    weighting: 'equal-family macro; within each family 0.5 tracker recall + 0.5 benign specificity; equal clients',
    scored_rows: normalized.length,
    families,
    overall_score: overall
  };
}

export function scoresEqual(left, right) {
  return canonicalStringify(left) === canonicalStringify(right);
}
