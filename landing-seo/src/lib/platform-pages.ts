import type { PlatformPage } from "./pages";
import { PLATFORM_GENERATED } from "./platform-pages.generated";

// Next 16 + output:export rejects an empty generateStaticParams(). While no
// real pages exist yet, fall back to a single hidden placeholder so the build
// stays green; it never appears in the hub list or sitemap. Once seo:merge
// emits real entries, the placeholder drops out automatically.
const PLACEHOLDER: PlatformPage = {
  slug: "__placeholder",
  title: "placeholder",
  description: "Removed when first real page lands.",
  h1: "placeholder",
  lead: "",
  body: "",
  faq: [],
  clientName: "",
  hidden: true,
};

export const PLATFORM_PAGES: PlatformPage[] =
  PLATFORM_GENERATED.length > 0 ? PLATFORM_GENERATED : [PLACEHOLDER];

export const getPlatformPage = (slug: string): PlatformPage | undefined =>
  PLATFORM_PAGES.find((p) => p.slug === slug);

export const PLATFORM_HUB_TITLE = "Mailshade for your email platform";
export const PLATFORM_HUB_DESCRIPTION =
  "How Mailshade works with Gmail, Outlook, Superhuman, and other email clients.";
