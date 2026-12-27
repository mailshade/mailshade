import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { signForTesting, verifyPolarSignature } from '../signature.js';

const SECRET = 'whsec_test_secret_value';

describe('verifyPolarSignature', () => {
  it('accepts a valid standard-webhooks signature (with id)', () => {
    const body = JSON.stringify({ type: 'order.created' });
    const ts = 1_700_000_000;
    const { signature, timestamp, id } = signForTesting(body, SECRET, ts, 'evt_abc');
    const res = verifyPolarSignature(
      body,
      { signature, timestamp, id: id ?? null },
      { secret: SECRET, now: () => ts + 10 },
    );
    expect(res).toEqual({ ok: true });
  });

  it('accepts a valid standard-webhooks signature without an id', () => {
    const body = '{"hello":"world"}';
    const ts = 1_700_000_500;
    const { signature, timestamp } = signForTesting(body, SECRET, ts);
    const res = verifyPolarSignature(
      body,
      { signature, timestamp, id: null },
      { secret: SECRET, now: () => ts + 1 },
    );
    expect(res.ok).toBe(true);
  });

  it('accepts a Stripe-style "t=...,v1=hex" signature', () => {
    const body = '{"event":"x"}';
    const ts = 1_700_001_000;
    const signedPayload = `${ts}.${body}`;
    const hex = crypto.createHmac('sha256', SECRET).update(signedPayload).digest('hex');
    const res = verifyPolarSignature(
      body,
      { signature: `t=${ts},v1=${hex}`, timestamp: String(ts), id: null },
      { secret: SECRET, now: () => ts + 1 },
    );
    expect(res.ok).toBe(true);
  });

  it('rejects when signature header is missing', () => {
    const res = verifyPolarSignature('{}', {
      signature: null, timestamp: '1700000000', id: null,
    }, { secret: SECRET, now: () => 1_700_000_010 });
    expect(res).toEqual({ ok: false, reason: 'missing-headers' });
  });

  it('rejects when timestamp header is missing', () => {
    const res = verifyPolarSignature('{}', {
      signature: 'v1,xxx', timestamp: null, id: null,
    }, { secret: SECRET, now: () => 1_700_000_010 });
    expect(res).toEqual({ ok: false, reason: 'missing-headers' });
  });

  it('rejects an unparsable timestamp', () => {
    const res = verifyPolarSignature('{}', {
      signature: 'v1,xxx', timestamp: 'banana', id: null,
    }, { secret: SECRET });
    expect(res).toEqual({ ok: false, reason: 'bad-timestamp' });
  });

  it('rejects a replay older than the window (default 5 minutes)', () => {
    const body = '{"a":1}';
    const ts = 1_700_000_000;
    const { signature, timestamp } = signForTesting(body, SECRET, ts);
    const res = verifyPolarSignature(
      body,
      { signature, timestamp, id: null },
      { secret: SECRET, now: () => ts + 301 },
    );
    expect(res).toEqual({ ok: false, reason: 'replay' });
  });

  it('rejects a future timestamp outside the window', () => {
    const body = '{"a":1}';
    const ts = 1_700_000_000;
    const { signature, timestamp } = signForTesting(body, SECRET, ts);
    const res = verifyPolarSignature(
      body,
      { signature, timestamp, id: null },
      { secret: SECRET, now: () => ts - 600 },
    );
    expect(res).toEqual({ ok: false, reason: 'replay' });
  });

  it('rejects when the signature does not match the secret', () => {
    const body = '{"a":1}';
    const ts = 1_700_000_000;
    const { signature, timestamp } = signForTesting(body, SECRET, ts);
    const res = verifyPolarSignature(
      body,
      { signature, timestamp, id: null },
      { secret: 'wrong_secret', now: () => ts + 1 },
    );
    expect(res).toEqual({ ok: false, reason: 'bad-signature' });
  });

  it('rejects when body has been tampered with', () => {
    const body = '{"a":1}';
    const ts = 1_700_000_000;
    const { signature, timestamp } = signForTesting(body, SECRET, ts);
    const res = verifyPolarSignature(
      '{"a":2}',
      { signature, timestamp, id: null },
      { secret: SECRET, now: () => ts + 1 },
    );
    expect(res).toEqual({ ok: false, reason: 'bad-signature' });
  });

  it('rejects a malformed signature header with no candidates', () => {
    const res = verifyPolarSignature('{}', {
      signature: 'garbage_no_version_prefix', timestamp: '1700000000', id: null,
    }, { secret: SECRET, now: () => 1_700_000_010 });
    expect(res).toEqual({ ok: false, reason: 'bad-signature' });
  });
});
