<!-- markdownlint-disable MD013 MD034 MD041 -->
<!-- subreddit: /r/privacy -->
<!-- best post time: Mon-Thu 09:00-11:00 ET (mod-active window; AutoModerator auto-removes new accounts) -->

> Operator: this file uses six placeholders — `{{install_url}}`, `{{review_url}}`,
> `{{founders_url}}`, `{{discord_url}}`, `{{operator_handle}}`.
> Run the find-replace from `marketing/launch/README.md` before posting.
> `/r/privacy` rules: pick the `software` link-flair, prepend `self-promotion`
> in the body if you are the author, and **engage with comments within
> the first 4 hours** or the post falls off the front page.

## Title

Mailshade is live: open-source tracking-pixel blocker for Gmail, Outlook, Superhuman, ProtonMail and Yahoo — no product analytics or proxy

## Body

I'm the author of Mailshade. This is a self-promotion post (per /r/privacy rules) — the extension just shipped on the Chrome Web Store, and available versioned source archives are published under AGPL-3.0-or-later, so I want to share it with people who care about this threat model.

### The threat model

An email can include a tiny remote image hosted on tracking infrastructure. If the request is allowed, the endpoint can observe data such as:

- **When** the image was requested.
- **Approximate location** inferred from the network address.
- **Device and client details** exposed by the request.
- **Repeated views** when the unique resource is requested again.

Click-redirect URLs (`click.sender.com/?u=…&dest=…`) can add another signal by recording or correlating a click before forwarding to the destination.

### What Mailshade does

- Uses Chrome's `declarativeNetRequest` API to cancel browser requests that match a reviewed tracker-pixel endpoint catalog. In Gmail, this covers supported receiver-side proxy URL forms but does not establish whether Google fetched or cached the remote image earlier.
- For recognized click redirects, warns before navigation and lets you choose the locally decoded direct destination or the original link.
- Where the provider exposes stable identity, attaches a small eye to the exact detected message across Gmail, Outlook/Office 365, Superhuman, Yahoo Mail, and ProtonMail.
- Keeps a local per-sender report with 7/30/90-day and all-history filters; Pro adds top 30 and CSV export.
- Offers tracker-domain network allow rules to every tier and Pro sender mute/strict-scan controls. Sender mute affects local detections and warnings, not an earlier DNR block.

### Implementation and privacy notes

- **AGPL-3.0-or-later.** Available source archives and checksums are listed by version at https://mailshade.org/source/; match the archive version to the installed extension.
- **No product analytics.** Privacy-filtered Hawk crash reports from extension UI pages are off by default and require explicit opt-in; content scripts and the background service worker do not start Hawk. Chrome may sync preferences; paid checkout/activation/portal actions contact Polar and/or `auth.mailshade.org`, with no inbox history sent.
- **No image proxy.** Mailshade does not route inbox image requests through its infrastructure. Matching browser requests are handled locally by Chrome; the separate paid and opt-in UI-page Hawk paths carry no inbox history.
- **Multi-client.** Mailshade ships six separate opt-in client integrations across Gmail, Outlook consumer, Office 365, Superhuman, Yahoo Mail, and ProtonMail.

### Pricing — same extension for everyone

Core protection remains Free; Pro funds maintenance and adds longer reporting and advanced sender controls.

- Founders Lifetime — $19 one-time, capped at 1000 seats. Counter live at {{founders_url}}.
- Lifetime — $59 one-time.
- Annual — $29/yr.
- Monthly — $3.99/mo.

The 14-day trial unlocks every Pro feature. Afterwards Free keeps reviewed-endpoint blocking, a rolling 7-day report, top 10 senders, indicators, link warnings/local decoding, and tracker-domain allow rules.

### Install + sources

- Chrome Web Store: {{install_url}}
- Source code and available archives/checksums (AGPL-3.0-or-later): https://mailshade.org/source/
- Support: support@mailshade.org
- Reviews on the listing help a lot if you find it useful: {{review_url}}

Source: https://mailshade.org/source/ · Discord: {{discord_url}} · Support: support@mailshade.org
