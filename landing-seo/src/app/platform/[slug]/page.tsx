import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PLATFORM_PAGES, getPlatformPage } from "../../../lib/platform-pages";
import { resolveRelatedLinks } from "../../../lib/pages";
import { pageJsonLd } from "../../../lib/seo-schema";

type Params = Promise<{ slug: string }>;

export const dynamicParams = false;

export async function generateStaticParams() {
  return PLATFORM_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const { slug } = await params;
  const page = getPlatformPage(slug);
  if (!page) return { title: "Not found" };
  const url = `https://mailshade.org/platform/${slug}/`;
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: url },
    openGraph: {
      title: page.title,
      description: page.description,
      url,
      type: "article",
      ...(page.hidden
        ? {}
        : { images: [{ url: `/og/platform/${slug}.png`, width: 1200, height: 630 }] }),
    },
    twitter: {
      card: "summary_large_image",
      title: page.title,
      description: page.description,
    },
    robots: page.hidden
      ? { index: false, follow: false }
      : { index: true, follow: true },
  };
}

export default async function PlatformPage({ params }: { params: Params }) {
  const { slug } = await params;
  const page = getPlatformPage(slug);
  if (!page) notFound();
  const related = resolveRelatedLinks(page.relatedLinks);
  return (
    <main className="container-x py-16">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: pageJsonLd("platform", page) }}
      />
      <article className="prose prose-invert prose-a:text-brand-500 max-w-none">
        <h1>{page.h1}</h1>
        <p className="text-lg text-ink-200">{page.lead}</p>
        <div dangerouslySetInnerHTML={{ __html: page.body }} />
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
