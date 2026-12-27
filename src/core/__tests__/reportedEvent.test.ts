import { describe, expect, it } from 'vitest';
import { canonicalizeReportedEvent } from '../reportedEvent';
import { DEFAULT_SETTINGS } from '../settings';
import type { BlockedEvent, Settings } from '../types';

type RuntimeEventPatch = Omit<Partial<BlockedEvent>, 'delivery' | 'outcome'> & {
  delivery?: unknown;
  outcome?: unknown;
};

function event(patch: RuntimeEventPatch = {}): BlockedEvent {
  return {
    id: 'event-1',
    timestamp: 1_700_000_000_000,
    type: 'pixel',
    evidenceKind: 'heuristic-pixel',
    confidence: 'suspected',
    outcome: 'detected',
    url: 'https://tracker.example/',
    domain: 'tracker.example',
    client: 'gmail',
    tabId: -1,
    ...patch,
  } as BlockedEvent;
}

function settings(unknownPixelAction: 'detect-only' | 'neutralize-high-confidence'): Settings {
  return { ...DEFAULT_SETTINGS, unknownPixelAction };
}

describe('canonicalizeReportedEvent', () => {
  it('accepts a high-confidence direct heuristic neutralization only while opt-in is current', () => {
    const reported = event({
      outcome: 'dom-neutralized',
      delivery: 'direct',
      confidence: 'confirmed',
    });

    expect(
      canonicalizeReportedEvent(reported, settings('neutralize-high-confidence')),
    ).toMatchObject({
      evidenceKind: 'heuristic-pixel',
      confidence: 'suspected',
      outcome: 'dom-neutralized',
      delivery: 'direct',
    });
    expect(canonicalizeReportedEvent(reported, settings('detect-only'))).toMatchObject({
      confidence: 'suspected',
      outcome: 'detected',
    });
  });

  it.each(['gmail-proxy', 'provider-proxy', 'unknown'] as const)(
    'downgrades a %s heuristic action to detected',
    (delivery) => {
      expect(
        canonicalizeReportedEvent(
          event({ outcome: 'dom-neutralized', delivery }),
          settings('neutralize-high-confidence'),
        ),
      ).toMatchObject({ delivery, confidence: 'suspected', outcome: 'detected' });
    },
  );

  it('recognizes a Gmail image-proxy origin even when the reporter claims direct delivery', () => {
    expect(
      canonicalizeReportedEvent(
        event({
          outcome: 'dom-neutralized',
          delivery: 'direct',
          url: 'https://ci3.googleusercontent.com/proxy/secret#https://tracker.example/open.gif?id=1',
        }),
        settings('neutralize-high-confidence'),
      ),
    ).toMatchObject({
      url: 'https://ci3.googleusercontent.com/',
      domain: 'ci3.googleusercontent.com',
      delivery: 'gmail-proxy',
      outcome: 'detected',
    });
  });

  it('recognizes exact-host /meips Gmail proxy URLs without broad host matching', () => {
    expect(
      canonicalizeReportedEvent(
        event({
          outcome: 'dom-neutralized',
          delivery: 'direct',
          url: 'https://googleusercontent.com/meips/asset#https://tracker.example/open.gif?id=1',
        }),
        settings('neutralize-high-confidence'),
      ),
    ).toMatchObject({
      delivery: 'gmail-proxy',
      outcome: 'detected',
      url: 'https://googleusercontent.com/',
    });
  });

  it('does not trust googleusercontent lookalikes or unrelated paths as Gmail proxy evidence', () => {
    expect(
      canonicalizeReportedEvent(
        event({
          outcome: 'dom-neutralized',
          delivery: 'direct',
          url: 'https://googleusercontent.com.evil.example/proxy/token',
        }),
        settings('neutralize-high-confidence'),
      ),
    ).toMatchObject({ delivery: 'direct', outcome: 'dom-neutralized' });

    expect(
      canonicalizeReportedEvent(
        event({
          outcome: 'dom-neutralized',
          delivery: 'direct',
          url: 'https://images.googleusercontent.com/unrelated/photo.jpg',
        }),
        settings('neutralize-high-confidence'),
      ),
    ).toMatchObject({ delivery: 'direct', outcome: 'dom-neutralized' });
  });

  it('requires an explicit direct-delivery attestation for dom neutralization', () => {
    expect(
      canonicalizeReportedEvent(
        event({ outcome: 'dom-neutralized' }),
        settings('neutralize-high-confidence'),
      ),
    ).toMatchObject({ outcome: 'detected' });
  });

  it('removes image delivery metadata from link events', () => {
    const normalized = canonicalizeReportedEvent(
      event({
        type: 'link',
        evidenceKind: 'known-link-redirect',
        confidence: 'confirmed',
        delivery: 'direct',
      }),
      settings('neutralize-high-confidence'),
    );

    expect(normalized).toMatchObject({ type: 'link', outcome: 'detected' });
    expect(normalized).not.toHaveProperty('delivery');
  });

  it.each([
    event({
      type: 'pixel',
      evidenceKind: 'known-pixel-endpoint',
      confidence: 'confirmed',
      outcome: 'dom-neutralized',
    }),
    event({
      type: 'link',
      evidenceKind: 'known-link-redirect',
      confidence: 'confirmed',
      outcome: 'dom-neutralized',
    }),
  ])('normalizes unsupported known-evidence action claims to detected', (reported) => {
    expect(
      canonicalizeReportedEvent(reported, settings('neutralize-high-confidence')),
    ).toMatchObject({
      confidence: 'confirmed',
      outcome: 'detected',
    });
  });

  it('keeps legacy evidence fail-closed and strips a runtime-only blocked claim', () => {
    expect(
      canonicalizeReportedEvent(
        event({ evidenceKind: undefined, confidence: 'confirmed', outcome: 'blocked' }),
        settings('neutralize-high-confidence'),
      ),
    ).toMatchObject({ evidenceKind: undefined, confidence: 'suspected', outcome: 'detected' });
  });

  it('derives origin-only URL and domain instead of trusting reporter fields', () => {
    expect(
      canonicalizeReportedEvent(
        event({
          url: 'HTTPS://Tracker.Example:443/open.gif?recipient=private#fragment',
          domain: 'forged.example',
        }),
        settings('detect-only'),
      ),
    ).toMatchObject({ url: 'https://tracker.example/', domain: 'tracker.example' });
  });

  it.each([
    event({ type: 'link', evidenceKind: 'heuristic-pixel' }),
    event({ type: 'pixel', evidenceKind: 'known-link-redirect' }),
    event({ url: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' }),
    event({ url: 'not a URL' }),
  ])('rejects malformed evidence or non-network URLs', (reported) => {
    expect(canonicalizeReportedEvent(reported, settings('neutralize-high-confidence'))).toBe(
      undefined,
    );
  });

  it('does not accept dom-neutralized when a present delivery value is invalid', () => {
    const normalized = canonicalizeReportedEvent(
      event({ outcome: 'dom-neutralized', delivery: 'forged-direct' }),
      settings('neutralize-high-confidence'),
    );

    expect(normalized?.outcome).toBe('detected');
    expect(normalized).not.toHaveProperty('delivery');
  });

  it('persists only explicitly allowlisted fields from an adversarial runtime report', () => {
    const reported = event({
      outcome: 'dom-neutralized',
      delivery: 'direct',
      trackerVendor: 'Known vendor',
      sender: {
        name: 'Sender',
        email: 'sender@example.com',
        emailDomain: 'example.com',
        vendor: 'Sender vendor',
        originalUrl: 'https://private.example/sender?id=secret',
      } as BlockedEvent['sender'],
      message: {
        messageId: 'message-1',
        threadId: 'thread-1',
        rawUrl: 'https://private.example/message?id=secret',
      } as BlockedEvent['message'],
      occurrenceId: 'occurrence-1',
    }) as BlockedEvent & Record<string, unknown>;
    reported.originalUrl = 'https://private.example/open.gif?recipient=secret';
    reported.rawUrl = 'https://private.example/raw.gif?recipient=secret';
    reported.classificationUrl = 'https://private.example/classify.gif?recipient=secret';
    reported.runtimeOnly = { rawUrl: 'https://private.example/nested-secret' };

    const normalized = canonicalizeReportedEvent(reported, settings('neutralize-high-confidence'));

    expect(normalized).toEqual({
      id: 'event-1',
      timestamp: 1_700_000_000_000,
      type: 'pixel',
      evidenceKind: 'heuristic-pixel',
      confidence: 'suspected',
      outcome: 'dom-neutralized',
      delivery: 'direct',
      url: 'https://tracker.example/',
      domain: 'tracker.example',
      trackerVendor: 'Known vendor',
      client: 'gmail',
      tabId: -1,
      sender: {
        name: 'Sender',
        email: 'sender@example.com',
        emailDomain: 'example.com',
        vendor: 'Sender vendor',
      },
      message: { messageId: 'message-1', threadId: 'thread-1' },
      occurrenceId: 'occurrence-1',
    });
    expect(normalized).not.toHaveProperty('originalUrl');
    expect(normalized).not.toHaveProperty('rawUrl');
    expect(normalized).not.toHaveProperty('classificationUrl');
    expect(normalized).not.toHaveProperty('runtimeOnly');
    expect(JSON.stringify(normalized)).not.toContain('private.example');
  });

  it('drops raw URLs smuggled through allowlisted display fields', () => {
    const normalized = canonicalizeReportedEvent(
      event({
        trackerVendor: 'https://private.example/vendor?secret=1',
        sender: {
          name: 'https%3A%2F%2Fprivate.example%2Fsender%3Fsecret%3D1',
          email: 'sender@example.com',
          emailDomain: 'example.com',
          vendor: 'data:text/plain,private',
        },
      }),
      settings('detect-only'),
    );

    expect(normalized).not.toHaveProperty('trackerVendor');
    expect(normalized).not.toHaveProperty('sender');
    expect(JSON.stringify(normalized)).not.toContain('private.example');
  });

  it.each([
    'https%253A%252F%252Fprivate.example%252Fsecret%253Ftoken%253Dx',
    'https%25253A%25252F%25252Fprivate.example%25252Fsecret%25253Ftoken%25253Dx',
    'Sender https%253A%252F%252Fprivate.example%252Fsecret%253Ftoken%253Dx suffix',
    'prefix-https%25253A%25252F%25252Fprivate.example%25252Fsecret%25253Ftoken%25253Dx-suffix',
  ])('drops double or triple encoded URLs from every persisted text field', (encodedUrl) => {
    const normalized = canonicalizeReportedEvent(
      event({
        trackerVendor: encodedUrl,
        sender: {
          name: encodedUrl,
          email: 'sender@example.com',
          emailDomain: 'example.com',
          vendor: encodedUrl,
        },
        message: { messageId: encodedUrl, threadId: encodedUrl },
      }),
      settings('detect-only'),
    );

    expect(normalized).not.toHaveProperty('trackerVendor');
    expect(normalized).not.toHaveProperty('sender');
    expect(normalized).not.toHaveProperty('message');
    expect(JSON.stringify(normalized)).not.toContain('private.example');
  });

  it.each([
    event({ id: 'https://private.example/open.gif?recipient=secret' }),
    event({ id: 'content-ok', occurrenceId: 'https%3A%2F%2Fprivate.example%2Fsecret' }),
    event({ id: 'content-ok', occurrenceId: 'view/with/slashes' }),
    event({ timestamp: Number.NaN }),
    event({ timestamp: Number.POSITIVE_INFINITY }),
    event({ timestamp: -1 }),
    event({ client: 'forged-client' as BlockedEvent['client'] }),
  ])(
    'rejects malformed identity, time, and client fields at the persistence boundary',
    (reported) => {
      expect(canonicalizeReportedEvent(reported, settings('neutralize-high-confidence'))).toBe(
        undefined,
      );
    },
  );

  it('derives sender domain and drops URL-shaped provider ids instead of trusting nested fields', () => {
    const normalized = canonicalizeReportedEvent(
      event({
        sender: {
          name: 'Sender',
          email: 'Sender@Example.COM',
          emailDomain: 'forged.example',
        },
        message: {
          messageId: 'https://private.example/message?id=secret',
          threadId: 'thread-safe',
        },
        tabId: 9_999,
      }),
      settings('detect-only'),
    );

    expect(normalized).toMatchObject({
      tabId: -1,
      sender: {
        name: 'Sender',
        email: 'sender@example.com',
        emailDomain: 'example.com',
      },
      message: { threadId: 'thread-safe' },
    });
    expect(normalized?.message).not.toHaveProperty('messageId');
  });

  it('preserves a valid address-only sender with an empty display name', () => {
    expect(
      canonicalizeReportedEvent(
        event({
          sender: {
            name: '',
            email: 'address-only@example.com',
            emailDomain: 'forged.example',
          },
        }),
        settings('detect-only'),
      ),
    ).toMatchObject({
      sender: {
        name: '',
        email: 'address-only@example.com',
        emailDomain: 'example.com',
      },
    });
  });
});
