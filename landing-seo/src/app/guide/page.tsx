import type { Metadata } from "next";
import Link from "next/link";
import {
  GUIDE_PAGES,
  GUIDE_HUB_TITLE,
  GUIDE_HUB_DESCRIPTION,
} from "../../lib/guide-pages";

export const metadata: Metadata = {
  title: GUIDE_HUB_TITLE,
  description: GUIDE_HUB_DESCRIPTION,
  alternates: { canonical: "https://mailshade.org/guide/" },
};

export default function GuideHub() {
  const pages = GUIDE_PAGES.filter((p) => !p.hidden);
  return (
    <main className="container-x py-16">
      <h1 className="text-3xl font-semibold tracking-tight">
        {GUIDE_HUB_TITLE}
      </h1>
      <p className="mt-3 text-ink-200">{GUIDE_HUB_DESCRIPTION}</p>
      {pages.length === 0 ? (
        <p className="mt-8 text-ink-300">No guides published yet.</p>
      ) : (
        <ul className="mt-8 space-y-3">
          {pages.map((p) => (
            <li key={p.slug}>
              <Link href={`/guide/${p.slug}/`}>{p.title}</Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
