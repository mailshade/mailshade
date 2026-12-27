import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { COMPARE_PAGES, getComparePage } from '../../../lib/compare-pages';
import { resolveRelatedLinks } from '../../../lib/pages';
import { pageJsonLd } from '../../../lib/seo-schema';

type Params = Promise<{ slug: string }>;

export const dynamicParams = false;

export async function generateStaticParams() {
  return COMPARE_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const page = getComparePage(slug);
  if (!page) return { title: 'Not found' };
  const url = `https://mailshade.org/compare/${slug}/`;
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: url },
    openGraph: {
      title: page.title,
      description: page.description,
      url,
      type: 'article',
      ...(page.hidden
        ? {}
        : { images: [{ url: `/og/compare/${slug}.png`, width: 1200, height: 630 }] }),
    },
    twitter: {
      card: 'summary_large_image',
      title: page.title,
      description: page.description,
    },
    robots: page.hidden ? { index: false, follow: false } : { index: true, follow: true },
  };
}

export default async function ComparePage({ params }: { params: Params }) {
  const { slug } = await params;
  const page = getComparePage(slug);
  if (!page) notFound();
  const related = resolveRelatedLinks(page.relatedLinks);
  return (
    <main className="container-x py-16">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: pageJsonLd('compare', page) }}
      />
      <article className="prose prose-invert prose-a:text-brand-500 max-w-none">
        <h1>{page.h1}</h1>
        <p className="text-lg text-ink-200">{page.lead}</p>
        <section
          aria-labelledby="comparison-record"
          className="my-10 rounded-2xl border border-ink-500 bg-ink-800 p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="comparison-record" className="m-0 text-xl">
                Comparison record
              </h2>
              <p className="mt-2 text-sm text-ink-200">
                Facts reviewed on{' '}
                <time dateTime={page.audit.reviewedAt}>{page.audit.reviewedAt}</time>.
              </p>
            </div>
            <span
              className={`rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide ${
                page.audit.result.status === 'verified'
                  ? 'bg-brand-500/15 text-brand-500'
                  : page.audit.result.status === 'inconclusive'
                    ? 'bg-accent-500/15 text-accent-500'
                    : 'bg-ink-600 text-ink-100'
              }`}
            >
              Result: {page.audit.result.status}
            </span>
          </div>

          <dl className="mt-6 grid gap-5 md:grid-cols-2">
            <div>
              <dt className="text-sm font-semibold text-ink-100">Test date</dt>
              <dd className="mt-1 text-sm text-ink-200">
                {page.audit.testedAt ? (
                  <time dateTime={page.audit.testedAt}>{page.audit.testedAt}</time>
                ) : (
                  'Not yet tested; no performance winner is claimed.'
                )}
              </dd>
            </div>
            <div>
              <dt className="text-sm font-semibold text-ink-100">Methodology</dt>
              <dd className="mt-1 text-sm text-ink-200">
                <a href={page.audit.methodology.url}>Read the published method</a>
              </dd>
            </div>
          </dl>

          <h3 className="mt-7 text-base">Versions in scope</h3>
          <ul className="mt-3 grid gap-2 md:grid-cols-2">
            {page.audit.productVersions.map((product) => (
              <li key={`${product.name}-${product.version}`} className="text-sm">
                <a href={product.sourceUrl}>{product.name}</a>: {product.version}
                {product.note ? <span className="text-ink-300"> — {product.note}</span> : null}
              </li>
            ))}
          </ul>

          <h3 className="mt-7 text-base">Method and current result</h3>
          <p className="mt-2 text-sm text-ink-200">{page.audit.methodology.summary}</p>
          <p className="mt-2 text-sm text-ink-200">{page.audit.result.summary}</p>
          {page.audit.result.outcomeClaim ? (
            <p className="mt-2 font-semibold text-white">{page.audit.result.outcomeClaim}</p>
          ) : null}
          {page.audit.result.rawResultsUrl && (
            <p className="mt-2 text-sm">
              <a href={page.audit.result.rawResultsUrl}>Download raw results</a>
            </p>
          )}

          <h3 className="mt-7 text-base">Claim evidence</h3>
          <ul className="mt-3 space-y-3">
            {page.audit.evidence.map((item, index) => (
              <li key={`${item.claim}-${index}`} className="text-sm text-ink-200">
                <span className="font-semibold text-ink-100">[{item.status}]</span> {item.claim}
                {item.sourceUrls.length > 0 && (
                  <span>
                    {' '}
                    {item.sourceUrls.map((url, sourceIndex) => (
                      <span key={url}>
                        {sourceIndex > 0 ? ', ' : ''}
                        <a href={url}>source {sourceIndex + 1}</a>
                      </span>
                    ))}
                  </span>
                )}
                {item.note ? ` ${item.note}` : ''}
              </li>
            ))}
          </ul>

          <h3 className="mt-7 text-base">Sources</h3>
          <ol className="mt-3 space-y-2">
            {page.audit.sources.map((source) => (
              <li key={source.url} className="text-sm text-ink-200">
                <a href={source.url}>{source.title}</a>, {source.publisher}; accessed{' '}
                <time dateTime={source.accessedAt}>{source.accessedAt}</time>.
              </li>
            ))}
          </ol>

          <aside className="mt-7 border-l-2 border-accent-500 pl-4 text-sm text-ink-200">
            <strong className="text-ink-100">Conflict disclosure:</strong>{' '}
            {page.audit.disclosure.statement}
          </aside>
        </section>
        <div className="comparison-copy" dangerouslySetInnerHTML={{ __html: page.body }} />
        {page.faq.length > 0 && (
          <section className="mt-12">
            <h2>FAQ</h2>
            {page.faq.map((f, i) => (
              <details key={i} className="my-3">
                <summary className="font-medium">{f.q}</summary>
                <p className="mt-2">{f.a}</p>
              </details>
            ))}
          </section>
        )}
        {related.length > 0 && (
          <nav aria-label="Related pages" className="mt-12">
            <h2>Related</h2>
            <ul>
              {related.map((l) => (
                <li key={l.href}>
                  <a href={l.href}>{l.title}</a>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </article>
    </main>
  );
}
