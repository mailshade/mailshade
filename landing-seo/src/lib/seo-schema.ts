import type { BasePage, ComparePage, PageKind } from "./pages";

const BASE = "https://mailshade.org";

const HUB: Record<PageKind, { name: string; path: string }> = {
  compare: { name: "Compare", path: "/compare/" },
  guide: { name: "Guides", path: "/guide/" },
  platform: { name: "Platforms", path: "/platform/" },
};

// Schema.org JSON-LD for a programmatic page: BreadcrumbList + Article, plus
// FAQPage when the page has FAQ entries. Combined in one @graph so a single
// <script> tag carries all types.
export function pageJsonLd(kind: PageKind, page: BasePage): string {
  const url = `${BASE}/${kind}/${page.slug}/`;
  const hub = HUB[kind];
  const comparisonAudit =
    kind === "compare" ? (page as ComparePage).audit : undefined;

  const graph: Record<string, unknown>[] = [
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: `${BASE}/` },
        { "@type": "ListItem", position: 2, name: hub.name, item: `${BASE}${hub.path}` },
        { "@type": "ListItem", position: 3, name: page.h1, item: url },
      ],
    },
    {
      "@type": "Article",
      headline: page.h1,
      description: page.description,
      inLanguage: "en",
      // OG images are not rendered for hidden/placeholder pages, so referencing
      // a non-existent PNG here would ship a dangling Article.image. Omit it.
      ...(page.hidden ? {} : { image: `${BASE}/og/${kind}/${page.slug}.png` }),
      mainEntityOfPage: url,
      author: { "@type": "Organization", name: "Mailshade", url: BASE },
      publisher: { "@type": "Organization", name: "Mailshade", url: BASE },
      ...(page.publishedAt ? { datePublished: page.publishedAt } : {}),
      ...(page.lastModified || comparisonAudit?.reviewedAt
        ? { dateModified: page.lastModified ?? comparisonAudit?.reviewedAt }
        : {}),
      ...(comparisonAudit
        ? {
            isBasedOn: comparisonAudit.methodology.url,
            citation: comparisonAudit.sources.map((source) => source.url),
            about: comparisonAudit.productVersions.map((product) => ({
              "@type": "SoftwareApplication",
              name: product.name,
              softwareVersion: product.version,
              url: product.sourceUrl,
            })),
          }
        : {}),
    },
  ];

  if (page.faq.length > 0) {
    graph.push({
      "@type": "FAQPage",
      mainEntity: page.faq.map((f) => ({
        "@type": "Question",
        name: f.q,
        acceptedAnswer: { "@type": "Answer", text: f.a },
      })),
    });
  }

  // Escape characters that could break out of the <script> context when this
  // JSON is inlined via dangerouslySetInnerHTML. JSON.stringify does NOT escape
  // "/", so a literal "</script>" in any text field (title, h1, faq, ...) would
  // otherwise truncate the JSON-LD and inject live DOM nodes — an SEO + XSS
  // defect. \uXXXX escapes round-trip cleanly through JSON.parse.
  return JSON.stringify({ "@context": "https://schema.org", "@graph": graph })
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}
