import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mailshade",
  description: "Protect your email from tracking pixels and unwanted senders.",
  metadataBase: new URL("https://mailshade.org"),
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full bg-ink-800 text-ink-50 font-sans">
        <header className="border-b border-ink-600 bg-ink-800">
          <div className="container-x flex flex-wrap items-center justify-between gap-4 py-4">
            <nav
              aria-label="Primary"
              className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-medium"
            >
              <a href="/" className="text-ink-50 hover:text-brand-500">
                Mailshade
              </a>
              <a href="/compare/" className="text-ink-200 hover:text-brand-500">
                Compare
              </a>
              <a href="/guide/" className="text-ink-200 hover:text-brand-500">
                Guides
              </a>
              <a href="/platform/" className="text-ink-200 hover:text-brand-500">
                Platforms
              </a>
            </nav>
            <a
              href="https://mailshade.org/"
              className="shrink-0 rounded-md bg-brand-500 px-4 py-2 text-sm font-semibold text-ink-900 hover:bg-brand-600"
            >
              See mailshade.org
            </a>
          </div>
        </header>
        {children}
      </body>
    </html>
  );
}
