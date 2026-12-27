/**
 * Pure synchronous link-unwrapper.
 *
 * Каждый паттерн — типизированная запись в PATTERNS. Добавление нового
 * паттерна = одна строка. unwrapUrl/ isTrackerRedirect — тонкие обёртки
 * над PATTERNS.iter().
 *
 * Спецификация — docs/05-api-integrations.md §5.
 * Network HEAD-fallback намеренно вынесен в phase1-w3-t2 (background message).
 */

import type { LinkUnwrapMode, UnwrappedLink } from './types';

const MAX_HEURISTIC_INPUT_LENGTH = 4_096;
const MAX_UNWRAP_DEPTH = 5;
const MAX_UNWRAP_URL_LENGTH = 8_192;
const MIN_OPAQUE_TOKEN_LENGTH = 64;
const MAX_OPAQUE_TOKEN_LENGTH = 2_048;
const HEURISTIC_SCORE_THRESHOLD = 8;

const TRACKING_HOST_LABELS = new Set([
  'click',
  'track',
  'tracking',
  'tracker',
  'links',
  'link',
  'email',
  'mail',
  'redirect',
  'redir',
  'go',
  'r',
  'e',
  'l',
]);
const STRONG_PATH_SEGMENTS = new Set(['click', 'track', 'tracking', 'redirect', 'redir']);
const COMPACT_PATH_SEGMENTS = new Set(['e', 'c', 'r', 't', 'l']);
const EXCLUDED_ROUTE_SEGMENTS = new Set([
  'auth',
  'reset',
  'verify',
  'invite',
  'download',
  'assets',
  'static',
  'unsubscribe',
]);

export interface LinkUnwrapPattern {
  readonly id: string;
  readonly vendor: string;
  readonly mode: LinkUnwrapMode;
  readonly matcher: RegExp;
  readonly extract: (url: URL) => string | null;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function tryParseHttpUrl(s: string): string | null {
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username !== '' || u.password !== '') return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * URL-safe base64 → string. Returns null when input is not valid base64.
 * Padding is auto-added; `-`/`_` are normalised to `+`/`/`.
 */
function decodeBase64Url(segment: string): string | null {
  if (!segment) return null;
  let s = segment.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  if (!/^[A-Za-z0-9+/=]+$/.test(s)) return null;
  try {
    return atob(s);
  } catch {
    return null;
  }
}

/** URL-safe base64 bytes decoded as strict UTF-8, with no replacement characters. */
function decodeBase64UrlUtf8(segment: string): string | null {
  const binary = decodeBase64Url(segment);
  if (binary === null) return null;

  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function shannonEntropy(value: string): number {
  const frequencies = new Map<string, number>();
  for (const character of value) {
    frequencies.set(character, (frequencies.get(character) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of frequencies.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

function isOpaqueToken(value: string): boolean {
  if (
    value.length < MIN_OPAQUE_TOKEN_LENGTH ||
    value.length > MAX_OPAQUE_TOKEN_LENGTH ||
    !/^[A-Za-z0-9_-]+={0,2}$/.test(value)
  ) {
    return false;
  }

  // Standard base64 redirects commonly retain one or two terminal padding
  // characters. Padding is syntax, not entropy, so score only the payload.
  const payload = value.replace(/={1,2}$/, '');
  const distinct = new Set(payload).size;
  const isMixedBase64Url =
    /[a-z]/.test(payload) &&
    /[A-Z]/.test(payload) &&
    /[0-9]/.test(payload) &&
    distinct >= 16 &&
    shannonEntropy(payload) >= 4;
  const isOpaqueHex =
    /^[A-Fa-f0-9]{64,}$/.test(payload) && distinct >= 12 && shannonEntropy(payload) >= 3.4;

  return isMixedBase64Url || isOpaqueHex;
}

function isCanonicalPublicHostname(hostname: string): boolean {
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.') ||
    !/^[a-z0-9.-]+$/.test(hostname)
  ) {
    return false;
  }
  const labels = hostname.split('.');
  if (
    labels.length < 2 ||
    labels.some(
      (label) => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
    )
  ) {
    return false;
  }

  // URL canonicalises unusual IPv4 spellings (integer, hex, octal) to dotted
  // decimal, so this also excludes those forms after parsing.
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname)) return false;
  return true;
}

function decodeUriComponentOnce(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function containsHttpDestination(value: string): boolean {
  const candidates = new Set<string>();
  let frontier = [value];

  // Tracker URLs routinely encode query values more than once. Inspect a
  // small bounded transform graph instead of one decode pass so an attacker
  // cannot hide a competing destination behind nested percent/base64 layers.
  // This helper is only a fail-closed ambiguity check; it never selects or
  // navigates to a decoded value.
  for (let depth = 0; depth <= MAX_UNWRAP_DEPTH && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const candidate of frontier) {
      if (!candidate || candidate.length > MAX_UNWRAP_URL_LENGTH || candidates.has(candidate)) {
        continue;
      }
      candidates.add(candidate);
      if (/https?:\/\//i.test(candidate)) return true;

      const uriDecoded = decodeUriComponentOnce(candidate);
      if (uriDecoded !== null && uriDecoded !== candidate) next.push(uriDecoded);
      const base64Decoded = decodeBase64UrlUtf8(candidate);
      if (base64Decoded !== null && base64Decoded !== candidate) next.push(base64Decoded);
    }
    frontier = next;
  }
  return false;
}

function containsExcludedRouteMarker(segment: string): boolean {
  return segment
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((part) => EXCLUDED_ROUTE_SEGMENTS.has(part));
}

/**
 * Conservative warning-only fallback for opaque email redirects.
 *
 * It intentionally requires independent host/path/token evidence. This is not
 * vendor attribution and must never be counted as a confirmed blocked event.
 */
function isHighConfidenceOpaqueRedirect(input: string, url: URL): boolean {
  if (
    input.length > MAX_HEURISTIC_INPUT_LENGTH ||
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    url.hash !== '' ||
    !isCanonicalPublicHostname(url.hostname)
  ) {
    return false;
  }

  // Keep the final segment literal: a trailing or doubled slash means the
  // opaque token is not actually the final path value described by the rule.
  const rawSegments = url.pathname.split('/').slice(1);
  if (rawSegments.length < 2 || rawSegments.some((segment) => segment === '')) return false;

  const decodedSegments: string[] = [];
  for (const segment of rawSegments) {
    const decoded = decodeUriComponentOnce(segment);
    if (decoded === null) return false;
    decodedSegments.push(decoded);
  }

  const token = decodedSegments.at(-1);
  if (!token || !isOpaqueToken(token)) return false;

  const pathPrefix = decodedSegments.slice(0, -1).map((segment) => segment.toLowerCase());
  if (pathPrefix.some(containsExcludedRouteMarker)) return false;

  const pathAndQueryValues = [
    ...rawSegments,
    ...decodedSegments,
    ...Array.from(url.searchParams.entries()).flatMap(([name, value]) => [name, value]),
  ];
  if (pathAndQueryValues.some(containsHttpDestination)) return false;

  const hostSignal = TRACKING_HOST_LABELS.has(url.hostname.split('.')[0] ?? '');
  let pathSignal = 0;
  if (
    pathPrefix.some(
      (segment) => STRONG_PATH_SEGMENTS.has(segment) || /^(?:trk|tk)\d*$/.test(segment),
    )
  ) {
    pathSignal += 3;
  }
  pathSignal += Math.min(
    2,
    pathPrefix.filter((segment) => COMPACT_PATH_SEGMENTS.has(segment)).length,
  );
  if (pathPrefix.length >= 3) pathSignal += 1;

  const score = 4 + (hostSignal ? 3 : 0) + pathSignal;
  return score >= HEURISTIC_SCORE_THRESHOLD && ((hostSignal && pathSignal >= 1) || pathSignal >= 5);
}

function paramExtractor(
  name: string,
  decode: 'plain' | 'base64' = 'plain',
): (url: URL) => string | null {
  return (url) => {
    const raw = url.searchParams.get(name);
    if (!raw) return null;
    const decoded = decode === 'base64' ? decodeBase64UrlUtf8(raw) : raw;
    const destination = decoded ? tryParseHttpUrl(decoded) : null;
    if (!destination) return null;

    let ignoredSelectedValue = false;
    const possibleAlternatives = [...url.pathname.split('/'), url.hash.slice(1)];
    for (const [paramName, paramValue] of url.searchParams.entries()) {
      if (!ignoredSelectedValue && paramName === name && paramValue === raw) {
        ignoredSelectedValue = true;
        continue;
      }
      possibleAlternatives.push(paramName, paramValue);
    }
    if (possibleAlternatives.some((value) => value && containsHttpDestination(value))) return null;
    return destination;
  };
}

function firstParamExtractor(
  names: readonly string[],
  decode: 'plain' | 'base64' = 'plain',
): (url: URL) => string | null {
  const extractors = names.map((name) => paramExtractor(name, decode));
  return (url) => {
    for (const extract of extractors) {
      const destination = extract(url);
      if (destination) return destination;
    }
    return null;
  };
}

/**
 * Yahoo redirect URLs may carry the destination in a path parameter:
 * `/RU=<percent-encoded URL>/RK=...`. Other `r.yahoo.com` paths are not
 * assumed to be trackers.
 */
function yahooRedirectExtractor(url: URL): string | null {
  const match = url.pathname.match(/(?:^|\/)RU=([^/]+)\/RK=/i);
  const encoded = match?.[1];
  if (!encoded) return null;

  try {
    const destination = tryParseHttpUrl(decodeURIComponent(encoded));
    if (!destination) return null;
    let ignoredDestinationSegment = false;
    const possibleAlternatives = [
      ...url.pathname.split('/').filter((segment) => {
        if (!ignoredDestinationSegment && segment === `RU=${encoded}`) {
          ignoredDestinationSegment = true;
          return false;
        }
        return true;
      }),
      ...Array.from(url.searchParams.entries()).flatMap(([name, value]) => [name, value]),
      url.hash.slice(1),
    ];
    if (possibleAlternatives.some((value) => value && containsHttpDestination(value))) return null;
    return destination;
  } catch {
    return null;
  }
}

/**
 * Decode a destination only from the vendor's documented path position.
 * A later segment, query value, or fragment can be attacker-controlled and
 * must never compete with the intended slot.
 */
function fixedBase64PathExtractor(destinationIndex: number): (url: URL) => string | null {
  return (url) => {
    const segments = (url.pathname.startsWith('/') ? url.pathname.slice(1) : url.pathname).split(
      '/',
    );
    const encodedDestination = segments[destinationIndex];
    if (!encodedDestination) return null;
    const decodedDestination = decodeBase64UrlUtf8(encodedDestination);
    const destination = decodedDestination ? tryParseHttpUrl(decodedDestination) : null;
    if (!destination) return null;

    const possibleAlternatives = [
      ...segments.filter((_segment, index) => index !== destinationIndex),
      ...Array.from(url.searchParams.entries()).flatMap(([name, value]) => [name, value]),
      url.hash.slice(1),
    ];
    if (possibleAlternatives.some((value) => value && containsHttpDestination(value))) return null;
    return destination;
  };
}

/**
 * Customer.io stores the destination in the first segment after `/e/c/`.
 * Current links encode a JSON envelope with an own string `href` property;
 * older links encoded the destination URL directly. Keep parsing deliberately
 * narrow so malformed envelopes and prototype-shaped objects stay opaque.
 */
function customerIoExtractor(url: URL): string | null {
  const segs = (url.pathname.startsWith('/') ? url.pathname.slice(1) : url.pathname).split('/');
  const encoded = segs[0]?.toLowerCase() === 'e' && segs[1]?.toLowerCase() === 'c' ? segs[2] : null;
  if (!encoded) return null;

  const decoded = decodeBase64UrlUtf8(encoded);
  if (!decoded) return null;

  const possibleAlternatives = [
    ...segs.slice(3),
    ...Array.from(url.searchParams.entries()).flatMap(([name, value]) => [name, value]),
    url.hash.slice(1),
  ];
  if (possibleAlternatives.some((value) => value && containsHttpDestination(value))) return null;

  const direct = tryParseHttpUrl(decoded);
  if (direct) return direct;

  let envelope: unknown;
  try {
    envelope = JSON.parse(decoded) as unknown;
  } catch {
    return null;
  }
  if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope)) return null;

  const href = Object.getOwnPropertyDescriptor(envelope, 'href');
  return href && 'value' in href && typeof href.value === 'string'
    ? tryParseHttpUrl(href.value)
    : null;
}

/**
 * MailerLite places the destination at one route-specific position:
 * `/link/c/<destination>` or `/<c|r>/<destination>`. Do not tail-scan these
 * URLs: a later click/signature segment can itself be attacker-controlled
 * base64 and must never replace the intended destination.
 */
function mailerLiteExtractor(url: URL): string | null {
  // Remove only the URL path's single structural leading slash. Filtering all
  // empty segments would shift a later attacker-controlled segment into the
  // destination slot for `/link/c//<decoy>` and similar malformed routes.
  const segments = (url.pathname.startsWith('/') ? url.pathname.slice(1) : url.pathname).split('/');
  const destinationIndex =
    segments[0]?.toLowerCase() === 'link' && segments[1]?.toLowerCase() === 'c'
      ? 2
      : segments[0]?.toLowerCase() === 'c' || segments[0]?.toLowerCase() === 'r'
        ? 1
        : -1;
  if (destinationIndex < 0) return null;

  const encodedDestination = segments[destinationIndex];
  if (!encodedDestination) return null;
  const decodedDestination = decodeBase64UrlUtf8(encodedDestination);
  const destination = decodedDestination ? tryParseHttpUrl(decodedDestination) : null;
  if (!destination) return null;

  // A normal suffix is an opaque signature/click id. If any suffix, query
  // value, or fragment contains another HTTP(S) URL under bounded decoding,
  // the link is ambiguous. Keep the original tracker behind the warning.
  const possibleAlternatives = [
    ...segments.slice(destinationIndex + 1),
    ...Array.from(url.searchParams.entries()).flatMap(([name, value]) => [name, value]),
    url.hash.slice(1),
  ];
  if (possibleAlternatives.some((value) => value && containsHttpDestination(value))) return null;
  return destination;
}

/**
 * Legacy Postmark links put one base64url destination in the fixed slot
 * `/click/<destination>/<signature>`. Never tail-scan: a later segment,
 * query value, or fragment can be attacker-controlled and must not replace
 * (or compete with) the documented destination slot.
 */
function postmarkLegacyExtractor(url: URL): string | null {
  const segments = (url.pathname.startsWith('/') ? url.pathname.slice(1) : url.pathname).split('/');
  if (
    segments.length !== 3 ||
    segments[0]?.toLowerCase() !== 'click' ||
    !segments[1] ||
    !segments[2]
  ) {
    return null;
  }

  const decodedDestination = decodeBase64UrlUtf8(segments[1]);
  const destination = decodedDestination ? tryParseHttpUrl(decodedDestination) : null;
  if (!destination) return null;

  const possibleAlternatives = [
    segments[2],
    ...Array.from(url.searchParams.entries()).flatMap(([name, value]) => [name, value]),
    url.hash.slice(1),
  ];
  if (possibleAlternatives.some((value) => value && containsHttpDestination(value))) return null;

  return destination;
}

const passThrough: (url: URL) => string | null = () => null;

/* ------------------------------------------------------------------ */
/* Patterns                                                            */
/* ------------------------------------------------------------------ */

export const PATTERNS: readonly LinkUnwrapPattern[] = [
  // 1. Mailchimp list-manage — opaque IDs, no URL in params.
  {
    id: 'mailchimp-list-manage',
    vendor: 'Mailchimp',
    mode: 'pass-through',
    matcher: /^https?:\/\/[^/]+\.list-manage\.com\/track\/click(?:[/?#]|$)/i,
    extract: passThrough,
  },
  // 2. Mandrill — base64-encoded URL embedded in path segment.
  {
    id: 'mandrill-track-click',
    vendor: 'Mandrill',
    mode: 'base64-path',
    matcher: /^https?:\/\/(?:[^/]+\.)?mandrillapp\.com\/track\/click\//i,
    extract: fixedBase64PathExtractor(3),
  },
  // 3. links.email-postman.com/c/<base64>
  {
    id: 'email-postman',
    vendor: 'Email Postman',
    mode: 'base64-path',
    matcher: /^https?:\/\/links\.email-postman\.com\/c\//i,
    extract: fixedBase64PathExtractor(1),
  },
  // 5. ActiveCampaign — *.activehosted.com/lt.php?l=...
  {
    id: 'activecampaign',
    vendor: 'ActiveCampaign',
    mode: 'pass-through',
    matcher: /^https?:\/\/[^/]+\.activehosted\.com\/(?:lt\.php|track)(?:[/?#]|$)/i,
    extract: passThrough,
  },
  // 6. HubSpot CL0 — base64 URL in path tail (https://<acct>.hubspotemail.net/CL0/<b64>/<hash>).
  {
    id: 'hubspot-cl0',
    vendor: 'HubSpot',
    mode: 'base64-path',
    matcher: /^https?:\/\/[^/]+\.(?:hubspotemail\.net|hsforms\.com|hs-sites\.com)\/CL0\//i,
    extract: fixedBase64PathExtractor(1),
  },
  // 7. HubSpot generic email link (older format) — ?u= base64.
  {
    id: 'hubspot-email-click',
    vendor: 'HubSpot',
    mode: 'param',
    matcher: /^https?:\/\/[^/]+\.(?:hubspot\.com|hubspotemail\.net)\/e\?/i,
    extract: paramExtractor('u', 'base64'),
  },
  // 8. ConvertKit — pass-through (opaque short URL).
  {
    id: 'convertkit',
    vendor: 'ConvertKit',
    mode: 'pass-through',
    matcher: /^https?:\/\/(?:click|cl)\.(?:convertkit\.com|convertkit-mail\d*\.com)\//i,
    extract: passThrough,
  },
  // 9. SendGrid wf/click — ?upn=<base64 URL>.
  {
    id: 'sendgrid-wf',
    vendor: 'SendGrid',
    mode: 'param',
    matcher: /^https?:\/\/u[\w-]+\.(?:sendgrid\.net|sg\.com)\/wf\/click(?:[/?#]|$)/i,
    extract: paramExtractor('upn', 'base64'),
  },
  // 10a. Current Postmark router documented by the publisher. Its destination
  // is opaque: the host-looking path segment is not sufficient evidence to
  // invent a scheme/path, so this route always stays behind the warning.
  {
    id: 'postmark-click-router',
    vendor: 'Postmark',
    mode: 'pass-through',
    matcher: /^https:\/\/click\.pstmrk\.it\/2s\/[^/?#]+(?:[/?#]|$)/i,
    extract: passThrough,
  },
  // 10b. Legacy Postmark pstmrk.it base64 route.
  {
    id: 'postmark-pstmrkit',
    vendor: 'Postmark',
    mode: 'base64-path',
    matcher: /^https?:\/\/pstmrk\.it\/click\//i,
    extract: postmarkLegacyExtractor,
  },
  // 11. Salesforce Marketing Cloud email click.
  {
    id: 'salesforce-cloud-click',
    vendor: 'Salesforce',
    mode: 'base64-path',
    matcher: /^https?:\/\/(?:email|cl|click)\.(?:[a-z0-9-]+\.)*salesforce\.com\/c\//i,
    extract: fixedBase64PathExtractor(1),
  },
  // 12. Klaviyo — pass-through.
  {
    id: 'klaviyo',
    vendor: 'Klaviyo',
    mode: 'pass-through',
    matcher: /^https?:\/\/(?:click|trk|email)\.klaviyo\.com\//i,
    extract: passThrough,
  },
  // 13. Brevo (Sendinblue) — base64 URL in `l` or `url` param.
  {
    id: 'brevo',
    vendor: 'Brevo',
    mode: 'param',
    matcher:
      /^https?:\/\/(?:[a-z0-9-]+\.)*(?:sendinblue\.com|brevo\.com|bb\.click)\/(?:tk|track|c|r)(?:[/?#]|$)/i,
    extract: firstParamExtractor(['url', 'l'], 'base64'),
  },
  // 14. AWeber — pass-through tracker.
  {
    id: 'aweber',
    vendor: 'AWeber',
    mode: 'pass-through',
    matcher:
      /^https?:\/\/(?:(?:r\.)?(?:awtrk\d*\.com|aweber-static\.com)\/(?:[^?#]*)|(?:[a-z0-9-]+\.)*aweber\.com\/track(?:[/?#]|$))/i,
    extract: passThrough,
  },
  // 16. Pardot — base64 in path.
  {
    id: 'pardot',
    vendor: 'Pardot',
    mode: 'base64-path',
    matcher: /^https?:\/\/go\.pardot\.com\/e\//i,
    extract: fixedBase64PathExtractor(1),
  },
  // 17. Customer.io — /e/c/<base64url JSON containing href> (or legacy raw URL).
  {
    id: 'customer-io',
    vendor: 'Customer.io',
    mode: 'base64-path',
    matcher: /^https?:\/\/(?:e|e-eu|email|track)\.customeriomail\.com\/e\/c\//i,
    extract: customerIoExtractor,
  },
  // 18. Iterable — ?url=<encoded URL>.
  {
    id: 'iterable',
    vendor: 'Iterable',
    mode: 'param',
    matcher: /^https?:\/\/links\.iterable\.com\/u\/click(?:[/?#]|$)/i,
    extract: paramExtractor('url', 'plain'),
  },
  // 19. Yesware — track.yesware.com/t/<id>/<base64>.
  {
    id: 'yesware',
    vendor: 'Yesware',
    mode: 'base64-path',
    matcher: /^https?:\/\/track\.yesware\.com\/t\//i,
    extract: fixedBase64PathExtractor(2),
  },
  // 21. Salesloft — pass-through.
  {
    id: 'salesloft',
    vendor: 'Salesloft',
    mode: 'pass-through',
    matcher: /^https?:\/\/(?:tracking|click)\.salesloft\.com\//i,
    extract: passThrough,
  },
  // 22. Outreach — api.outreach.io/click?u=<encoded URL>.
  {
    id: 'outreach',
    vendor: 'Outreach',
    mode: 'param',
    matcher: /^https?:\/\/api\.outreach\.io\/click(?:[/?#]|$)/i,
    extract: paramExtractor('u', 'plain'),
  },
  // 23. Apollo — api.apollo.io/c/<base64>.
  {
    id: 'apollo',
    vendor: 'Apollo',
    mode: 'base64-path',
    matcher: /^https?:\/\/api\.apollo\.io\/c\//i,
    extract: fixedBase64PathExtractor(1),
  },
  // 24. GetResponse — t.getresponse.com/<id>/<base64>.
  {
    id: 'getresponse',
    vendor: 'GetResponse',
    mode: 'base64-path',
    matcher: /^https?:\/\/t\.getresponse\.com\//i,
    extract: fixedBase64PathExtractor(1),
  },
  // 25. MailerLite — click.mailerlite.com/link/c/<base64>.
  {
    id: 'mailerlite',
    vendor: 'MailerLite',
    mode: 'base64-path',
    matcher: /^https?:\/\/clicks?\.mailerlite\.com\/(?:link\/c|c|r)\//i,
    extract: mailerLiteExtractor,
  },
  // 26. Moosend — f.mooseninja.com/click/<base64>.
  {
    id: 'moosend',
    vendor: 'Moosend',
    mode: 'base64-path',
    matcher: /^https?:\/\/(?:f|track|click)\.(?:moosend\.com|mooseninja\.com)\/(?:click|r)\//i,
    extract: fixedBase64PathExtractor(1),
  },
  // 27. Campaign Monitor — cmail19.com / cmail20.com (rolling tenant suffix).
  {
    id: 'campaign-monitor',
    vendor: 'Campaign Monitor',
    mode: 'base64-path',
    matcher: /^https?:\/\/(?:[a-z0-9-]+\.)*cmail\d+\.com\/t\/r\//i,
    extract: fixedBase64PathExtractor(2),
  },
  // 28. Sailthru — links.sailthru.com/click/<base64>.
  {
    id: 'sailthru',
    vendor: 'Sailthru',
    mode: 'base64-path',
    matcher: /^https?:\/\/links\.sailthru\.com\/click\//i,
    extract: fixedBase64PathExtractor(1),
  },
  // 29. Constant Contact — r20.rs6.net/tn.jsp.
  {
    id: 'constant-contact',
    vendor: 'Constant Contact',
    mode: 'pass-through',
    matcher: /^https?:\/\/r\d+\.rs6\.net\/tn\.jsp(?:[/?#]|$)/i,
    extract: passThrough,
  },
  // 30. Drip — drip.email/c/v1/<base64>/<click-id>.
  {
    id: 'drip',
    vendor: 'Drip',
    mode: 'base64-path',
    matcher: /^https?:\/\/(?:www\.)?drip(?:\.email|\.click|app\.com)\/c\/v1\//i,
    extract: fixedBase64PathExtractor(2),
  },
  // 33. Amazon SES — r.email.amazonses.com.
  {
    id: 'amazon-ses',
    vendor: 'Amazon SES',
    mode: 'pass-through',
    matcher: /^https?:\/\/(?:r|t)\.email\.amazonses\.com\//i,
    extract: passThrough,
  },
  // 35. Yahoo structured redirect — exact host plus RU/RK path parameters.
  {
    id: 'yahoo-redirect',
    vendor: 'Yahoo',
    mode: 'param',
    matcher: /^https?:\/\/r\.yahoo\.com\/(?:[^/?#]+\/)*RU=[^/?#]+\/RK=/i,
    extract: yahooRedirectExtractor,
  },
  // 37. Spotify branded email redirect — opaque destination token.
  {
    id: 'spotify-branded-redirect',
    vendor: 'Spotify',
    mode: 'pass-through',
    matcher: /^https?:\/\/wl\.spotify\.com\/ss\/c\//i,
    extract: passThrough,
  },
  // 38. Canva branded email redirect — opaque destination token.
  {
    id: 'canva-branded-redirect',
    vendor: 'Canva',
    mode: 'pass-through',
    matcher: /^https?:\/\/l\.engage\.canva\.com\/ss\/c\//i,
    extract: passThrough,
  },
  // 39. Wellfound branded email redirect — opaque destination token.
  {
    id: 'wellfound-branded-redirect',
    vendor: 'Wellfound',
    mode: 'pass-through',
    matcher: /^https?:\/\/links\.wellfound\.com\/s\/c\//i,
    extract: passThrough,
  },
  // 40. Chess.com branded email click endpoint — opaque destination token.
  {
    id: 'chess-branded-redirect',
    vendor: 'Chess.com',
    mode: 'pass-through',
    matcher: /^https?:\/\/links\.chess\.com\/uni\/ls\/click(?:[/?#]|$)/i,
    extract: passThrough,
  },
  // 41. MailerSend documents exactly one opaque path segment on a tenant
  // subdomain of click.mailersend.net. Keep the route shape narrow: the host
  // alone is not enough to classify a same-host multi-segment direct link.
  {
    id: 'mailersend-click',
    vendor: 'MailerSend',
    mode: 'pass-through',
    matcher:
      /^https?:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.click\.mailersend\.net\/[A-Za-z0-9_-]{16,}(?:[?#]|$)/,
    extract: passThrough,
  },
];

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export function isTrackerRedirect(url: string): boolean {
  return unwrapUrl(url).recognition !== 'none';
}

export function unwrapUrl(input: string): UnwrappedLink {
  const first = unwrapSingle(input);
  if (first.recognition !== 'known' || first.real === input) return first;

  const seen = new Set<string>([input]);
  let current = first.real;
  for (let depth = 1; depth <= MAX_UNWRAP_DEPTH; depth += 1) {
    if (current.length > MAX_UNWRAP_URL_LENGTH || seen.has(current)) {
      return unresolvedChain(first, input);
    }
    seen.add(current);
    const nested = unwrapSingle(current);
    if (nested.recognition === 'none') return { ...first, real: current };
    if (nested.recognition === 'heuristic' || nested.real === current) {
      return unresolvedChain(first, input);
    }
    current = nested.real;
  }
  return unresolvedChain(first, input);
}

function unwrapSingle(input: string): UnwrappedLink {
  if (input.length > MAX_UNWRAP_URL_LENGTH) return passThroughResult(input);
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return passThroughResult(input);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return passThroughResult(input);
  }
  const hasOuterCredentials = parsed.username !== '' || parsed.password !== '';
  const matchUrl = new URL(parsed.toString());
  matchUrl.username = '';
  matchUrl.password = '';
  // A single terminal dot is the DNS-equivalent fully-qualified spelling of
  // the same hostname. Match it against the reviewed host inventory without
  // changing the original URL used for extraction/navigation. Do not strip a
  // dot from a sibling label such as `mandrillapp.com.evil.`.
  if (matchUrl.hostname.endsWith('.')) {
    matchUrl.hostname = matchUrl.hostname.slice(0, -1);
  }
  const matchInput = matchUrl.toString();
  for (const pattern of PATTERNS) {
    if (!pattern.matcher.test(matchInput)) continue;
    if (hasOuterCredentials) {
      // Credentials do not change the network hostname, but they can break a
      // raw-string regex prefix. Still recognize the tracker and keep the
      // exact credential-bearing wrapper behind the mandatory warning; never
      // auto-open a decoded destination from such an outer URL.
      return {
        original: input,
        real: input,
        vendor: pattern.vendor,
        pattern: pattern.id,
        mode: 'pass-through',
        recognition: 'known',
      };
    }
    const real = pattern.extract(parsed);
    if (real) {
      return {
        original: input,
        real,
        vendor: pattern.vendor,
        pattern: pattern.id,
        mode: pattern.mode,
        recognition: 'known',
      };
    }
    // Matched but extraction failed → vendor-tagged pass-through.
    return {
      original: input,
      real: input,
      vendor: pattern.vendor,
      pattern: pattern.id,
      mode: 'pass-through',
      recognition: 'known',
    };
  }
  if (isHighConfidenceOpaqueRedirect(input, parsed)) {
    return {
      original: input,
      real: input,
      vendor: undefined,
      pattern: undefined,
      mode: 'pass-through',
      recognition: 'heuristic',
    };
  }
  return passThroughResult(input);
}

function unresolvedChain(first: UnwrappedLink, original: string): UnwrappedLink {
  return {
    ...first,
    original,
    real: original,
    mode: 'pass-through',
    recognition: 'known',
  };
}

function passThroughResult(input: string): UnwrappedLink {
  return {
    original: input,
    real: input,
    vendor: undefined,
    pattern: undefined,
    mode: 'pass-through',
    recognition: 'none',
  };
}
