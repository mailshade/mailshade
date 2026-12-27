import type { GuidePage } from "./pages";
import { GUIDE_GENERATED } from "./guide-pages.generated";

const PLACEHOLDER: GuidePage = {
  slug: "__placeholder",
  title: "placeholder",
  description: "Removed when first real page lands.",
  h1: "placeholder",
  lead: "",
  body: "",
  faq: [],
  hidden: true,
};

export const GUIDE_PAGES: GuidePage[] =
  GUIDE_GENERATED.length > 0 ? GUIDE_GENERATED : [PLACEHOLDER];

export const getGuidePage = (slug: string): GuidePage | undefined =>
  GUIDE_PAGES.find((p) => p.slug === slug);

export const GUIDE_HUB_TITLE = "Mailshade guides";
export const GUIDE_HUB_DESCRIPTION =
  "How-to guides for blocking email trackers, hiding read receipts, and protecting your inbox privacy with Mailshade.";
