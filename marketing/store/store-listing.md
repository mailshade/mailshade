<!--
  Chrome Web Store / Edge Add-ons listing copy for Mailshade.
  Canonical listing copy for the current release.
  Char-limit gate: scripts/check-store-listing.mjs (pnpm store:check).

  Limits:
    - Title             ≤ 75 chars
    - Short description ≤ 132 chars
    - Full description  ≤ 16000 chars

  When you paste these into the Chrome Web Store Developer Dashboard,
  paste the prose under each heading — NOT the heading text itself.
-->

# Mailshade — Chrome Web Store listing

> 2026-10-27: public package 1.2.4 verified. The October 18 English update is
> published. All ten supported descriptions were audited; nine localized
> openings now match the practical benefit/Free clarity of English, with
> inbox indicators and theme coverage added. All ten saved fields were read
> back exactly after reload. Listing-only update submitted: `Pending review`,
> automatic publication enabled. Package, price, media and permissions unchanged.
> Baseline: `docs/seo-aso-baseline-2026-10-18.csv`; compare matched 28-day
> windows after publication, not install requests against completed installs.

SEO first cycle (2026-10-18): Outlook platform page and tracked-email guide
updated from GSC query/page evidence. Static build, 37 schema tests, rendered
metadata/canonical checks and browser review passed. Missing prose typography
was reproduced and fixed with the official Tailwind Typography 0.5.20 plugin
(https://github.com/tailwindlabs/tailwindcss-typography), not custom CSS.
Published 2026-10-27 via Jenkins #7 SUCCESS; see `docs/deploy.md` for exact
source/command/artifact identities. All 288 static files match public bytes;
four protected homepage/legal files are unchanged. Auth health remains healthy.
Metadata lint: 10 locales, zero errors; 17 repeated-phrase warnings were reviewed
as contextual descriptions of the same protection/limitations, not keyword lists.

## Title

Mailshade — Email Tracker Blocker

## Short description

Block known email tracking pixels in supported webmail, get warnings about recognized tracking links, and review detections locally.

## Full description

Choose the web inboxes you want to enable in Proton Mail, Gmail, Outlook, or Yahoo Mail. Mailshade blocks requests to known tracking pixels, flags suspected pixels, and shows what it detected in a report stored on your device. When a mail provider loads an image through its own proxy, Mailshade can only report signals visible in the browser.

### Core features

- Block requests that match the reviewed catalog of known tracking-pixel endpoints with Chrome Manifest V3 network rules.
- Optionally turn on Mailshade Shield to block network requests to domains in a packaged, pinned list of known ad-server domains, only inside enabled webmail origins.
- Keep unknown pixels in detect-only mode by default, or separately opt in to neutralizing only the highest-confidence directly delivered tiny or hidden suspected pixels — a narrow high-confidence direct-image case — in an opened message.
- See detected pixels and recognized tracking links in an opened message.
- Mark a matching inbox row when the webmail service provides a stable message identity.
- Review activity by date, sender domain, mail client, delivery type, and whether a suspected pixel was detected or neutralized in the message.
- Get a warning before visiting a recognized tracking redirect. When the real destination is encoded in the address, Mailshade can open it directly.
- Adjust detection sensitivity, allow selected domains, clear history, or export Mailshade-owned data as JSON.
- Use light, dark, or automatic appearance in ten interface languages.

### Compatibility and permissions

Enable only the inboxes you use. Each supported client is enabled separately. Mailshade never asks for `<all_urls>` access, and it does not inspect an inbox until you grant access to that specific webmail site.

Mailshade Shield is off by default and is independent from email tracking protection. It uses only packaged rules and does not download remote filter lists at runtime. Shield blocks matching network requests; it does not perform cosmetic page cleanup, so a provider-native ad row or an empty placeholder may remain visible.

Unknown pixels are detect-only by default. The separate neutralization option applies only to the highest-confidence directly delivered tiny or hidden images — a narrow high-confidence direct-image case. Images delivered through webmail-provider proxies remain detect-only. Because the DOM action may run after an image request has started, a neutralized image is not proof that its first network request was prevented.

See the current compatibility list: https://mailshade.org/platform/

### Privacy by design

Detection history is stored in local IndexedDB and is not sent to Mailshade. Message bodies are not stored. To detect and attribute known trackers, the extension processes sender metadata, opaque message or thread identifiers supplied by the webmail service, and relevant image or link addresses.

Chrome Sync may synchronize preferences when browser sync is enabled. Paid activation and optional crash reporting are separate, user-initiated features described in the Privacy Policy.

### Free and Pro

Every new installation includes a 14-day Pro trial with no card required.

- Free includes core pixel protection, optional webmail-only Shield ad blocking, unknown-pixel controls, a rolling 7-day report, message indicators, tracking-link warnings with local decoding, and allow rules for tracker domains.
- Pro adds all retained history, the top 30 sender domains, filtered CSV export, and per-sender mute and strict-scan controls.

Paid options are $19 Founders Lifetime for the first 1,000 supporters, $59 Lifetime, $29 Annual, or $3.99 Monthly. Every paid option unlocks the same Pro features. Payments are processed by Lemon Squeezy as Merchant of Record, and each paid plan includes a 30-day refund.

Mailshade is open source under AGPL-3.0-or-later.

- Website: https://mailshade.org
- Privacy Policy: https://mailshade.org/privacy/
- Terms: https://mailshade.org/terms/
- Refund Policy: https://mailshade.org/refund/
- Source: https://mailshade.org/source/
- Support: support@mailshade.org
