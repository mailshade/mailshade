import type { Metadata } from "next";
import Link from "next/link";
import {
  COMPARE_PAGES,
  COMPARE_HUB_TITLE,
  COMPARE_HUB_DESCRIPTION,
} from "../../lib/compare-pages";

export const metadata: Metadata = {
  title: COMPARE_HUB_TITLE,
  description: COMPARE_HUB_DESCRIPTION,
  alternates: { canonical: "https://mailshade.org/compare/" },
};

export default function CompareHub() {
  const pages = COMPARE_PAGES.filter((p) => !p.hidden);
  return (
    <main className="container-x py-16">
      <h1 className="text-3xl font-semibold tracking-tight">
        {COMPARE_HUB_TITLE}
      </h1>
      <p className="mt-3 text-ink-200">{COMPARE_HUB_DESCRIPTION}</p>
      {pages.length === 0 ? (
        <p className="mt-8 text-ink-300">No comparisons published yet.</p>
      ) : (
        <ul className="mt-8 space-y-3">
          {pages.map((p) => (
            <li key={p.slug}>
              <Link href={`/compare/${p.slug}/`}>{p.title}</Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
