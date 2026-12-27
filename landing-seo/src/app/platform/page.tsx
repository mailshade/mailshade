import type { Metadata } from "next";
import Link from "next/link";
import {
  PLATFORM_PAGES,
  PLATFORM_HUB_TITLE,
  PLATFORM_HUB_DESCRIPTION,
} from "../../lib/platform-pages";

export const metadata: Metadata = {
  title: PLATFORM_HUB_TITLE,
  description: PLATFORM_HUB_DESCRIPTION,
  alternates: { canonical: "https://mailshade.org/platform/" },
};

export default function PlatformHub() {
  const pages = PLATFORM_PAGES.filter((p) => !p.hidden);
  return (
    <main className="container-x py-16">
      <h1 className="text-3xl font-semibold tracking-tight">
        {PLATFORM_HUB_TITLE}
      </h1>
      <p className="mt-3 text-ink-200">{PLATFORM_HUB_DESCRIPTION}</p>
      {pages.length === 0 ? (
        <p className="mt-8 text-ink-300">No platform pages published yet.</p>
      ) : (
        <ul className="mt-8 space-y-3">
          {pages.map((p) => (
            <li key={p.slug}>
              <Link href={`/platform/${p.slug}/`}>{p.title}</Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
