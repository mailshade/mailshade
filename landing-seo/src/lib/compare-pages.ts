import type { ComparePage } from './pages';
import { COMPARE_GENERATED } from './compare-pages.generated';

// Next 16 + output:export rejects an empty generateStaticParams(). While no
// real pages exist yet, fall back to a single hidden placeholder so the build
// stays green; it never appears in the hub list or sitemap. Once seo:merge
// emits real entries, the placeholder drops out automatically.
const PLACEHOLDER: ComparePage = {
  slug: '__placeholder',
  title: 'placeholder',
  description: 'Removed when first real page lands.',
  h1: 'placeholder',
  lead: '',
  body: '',
  faq: [],
  vsName: '',
  hidden: true,
  audit: {
    reviewedAt: '1970-01-01',
    copySha256: '0'.repeat(64),
    testedAt: null,
    productVersions: [],
    methodology: { url: 'https://mailshade.org/', summary: 'placeholder' },
    result: { status: 'pending', summary: 'placeholder' },
    sources: [],
    evidence: [],
    disclosure: {
      relationship: 'publisher-is-mailshade-developer',
      statement: 'placeholder',
    },
  },
};

export const COMPARE_PAGES: ComparePage[] =
  COMPARE_GENERATED.length > 0 ? COMPARE_GENERATED : [PLACEHOLDER];

export const getComparePage = (slug: string): ComparePage | undefined =>
  COMPARE_PAGES.find((p) => p.slug === slug);

export const COMPARE_HUB_TITLE = 'Email tracker blocker comparisons';
export const COMPARE_HUB_DESCRIPTION =
  'Dated product versions, primary sources, a disclosed methodology and an explicit result status for every comparison.';
