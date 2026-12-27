# Mailshade — email tracker blocker

- **[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/mailshade/opdjbaphkkfkngiaafcdaommanebfamn?utm_source=github.com&utm_medium=referral&utm_campaign=site_install_source_readme)**

Mailshade is a browser extension for people who want to read webmail with fewer tracking pixels and remote email trackers. Its free core uses browser-side rules to block accessible requests matching known tracking patterns. This includes known Gmail proxy requests. In other supported webmail, Mailshade reports detections after you grant site permissions; a detection alone does not establish that a request was blocked. You can review recorded events in the extension. Mailshade is open source under AGPL-3.0-or-later. Standard tracking protection is free.

The extension supports Gmail, Outlook on the web, Microsoft 365 Outlook, Yahoo Mail, Superhuman and Proton Mail. This repository is the **Chrome Manifest V3 source snapshot for the published release 1.2.16**.

- [Official website and help](https://mailshade.org/)
- [Official release source and SHA-256](https://mailshade.org/source/)
- [Privacy policy](https://mailshade.org/privacy/)
- [Support](https://mailshade.org/support/)

## What it does

- Uses browser-side network rules to block known email tracking-pixel requests in Gmail when the relevant request is identifiable. Network rules also operate on enabled supported clients when a matching request reaches the browser. Live known-pixel blocking has been verified in Gmail. In other listed clients, the local report records detections from accessible requests and does not certify blocking.
- Identifies supported tracking mechanisms and shows locally recorded protection information in the extension.
- Provides controls for the webmail providers you choose to protect.

No browser extension can guarantee that a sender never learns an email was opened. For example, a webmail provider can fetch a remote image on its own servers before the browser receives the message. Clicking a tracked link, sending a read receipt or using mail outside supported browser pages can also reveal activity.

## Install and use

1. Install Mailshade and grant access to the webmail service you use.
2. Open a message on that webmail site, then open the Mailshade popup or report to inspect detections.

**Free** includes a seven-day report and the ten most frequent tracked senders. **Pro** adds all retained history, the top 30 senders, CSV export and sender-specific rules. New users receive a 14-day Pro trial without a payment card. [Current pricing](https://mailshade.org/#pricing).

## Source layout

- [`src/core/blockEngine.ts`](src/core/blockEngine.ts), [`src/public/rules/`](src/public/rules/) — Browser request blocking and rule data.
- [`src/core/clientScope.ts`](src/core/clientScope.ts), [`src/core/onboarding.ts`](src/core/onboarding.ts) — Supported webmail and consent scope.
- [`src/content/`](src/content/) — Supported webmail page integration.
- [`src/entrypoints/`](src/entrypoints/) — Extension entry points, settings and reports.
- [`wxt.config.ts`](wxt.config.ts), [`package.json`](package.json), [`pnpm-lock.yaml`](pnpm-lock.yaml) — Build configuration and pinned dependencies.
- [`tests/`](tests/), `src/**/__tests__/` — Automated tests.

## Build locally

Install Node.js 22.22.1 or later and pnpm 9.15.0. From the repository root:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm test
corepack pnpm compile
```

The Chrome extension build is written to `.output/chrome-mv3/`. You can inspect it in Chrome using Developer mode and **Load unpacked**. The archived release configuration is included for reproducibility. Never put service credentials into a browser extension build. The official store distribution is the supported installation route.

## Release provenance and license

The official 1.2.16 archive is `mailshade-v1.2.16-source.tar.gz`, SHA-256 `2675d393494956456e47802d6ba41f7e124369398b884eca1f21218a0a89a82b`. Obtain it from the [official source page](https://mailshade.org/source/) to verify the complete original archive.

The mirror starts with one independent distribution commit. The extension implementation, settings, rules, tests, build-entrypoint scripts, lockfile and license are copied from the archive byte-for-byte. This README replaces the archived project README. The mirror omits automated dependency-update configuration, a preflight transcript of synthetic credentials, four prebuilt historical benchmark extension packages, the old launch-issue template and the repository-initialisation script.

Operator identifiers, local home-directory names and publisher defaults in historical and operational material were replaced by neutral labels. This mirror also clarifies the dated scope of historical issue and launch documentation and provides public source contribution guidance. The untouched original archive remains available from the official source page. Historical benchmark reports, harness and schema in this mirror have anonymised local paths; use the untouched release archive for original report hashes, provenance or replay.

The original LICENSE file is preserved byte-for-byte. The release workflow files are included as source; this mirror has no release credentials or automated publishing.

Mailshade is licensed under [GNU AGPL-3.0-or-later](LICENSE).
