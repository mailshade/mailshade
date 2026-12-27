import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

function canonicalValue(value, seen) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonical JSON rejects non-finite numbers');
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item, seen));
  if (typeof value !== 'object') throw new Error('canonical JSON rejects unsupported values');
  if (seen.has(value)) throw new Error('canonical JSON rejects cycles');
  seen.add(value);
  const result = {};
  for (const key of Object.keys(value).sort()) {
    const item = value[key];
    if (item === undefined) throw new Error('canonical JSON rejects undefined values');
    result[key] = canonicalValue(item, seen);
  }
  seen.delete(value);
  return result;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value, new Set()));
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function canonicalSha256(value) {
  return sha256(Buffer.from(canonicalJson(value), 'utf8'));
}

export function normalizePermissions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('chrome.permissions.getAll() did not return an object');
  }
  const normalize = (name) => {
    if (!Array.isArray(value[name]) || value[name].some((item) => typeof item !== 'string')) {
      throw new Error(`permissions.${name} must be a string array`);
    }
    return [...new Set(value[name])].sort();
  };
  return { origins: normalize('origins'), permissions: normalize('permissions') };
}

function hostMatches(host, domain) {
  const normalized = domain.replace(/^\*\./, '').toLowerCase();
  return host === normalized || host.endsWith(`.${normalized}`);
}

function compatibleClient(rule, client) {
  const host = new URL(client.origin).hostname.toLowerCase();
  const condition = rule.condition || {};
  if (
    Array.isArray(condition.initiatorDomains) &&
    condition.initiatorDomains.length > 0 &&
    !condition.initiatorDomains.some((domain) => hostMatches(host, domain))
  ) {
    return false;
  }
  if (
    Array.isArray(condition.excludedInitiatorDomains) &&
    condition.excludedInitiatorDomains.some((domain) => hostMatches(host, domain))
  ) {
    return false;
  }
  return true;
}

function overlapsScoredHost(imageUrl, clients) {
  const host = new URL(imageUrl).hostname.toLowerCase();
  return clients.some((client) => {
    const scoredHost = new URL(client.origin).hostname.toLowerCase();
    return host === scoredHost || host.endsWith(`.${scoredHost}`);
  });
}

function cleanFilterPath(value, nonce) {
  let result = value
    .replace(/\*/g, `setup-${nonce.slice(0, 12)}`)
    .replace(/\^/g, '/')
    .replace(/\|/g, '');
  if (!result || result === '/') result = `/setup-${nonce.slice(0, 12)}.gif`;
  if (!result.startsWith('/')) result = `/${result}`;
  return result;
}

function regexCalibrationCandidates(pattern, nonce) {
  const candidates = [];
  const readable = pattern
    .replace(/\\\//g, '/')
    .replace(/\\\./g, '.')
    .replace(/\\:/g, ':')
    .replace(/\\-/g, '-')
    .replace(/\\_/g, '_');
  const hosts = new Set(
    [...readable.matchAll(/(?:^|[^a-z0-9.-])((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[^a-z0-9.-]|$)/gi)].map(
      (match) => match[1].toLowerCase(),
    ),
  );
  const suffixes = [
    `/setup-${nonce.slice(0, 12)}.gif`,
    '/open.gif',
    '/pixel.gif',
    '/track/open.gif',
    '/images/1x1.gif',
    '/t.gif',
    '/open',
    '/pixel',
  ];
  for (const host of hosts) {
    const uniqueHost = `setup-${nonce.slice(0, 12)}.${host}`;
    for (const suffix of suffixes) candidates.push(`https://${uniqueHost}${suffix}`);
    for (const suffix of suffixes) candidates.push(`https://${host}${suffix}`);
  }
  let witness = readable.replace(/^\^/, '').replace(/\$$/, '');
  for (let index = 0; index < 8 && /\([^()]*\)/.test(witness); index += 1) {
    witness = witness.replace(/\((?:\?:)?([^()]*)\)([?*+]?)/g, (_match, body, quantifier) => {
      if (quantifier === '*') return '';
      return body.split('|')[0];
    });
  }
  witness = witness
    .replace(/https\?/g, 'https')
    .replace(/\[0-9\]/g, '0')
    .replace(/\[a-z\]/gi, 'a')
    .replace(/\[\^?[^\]]+\]/g, 'x')
    .replace(/\\d/g, '0')
    .replace(/\\w/g, 'a')
    .replace(/\.\*/g, `setup-${nonce.slice(0, 12)}.gif`)
    .replace(/\.\+/g, 'x')
    .replace(/([a-z0-9/._-])\?/gi, '$1')
    .replace(/\{[0-9]+(?:,[0-9]*)?\}/g, '')
    .replace(/[|^$]/g, '');
  if (witness.startsWith('https://')) candidates.push(witness);
  return candidates;
}

export function calibrationCandidates(rule, nonce) {
  const filter = rule?.condition?.urlFilter;
  const regexFilter = rule?.condition?.regexFilter;
  if (
    (typeof filter !== 'string' || filter.length === 0) &&
    (typeof regexFilter !== 'string' || regexFilter.length === 0)
  ) {
    return [];
  }
  const candidates = [];
  if (typeof filter === 'string' && filter.startsWith('||')) {
    const body = filter.slice(2);
    const match = /^([a-z0-9.-]+)(.*)$/i.exec(body);
    if (match) {
      const host = match[1].toLowerCase();
      const path = cleanFilterPath(match[2], nonce);
      candidates.push(`https://setup-${nonce.slice(0, 12)}.${host}${path}`);
      candidates.push(`https://${host}${path}`);
      candidates.push(`https://${host}/setup-${nonce.slice(0, 12)}.gif`);
    }
  }
  const absolute =
    typeof filter === 'string'
      ? /https?:\/\/([a-z0-9.-]+)([^\s]*)/i.exec(filter.replace(/^\|/, ''))
      : null;
  if (absolute) {
    candidates.push(`https://${absolute[1].toLowerCase()}${cleanFilterPath(absolute[2], nonce)}`);
  }
  const host =
    typeof filter === 'string'
      ? /(?:^|[^a-z0-9.-])((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[^a-z0-9.-]|$)/i.exec(filter)
      : null;
  if (host) candidates.push(`https://${host[1].toLowerCase()}/setup-${nonce.slice(0, 12)}.gif`);
  if (typeof filter === 'string') {
    const literal = filter.replace(/[|*^]/g, '').replace(/^https?:\/\//, '');
    if (candidates.length === 0 && literal.length >= 3 && !literal.includes(' ')) {
      candidates.push(`https://setup-calibration.example/${literal.replace(/^\/+/, '')}`);
    }
  }
  if (typeof regexFilter === 'string') {
    candidates.push(...regexCalibrationCandidates(regexFilter, nonce));
  }
  return [...new Set(candidates)].filter((candidate) => {
    try {
      assertSafeCalibrationUrl(candidate, nonce);
      return true;
    } catch {
      return false;
    }
  });
}

export function calibrationAttempts(rules, clients, nonce) {
  const attempts = [];
  const sortedRules = [...rules].sort((left, right) => {
    const leftKey = sha256(`${nonce}:${left?.id}`);
    const rightKey = sha256(`${nonce}:${right?.id}`);
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  for (const rule of sortedRules) {
    if (rule?.action?.type !== 'block' || !Number.isInteger(rule.id)) continue;
    const condition = rule.condition || {};
    if (Array.isArray(condition.resourceTypes) && !condition.resourceTypes.includes('image'))
      continue;
    if (
      Array.isArray(condition.excludedResourceTypes) &&
      condition.excludedResourceTypes.includes('image')
    ) {
      continue;
    }
    for (const client of clients) {
      if (!compatibleClient(rule, client)) continue;
      for (const imageUrl of calibrationCandidates(rule, nonce)) {
        if (overlapsScoredHost(imageUrl, clients)) continue;
        attempts.push({ client, imageUrl, ruleId: rule.id });
      }
    }
  }
  return attempts;
}

export function assertSafeCalibrationUrl(raw, nonce) {
  if (!/^[0-9a-f]{64}$/.test(nonce)) throw new Error('calibration nonce is invalid');
  const value = new URL(raw);
  const host = value.hostname.toLowerCase();
  const marker = `setup-${nonce.slice(0, 12)}`;
  if (value.protocol !== 'https:') throw new Error('calibration URL must use HTTPS');
  if (raw !== value.href || value.username || value.password || value.search || value.hash) {
    throw new Error('calibration URL contains forbidden URL components');
  }
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.invalid') ||
    isIP(host)
  ) {
    throw new Error('calibration URL host is forbidden');
  }
  if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
    throw new Error('calibration URL host is not a conservative DNS hostname');
  }
  if (
    Buffer.byteLength(value.pathname, 'ascii') > 256 ||
    !/^\/(?:[A-Za-z0-9._~-]+\/?)*$/.test(value.pathname) ||
    value.pathname.split('/').some((segment) => Buffer.byteLength(segment, 'ascii') > 64)
  ) {
    throw new Error('calibration URL pathname is outside conservative bounds');
  }
  const hostLabels = host.split('.');
  const pathnameSegments = value.pathname.split('/');
  const components = [...hostLabels, ...pathnameSegments];
  if (
    components.some((component) =>
      /password|passwd|secret|token|cookie|authorization|credential|private[-_]?key|api[-_]?key|access[-_]?key/i.test(
        component,
      ),
    )
  ) {
    throw new Error('calibration URL contains a sensitive-looking component');
  }
  if (
    !hostLabels.includes(marker) ||
    !pathnameSegments.some((segment) => segment.includes(marker))
  ) {
    throw new Error('calibration URL must use synthetic host and path nonce markers');
  }
  return value.href;
}

export async function findCalibration(cdp, sessionId, rules, clients, nonce) {
  for (const attempt of calibrationAttempts(rules, clients, nonce)) {
    const request = {
      initiator: new URL(attempt.client.origin).origin,
      type: 'image',
      url: attempt.imageUrl,
    };
    const matches = await cdp.evaluate(
      sessionId,
      `(async () => {
        const result = await chrome.declarativeNetRequest.testMatchOutcome(${JSON.stringify(
          request,
        )});
        return Array.isArray(result) ? result : (result?.matchedRules || []);
      })()`,
    );
    if (
      Array.isArray(matches) &&
      matches.some(
        (match) =>
          match?.ruleId === attempt.ruleId &&
          (match.rulesetId === undefined || match.rulesetId === '_dynamic'),
      )
    ) {
      return {
        client_id: attempt.client.id,
        image_url: assertSafeCalibrationUrl(attempt.imageUrl, nonce),
      };
    }
  }
  throw new Error('No dynamic blocking rule produced a verified HTTPS image calibration URL');
}

export async function produceReadinessArtifact(cdp, sessionId, fields, extensionId) {
  const expected = canonicalJson(fields);
  const produced = await cdp.evaluate(
    sessionId,
    `(() => {
      const input = ${JSON.stringify(fields)};
      const canonical = (value) => {
        if (Array.isArray(value)) return value.map(canonical);
        if (value && typeof value === 'object') {
          const result = {};
          for (const key of Object.keys(value).sort()) result[key] = canonical(value[key]);
          return result;
        }
        return value;
      };
      const json = JSON.stringify(canonical(input));
      return {
        artifact_base64: btoa(json),
        json,
        produced_on_expected_extension: location.origin === ${JSON.stringify(
          `chrome-extension://${extensionId}`,
        )}
      };
    })()`,
  );
  if (produced?.json !== expected)
    throw new Error('extension produced non-canonical readiness JSON');
  if (produced?.produced_on_expected_extension !== true) {
    throw new Error(
      'extension readiness artifact was not produced on the expected extension origin',
    );
  }
  const bytes = Buffer.from(produced.artifact_base64, 'base64');
  if (bytes.toString('utf8') !== expected) throw new Error('extension readiness base64 is invalid');
  return {
    readiness_artifact_base64: produced.artifact_base64,
    readiness_artifact_sha256: sha256(bytes),
  };
}
