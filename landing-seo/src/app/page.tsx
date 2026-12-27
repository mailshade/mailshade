import Link from "next/link";

export const metadata = {
  title: "Mailshade — email privacy for Gmail, Outlook, Superhuman, and more",
  description:
    "Mailshade blocks tracking pixels, hides your read receipts, and protects your inbox privacy. Compare it to alternatives, read the guides, and see how it works on your email platform.",
};

const hubs = [
  {
    href: "/compare/",
    title: "Compare",
    blurb:
      "How Mailshade stacks up against other email privacy tools on tracking-pixel blocking, read-receipt hiding, and platform support.",
  },
  {
    href: "/guide/",
    title: "Guides",
    blurb:
      "Step-by-step walkthroughs for blocking trackers, managing privacy settings, and getting the most out of Mailshade.",
  },
  {
    href: "/platform/",
    title: "Platforms",
    blurb:
      "How Mailshade works with Gmail, Outlook, Superhuman, and other email clients — setup, features, and compatibility.",
  },
];

export default function Home() {
  return (
    <main className="container-x py-16">
      <h1 className="text-3xl font-semibold tracking-tight">
        Mailshade — email privacy that works where you do
      </h1>
      <p className="mt-4 max-w-2xl text-ink-200">
        Mailshade blocks tracking pixels embedded in the emails you receive,
        hides your open and read receipts from senders, and gives you back
        control over your inbox privacy. Works with the email clients you
        already use — no new app, no forwarding, no account sharing.
      </p>
      <p className="mt-3 max-w-2xl text-ink-200">
        Explore the hubs below to compare Mailshade with other privacy tools,
        follow the setup guides, or see how it works on your platform.
      </p>

      <ul className="mt-10 grid gap-6 sm:grid-cols-3">
        {hubs.map((h) => (
          <li
            key={h.href}
            className="rounded-lg border border-ink-600 bg-ink-700 p-5"
          >
            <h2 className="text-lg font-semibold tracking-tight">
              <Link href={h.href} className="text-ink-50 hover:text-brand-500">
                {h.title}
              </Link>
            </h2>
            <p className="mt-2 text-sm text-ink-200">{h.blurb}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
