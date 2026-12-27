<!-- markdownlint-disable MD013 MD034 -->

# Show HN post — Mailshade launch

> Operator: this file uses six placeholders — `{{install_url}}`, `{{review_url}}`,
> `{{founders_url}}`, `{{discord_url}}`, `{{operator_handle}}`.
> Run the find-replace from `marketing/launch/README.md` before submitting.
> Paste the title from the front-matter into the HN title field (it is 80 chars
> — the HN cap). Paste `{{install_url}}` into the URL field. Paste the body
> below (everything after `## Body`) into the text field. Submit at 00:01 PST.
> Do not include the front-matter block or the `## Body` heading itself.

## Front-matter

```yaml
title: 'Show HN: Mailshade – open-source email tracker blocker for Gmail, Outlook, Superhuman'
tags: ['show', 'open-source', 'privacy', 'chrome-extension']
target_url: '{{install_url}}'
```

## Body

Hi HN — I'm the author of Mailshade, an open-source Chrome extension that
cancels browser requests matching reviewed tracker-pixel endpoints and handles
recognized click redirects in six opt-in client integrations. It just shipped
on the Chrome Web Store today. Available source archives and checksums are
listed by version so the installed and source versions can be compared.

### What it does

- Cancels receiver-side browser requests matching reviewed tracker-pixel
  endpoints at the network layer (DNR ruleset, no in-page DOM rewrite) in
  Gmail, Outlook consumer web, Office 365 web, Superhuman, Yahoo Mail, and
  ProtonMail. In Gmail, this does not establish whether Google fetched or
  cached an image earlier.
- When the provider exposes stable message identity, attaches a small eye to
  the exact message where a tracker was detected.
- For recognized redirects, shows the locally decoded direct destination and
  the original link before navigation; the user chooses which one to open.
- Ships an on-demand local report with 7/30/90-day and all-history views.
  Free keeps seven days/top 10; Pro adds full retained history/top 30 and CSV.
- Keeps core inbox detection and reporting in the browser. There is no product
  analytics; optional paid actions and opt-in crash reports from extension UI
  pages use the narrow disclosed network paths. Content scripts and the
  service worker do not start Hawk.

### Differentiators

- Six separately enabled client integrations instead of a single-webmail
  assumption.
- Network cancellation for reviewed tracker-pixel endpoints plus local message
  attribution, sender reporting, and recognized-link warnings.
- No inbox-image proxy and no product analytics; paid operations and opt-in
  UI-page crash reports use narrow, disclosed paths that do not carry inbox
  history. Content scripts and the background service worker are outside Hawk
  coverage.
- Versioned AGPL source archives and checksums for comparing the available
  source with an installed extension of the same version.

### Pricing

Core protection remains Free; Pro adds full retained history, top 30 senders,
CSV export, and sender mute/strict-scan controls.

- **Founders Lifetime — $19 one-time, capped at 1000 seats.** When the
  counter hits 1000 this launch tier closes; Mailshade and the other plans
  remain available. Live counter on the landing
  page: [{{founders_url}}]({{founders_url}}).
- Lifetime — $59 one-time.
- Annual — $29/yr (≈ $2.42/mo).
- Monthly — $3.99/mo.

There is a 14-day Pro trial with every feature. Afterwards the Free feature
set continues without a license key.

### How it works under the hood

- Manifest V3 with a sourced, path-aware tracker-endpoint catalog. Static
  rulesets stay disabled; equivalent dynamic rules are activated only for
  granted clients.
- Client bundles are registered at `document_start` only after the matching
  optional host grant; DNR evaluation is separate from the local DOM scan.
- Direct license validation uses Polar; checkout/activation/portal use the
  optional Mailshade auth path, and active licenses revalidate once per day.
- AGPL-3.0-or-later. The available versioned source archives include the tracker
  DB, DNR ruleset generator, content scripts, and report dashboard; match the
  archive version to the installed package. There is no closed-source "Pro"
  payload — buying a licence unlocks a flag, not a download.

### Why I built it

I wanted one consistent, inspectable protection layer across several inboxes,
with a sender-level local view instead of a silent global switch. The rule data
and client adapters are open so misses, false positives, and webmail DOM changes
can be reviewed against an available source archive when its version matches
the installed release.

### Source, support, feedback

- Available source archives + checksums: <https://mailshade.org/source/>.
- Support: support@mailshade.org.
- Discord: [{{discord_url}}]({{discord_url}}) — `#feedback` and `#bug-reports`.
- Honest reviews on the listing help a lot: [{{review_url}}]({{review_url}}).

Happy to answer technical questions in this thread — I will be active for
the next 24h.
