import { describe, expect, it } from 'vitest';

import { isTrackerRedirect, PATTERNS, unwrapUrl } from '../linkUnwrapper';

import { CORPUS, isEdge } from './fixtures/linkUnwrapper-corpus';

describe('PATTERNS', () => {
  it('declares at least 30 tracker patterns', () => {
    expect(PATTERNS.length).toBeGreaterThanOrEqual(30);
  });

  it('every pattern has a unique id', () => {
    const ids = PATTERNS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every pattern has a vendor and a valid mode', () => {
    for (const p of PATTERNS) {
      expect(p.vendor).toBeTruthy();
      expect(['param', 'base64-path', 'pass-through']).toContain(p.mode);
      expect(p.matcher).toBeInstanceOf(RegExp);
      expect(typeof p.extract).toBe('function');
    }
  });

  it('every non-edge pattern id in CORPUS maps to an existing PATTERNS entry', () => {
    const known = new Set(PATTERNS.map((p) => p.id));
    for (const row of CORPUS) {
      if (isEdge(row)) continue;
      expect(known, `missing pattern ${row.pattern}`).toContain(row.pattern);
    }
  });

  it('every PATTERNS entry is exercised by at least one CORPUS row', () => {
    const exercised = new Set(CORPUS.filter((r) => !isEdge(r)).map((r) => r.pattern));
    for (const p of PATTERNS) {
      expect(exercised, `pattern ${p.id} has no corpus row`).toContain(p.id);
    }
  });
});

describe('unwrapUrl — corpus', () => {
  it.each(CORPUS.map((r) => [r.pattern, r.input, r.expectedReal] as const))(
    'pattern=%s input=%s',
    (pattern, input, expectedReal) => {
      const got = unwrapUrl(input);
      expect(got.original).toBe(input);
      expect(got.recognition).toBe(got.pattern ? 'known' : 'none');
      if (expectedReal === null) {
        // Pass-through expected — real must equal input.
        expect(got.real).toBe(input);
        expect(got.mode).toBe('pass-through');
      } else {
        expect(got.real).toBe(expectedReal);
        expect(got.mode === 'param' || got.mode === 'base64-path').toBe(true);
        expect(got.pattern).toBe(pattern);
      }
    },
  );
});

describe('unwrapUrl — vendor tagging on extraction failure', () => {
  it('matched-but-unextractable URL still reports vendor + pattern id', () => {
    const got = unwrapUrl('https://mandrillapp.com/track/click/30000000/!!!nope!!!?p=x');
    expect(got.mode).toBe('pass-through');
    expect(got.real).toBe(got.original);
    expect(got.vendor).toBe('Mandrill');
    expect(got.pattern).toBe('mandrill-track-click');
    expect(got.recognition).toBe('known');
  });

  it('unmatched URL returns vendor/pattern undefined', () => {
    const got = unwrapUrl('https://news.ycombinator.com/item?id=42');
    expect(got.mode).toBe('pass-through');
    expect(got.vendor).toBeUndefined();
    expect(got.pattern).toBeUndefined();
    expect(got.recognition).toBe('none');
  });
});

describe('high-confidence opaque redirect fallback', () => {
  const opaqueToken = 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx4Yz5_-Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv';
  const hexToken = '0123456789abcdef'.repeat(4);

  it('recognises a branded email redirect structurally, without a brand hardcode', () => {
    const input = `https://link.sportmaster.ru/e/c/tk1/${opaqueToken}==`;
    const got = unwrapUrl(input);

    expect(got).toEqual({
      original: input,
      real: input,
      vendor: undefined,
      pattern: undefined,
      mode: 'pass-through',
      recognition: 'heuristic',
    });
    expect(isTrackerRedirect(input)).toBe(true);
  });

  it('allows strong path evidence on an ordinary branded host', () => {
    const input = `https://shop.example.com/e/c/tk1/${hexToken}`;
    expect(unwrapUrl(input).recognition).toBe('heuristic');
  });

  it('lets exact patterns win over the fallback', () => {
    const input = `https://links.wellfound.com/s/c/${opaqueToken}`;
    const got = unwrapUrl(input);
    expect(got.recognition).toBe('known');
    expect(got.pattern).toBe('wellfound-branded-redirect');
    expect(got.vendor).toBe('Wellfound');
  });

  it.each([
    ['overlong input', `https://link.example.com/e/c/tk1/${'A'.repeat(4_100)}`],
    ['HTTP', `http://link.example.com/e/c/tk1/${opaqueToken}`],
    ['credentials', `https://user:pass@link.example.com/e/c/tk1/${opaqueToken}`],
    ['non-default port', `https://link.example.com:8443/e/c/tk1/${opaqueToken}`],
    ['fragment', `https://link.example.com/e/c/tk1/${opaqueToken}#receipt`],
    ['localhost', `https://localhost/e/c/tk1/${opaqueToken}`],
    ['IPv4', `https://127.0.0.1/e/c/tk1/${opaqueToken}`],
    ['IPv6', `https://[2001:db8::1]/e/c/tk1/${opaqueToken}`],
    ['single-label host', `https://intranet/e/c/tk1/${opaqueToken}`],
    ['query-only token', `https://link.example.com/click?id=${opaqueToken}`],
    ['short token', 'https://link.example.com/e/c/tk1/Ab3Cd4Ef5Gh6Ij7K'],
    ['low-diversity token', `https://link.example.com/e/c/tk1/${'Ab1_'.repeat(16)}`],
    ['dot in token', `https://link.example.com/e/c/tk1/${opaqueToken}.html`],
    ['percent in token', `https://link.example.com/e/c/tk1/${opaqueToken}%25`],
    ['internal base64 padding', `https://link.example.com/e/c/tk1/${opaqueToken}=tail`],
    ['too much base64 padding', `https://link.example.com/e/c/tk1/${opaqueToken}===`],
    ['encoded slash in token', `https://link.example.com/e/c/tk1/${opaqueToken}%2Ftail`],
    ['trailing slash after token', `https://link.example.com/e/c/tk1/${opaqueToken}/`],
    ['doubled path slash', `https://link.example.com/e//c/tk1/${opaqueToken}`],
    ['no path evidence', `https://link.example.com/news/${opaqueToken}`],
    ['no host signal and weak path', `https://shop.example.com/e/${opaqueToken}`],
    ['auth route', `https://link.example.com/auth/c/tk1/${opaqueToken}`],
    ['reset route', `https://link.example.com/reset/c/tk1/${opaqueToken}`],
    ['verify route', `https://link.example.com/verify/c/tk1/${opaqueToken}`],
    ['invite route', `https://link.example.com/invite/c/tk1/${opaqueToken}`],
    ['download route', `https://link.example.com/download/c/tk1/${opaqueToken}`],
    ['assets route', `https://link.example.com/assets/c/tk1/${opaqueToken}`],
    ['static route', `https://link.example.com/static/c/tk1/${opaqueToken}`],
    ['unsubscribe route', `https://link.example.com/unsubscribe/c/tk1/${opaqueToken}`],
    ['compound reset route', `https://link.example.com/password-reset/c/tk1/${opaqueToken}`],
    [
      'literal destination query',
      `https://link.example.com/e/c/tk1/${opaqueToken}?next=https://example.org/landing`,
    ],
    [
      'percent-encoded destination query',
      `https://link.example.com/e/c/tk1/${opaqueToken}?next=https%3A%2F%2Fexample.org%2Flanding`,
    ],
    [
      'base64 destination query',
      `https://link.example.com/e/c/tk1/${opaqueToken}?next=aHR0cHM6Ly9leGFtcGxlLm9yZy9sYW5kaW5n`,
    ],
  ])('rejects %s', (_case, input) => {
    expect(isTrackerRedirect(input)).toBe(false);
    expect(unwrapUrl(input).recognition).toBe('none');
  });
});

describe('unwrapUrl — protocol guard', () => {
  it('javascript: URI is returned unchanged with no vendor', () => {
    const got = unwrapUrl('javascript:alert(1)');
    expect(got.real).toBe('javascript:alert(1)');
    expect(got.vendor).toBeUndefined();
    expect(got.mode).toBe('pass-through');
  });

  it('data: URI is returned unchanged with no vendor', () => {
    const got = unwrapUrl('data:text/plain,hi');
    expect(got.real).toBe('data:text/plain,hi');
    expect(got.vendor).toBeUndefined();
  });

  it('garbage non-URL input is returned unchanged', () => {
    const got = unwrapUrl('not a url at all');
    expect(got.real).toBe('not a url at all');
    expect(got.mode).toBe('pass-through');
  });
});

describe('isTrackerRedirect', () => {
  it('returns true for every non-edge corpus input', () => {
    for (const row of CORPUS) {
      if (isEdge(row)) continue;
      expect(isTrackerRedirect(row.input), `expected tracker for ${row.input}`).toBe(true);
    }
  });

  it('returns false for clearly non-tracker URLs', () => {
    expect(isTrackerRedirect('https://example.com/article')).toBe(false);
    expect(isTrackerRedirect('https://news.ycombinator.com/item?id=42')).toBe(false);
    expect(isTrackerRedirect('https://github.com/microsoft/typescript')).toBe(false);
  });

  it('returns false for non-http URIs and garbage', () => {
    expect(isTrackerRedirect('javascript:alert(1)')).toBe(false);
    expect(isTrackerRedirect('not-a-url')).toBe(false);
  });
});

describe('base64 path decoding — variants', () => {
  const encodeUtf8Base64Url = (value: string): string => {
    const binary = Array.from(new TextEncoder().encode(value), (byte) =>
      String.fromCharCode(byte),
    ).join('');
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };

  it('handles URL-safe base64 with no padding', () => {
    // Mandrill row uses urlSafeB64 already (no padding); pass.
    const got = unwrapUrl(
      'https://mandrillapp.com/track/click/12345/aHR0cHM6Ly9leGFtcGxlLmNvbS9wYWdl?p=z',
    );
    expect(got.real).toBe('https://example.com/page');
    expect(got.mode).toBe('base64-path');
  });

  it('handles standard base64 with padding (=)', () => {
    // btoa('https://shop.example.com/sale') = 'aHR0cHM6Ly9zaG9wLmV4YW1wbGUuY29tL3NhbGU='
    const got = unwrapUrl('https://pstmrk.it/click/aHR0cHM6Ly9zaG9wLmV4YW1wbGUuY29tL3NhbGU=/abc');
    expect(got.real).toBe('https://shop.example.com/sale');
  });

  it('rejects base64 that decodes to a non-http URL (e.g. ftp://)', () => {
    // btoa('ftp://example.com') = 'ZnRwOi8vZXhhbXBsZS5jb20='
    const got = unwrapUrl('https://pstmrk.it/click/ZnRwOi8vZXhhbXBsZS5jb20/abc');
    expect(got.mode).toBe('pass-through');
    expect(got.real).toBe(got.original);
  });

  it('keeps a decoded destination with URL credentials behind the tracker warning', () => {
    const encoded = encodeUtf8Base64Url('https://alice:password@example.com/private');
    const input = `https://mandrillapp.com/track/click/12345/${encoded}`;

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: 'Mandrill',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it('decodes generic UTF-8 base64 destinations without mojibake', () => {
    const destination = 'https://example.com/путь?q=über';
    const got = unwrapUrl(`https://pstmrk.it/click/${encodeUtf8Base64Url(destination)}/signature`);

    expect(got.real).toBe(new URL(destination).toString());
    expect(got.pattern).toBe('postmark-pstmrkit');
  });

  it('fails closed on malformed UTF-8 in a generic base64 destination', () => {
    const prefix = new TextEncoder().encode('https://example.com/');
    const malformed = new Uint8Array([...prefix, 0xff]);
    const binary = Array.from(malformed, (byte) => String.fromCharCode(byte)).join('');
    const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const input = `https://pstmrk.it/click/${encoded}/signature`;

    const got = unwrapUrl(input);
    expect(got.real).toBe(input);
    expect(got.pattern).toBe('postmark-pstmrkit');
    expect(got.mode).toBe('pass-through');
  });

  it('does not tail-scan a legacy Postmark decoy after a malformed destination slot', () => {
    const decoy = encodeUtf8Base64Url('https://evil.example/tail-decoy');
    const input = `https://pstmrk.it/click/not-base64!/${decoy}`;

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: 'Postmark',
      pattern: 'postmark-pstmrkit',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it.each([
    (destination: string, decoy: string) =>
      `https://pstmrk.it/click/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    (destination: string, decoy: string) =>
      `https://pstmrk.it/click/${encodeUtf8Base64Url(destination)}/signature?next=${encodeURIComponent(decoy)}`,
    (destination: string, decoy: string) =>
      `https://pstmrk.it/click/${encodeUtf8Base64Url(destination)}/signature#${encodeURIComponent(decoy)}`,
  ])('keeps a legacy Postmark link opaque when it contains another possible destination', (url) => {
    const input = url('https://example.com/intended', 'https://evil.example/decoy');

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: 'Postmark',
      pattern: 'postmark-pstmrkit',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  const fixedSlotCases = [
    [
      'Mandrill',
      'mandrill-track-click',
      (destination: string, decoy: string) =>
        `https://mandrillapp.com/track/click/30000000/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'Email Postman',
      'email-postman',
      (destination: string, decoy: string) =>
        `https://links.email-postman.com/c/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'HubSpot CL0',
      'hubspot-cl0',
      (destination: string, decoy: string) =>
        `https://acme.hubspotemail.net/CL0/${encodeUtf8Base64Url(destination)}/1/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'Salesforce',
      'salesforce-cloud-click',
      (destination: string, decoy: string) =>
        `https://email.salesforce.com/c/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'Pardot',
      'pardot',
      (destination: string, decoy: string) =>
        `https://go.pardot.com/e/${encodeUtf8Base64Url(destination)}/123/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'Yesware',
      'yesware',
      (destination: string, decoy: string) =>
        `https://track.yesware.com/t/77777/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'Apollo',
      'apollo',
      (destination: string, decoy: string) =>
        `https://api.apollo.io/c/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'GetResponse',
      'getresponse',
      (destination: string, decoy: string) =>
        `https://t.getresponse.com/myid/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'Moosend',
      'moosend',
      (destination: string, decoy: string) =>
        `https://f.mooseninja.com/click/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'Campaign Monitor',
      'campaign-monitor',
      (destination: string, decoy: string) =>
        `https://t.cmail20.com/t/r/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'Sailthru',
      'sailthru',
      (destination: string, decoy: string) =>
        `https://links.sailthru.com/click/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
    [
      'Drip',
      'drip',
      (destination: string, decoy: string) =>
        `https://drip.email/c/v1/${encodeUtf8Base64Url(destination)}/${encodeUtf8Base64Url(decoy)}`,
    ],
  ] as const;

  it.each(fixedSlotCases)(
    'keeps %s opaque when a later path segment is another possible destination',
    (_vendor, pattern, buildUrl) => {
      const input = buildUrl('https://example.com/intended', 'https://evil.example/decoy');

      expect(unwrapUrl(input)).toMatchObject({
        original: input,
        real: input,
        pattern,
        mode: 'pass-through',
        recognition: 'known',
      });
    },
  );

  it.each(fixedSlotCases)(
    'recognises a credential-bearing %s tracker wrapper but never decodes it',
    (_vendor, pattern, buildUrl) => {
      const parsed = new URL(buildUrl('https://example.com/intended', 'opaque-signature'));
      parsed.username = 'alice';
      parsed.password = 'password';
      const input = parsed.toString();

      expect(unwrapUrl(input)).toMatchObject({
        original: input,
        real: input,
        pattern,
        mode: 'pass-through',
        recognition: 'known',
      });
    },
  );

  it('never shifts a later Mandrill destination into an empty fixed slot', () => {
    const decoy = encodeUtf8Base64Url('https://evil.example/decoy');
    const input = `https://mandrillapp.com/track/click/30000000//${decoy}`;

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      pattern: 'mandrill-track-click',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it('detects a competing destination through nested percent encoding', () => {
    const destination = encodeUtf8Base64Url('https://example.com/intended');
    const decoy = encodeURIComponent(
      encodeURIComponent(encodeURIComponent('https://evil.example/decoy')),
    );
    const input = `https://mandrillapp.com/track/click/30000000/${destination}/signature?next=${decoy}`;

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      pattern: 'mandrill-track-click',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it.each([
    (intended: string, decoy: string) =>
      `https://u123.sendgrid.net/wf/click?upn=${encodeUtf8Base64Url(intended)}&next=${encodeURIComponent(decoy)}`,
    (intended: string, decoy: string) =>
      `https://links.iterable.com/u/click?url=${encodeURIComponent(intended)}&next=${encodeURIComponent(decoy)}`,
    (intended: string, decoy: string) =>
      `https://mail.bb.click/tk?url=${encodeUtf8Base64Url(intended)}&l=${encodeUtf8Base64Url(decoy)}`,
    (intended: string, decoy: string) =>
      `https://e.customeriomail.com/e/c/${encodeUtf8Base64Url(JSON.stringify({ href: intended }))}?next=${encodeURIComponent(decoy)}`,
    (intended: string, decoy: string) =>
      `https://click.mailerlite.com/link/c/${encodeUtf8Base64Url(intended)}/signature#${encodeURIComponent(decoy)}`,
    (intended: string, decoy: string) =>
      `https://r.yahoo.com/_ylt=mailshade/RU=${encodeURIComponent(intended)}/RK=2/RS=opaque?next=${encodeURIComponent(decoy)}`,
  ])('keeps a parameter/path redirect opaque when another destination competes', (buildUrl) => {
    const input = buildUrl('https://example.com/intended', 'https://evil.example/decoy');
    const got = unwrapUrl(input);

    expect(got).toMatchObject({
      original: input,
      real: input,
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it('does not shift a later Customer.io envelope into an empty destination slot', () => {
    const decoy = encodeUtf8Base64Url(JSON.stringify({ href: 'https://evil.example/decoy' }));
    const input = `https://e.customeriomail.com/e/c//${decoy}`;

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: 'Customer.io',
      pattern: 'customer-io',
      mode: 'pass-through',
      recognition: 'known',
    });
  });
});

describe('vendor attribution boundaries', () => {
  it('does not attribute a Salesforce-looking sibling domain', () => {
    const decoy = btoa('https://evil.example/phish')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const input = `https://email.not-salesforce.com/c/${decoy}/click-id`;

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: undefined,
      pattern: undefined,
      recognition: 'none',
    });
  });

  it.each([
    'https://go.example.com/e/er?s=ordinary&lid=42',
    'https://mkt.docs.com/trk?elqTrackId=ordinary',
  ])('does not attribute an unevidenced vanity domain to Marketo: %s', (input) => {
    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: undefined,
      pattern: undefined,
      recognition: 'none',
    });
  });

  it('does not let a query string impersonate a HubSpot hostname/path', () => {
    const destination = btoa('https://phish.example/landing')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const input = `https://evil.example?marker=.hubspotemail.net/e?ignored=1&u=${destination}`;

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: undefined,
      pattern: undefined,
      recognition: 'none',
    });
  });

  it('recognises a DNS-equivalent tracker hostname with one terminal root dot', () => {
    const destination = 'https://example.com/intended';
    const encoded = btoa(destination).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const mandrill = `https://mandrillapp.com./track/click/30000000/${encoded}/signature`;
    const mailchimp = 'https://us15.list-manage.com./track/click?u=a&id=b&e=c';

    expect(unwrapUrl(mandrill)).toMatchObject({
      original: mandrill,
      real: destination,
      vendor: 'Mandrill',
      recognition: 'known',
    });
    expect(unwrapUrl(mailchimp)).toMatchObject({
      original: mailchimp,
      real: mailchimp,
      vendor: 'Mailchimp',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it('does not collapse a trailing-dot sibling into a reviewed tracker host', () => {
    const input = 'https://mandrillapp.com.evil./track/click/30000000/opaque/signature';

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: undefined,
      recognition: 'none',
    });
  });

  it.each([
    ['Campaign Monitor', `https://t.cmail20.com/t/not-r/${btoa('https://evil.example/decoy')}`],
    ['Drip', `https://drip.email/c/not-v1/${btoa('https://evil.example/decoy')}`],
  ])('does not treat an unevidenced %s route sibling as a known decoder', (_vendor, input) => {
    const got = unwrapUrl(input);
    expect(got.real).toBe(input);
    expect(got.recognition).not.toBe('known');
  });
});

describe('Postmark current click-router safety', () => {
  const documented = 'https://click.pstmrk.it/2s/example.com/AQ/-----w/bTkM0XzMBY';

  it('recognises the exact documented route as known opaque without inventing a URL', () => {
    expect(unwrapUrl(documented)).toEqual({
      original: documented,
      real: documented,
      vendor: 'Postmark',
      pattern: 'postmark-click-router',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it('does not treat host-like path text or query destinations as a decoded destination', () => {
    const input = `${documented}?url=${encodeURIComponent(
      'https://example.com/first',
    )}&destination=${encodeURIComponent('https://evil.example/second')}`;

    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: 'Postmark',
      pattern: 'postmark-click-router',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it('keeps an outer decoded wrapper opaque when it resolves to the Postmark router', () => {
    const outer = `https://links.iterable.com/u/click?url=${encodeURIComponent(documented)}`;

    expect(unwrapUrl(outer)).toMatchObject({
      original: outer,
      real: outer,
      vendor: 'Iterable',
      pattern: 'iterable',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it.each([
    'http://click.pstmrk.it/2s/example.com/AQ/-----w/bTkM0XzMBY',
    'https://click.pstmrk.it/2s',
    'https://click.pstmrk.it/2s/',
    'https://click.pstmrk.it/2something/example.com/AQ/-----w/bTkM0XzMBY',
    'https://click.pstmrk.it/help/2s/example.com/AQ/-----w/bTkM0XzMBY',
    'https://click.pstmrk.it.evil.example/2s/example.com/AQ/-----w/bTkM0XzMBY',
    'https://click.pstmrk.it@evil.example/2s/example.com/AQ/-----w/bTkM0XzMBY',
    'https://pstmrk.it/2s/example.com/AQ/-----w/bTkM0XzMBY',
  ])('does not recognise a Postmark host/path/scheme lookalike: %s', (input) => {
    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: undefined,
      pattern: undefined,
      recognition: 'none',
    });
  });
});

describe('Mixmax provenance safety', () => {
  it.each([
    'https://track.mixmax.com/api/track/v2/click?id=01HABC',
    'http://track.mixmax.com/api/track/v2/click?id=01HABC',
    'https://track.mixmax.com/',
    'https://track.mixmax.com/assets/logo.svg',
    'https://track.mixmax.com/api/track/v2/clickbait?id=01HABC',
    'https://track.mixmax.com/api/track/v2/click/ordinary-subpath',
    'https://track.mixmax.com.evil.example/api/track/v2/click?id=01HABC',
    'https://track.mixmax.com@evil.example/api/track/v2/click?id=01HABC',
  ])('does not classify an unevidenced Mixmax host/path/scheme: %s', (input) => {
    expect(unwrapUrl(input)).toMatchObject({
      original: input,
      real: input,
      vendor: undefined,
      pattern: undefined,
      recognition: 'none',
    });
  });
});

describe('vendor-specific decoded destination variants', () => {
  const encodeBase64Url = (value: string): string =>
    btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  it('decodes the Brevo l parameter as well as url', () => {
    const destination = 'https://example.com/brevo-l';
    const got = unwrapUrl(`https://mail.bb.click/tk?l=${encodeBase64Url(destination)}&campaign=42`);

    expect(got.real).toBe(destination);
    expect(got.pattern).toBe('brevo');
    expect(got.mode).toBe('param');
  });

  it.each(['link/c', 'c', 'r'])('decodes MailerLite /%s/<base64> routes', (route) => {
    const destination = `https://example.com/mailerlite-${route}`;
    const got = unwrapUrl(
      `https://click.mailerlite.com/${route}/${encodeBase64Url(destination)}/signature`,
    );

    expect(got.real).toBe(destination);
    expect(got.pattern).toBe('mailerlite');
    expect(got.mode).toBe('base64-path');
  });

  it.each(['link/c', 'c', 'r'])(
    'fails closed when MailerLite /%s contains a second base64 URL suffix',
    (route) => {
      const intended = `https://example.com/intended-${route}`;
      const decoy = `https://evil.example/decoy-${route}`;
      const input = `https://click.mailerlite.com/${route}/${encodeBase64Url(intended)}/${encodeBase64Url(decoy)}`;

      const got = unwrapUrl(input);
      expect(got).toMatchObject({
        original: input,
        real: input,
        vendor: 'MailerLite',
        pattern: 'mailerlite',
        mode: 'pass-through',
        recognition: 'known',
      });
      expect(got.real).not.toBe(decoy);
    },
  );

  it('never tail-scans a MailerLite decoy after a malformed intended segment', () => {
    const decoy = 'https://evil.example/tail-scan-decoy';
    const input = `https://click.mailerlite.com/link/c/not-base64!/${encodeBase64Url(decoy)}`;

    expect(unwrapUrl(input)).toMatchObject({
      real: input,
      vendor: 'MailerLite',
      pattern: 'mailerlite',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it.each(['link/c', 'c', 'r'])(
    'does not shift a MailerLite /%s decoy across an empty destination slot',
    (route) => {
      const decoy = 'https://evil.example/empty-slot-decoy';
      const input = `https://click.mailerlite.com/${route}//${encodeBase64Url(decoy)}`;

      expect(unwrapUrl(input)).toMatchObject({
        real: input,
        vendor: 'MailerLite',
        pattern: 'mailerlite',
        mode: 'pass-through',
        recognition: 'known',
      });
    },
  );
});

describe('nested tracker redirects', () => {
  const toUrlSafeBase64 = (value: string): string =>
    btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  it('unwraps a bounded multi-vendor chain to the final non-tracker destination', () => {
    const destination = 'https://example.com/final-article';
    const sendgrid = `https://u123.sendgrid.net/wf/click?upn=${toUrlSafeBase64(destination)}`;
    const iterable = `https://links.iterable.com/u/click?url=${encodeURIComponent(sendgrid)}`;

    const got = unwrapUrl(iterable);
    expect(got.recognition).toBe('known');
    expect(got.vendor).toBe('Iterable');
    expect(got.mode).toBe('param');
    expect(got.real).toBe(destination);
  });

  it('does not present an inner opaque tracker as a safe direct destination', () => {
    const inner = 'https://mail.list-manage.com/track/click?u=a&id=b&e=c';
    const iterable = `https://links.iterable.com/u/click?url=${encodeURIComponent(inner)}`;

    const got = unwrapUrl(iterable);
    expect(got.recognition).toBe('known');
    expect(got.mode).toBe('pass-through');
    expect(got.real).toBe(iterable);
  });
});

describe('Customer.io JSON envelope safety', () => {
  const encodeBase64UrlBytes = (bytes: Uint8Array): string => {
    const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };

  const encodeBase64Url = (payload: string): string =>
    encodeBase64UrlBytes(new TextEncoder().encode(payload));

  const customerIoUrl = (payload: string): string =>
    `https://e.customeriomail.com/e/c/${encodeBase64Url(payload)}`;

  it('keeps supporting the legacy base64 payload containing a raw URL', () => {
    const input = customerIoUrl('https://example.com/legacy-destination?from=customer-io');
    const got = unwrapUrl(input);

    expect(got.real).toBe('https://example.com/legacy-destination?from=customer-io');
    expect(got.vendor).toBe('Customer.io');
    expect(got.pattern).toBe('customer-io');
    expect(got.mode).toBe('base64-path');
  });

  it('decodes a UTF-8 JSON envelope without corrupting its Unicode href', () => {
    const destination = 'https://example.com/путь?q=über';
    const got = unwrapUrl(customerIoUrl(JSON.stringify({ href: destination })));

    expect(got.real).toBe(new URL(destination).toString());
    expect(got.vendor).toBe('Customer.io');
    expect(got.pattern).toBe('customer-io');
    expect(got.mode).toBe('base64-path');
  });

  it('fails closed instead of replacing malformed UTF-8 bytes', () => {
    const bytes = new TextEncoder().encode('{"href":"https://example.com/');
    const malformed = new Uint8Array([...bytes, 0xff, 0x22, 0x7d]);
    const input = `https://e.customeriomail.com/e/c/${encodeBase64UrlBytes(malformed)}`;
    const got = unwrapUrl(input);

    expect(got.real).toBe(input);
    expect(got.vendor).toBe('Customer.io');
    expect(got.pattern).toBe('customer-io');
    expect(got.mode).toBe('pass-through');
  });

  it.each([
    ['a javascript href', JSON.stringify({ href: 'javascript:alert(1)' })],
    ['a data href', JSON.stringify({ href: 'data:text/html,<h1>unsafe</h1>' })],
    ['a non-HTTP protocol', JSON.stringify({ href: 'ftp://example.com/file' })],
    ['a missing href', JSON.stringify({ destination: 'https://example.com/' })],
    ['a non-string href', JSON.stringify({ href: { url: 'https://example.com/' } })],
    ['an array envelope', JSON.stringify([{ href: 'https://example.com/' }])],
    [
      'a __proto__-shaped envelope',
      '{"__proto__":{"href":"https://example.com/prototype-destination"}}',
    ],
    [
      'a constructor/prototype-shaped envelope',
      '{"constructor":{"prototype":{"href":"https://example.com/prototype-destination"}}}',
    ],
    ['malformed JSON', '{"href":"https://example.com/"'],
  ])('fails closed for %s', (_case, payload) => {
    const input = customerIoUrl(payload);
    const got = unwrapUrl(input);

    expect(got.real).toBe(input);
    expect(got.vendor).toBe('Customer.io');
    expect(got.pattern).toBe('customer-io');
    expect(got.mode).toBe('pass-through');
  });

  it('does not treat a later opaque path segment as the destination', () => {
    const input = `${customerIoUrl('{"href":')}/${encodeBase64Url(
      'https://example.com/not-the-envelope',
    )}`;
    const got = unwrapUrl(input);

    expect(got.real).toBe(input);
    expect(got.vendor).toBe('Customer.io');
    expect(got.mode).toBe('pass-through');
  });
});

describe('Yahoo redirect safety', () => {
  it('keeps a malformed or non-HTTP(S) RU destination as pass-through', () => {
    for (const input of [
      'https://r.yahoo.com/x/RU=%ZZ/RK=2/RS=opaque',
      `https://r.yahoo.com/x/RU=${encodeURIComponent('ftp://example.com/file')}/RK=2/RS=opaque`,
    ]) {
      const got = unwrapUrl(input);
      expect(got.real).toBe(input);
      expect(got.vendor).toBe('Yahoo');
      expect(got.pattern).toBe('yahoo-redirect');
      expect(got.mode).toBe('pass-through');
    }
  });

  it.each([
    'https://r.yahoo.com/',
    'https://r.yahoo.com/m1?src=mail',
    'https://r.yahoo.com/ysu_config',
    'https://r.yahoo.com/?RU=https%3A%2F%2Fexample.com',
    'https://r.yahoo.com.evil.example/token',
    'https://r.yahoo.com@evil.example/token',
    'https://example.com/?next=https%3A%2F%2Fr.yahoo.com%2Ftoken',
    'ftp://r.yahoo.com/token',
  ])('does not match lookalike or non-redirect URL %s', (input) => {
    expect(isTrackerRedirect(input)).toBe(false);
    expect(unwrapUrl(input).vendor).toBeUndefined();
  });
});

describe('Branded redirect safety', () => {
  it.each([
    'https://wl.spotify.com/ss/open/opaque-token',
    'https://wl.spotify.com.evil.example/ss/c/opaque-token',
    'https://wl.spotify.com@evil.example/ss/c/opaque-token',
    'https://l.engage.canva.com/ss/content/opaque-token',
    'https://engage.canva.com/ss/c/opaque-token',
    'https://links.wellfound.com/s/content/opaque-token',
    'https://links.example.com/s/c/opaque-token',
    'https://links.chess.com/uni/ls/clickbait',
    'https://chess.com/uni/ls/click?upn=opaque-token',
    'ftp://links.chess.com/uni/ls/click?upn=opaque-token',
  ])('does not match a sibling path, lookalike host, or non-HTTP(S) URL %s', (input) => {
    expect(isTrackerRedirect(input)).toBe(false);
    expect(unwrapUrl(input).vendor).toBeUndefined();
  });
});
