/**
 * Deterministic protection-quality corpus generated from the reviewed v2
 * tracker catalog. Every packaged rule has a positive fixture. Every rule on
 * a multipurpose host also has a same-host benign fixture, so broadening a
 * precise path fails the release gate immediately.
 *
 * The fixture never makes live requests. Source revisions, review date,
 * dedicated-host decisions and human-readable evidence notes live beside the
 * cases in tracker-rules.v2.json and tracker-quality-NOTICE.md.
 */

import catalogJson from './tracker-rules.v2.json';

export interface PixelQualityCase {
  readonly id: string;
  readonly url: string;
  readonly vendor?: string;
  readonly ruleId?: number;
  readonly urlFilter?: string;
  readonly sources?: readonly string[];
  readonly dedicatedTrackerHost?: boolean;
}

interface CatalogRule {
  readonly id: number;
  readonly urlFilter: string;
  readonly vendor: string;
  readonly sources: readonly string[];
  readonly dedicatedTrackerHost: boolean;
  readonly positiveUrl: string;
  readonly benignUrl?: string;
  readonly boundaryBenignUrl?: string;
  readonly caseBenignUrl?: string;
}

const CATALOG_RULES = catalogJson.rules as readonly CatalogRule[];

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Synthetic requests derived from pinned external tracker patterns. They are
 * filter-efficacy probes, not claims that a real mailbox captured each URL.
 */
export const PIXEL_SOURCE_DERIVED_POSITIVES: readonly PixelQualityCase[] = CATALOG_RULES.map(
  (rule) => ({
    id: `rule-${String(rule.id).padStart(3, '0')}-${slug(rule.vendor)}`,
    url: rule.positiveUrl,
    vendor: rule.vendor,
    ruleId: rule.id,
    urlFilter: rule.urlFilter,
    sources: rule.sources,
    dedicatedTrackerHost: rule.dedicatedTrackerHost,
  }),
);

/** @deprecated Use the explicit source-derived name in new benchmark code. */
export const PIXEL_KNOWN_POSITIVES = PIXEL_SOURCE_DERIVED_POSITIVES;

export const PIXEL_BENIGN_NEGATIVES: readonly PixelQualityCase[] = CATALOG_RULES.flatMap((rule) => {
  const prefix = `rule-${String(rule.id).padStart(3, '0')}-${slug(rule.vendor)}`;
  const common = {
    ruleId: rule.id,
    urlFilter: rule.urlFilter,
    sources: rule.sources,
    dedicatedTrackerHost: false,
  } as const;
  return [
    ...(rule.benignUrl ? [{ ...common, id: `${prefix}-benign`, url: rule.benignUrl }] : []),
    ...(rule.boundaryBenignUrl
      ? [{ ...common, id: `${prefix}-boundary-benign`, url: rule.boundaryBenignUrl }]
      : []),
    ...(rule.caseBenignUrl
      ? [{ ...common, id: `${prefix}-case-benign`, url: rule.caseBenignUrl }]
      : []),
  ];
});

/** Generic redirectors are not proof of recipient-specific email tracking. */
export const LINK_BENIGN_NEGATIVES: readonly PixelQualityCase[] = [
  { id: 'twitter-short-link', url: 'https://t.co/AbCd1234' },
  { id: 'bitly-short-link', url: 'https://bit.ly/3aBcDeF' },
  { id: 'bitly-jmp-short-link', url: 'https://j.mp/3aBcDeF' },
  { id: 'bitly-site-link', url: 'https://bitly.com/pages/products' },
  { id: 'tinyurl-short-link', url: 'https://tinyurl.com/2pqr5xyz' },
  { id: 'tinyurl-site-link', url: 'https://www.tinyurl.com/app' },
  { id: 'rebrandly-short-link', url: 'https://rebrand.ly/short-link-1' },
  { id: 'rebrandly-domain-link', url: 'https://rebrandlydomain.com/short-link-2' },
  {
    id: 'google-amp-viewer',
    url: 'https://www.google.com/amp/s/example.com/news/article-1',
  },
  { id: 'ordinary-article', url: 'https://example.com/news/article-1' },
  {
    id: 'mailchimp-click-sibling',
    url: 'https://mail.list-manage.com/track/clickbait',
  },
  {
    id: 'sendgrid-click-sibling',
    url: 'https://u123.sendgrid.net/wf/clickbait',
  },
  {
    id: 'iterable-click-sibling',
    url: 'https://links.iterable.com/u/clickbait',
  },
  { id: 'outreach-click-sibling', url: 'https://api.outreach.io/clickbait' },
  { id: 'convertkit-product-page', url: 'https://convertkit.com/pricing' },
  { id: 'brevo-lookalike-host', url: 'https://evilbrevo.com/career' },
  { id: 'aweber-suffix-lookalike', url: 'https://awtrk7.com.evil.example/' },
  { id: 'generic-marketo-shape', url: 'https://go.example.com/e/er' },
  { id: 'constant-contact-path-sibling', url: 'https://r20.rs6.net/tn.jspx' },
  { id: 'mailerlite-lookalike-host', url: 'https://clickmailerlite.com/link/c/token/' },
  { id: 'campaign-monitor-lookalike-host', url: 'https://evilcmail20.com/t/r/token/' },
  {
    id: 'mailersend-same-host-multi-segment',
    url: 'https://unique-subdomain.click.mailersend.net/articles/privacy-controls',
  },
  {
    id: 'mailersend-lookalike-host',
    url: 'https://unique-subdomain.click.mailersend.net.evil.example/unique-id-for-unique-link',
  },
  {
    id: 'mailersend-short-product-path',
    url: 'https://unique-subdomain.click.mailersend.net/pricing',
  },
];
