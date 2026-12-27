<!-- markdownlint-disable MD013 -->

# Mailshade — Chrome Web Store Permissions Justification

This document collects the verbatim justification text for the permissions
Mailshade declares in its MV3 `manifest.json`. The wording is the
canonical copy to paste into the Chrome Web Store reviewer form (Privacy
practices → Single purpose & permission usage). Implementation sources of
truth are `wxt.config.ts`, `src/core/paidPermissions.ts`, and the runtime
registration modules under `src/core/`.

## Shield candidate status

The Shield wording below describes a candidate for the next signed package. It
must not be pasted into Chrome Web Store or described as public until the exact
package containing Shield is submitted and published.

## Single purpose (Shield candidate)

```text
Mailshade's single purpose is privacy protection inside supported webmail inboxes. It blocks requests matching a reviewed catalog of known email-tracking endpoints, warns before recognized tracking redirects, detects suspected unknown tracking pixels, can neutralize only high-confidence direct suspected pixels in an opened message after a separate explicit opt-in, can optionally block known ad-server requests in enabled webmail, and shows a local report. Webmail ad blocking is off by default. Unknown pixels are detect-only by default.
```

## declarativeNetRequest

```text
Mailshade declares declarativeNetRequest for two independent, webmail-scoped protections. First, it blocks requests that match a source-reviewed email tracking pixel endpoint catalog. Multipurpose services are path-scoped; a whole-host tracker rule is permitted only for reviewed dedicated tracking infrastructure. Background checks the live optional webmail grant with chrome.permissions.contains and scopes dynamic tracker rules to granted webmail initiators. For Gmail only, narrow image rules cover Google proxy URLs whose fragment embeds a reviewed tracker endpoint without blocking googleusercontent.com generally; higher-priority allow rules preserve tracker domains the user explicitly allowed. Second, the optional Mailshade Shield candidate packages six static ad-blocking rulesets, one for Gmail, Outlook.com, Microsoft 365, Superhuman, Yahoo Mail, and Proton Mail. Each contains 2,275 domains from a pinned Peter Lowe ad-server snapshot fetched with trackers excluded. Every Shield ruleset is disabled by default and is enabled only when adBlockingMode is webmail, that client is enabled, and its live optional host permission exists in the current browser profile. Its rules are scoped to that client's initiator domains and exclude main_frame navigation. Setting Shield to off, disabling a client, or revoking its grant disables the corresponding ruleset. If Shield permission lookup or ruleset synchronization fails, Mailshade best-effort disables only Shield-owned rulesets and leaves tracker protection independent. Shield is network-only, so a provider-native ad row or placeholder can remain visible; cosmetic removal is not claimed. Shield uses the existing declarativeNetRequest and optional webmail permissions, adds no new permission, downloads no remote filter at runtime, and does not use webRequest blocking. The separate suspected-unknown-pixel action is a content-script DOM action: it does not use declarativeNetRequest, adds no DNR rule, and a dom-neutralized result is not evidence that the first image request was prevented.
```

## storage

```text
Mailshade uses chrome.storage.sync for preferences, client-enable intent, the off-or-webmail Shield ad-blocking mode, the independent unknown-pixel action (detect-only or neutralize-high-confidence), appearance, muted-sender and strict-scan-sender lists, and tracker-domain allow lists. Shield is off by default, and the unknown-pixel action defaults to detect-only. Chrome may sync those settings across the user's signed-in Chrome instances, but synced client, Shield, and unknown-pixel values are enablement intent only. Live Chrome host-permission grants stay local to each browser profile and are never stored or copied through Mailshade sync. Inbox content-script registration and tracker DNR rules require both enabled client intent and a live chrome.permissions.contains check in that profile; Shield also requires webmail mode, while the separate neutralizer registration requires neutralize-high-confidence. Changing the unknown-pixel action back to detect-only stops future DOM mutations. An image already replaced with an inert local data URL stays neutralized until the page reloads, so disabling the action does not silently start its original request. chrome.storage.local stores onboarding, trial, license, and pending-checkout state. Tracker events and sender statistics are stored separately in local IndexedDB and are not synced.
```

## alarms

```text
Mailshade uses chrome.alarms on two schedules: once every 24 hours to re-validate an active Pro license, and once every hour to enforce local-history retention. Free report visibility is limited to a rolling seven days immediately. After a trial or paid entitlement ends, physical pruning waits through a fixed 14-day local recovery/export grace; after that boundary the hourly alarm deletes rows older than seven days. The license alarm makes no remote request when no license key is stored, and history pruning is entirely local. Alarms are required because MV3 service workers do not run continuously.
```

## scripting

```text
Mailshade uses chrome.scripting to persistently register scoped content scripts only after the relevant optional host grant exists. For inboxes, it registers the client bundle only for mail domains the user enabled and runs it at document_start; an already-open missing-runtime inbox is reloaded once only after that registration exists, rather than receiving an unsafe late injection. The unknown-pixel mode defaults to detect-only. Only after the user separately selects neutralize-high-confidence does Mailshade register a packaged document_start neutralizer for an enabled and granted client. The neutralizer acts only inside an opened-message root after the client adapter parses a sender and confirms that neither the sender nor image domain is allowlisted. It replaces an otherwise unknown direct HTTP(S) image only when it is explicitly at most 2 by 2 pixels or hidden and its parsed URL has both a tracker-like path and a recipient or campaign identifier. Gmail and other provider-proxy images remain detect-only. The action removes responsive image sources and replaces the candidate with an inert local data URL; original attributes remain only in an in-memory WeakMap. The DOM observer may run after the browser has started the first image request, so dom-neutralized is not proof that the request was prevented. Switching back to detect-only stops future mutations; an already neutralized image stays inert until reload. This DOM action does not use DNR and requires no new permission. Outlook and Proton Mail registrations use allFrames plus matchOriginAsFallback for matching and related opaque message frames, without a webNavigation permission. This lets the capture-phase link guard start inside those message frames before provider click handlers; every frame still requires the enabled client and its exact optional host grant. When the user explicitly starts checkout, Mailshade registers a separate first-party bridge with the Chrome match pattern https://mailshade.org/upgrade-success*. The trailing wildcard exists only so a query string such as ?checkout_id is matched. The content bundle immediately does nothing unless the URL origin and path are exactly https://mailshade.org plus /upgrade-success or /upgrade-success/, and background independently repeats that exact sender-origin/path validation before activation. Revoking the host grant removes the bridge. This avoids requiring <all_urls> or install-time site access.
```

## activeTab

```text
Mailshade uses activeTab only when the user opens its toolbar popup, so background can identify whether the currently active tab is one of the specifically supported webmail hosts and display a local runtime-health status. For a supported inbox, background still requires the client's enabled setting and its persistent optional host permission before sending a private content-script probe or attempting one scoped recovery reload. The reload occurs only after the persistent document_start registration exists, and recovery is reported only after the replacement document acknowledges the exact expected top-frame runtime. The health response contains only a fixed status and supported client id; it never returns, stores, logs, or transmits the tab URL, title, page text, or browser error details. Mailshade does not use activeTab to inspect unsupported pages or as a substitute for persistent webmail consent.
```

## contextMenus

```text
Mailshade adds Pro sender controls to the right-click menu on supported webmail pages. One action mutes local tracker detections and link warnings for the resolved sender; it does not undo an earlier DNR network block. The other applies strict heuristic scanning to that sender's messages; it does not block the email itself. The sender is resolved in the exact frame where the menu was opened and saved to the user's settings.
```

## optional_host_permissions: supported webmail

```text
Mailshade requests host permission for specific mail client domains (mail.google.com, outlook.live.com, outlook.office.com, outlook.office365.com, mail.superhuman.com, mail.yahoo.com, mail.proton.me) only after the user explicitly opts in during onboarding or Settings. Each client is enabled separately. Until a client grant is present, Mailshade installs no tracker or Shield network-block rules for that client origin and performs no DOM inspection, attribution, reporting, or unknown-pixel action there. Shield also requires its separate webmail mode and remains off by default. The unknown-pixel action is detect-only by default; its separate opt-in neutralizer requires the same enabled client and live host grant, uses no DNR rule, and adds no permission. This avoids broad <all_urls> permission and respects user control.
```

## optional_host_permissions: api.polar.sh

```text
Mailshade requests optional access to https://api.polar.sh/* only when the user starts or activates a paid Mailshade Pro purchase. The extension sends the license key and Mailshade organization id to Polar for validation. It does not use this permission for browsing data, page content, or any mail-client access. Declining leaves Free features available.
```

## optional_host_permissions: auth.mailshade.org

```text
Mailshade requests optional access to https://auth.mailshade.org/* only when the user starts a paid-account operation: creating a Polar checkout with a local one-shot activation token, exchanging a completed checkout for its issued license key, or creating a Polar customer-portal session from the license key already stored in the user's browser. The endpoint uses the request IP for abuse-rate limiting and passes the buyer IP to Polar when creating a user-requested checkout. The extension does not send browsing data, email content, sender lists, or tracker events to this endpoint. Declining leaves Free features available.
```

## optional_host_permissions: mailshade.org checkout success

```text
Mailshade requests optional access to https://mailshade.org/* only when the user explicitly starts checkout. After the grant, background dynamically registers a narrow content script with the Chrome match pattern https://mailshade.org/upgrade-success*. The trailing wildcard is only for query-string matching. The content bundle immediately does nothing unless the origin/path are exactly https://mailshade.org plus /upgrade-success or /upgrade-success/, and background independently repeats the sender-origin/path check before accepting the Polar checkout id. Activation also requires an unexpired pending checkout; the extension combines the id with its locally stored one-shot activation token, and auth.mailshade.org validates the pair before returning the issued license key. Revoking the host grant removes the runtime registration. No other Mailshade path is processed, and declining leaves Free features available.
```
