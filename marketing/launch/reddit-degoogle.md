<!-- markdownlint-disable MD013 MD034 MD041 -->
<!-- subreddit: /r/degoogle -->
<!-- best post time: Mon-Wed 10:00-12:00 ET (smaller sub, low spam-filter noise) -->

> Operator: this file uses six placeholders — `{{install_url}}`, `{{review_url}}`,
> `{{founders_url}}`, `{{discord_url}}`, `{{operator_handle}}`.
> Run the find-replace from `marketing/launch/README.md` before posting.
> `/r/degoogle` skews privacy-by-design and rewards posts that frame the
> tool as "use alongside what you already have". The pitch below leans
> into multi-client coverage and explicitly names ProtonMail's existing
> image-proxy as a complement, not a competitor — the sub will flag a
> post that ignores Proton's prior art.

## Title

Mailshade — tracker-pixel blocker for Gmail, Outlook/Office 365, Superhuman, Yahoo and ProtonMail — open source, no product analytics

## Body

I'm the author. Mailshade just shipped — a Chrome extension, open source under AGPL-3.0-or-later, built around a familiar threat model: an email can contain a remote image or redirect link that creates an open or click signal when requested.

### Why "multi-client" matters here

People can use more than one mail provider — perhaps a Google account, ProtonMail for personal mail, Outlook for work, or Yahoo on the side. Tracker-blocker support varies by product and webmail, so declared coverage should be checked against current test evidence. Switching providers does not by itself determine whether a message contains tracking resources; it changes which client renders them.

Mailshade ships six opt-in client integrations in one install:

- Gmail.
- Outlook consumer web.
- Office 365 web.
- Superhuman.
- Yahoo Mail.
- ProtonMail.

### ProtonMail's image proxy + Mailshade

ProtonMail can proxy inline images through its own infrastructure, which changes what tracker URLs the browser exposes. Mailshade does **not** replace that layer. On the content the browser does expose, it adds:

- **Message attribution after detection.** Where Proton exposes stable message identity, Mailshade can attach its eye to the exact message where it found a tracker.
- **Tracking-link warnings.** For a recognized redirect, Mailshade shows the locally decoded direct destination when available and the original link; you choose which to open.

If you're a Proton user, the two layers can complement each other; exact pixel coverage depends on the resource URLs Proton exposes to the browser.

### Privacy-by-design choices

- **No product analytics.** Privacy-filtered Hawk crash reports from extension UI pages are off by default and sent only after explicit opt-in; content scripts and the background service worker do not start Hawk.
- **No image proxy.** Mailshade does not route inbox image requests through its servers. Chrome cancels receiver-side browser requests matching reviewed tracker-pixel endpoints; the separately disclosed paid and opt-in UI-page Hawk paths carry no inbox history. In Gmail, this does not establish whether Google fetched or cached an image earlier.
- **No account for core protection.** You install, opt into the inboxes you use, and Free works without signup; a paid license key is optional.
- **Narrow outbound paths.** Chrome may sync preferences. User-initiated paid actions contact Polar and/or `auth.mailshade.org`, checkout uses the first-party `/upgrade-success` bridge, and an active license is revalidated daily. Inbox history is not sent on those paths.
- **AGPL-3.0-or-later.** Available source archives and checksums are listed by version, so you can compare an archive with the installed extension when their versions match.

### Pricing

- Founders Lifetime — $19 one-time, capped at 1000 seats. Counter live at {{founders_url}}.
- Lifetime — $59 one-time.
- Annual — $29/yr.
- Monthly — $3.99/mo.

The 14-day trial unlocks every Pro feature. Afterward Free retains reviewed-endpoint blocking, a rolling 7-day report, top 10 senders, indicators, link warnings/local decoding, and tracker-domain allow rules; Pro adds full retained history, top 30, CSV, and sender mute/strict-scan controls.

### Install + source

- Chrome Web Store: {{install_url}}
- Available source archives + checksums: https://mailshade.org/source/
- Support: support@mailshade.org
- Honest review on the listing helps: {{review_url}}

Source: https://mailshade.org/source/ · Discord: {{discord_url}} · Support: support@mailshade.org
