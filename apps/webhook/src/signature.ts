import crypto from 'node:crypto';

export interface SignatureHeaders {
  /** Raw `webhook-signature` header value, e.g. `v1,base64hmac` or `v1=hex`. */
  signature: string | null | undefined;
  /** Raw `webhook-timestamp` header value (unix seconds, as a string). */
  timestamp: string | null | undefined;
  /** Optional `webhook-id` (Polar uses standard-webhooks spec; id is part of the signed payload). */
  id: string | null | undefined;
}

export interface VerifyOptions {
  /** Polar webhook signing secret. */
  secret: string;
  /** Max acceptable skew from `now` in seconds. Default 300 (5 minutes). */
  replayWindowSeconds?: number;
  /** Clock override for testing. */
  now?: () => number;
}

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: 'missing-headers' | 'bad-timestamp' | 'replay' | 'bad-signature' };

/**
 * Verify a Polar webhook per the standard-webhooks spec (which Polar follows).
 *
 * Signed payload format: `${webhook-id}.${webhook-timestamp}.${rawBody}`
 * Header format: `v1,<base64-hmac-sha256>` (whitespace-separated list of versioned signatures).
 *
 * We also accept the legacy Stripe-style `t=<ts>,v1=<hex>` for completeness — Polar's docs
 * have historically shown both. Either form is acceptable as long as the HMAC checks out.
 */
export function verifyPolarSignature(
  rawBody: string,
  headers: SignatureHeaders,
  opts: VerifyOptions,
): VerifyResult {
  const replayWindow = opts.replayWindowSeconds ?? 300;
  const now = opts.now ? opts.now() : Math.floor(Date.now() / 1000);

  if (!headers.signature || !headers.timestamp) {
    return { ok: false, reason: 'missing-headers' };
  }

  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || ts <= 0) {
    return { ok: false, reason: 'bad-timestamp' };
  }
  if (Math.abs(now - ts) > replayWindow) {
    return { ok: false, reason: 'replay' };
  }

  // standard-webhooks: signed payload is `${id}.${ts}.${body}` when an id is present;
  // for Polar a webhook-id header is included on every delivery. If the id is missing we
  // fall back to `${ts}.${body}` so older / proxied deliveries still verify.
  const signedPayload = headers.id
    ? `${headers.id}.${ts}.${rawBody}`
    : `${ts}.${rawBody}`;

  const expectedB64 = crypto
    .createHmac('sha256', opts.secret)
    .update(signedPayload)
    .digest('base64');
  const expectedHex = crypto
    .createHmac('sha256', opts.secret)
    .update(signedPayload)
    .digest('hex');

  const candidates = parseSignatureHeader(headers.signature);
  if (candidates.length === 0) {
    return { ok: false, reason: 'bad-signature' };
  }

  for (const cand of candidates) {
    if (cand.encoding === 'base64' && safeEqual(cand.value, expectedB64)) {
      return { ok: true };
    }
    if (cand.encoding === 'hex' && safeEqual(cand.value, expectedHex)) {
      return { ok: true };
    }
  }
  return { ok: false, reason: 'bad-signature' };
}

interface ParsedSig {
  version: string;
  value: string;
  encoding: 'base64' | 'hex';
}

/**
 * Parse either format Polar / standard-webhooks emits:
 *   - `v1,<b64>` (or multiple, space-separated, e.g. `v1,abc v1,def`)
 *   - `t=<ts>,v1=<hex>` (Stripe-style legacy)
 * Tokens we don't understand are skipped — never throw, just return the candidates.
 */
function parseSignatureHeader(header: string): ParsedSig[] {
  const out: ParsedSig[] = [];
  for (const token of header.split(/\s+/)) {
    if (!token) continue;
    // standard-webhooks: "v1,base64"
    const swMatch = /^v(\d+),(.+)$/.exec(token);
    if (swMatch && swMatch[1] && swMatch[2]) {
      out.push({ version: `v${swMatch[1]}`, value: swMatch[2], encoding: 'base64' });
      continue;
    }
    // Stripe-style: "t=...,v1=hex"
    if (token.includes('v1=')) {
      const parts = token.split(',');
      for (const p of parts) {
        const eq = p.indexOf('=');
        if (eq === -1) continue;
        const key = p.slice(0, eq);
        const val = p.slice(eq + 1);
        if (/^v\d+$/.test(key)) {
          out.push({ version: key, value: val, encoding: 'hex' });
        }
      }
    }
  }
  return out;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Helper for tests / dev: sign a body and produce a header value Polar would have sent.
 * NEVER use this in production code paths — it's only here so the test suite and a
 * developer running `curl` against the local server can craft a valid signature.
 */
export function signForTesting(
  rawBody: string,
  secret: string,
  ts: number,
  id?: string,
): { signature: string; timestamp: string; id?: string } {
  const signedPayload = id ? `${id}.${ts}.${rawBody}` : `${ts}.${rawBody}`;
  const sig = crypto.createHmac('sha256', secret).update(signedPayload).digest('base64');
  const out: { signature: string; timestamp: string; id?: string } = {
    signature: `v1,${sig}`,
    timestamp: String(ts),
  };
  if (id) out.id = id;
  return out;
}
