import { COMPARE_PAGES } from './compare-pages';
import { GUIDE_PAGES } from './guide-pages';
import { PLATFORM_PAGES } from './platform-pages';

export type PageKind = 'compare' | 'guide' | 'platform';

export interface FaqItem {
  q: string;
  a: string;
}

export interface RelatedLink {
  slug: string;
  title: string;
  kind: PageKind;
}

export interface BasePage {
  slug: string;
  title: string;
  description: string;
  h1: string;
  lead: string;
  body: string;
  faq: FaqItem[];
  relatedLinks?: RelatedLink[];
  publishedAt?: string;
  lastModified?: string;
  hidden?: boolean;
}

export type ComparisonEvidenceStatus = 'verified' | 'pending' | 'inconclusive';

export type ComparisonResultStatus = 'verified' | 'pending' | 'inconclusive';

export interface ComparisonProductVersion {
  name: string;
  version: string;
  sourceUrl: string;
  note?: string;
}

export interface ComparisonMethodology {
  url: string;
  summary: string;
  /** Locked benchmark method id; required once a raw result is attached. */
  id?: string;
  /** SHA-256 of the exact locked benchmark method; required with a raw result. */
  sha256?: string;
}

export interface ComparisonSource {
  title: string;
  publisher: string;
  url: string;
  accessedAt: string;
}

export interface ComparisonEvidence {
  claim: string;
  status: ComparisonEvidenceStatus;
  sourceUrls: string[];
  note?: string;
}

export interface ComparisonResult {
  status: ComparisonResultStatus;
  summary: string;
  /** Exact machine-derived winner statement; allowed only for an eligible verified result. */
  outcomeClaim?: string;
  rawResultsUrl?: string;
  /** SHA-256 of the exact public machine-readable artifact. */
  rawResultsSha256?: string;
}

export interface ComparisonDisclosure {
  relationship: 'publisher-is-mailshade-developer';
  statement: string;
}

export interface ComparisonAudit {
  reviewedAt: string;
  /** SHA-256 of the separately review-locked rendered free-form copy. */
  copySha256: string;
  testedAt: string | null;
  productVersions: ComparisonProductVersion[];
  methodology: ComparisonMethodology;
  result: ComparisonResult;
  sources: ComparisonSource[];
  evidence: ComparisonEvidence[];
  disclosure: ComparisonDisclosure;
}

export interface ComparePage extends BasePage {
  vsName: string;
  vsTagline?: string;
  audit: ComparisonAudit;
}

export interface GuidePage extends BasePage {
  scenario?: string;
}

export interface PlatformPage extends BasePage {
  clientName: string;
  clientTagline?: string;
}

export interface ResolvedRelatedLink {
  href: string;
  title: string;
}

// Filters relatedLinks to targets that are actually built. A link is kept only
// when a non-hidden page with that slug exists in the array for its kind, so we
// never emit anchors to slugs outside generateStaticParams (dynamicParams=false
// would 404 them). The *-pages modules import only the *type* from this file,
// so these runtime imports do not create a cycle.
export function resolveRelatedLinks(links: RelatedLink[] | undefined): ResolvedRelatedLink[] {
  if (!links || links.length === 0) return [];
  const pagesByKind: Record<PageKind, BasePage[]> = {
    compare: COMPARE_PAGES,
    guide: GUIDE_PAGES,
    platform: PLATFORM_PAGES,
  };
  return links
    .filter((l) => {
      const target = pagesByKind[l.kind]?.find((p) => p.slug === l.slug);
      return target !== undefined && !target.hidden;
    })
    .map((l) => ({ href: `/${l.kind}/${l.slug}/`, title: l.title }));
}
