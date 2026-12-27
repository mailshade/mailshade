<!-- markdownlint-disable MD013 MD034 MD041 -->
<!-- subreddit: /r/chrome -->
<!-- best post time: Wed-Fri 15:00-18:00 ET (consumer-leaning sub; afternoons US-time get best engagement) -->

> Operator: this file uses six placeholders — `{{install_url}}`, `{{review_url}}`,
> `{{founders_url}}`, `{{discord_url}}`, `{{operator_handle}}`.
> Run the find-replace from `marketing/launch/README.md` before posting.
> `/r/chrome` is the most consumer-facing of the four subs — keep the
> tone friendly, lead with the install link and the UX, and avoid the
> heavy "threat model + AGPL" pitch the privacy subs respond to. If
> someone asks the privacy / open-source questions in comments, the
> answers are in `reddit-privacy.md` and `reddit-selfhosted.md` — quote
> from there.

## Title

Mailshade — Chrome extension that shows you who is tracking your email and blocks the tracking pixels (Gmail, Outlook, Superhuman, Yahoo, more)

## Body

I built a Chrome extension called Mailshade for a small but annoying problem: an email can contain a hidden remote image whose fetch creates an open signal. The metadata visible to its endpoint depends on the client or proxy path. On inboxes you enable, Mailshade cancels receiver-side browser requests that match its reviewed tracker-pixel endpoint catalog and records local detections; where the provider exposes stable identity, it can attach an eye to the exact detected message. In Gmail, this browser-side result does not establish whether Google fetched or cached the image earlier.

It just shipped on the Chrome Web Store today.

### What you get when you install it

- **Message-level indicators.** After Mailshade detects a tracker, a tiny eye is attached to that exact message when Gmail, Outlook/Office 365, Superhuman, Yahoo Mail, or ProtonMail exposes a stable message identity.
- **Matching pixel requests are blocked, not just marked.** On each inbox you explicitly enable, Chrome cancels browser requests that match the reviewed tracker-pixel endpoint catalog at the network layer.
- **Tracking-link choice.** For a recognized redirect, Mailshade warns first and offers the locally decoded direct destination or the original link; opaque redirects stay clearly labelled as original.
- **Local report.** Open the dashboard for 7/30/90-day or all-history views by sender. Free keeps a rolling seven days; the trial and Pro add full retained history, top 30 senders, and CSV export.
- **Explicit controls.** A tracker-domain allow rule can permit its network requests. Pro sender mute suppresses local detections and link warnings, but does not undo a DNR block that already happened.

### What it does NOT do

- Does not proxy email images through Mailshade. Reviewed-endpoint request cancellation happens in Chrome; local DOM scanning separately supplies the visible eye, opened-message banner, and link warning.
- Does not require an account for core protection. Paid plans use a license key only to unlock Pro features.

### Pricing — straightforward

The extension is the same for everyone. The licence funds maintenance.

- Founders Lifetime — $19 one-time, first 1000 seats. Live counter at {{founders_url}}.
- Lifetime — $59 one-time.
- Annual — $29/yr.
- Monthly — $3.99/mo.

There is a 14-day Pro trial with every feature. Afterwards Free keeps reviewed-endpoint blocking, a rolling 7-day report, top 10 senders, message indicators, link warnings/local decoding, and tracker-domain allow rules.

### Open source

Yes, AGPL-3.0-or-later. Available versioned source archives and SHA-256 checksums are listed at https://mailshade.org/source/; match the archive version to the installed extension.

### Install + links

- Chrome Web Store: {{install_url}}
- Reviews if you find it useful: {{review_url}}

I'll be in the comments — drop any questions you have about how it works or what client you'd want to see supported next.

Source: https://mailshade.org/source/ · Discord: {{discord_url}} · Support: support@mailshade.org
