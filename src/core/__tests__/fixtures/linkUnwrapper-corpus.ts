/**
 * Shared corpus for src/core/linkUnwrapper.ts tests.
 *
 * `pattern`     — either a PATTERNS.id (the matcher we expect to fire) or
 *                 an `edge:<name>` tag (no specific matcher; used for
 *                 mode/null-extract assertions).
 * `input`       — the raw URL fed to unwrapUrl.
 * `expectedReal`— the URL we expect unwrapUrl to return as `.real`. `null`
 *                 means "pass-through expected" (real === input).
 *
 * Adding a new pattern = adding one row here (per the DoD).
 */

/** URL-safe base64 (no padding) — what most vendors actually use in path. */
function urlSafeB64(s: string): string {
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const REAL_A = 'https://example.com/page';
const REAL_B = 'https://shop.example.com/sale';
const REAL_C = 'https://news.example.com/article/42';
const REAL_D = 'https://blog.example.com/post-123';
const REAL_E = 'https://docs.example.com/help';

export interface CorpusRow {
  pattern: string;
  input: string;
  expectedReal: string | null;
}

export const CORPUS: readonly CorpusRow[] = [
  // 1. Mailchimp — pass-through.
  {
    pattern: 'mailchimp-list-manage',
    input: 'https://us15.list-manage.com/track/click?u=abcd&id=ef12&e=ghij',
    expectedReal: null,
  },
  // 2. Mandrill — base64 URL in third path segment.
  {
    pattern: 'mandrill-track-click',
    input: `https://mandrillapp.com/track/click/30000000/${urlSafeB64(REAL_A)}?p=hash`,
    expectedReal: REAL_A,
  },
  // 3. Email Postman — base64 URL after /c/.
  {
    pattern: 'email-postman',
    input: `https://links.email-postman.com/c/${urlSafeB64(REAL_B)}/abc123`,
    expectedReal: REAL_B,
  },
  // Generic shorteners are not evidence of recipient-specific email tracking.
  {
    pattern: 'edge:generic-t-co',
    input: 'https://t.co/AbCd1234',
    expectedReal: null,
  },
  // 5. ActiveCampaign — pass-through.
  {
    pattern: 'activecampaign',
    input: 'https://acme.activehosted.com/lt.php?l=fid0001&c=42',
    expectedReal: null,
  },
  // 6. HubSpot CL0 — base64 URL in CL0 path.
  {
    pattern: 'hubspot-cl0',
    input: `https://acme.hubspotemail.net/CL0/${urlSafeB64(REAL_C)}/1/0100018d0000-deadbeef`,
    expectedReal: REAL_C,
  },
  // 7. HubSpot generic email click — ?u=<base64 URL>.
  {
    pattern: 'hubspot-email-click',
    input: `https://acme.hubspotemail.net/e?u=${urlSafeB64(REAL_D)}&hs=1`,
    expectedReal: REAL_D,
  },
  // 8. ConvertKit — pass-through.
  {
    pattern: 'convertkit',
    input: 'https://click.convertkit.com/Z3Bd7nP',
    expectedReal: null,
  },
  // 9. SendGrid wf — ?upn=<base64 URL>.
  {
    pattern: 'sendgrid-wf',
    input: `https://u123.sendgrid.net/wf/click?upn=${urlSafeB64(REAL_A)}&data=xyz`,
    expectedReal: REAL_A,
  },
  // 10a. Current Postmark click router — destination is opaque.
  {
    pattern: 'postmark-click-router',
    input: 'https://click.pstmrk.it/2s/example.com/AQ/-----w/bTkM0XzMBY',
    expectedReal: null,
  },
  // 10b. Legacy Postmark pstmrk.it — base64 URL in a fixed path slot.
  {
    pattern: 'postmark-pstmrkit',
    input: `https://pstmrk.it/click/${urlSafeB64(REAL_E)}/hash-token`,
    expectedReal: REAL_E,
  },
  // 11. Salesforce Marketing Cloud — base64 URL in /c/.
  {
    pattern: 'salesforce-cloud-click',
    input: `https://email.salesforce.com/c/${urlSafeB64(REAL_A)}/click-id`,
    expectedReal: REAL_A,
  },
  // 12. Klaviyo — pass-through.
  {
    pattern: 'klaviyo',
    input: 'https://click.klaviyo.com/CL0/01000183xyz/abc123',
    expectedReal: null,
  },
  // 13. Brevo — ?url=<base64 URL>.
  {
    pattern: 'brevo',
    input: `https://mail.bb.click/tk?url=${urlSafeB64(REAL_B)}&id=99`,
    expectedReal: REAL_B,
  },
  // 14. AWeber — pass-through.
  {
    pattern: 'aweber',
    input: 'https://r.awtrk7.com/Y3M/01HXXX',
    expectedReal: null,
  },
  // Generic vanity CNAME shapes are not enough to attribute a link to Marketo.
  {
    pattern: 'edge:unevidenced-marketo-vanity-host',
    input: 'https://go.acme.com/e/er?s=12345&lid=678&elqTrackId=abc',
    expectedReal: null,
  },
  // 16. Pardot — base64 URL in /e/ path.
  {
    pattern: 'pardot',
    input: `https://go.pardot.com/e/${urlSafeB64(REAL_C)}/12345/9876543/tok`,
    expectedReal: REAL_C,
  },
  // 17. Customer.io — base64url JSON envelope with an href destination.
  {
    pattern: 'customer-io',
    input: `https://e.customeriomail.com/e/c/${urlSafeB64(
      JSON.stringify({
        href: REAL_D,
        message_id: 'remote-hunter-campaign-42',
        recipient_id: 'customer-123',
      }),
    )}`,
    expectedReal: REAL_D,
  },
  // 17b. Customer.io EU — the documented EU-region default tracking host.
  {
    pattern: 'customer-io',
    input: `https://e-eu.customeriomail.com/e/c/${urlSafeB64(
      JSON.stringify({ href: REAL_E, message_id: 'eu-campaign-42' }),
    )}/signed-click-token`,
    expectedReal: REAL_E,
  },
  // 18. Iterable — ?url=<URL-encoded URL>.
  {
    pattern: 'iterable',
    input: `https://links.iterable.com/u/click?_t=tok&_m=msg&url=${encodeURIComponent(REAL_E)}`,
    expectedReal: REAL_E,
  },
  // 19. Yesware — base64 URL in /t/<id>/<b64>.
  {
    pattern: 'yesware',
    input: `https://track.yesware.com/t/77777/${urlSafeB64(REAL_A)}`,
    expectedReal: REAL_A,
  },
  // The former Mixmax route is not retained without primary endpoint evidence.
  {
    pattern: 'edge:unevidenced-mixmax-route',
    input: 'https://track.mixmax.com/api/track/v2/click?id=01HABC',
    expectedReal: null,
  },
  // 21. Salesloft — pass-through.
  {
    pattern: 'salesloft',
    input: 'https://tracking.salesloft.com/c/abc/01HXXX',
    expectedReal: null,
  },
  // 22. Outreach — ?u=<URL-encoded URL>.
  {
    pattern: 'outreach',
    input: `https://api.outreach.io/click?u=${encodeURIComponent(REAL_B)}&t=xyz`,
    expectedReal: REAL_B,
  },
  // 23. Apollo — base64 URL in /c/<b64>.
  {
    pattern: 'apollo',
    input: `https://api.apollo.io/c/${urlSafeB64(REAL_C)}?t=tok`,
    expectedReal: REAL_C,
  },
  // 24. GetResponse — base64 URL in /<id>/<b64>.
  {
    pattern: 'getresponse',
    input: `https://t.getresponse.com/myid/${urlSafeB64(REAL_D)}`,
    expectedReal: REAL_D,
  },
  // 25. MailerLite — base64 URL deep in /link/c/.
  {
    pattern: 'mailerlite',
    input: `https://click.mailerlite.com/link/c/${urlSafeB64(REAL_E)}/click-id`,
    expectedReal: REAL_E,
  },
  // 26. Moosend — base64 URL in /click/<b64>.
  {
    pattern: 'moosend',
    input: `https://f.mooseninja.com/click/${urlSafeB64(REAL_A)}`,
    expectedReal: REAL_A,
  },
  // 27. Campaign Monitor — base64 URL in /t/r/<b64>.
  {
    pattern: 'campaign-monitor',
    input: `https://t.cmail20.com/t/r/${urlSafeB64(REAL_B)}`,
    expectedReal: REAL_B,
  },
  // 28. Sailthru — base64 URL in /click/<b64>.
  {
    pattern: 'sailthru',
    input: `https://links.sailthru.com/click/${urlSafeB64(REAL_C)}?ldsid=01H`,
    expectedReal: REAL_C,
  },
  // 29. Constant Contact — pass-through.
  {
    pattern: 'constant-contact',
    input: 'https://r20.rs6.net/tn.jsp?f=001abcXYZ&id=preview&e=test',
    expectedReal: null,
  },
  // 30. Drip — base64 URL in /c/v1/<b64>/<id>.
  {
    pattern: 'drip',
    input: `https://drip.email/c/v1/${urlSafeB64(REAL_D)}/clickid42`,
    expectedReal: REAL_D,
  },
  // Bitly is a generic shortener, not a confirmed email-tracker pattern.
  {
    pattern: 'edge:generic-bitly',
    input: 'https://bit.ly/3aBcDeF',
    expectedReal: null,
  },
  // TinyURL is a generic shortener, not a confirmed email-tracker pattern.
  {
    pattern: 'edge:generic-tinyurl',
    input: 'https://tinyurl.com/2pqr5xyz',
    expectedReal: null,
  },
  // 33. Amazon SES — pass-through.
  {
    pattern: 'amazon-ses',
    input: 'https://r.email.amazonses.com/abc/01HZZZ',
    expectedReal: null,
  },
  // Rebrandly is a generic shortener, not a confirmed email-tracker pattern.
  {
    pattern: 'edge:generic-rebrandly',
    input: 'https://rebrand.ly/short-link-1',
    expectedReal: null,
  },
  // 35. Yahoo redirector — percent-encoded destination in an RU path parameter.
  {
    pattern: 'yahoo-redirect',
    input: `https://r.yahoo.com/_ylt=mailshade/RV=2/RE=1760000000/RO=10/RU=${encodeURIComponent(REAL_E)}/RK=2/RS=opaque`,
    expectedReal: REAL_E,
  },
  // An AMP viewer URL is an intermediary, not a confirmed email tracker.
  {
    pattern: 'edge:google-amp-viewer',
    input: 'https://www.google.com/amp/s/example.com/news/article-1',
    expectedReal: null,
  },
  // 37. Spotify branded redirect — opaque token, safe pass-through.
  {
    pattern: 'spotify-branded-redirect',
    input: 'https://wl.spotify.com/ss/c/opaque-token',
    expectedReal: null,
  },
  // 38. Canva branded redirect — opaque token, safe pass-through.
  {
    pattern: 'canva-branded-redirect',
    input: 'https://l.engage.canva.com/ss/c/opaque-token',
    expectedReal: null,
  },
  // 39. Wellfound branded redirect — opaque token, safe pass-through.
  {
    pattern: 'wellfound-branded-redirect',
    input: 'https://links.wellfound.com/s/c/opaque-token',
    expectedReal: null,
  },
  // 40. Chess.com branded click endpoint — opaque query, safe pass-through.
  {
    pattern: 'chess-branded-redirect',
    input: 'https://links.chess.com/uni/ls/click?upn=opaque-token',
    expectedReal: null,
  },
  // 41. MailerSend — one opaque path segment on its documented click host.
  {
    pattern: 'mailersend-click',
    input: 'https://unique-subdomain.click.mailersend.net/unique-id-for-unique-link',
    expectedReal: null,
  },

  /* -------- Edge cases (≥5 required by DoD) ----------------- */
  // Edge 1. Already-unwrapped (no matcher) — returns input verbatim.
  {
    pattern: 'edge:already-unwrapped',
    input: 'https://example.com/article?id=42',
    expectedReal: null,
  },
  // Edge 2. Matcher fires but base64 is malformed — falls back to pass-through.
  {
    pattern: 'edge:malformed-base64',
    input: 'https://mandrillapp.com/track/click/30000000/!!!not-base64!!!?p=x',
    expectedReal: null,
  },
  // Edge 3. Matcher fires but expected query param is missing.
  {
    pattern: 'edge:missing-query-param',
    input: 'https://api.outreach.io/click?t=tok&something=else',
    expectedReal: null,
  },
  // Edge 4. Truly non-tracker URL.
  {
    pattern: 'edge:non-tracker',
    input: 'https://news.ycombinator.com/item?id=999',
    expectedReal: null,
  },
  // Edge 5. Non-http(s) URI — javascript:/data:/mailto: must pass through.
  {
    pattern: 'edge:javascript-uri',
    input: 'javascript:alert(1)',
    expectedReal: null,
  },
  {
    pattern: 'edge:data-uri',
    input: 'data:text/plain;base64,SGVsbG8=',
    expectedReal: null,
  },
  // Edge 6. Garbage input — not a URL.
  {
    pattern: 'edge:not-a-url',
    input: 'not-a-url-at-all',
    expectedReal: null,
  },
];

/** Edge rows are those whose `pattern` starts with `edge:`. */
export function isEdge(row: CorpusRow): boolean {
  return row.pattern.startsWith('edge:');
}
