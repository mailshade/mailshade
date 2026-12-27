import type { MetadataRoute } from "next";
import type { BasePage, PageKind } from "@/lib/pages";
import { COMPARE_PAGES } from "@/lib/compare-pages";
import { GUIDE_PAGES } from "@/lib/guide-pages";
import { PLATFORM_PAGES } from "@/lib/platform-pages";

const BASE = "https://mailshade.org";

// output: export requires metadata route handlers to opt into static rendering.
export const dynamic = "force-static";

// hidden pages (including the __placeholder, which carries hidden:true) are
// never built into generateStaticParams, so they must not appear in the
// sitemap. lastModified is emitted only when the source page declares one,
// keeping output free of build-time clocks so re-builds stay byte-identical.
function slugEntries(kind: PageKind, pages: BasePage[]): MetadataRoute.Sitemap {
  return pages
    .filter((p) => !p.hidden)
    .map((p) => ({
      url: `${BASE}/${kind}/${p.slug}/`,
      ...(p.lastModified ? { lastModified: p.lastModified } : {}),
    }));
}

export default function sitemap(): MetadataRoute.Sitemap {
  const staticRoutes: MetadataRoute.Sitemap = [
    { url: `${BASE}/` },
    { url: `${BASE}/compare/` },
    { url: `${BASE}/guide/` },
    { url: `${BASE}/platform/` },
  ];

  const entries = [
    ...staticRoutes,
    ...slugEntries("compare", COMPARE_PAGES),
    ...slugEntries("guide", GUIDE_PAGES),
    ...slugEntries("platform", PLATFORM_PAGES),
  ];

  // Sort by URL so output ordering is independent of array insertion order.
  return entries.sort((a, b) =>
    a.url < b.url ? -1 : a.url > b.url ? 1 : 0,
  );
}
