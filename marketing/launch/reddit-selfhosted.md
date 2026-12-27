<!-- markdownlint-disable MD013 MD034 MD041 -->
<!-- subreddit: /r/selfhosted -->
<!-- best post time: Tue-Thu 14:00-16:00 ET (sub mods explicitly prefer technical pitches in this window) -->

> Operator: this file uses six placeholders — `{{install_url}}`, `{{review_url}}`,
> `{{founders_url}}`, `{{discord_url}}`, `{{operator_handle}}`.
> Run the find-replace from `marketing/launch/README.md` before posting.
> `/r/selfhosted` is the friendliest of the four subs to author pitches but
> the mods enforce "show your work" — the body must answer "where does the
> code run, what calls home, what would I have to fork to remove the
> licensing check". Both are answered below.

## Title

Mailshade — local-first AGPL tracker-pixel blocker for six opt-in mail-client integrations

## Body

I'm the author. Mailshade is available on the Chrome Web Store. Versioned source archives and checksums that are currently available are listed separately for inspection; match the archive version to the installed package.

### Where it runs

Mailshade is a Chrome MV3 extension. Core inbox detection/reporting runs in the browser; the optional paid flow uses a small auth service that you do not need to self-host for Free:

- The extension bundles a sourced, path-aware tracker-endpoint catalog. Packaged static rulesets stay disabled; after a host grant, equivalent dynamic rules are scoped to that enabled mail origin.
- Content scripts provide local detection, indicators, and link warnings for Gmail, Outlook consumer, Office 365, Superhuman, Yahoo Mail, and ProtonMail.
- The report dashboard is inside the extension bundle. Tracker events are minimized to tracker origin/domain and stored in local IndexedDB; preferences may use Chrome Sync.

### What calls home

There are no product-analytics or inbox-history API calls. Optional outbound paths are explicit: direct license validation contacts Polar; checkout, activation, and customer portal contact `auth.mailshade.org`; checkout completion uses a narrow first-party `/upgrade-success` bridge; active licenses revalidate daily; and privacy-filtered Hawk crash reports from extension UI pages are sent only after opt-in. Content scripts and the background service worker do not start Hawk. Chrome can separately sync preferences.

Without a license, the 14-day Pro trial transitions to Free: reviewed-endpoint blocking, a rolling 7-day report, top 10 senders, indicators, link warnings/local decoding, and tracker-domain allow rules continue to work.

### What would you have to fork to "remove the licensing check"

The auditable boundary is small but not one magic switch: `src/core/licensing.ts` validates and refreshes licenses, `src/core/featureGate.ts` applies entitlements at the trusted background boundary, and `src/core/paidPermissions.ts` defines the optional network grants. There is no closed-source Pro payload or remote feature-flag download.

### Why it's open source

AGPL-3.0-or-later. The tracker DB matters and a binary blob is not auditable. Available source archives list their versions and checksums; match an archive version to the installed package before treating it as the corresponding source for that build.

### Pricing

- Founders Lifetime — $19 one-time, capped at 1000 seats. Counter live at {{founders_url}}.
- Lifetime — $59 one-time.
- Annual — $29/yr.
- Monthly — $3.99/mo.

The same auditable extension contains both tiers. Free keeps core protection; Pro adds full retained history, top 30 senders, CSV export, and sender mute/strict-scan controls.

### Install + source

- Chrome Web Store: {{install_url}}
- Available source archives + checksums: https://mailshade.org/source/
- Support: support@mailshade.org
- Reviews on the listing if you find it useful: {{review_url}}

Happy to talk about the build pipeline, the rule-generation logic, or where I'd take a fork — drop a comment.

Source: https://mailshade.org/source/ · Discord: {{discord_url}} · Support: support@mailshade.org
