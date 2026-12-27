<!-- markdownlint-disable -->

# Mailshade — CWS Listing Paste Guide

> **Current check, 2026-10-27:** package 1.2.4 and the October 18 English copy
> are published. Ten descriptions were audited and saved-field equality checked
> after reload; nine non-English descriptions were improved. Listing-only
> update submitted: `Pending review`, automatic publication enabled.
> Package, title, summary, media, permissions and prices were unchanged.
> The 1.1.0/Shield-candidate notes and Polar-specific privacy examples below
> are historical. Do not apply those old privacy fields to the current item;
> reconcile current practices from `marketing/store/privacy-practices.md`.

> Self-contained guide для обновления существующей Mailshade listing в Chrome Web Store dashboard. Canonical item ID: `opdjbaphkkfkngiaafcdaommanebfamn`. На 2026-08-19 version 1.1.0 стала current-public; Shield source candidate ещё не является следующим release package и не может повторно использовать version 1.1.0. Listing-only update меняет detailed descriptions, screenshots, promo tiles, category, privacy и distribution. Title, short description и их локализации берутся из package manifest + `_locales` и становятся публичными только вместе с одобренным package. Нажимай Save Draft после каждого tab, затем используй Submit for review. Никогда не создавай второй CWS item и не теряй exact package/version binding между source, ZIP, Dashboard и evidence.

> **Mailshade Shield candidate:** Shield wording in TAB 2 is staged for the
> next exact signed package and must not be pasted for the current public item
> or as a listing-only update. The source candidate does not prove publication.

**Dashboard URL** (открой в уже авторизованной browser session и сверь exact item ID):
https://chrome.google.com/u/1/webstore/devconsole/d3e667ee-7e8b-4f06-a66f-5a27f4ab96cc/opdjbaphkkfkngiaafcdaommanebfamn/edit/listing

**Public identity check** (до и после update):

```bash
node scripts/check-cws-publication.mjs --identity-only
```

Команда должна подтвердить exact ID выше и публичный `Add to Chrome`; несовпадение — hard stop.

---

## TAB 1 — Store listing

### Title (manifest-controlled, limit 75 chars — actual 33)

Не вставляй это значение во время listing-only update. Оно упаковано как
`__MSG_extName__` → `extName.message` и станет публичным только после публикации
package version, в которой оно упаковано. Fenced block ниже остаётся
canonical verification value:

```
Mailshade — Email Tracker Blocker
```

### Short description (manifest-controlled, limit 132 chars — actual 122)

Не вставляй это значение во время listing-only update. Оно упаковано как
`__MSG_extDescription__` → `extDescription.message` и публикуется вместе со
следующей package version. Fenced block ниже — canonical verification value:

```
Block known email tracking pixels in supported webmail, get warnings about recognized tracking links, and review detections locally.
```

### Detailed description (limit 16000 chars)

**Candidate, 2026-11-28:** English copy for the next Chrome package, based on
1.2.6. Use it with the exact reviewed package once both are cleared for submission.

Paste the block below exactly as-is. CWS does not render markdown headings — they have been converted to ALL CAPS with blank lines. Bold markers removed. Bullet dashes preserved (CWS renders them as list items).

```
Choose the web inboxes you want to enable in Proton Mail, Gmail, Outlook, or Yahoo Mail. Mailshade blocks requests to known tracking pixels, flags suspected pixels, and shows what it detected in a report stored on your device. When a mail provider loads an image through its own proxy, Mailshade can only report signals visible in the browser.

CORE FEATURES

- Block requests that match the reviewed catalog of known tracking-pixel endpoints with Chrome Manifest V3 network rules.
- Optionally turn on Mailshade Shield to block network requests to domains in a packaged, pinned list of known ad-server domains, only inside enabled webmail origins.
- Keep unknown pixels in detect-only mode by default, or separately opt in to neutralizing only the highest-confidence directly delivered tiny or hidden suspected pixels — a narrow high-confidence direct-image case — in an opened message.
- See detected pixels and recognized tracking links in an opened message.
- Mark a matching inbox row when the webmail service provides a stable message identity.
- Review activity by date, sender domain, mail client, delivery type, and whether a suspected pixel was detected or neutralized in the message.
- Get a warning before visiting a recognized tracking redirect. When the real destination is encoded in the address, Mailshade can open it directly.
- Adjust detection sensitivity, allow selected domains, clear history, or export Mailshade-owned data as JSON.
- Use light, dark, or automatic appearance in ten interface languages.

COMPATIBILITY AND PERMISSIONS

Enable only the inboxes you use. Each supported client is enabled separately. Mailshade never asks for <all_urls> access, and it does not inspect an inbox until you grant access to that specific webmail site.

Mailshade Shield is off by default and is independent from email tracking protection. It uses only packaged rules and does not download remote filter lists at runtime. Shield blocks matching network requests; it does not perform cosmetic page cleanup, so a provider-native ad row or an empty placeholder may remain visible.

Unknown pixels are detect-only by default. The separate neutralization option applies only to the highest-confidence directly delivered tiny or hidden images — a narrow high-confidence direct-image case. Images delivered through webmail-provider proxies remain detect-only. Because the DOM action may run after an image request has started, a neutralized image is not proof that its first network request was prevented.

See the current compatibility list: https://mailshade.org/platform/

PRIVACY BY DESIGN

Detection history is stored in local IndexedDB and is not sent to Mailshade. Message bodies are not stored. To detect and attribute known trackers, the extension processes sender metadata, opaque message or thread identifiers supplied by the webmail service, and relevant image or link addresses.

Chrome Sync may synchronize preferences when browser sync is enabled. Paid activation and optional crash reporting are separate, user-initiated features described in the Privacy Policy.

FREE AND PRO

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

```

### Icon (128×128 PNG)

Drag-drop: `marketing/store/icon-128.png` from the release checkout.

### Screenshots (1280×800 PNG, минимум 1, максимум 5 — есть 5)

Drag-drop по очереди:

1. `marketing/store/screenshots/eye-icons-gmail.png`
2. `marketing/store/screenshots/link-warning.png`
3. `marketing/store/screenshots/report.png`
4. `marketing/store/screenshots/popup.png`
5. `marketing/store/screenshots/onboarding.png`

(порядок имеет значение — первый screenshot самый видимый в листинге)

### Promo tile (440×280 PNG)

Upload: `marketing/store/promo-small.png`.

### Marquee promo tile (1400×560 PNG)

Upload: `marketing/store/promo-marquee.png`.

### Promo video (YouTube URL)

Опциональный локальный кандидат: `marketing/store/promo.mp4` (25 секунд,
1280×720, без звуковой дорожки; смысл передают подписи на экране). CWS
принимает только YouTube URL, а не локальный MP4. После визуальной проверки
загрузи ролик на YouTube как Unlisted и вставь URL. Отсутствие видео не должно
задерживать публикацию новых скриншотов и promo tiles.

### Category

`Make Chrome Yours` → `Privacy & Security`. Эта категория доступна в текущем CWS и соответствует основной функции Mailshade лучше, чем `Workflow & Planning`.

### Language

`English (United States)` — default. Через **Add translation** добавь все девять
локалей: de, es, fr, it, ja, ko, pt-BR, ru и zh-CN, но для listing-only update
вставляй только detailed description из `storeDesc.message` в
`marketing/store/store-locales/_locales/<locale>/messages.json`. Localized
title и short description dashboard-вручную не дублируются: значения
`extName.message` и `extDescription.message` из
`src/public/_locales/<locale>/messages.json` входят в следующий package.
После публикации package update проверь карточку минимум с `?hl=ru`, `?hl=de`
и `?hl=ja`: title, short description и Overview должны соответствовать
выбранной локали.

### Save Draft

Кнопка внизу tab. Сохрани прежде чем переходить на следующий tab.

---

## TAB 2 — Privacy practices

### Single purpose (Shield candidate — next exact package only)

```
Mailshade's single purpose is privacy protection inside supported webmail inboxes. It blocks requests matching a reviewed catalog of known email-tracking endpoints, warns before recognized tracking redirects, detects suspected unknown tracking pixels, can neutralize only high-confidence direct suspected pixels in an opened message after a separate explicit opt-in, can optionally block known ad-server requests in enabled webmail, and shows a local report. Webmail ad blocking is off by default. Unknown pixels are detect-only by default.
```

### Permission justifications

Для каждого permission в манифесте — отдельный textarea.

#### `storage`

```
Mailshade uses chrome.storage.sync for preferences, client-enable intent, the off-or-webmail Shield ad-blocking mode, the independent unknown-pixel action (detect-only or neutralize-high-confidence), appearance, muted-sender and strict-scan-sender lists, and tracker-domain allow lists. Shield is off by default, and the unknown-pixel action defaults to detect-only. Chrome may sync those settings across the user's signed-in Chrome instances, but synced client, Shield, and unknown-pixel values are enablement intent only. Live Chrome host-permission grants stay local to each browser profile and are never stored or copied through Mailshade sync. Inbox content-script registration and tracker DNR rules require both enabled client intent and a live chrome.permissions.contains check in that profile; Shield also requires webmail mode, while the separate neutralizer registration requires neutralize-high-confidence. Changing the unknown-pixel action back to detect-only stops future DOM mutations. An image already replaced with an inert local data URL stays neutralized until the page reloads, so disabling the action does not silently start its original request. chrome.storage.local stores onboarding, trial, license, and pending-checkout state. Tracker events and sender statistics are stored separately in local IndexedDB and are not synced.
```

#### `declarativeNetRequest`

```
Mailshade declares declarativeNetRequest for two independent, webmail-scoped protections. First, it blocks requests that match a source-reviewed email tracking pixel endpoint catalog. Multipurpose services are path-scoped; a whole-host tracker rule is permitted only for reviewed dedicated tracking infrastructure. Background checks the live optional webmail grant with chrome.permissions.contains and scopes dynamic tracker rules to granted webmail initiators. For Gmail only, narrow image rules cover Google proxy URLs whose fragment embeds a reviewed tracker endpoint without blocking googleusercontent.com generally; higher-priority allow rules preserve tracker domains the user explicitly allowed. Second, the optional Mailshade Shield candidate packages six static ad-blocking rulesets, one for Gmail, Outlook.com, Microsoft 365, Superhuman, Yahoo Mail, and Proton Mail. Each contains 2,275 domains from a pinned Peter Lowe ad-server snapshot fetched with trackers excluded. Every Shield ruleset is disabled by default and is enabled only when adBlockingMode is webmail, that client is enabled, and its live optional host permission exists in the current browser profile. Its rules are scoped to that client's initiator domains and exclude main_frame navigation. Setting Shield to off, disabling a client, or revoking its grant disables the corresponding ruleset. If Shield permission lookup or ruleset synchronization fails, Mailshade best-effort disables only Shield-owned rulesets and leaves tracker protection independent. Shield is network-only, so a provider-native ad row or placeholder can remain visible; cosmetic removal is not claimed. Shield uses the existing declarativeNetRequest and optional webmail permissions, adds no new permission, downloads no remote filter at runtime, and does not use webRequest blocking. The separate suspected-unknown-pixel action is a content-script DOM action: it does not use declarativeNetRequest, adds no DNR rule, and a dom-neutralized result is not evidence that the first image request was prevented.
```

#### `alarms`

```
Mailshade uses chrome.alarms on two schedules: once every 24 hours to re-validate an active Pro license, and once every hour to enforce local-history retention. Free report visibility is limited to a rolling seven days immediately. After a trial or paid entitlement ends, physical pruning waits through a fixed 14-day local recovery/export grace; after that boundary the hourly alarm deletes rows older than seven days. The license alarm makes no remote request when no license key is stored, and history pruning is entirely local. Alarms are required because MV3 service workers do not run continuously.
```

#### `contextMenus`

```
Mailshade adds Pro sender controls to the right-click menu on supported webmail pages. One action mutes local tracker detections and link warnings for the resolved sender; it does not undo an earlier DNR network block. The other applies strict heuristic scanning to that sender's messages; it does not block the email itself. The sender is resolved in the exact frame where the menu was opened and saved to the user's settings.
```

#### `scripting`

```
Mailshade uses chrome.scripting to persistently register scoped content scripts only after the relevant optional host grant exists. For inboxes, it registers the client bundle only for mail domains the user enabled and runs it at document_start; an already-open missing-runtime inbox is reloaded once only after that registration exists, rather than receiving an unsafe late injection. The unknown-pixel mode defaults to detect-only. Only after the user separately selects neutralize-high-confidence does Mailshade register a packaged document_start neutralizer for an enabled and granted client. The neutralizer acts only inside an opened-message root after the client adapter parses a sender and confirms that neither the sender nor image domain is allowlisted. It replaces an otherwise unknown direct HTTP(S) image only when it is explicitly at most 2 by 2 pixels or hidden and its parsed URL has both a tracker-like path and a recipient or campaign identifier. Gmail and other provider-proxy images remain detect-only. The action removes responsive image sources and replaces the candidate with an inert local data URL; original attributes remain only in an in-memory WeakMap. The DOM observer may run after the browser has started the first image request, so dom-neutralized is not proof that the request was prevented. Switching back to detect-only stops future mutations; an already neutralized image stays inert until reload. This DOM action does not use DNR and requires no new permission. Outlook and Proton Mail registrations use allFrames plus matchOriginAsFallback for matching and related opaque message frames, without a webNavigation permission. This lets the capture-phase link guard start inside those message frames before provider click handlers; every frame still requires the enabled client and its exact optional host grant. When the user explicitly starts checkout, Mailshade registers a separate first-party bridge with the Chrome match pattern https://mailshade.org/upgrade-success*. The trailing wildcard exists only so a query string such as ?checkout_id is matched. The content bundle immediately does nothing unless the URL origin and path are exactly https://mailshade.org plus /upgrade-success or /upgrade-success/, and background independently repeats that exact sender-origin/path validation before activation. Revoking the host grant removes the bridge. This avoids requiring <all_urls> or install-time site access.
```

#### `activeTab`

```
Mailshade uses activeTab only when the user opens its toolbar popup, so background can identify whether the currently active tab is one of the specifically supported webmail hosts and display a local runtime-health status. For a supported inbox, background still requires the client's enabled setting and its persistent optional host permission before sending a private content-script probe or attempting one scoped recovery reload. The reload occurs only after the persistent document_start registration exists, and recovery is reported only after the replacement document acknowledges the exact expected top-frame runtime. The health response contains only a fixed status and supported client id; it never returns, stores, logs, or transmits the tab URL, title, page text, or browser error details. Mailshade does not use activeTab to inspect unsupported pages or as a substitute for persistent webmail consent.
```

#### optional host access for `https://api.polar.sh/*`

```
Mailshade requests optional access to https://api.polar.sh/* only when the user starts or activates a paid Mailshade Pro purchase. The extension sends the license key and Mailshade organization id to Polar for validation. It does not use this permission for browsing data, page content, or any mail-client access. Declining leaves Free features available.
```

#### optional host access for `https://auth.mailshade.org/*`

```
Mailshade requests optional access to https://auth.mailshade.org/* only when the user starts a paid-account operation: creating a Polar checkout with a local one-shot activation token, exchanging a completed checkout for its issued license key, or creating a Polar customer-portal session from the license key already stored in the user's browser. The endpoint uses the request IP for abuse-rate limiting and passes the buyer IP to Polar when creating a user-requested checkout. The extension does not send browsing data, email content, sender lists, or tracker events to this endpoint. Declining leaves Free features available.
```

#### `optional_host_permissions` (6 email clients / 7 origins одним блоком)

```
Mailshade requests host permission for specific mail client domains (mail.google.com, outlook.live.com, outlook.office.com, outlook.office365.com, mail.superhuman.com, mail.yahoo.com, mail.proton.me) only after the user explicitly opts in during onboarding or Settings. Each client is enabled separately. Until a client grant is present, Mailshade installs no tracker or Shield network-block rules for that client origin and performs no DOM inspection, attribution, reporting, or unknown-pixel action there. Shield also requires its separate webmail mode and remains off by default. The unknown-pixel action is detect-only by default; its separate opt-in neutralizer requires the same enabled client and live host grant, uses no DNR rule, and adds no permission. This avoids broad <all_urls> permission and respects user control.
```

#### optional host access for `https://mailshade.org/*`

```
Mailshade requests optional access to https://mailshade.org/* only when the user explicitly starts checkout. After the grant, background dynamically registers a narrow content script with the Chrome match pattern https://mailshade.org/upgrade-success*. The trailing wildcard is only for query-string matching. The content bundle immediately does nothing unless the origin/path are exactly https://mailshade.org plus /upgrade-success or /upgrade-success/, and background independently repeats the sender-origin/path check before accepting the Polar checkout id. Activation also requires an unexpired pending checkout; the extension combines the id with its locally stored one-shot activation token, and auth.mailshade.org validates the pair before returning the issued license key. Revoking the host grant removes the runtime registration. No other Mailshade path is processed, and declining leaves Free features available.
```

### Privacy practices certification

Tick all three checkboxes:

- [x] I do not sell or transfer user data to third parties, apart from the approved use cases.
- [x] I do not use or transfer user data for purposes that are unrelated to the item's single purpose.
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes.

### Data usage / Data type table

(9 canonical rows. Chrome treats local processing/storage as collection, so use the YES values below even where the developer never receives the data.)

| Data type                           | Collected? | Purpose / Justification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Personally identifiable information | YES        | Sender names/addresses are handled locally for reports; user-created muted/strict-scan sender lists and tracker-domain allow lists may use Chrome Sync.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Health information                  | NO         | Not collected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Financial / payment information     | YES        | For an optional purchase, the extension handles selected plan, checkout id, and entitlement/license metadata. Card, bank, and hosted-checkout billing details stay with Polar and are never received by the extension or Mailshade auth.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Authentication information          | YES        | Trial/license/pending-checkout state is local. Only the fields needed for a user-initiated paid action are sent to Polar or `auth.mailshade.org`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Personal communications             | YES        | Sender metadata, opaque message/thread ids, and image/link URLs are handled locally. Subject and body text are not extracted for attribution, stored, or transmitted; on Outlook, Superhuman, and Yahoo, a sender-bearing row accessibility label may be parsed locally and may also contain a subject. Attachments and recipient lists are not read or stored. Full resource URLs are not persisted as readable event fields.                                                                                                                                                                                                                                                                                             |
| Location                            | YES        | Paid endpoints use request IP for rate limiting/Polar checkout; Hawk sees ordinary network metadata only after opt-in crash reporting from extension UI pages. Content scripts and the background service worker do not start Hawk. No GPS access.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Web history                         | YES        | On enabled webmail origins, current page and resource URLs are handled in memory for detection/attribution. Persisted events contain only tracker origin/domain; no readable page URL, resource path/query, or decoded destination is stored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| User activity (clicks, navigation)  | YES        | Recognized tracking-link clicks are handled in memory to show the warning or locally decoded destination. Click choices are not persisted or sent to the developer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Website content                     | YES        | After an explicit client grant, inbox scripts inspect sender metadata, opaque provider message/thread ids, image/link resource URLs, and sender-bearing accessibility labels needed for detection and indicators. Such a label may also contain a subject on Outlook, Superhuman, or Yahoo; subject/body text is not extracted for attribution, stored, or transmitted. After an explicit checkout grant, the first-party success bridge handles a checkout id only after independent content-side and background checks require the exact `/upgrade-success` or `/upgrade-success/` path. Its registered trailing wildcard exists only to admit the query string. Attachments and recipient lists are not read or stored. |

### Save Draft

---

## TAB 3 — Distribution

### Visibility

`Public`

### Payments

`Contains in-app purchases` — установка и Free tier бесплатны, а Pro-функции
покупаются через собственный Polar checkout (не через CWS Payments). Это
значение добавляет точный in-app-purchases badge к публичной карточке.

### Regions

`All regions` (не uncheck ничего для максимального охвата v1.0).

### Contact email (если есть field)

`support@mailshade.org`

### Refund policy URL (если требует)

`https://mailshade.org/refund/`

### Save Draft

---

## After all 3 tabs saved — choose one submit path

### Listing-only update

Если package не меняется, нажми **Submit for Review** в dashboard и подтверди listing update.

### Package + listing update

Не нажимай dashboard Submit и не загружай package вручную. Successful
immutable-tag `.github/workflows/release.yml` уже выполнил единственный
`--upload-only` на fixed item и создал два run-scoped artifacts: release ZIP с
`SHA256SUMS` и связанный `cws-upload-receipt`. Дальше:

1. Убедись, что tag-triggered `release.yml` run зелёный, и запиши его numeric
   run ID.
2. В Dashboard снова проверь fixed item ID
   `opdjbaphkkfkngiaafcdaommanebfamn`, все три сохранённых tab и видимую
   package version `X.Y.Z`. Не запускай другой release и не используй package
   uploader: у CWS один mutable draft.
3. В GitHub Actions вручную запусти **CWS publish** со значениями:
   - `release_tag`: `vX.Y.Z`;
   - `release_run_id`: numeric ID зелёного tag run;
   - `dashboard_version`: `X.Y.Z`;
   - `confirmation`: `SUBMIT_EXISTING_CWS_ITEM`.
4. Убедись, что workflow принял exact run-scoped receipt и сообщил
   `PENDING_REVIEW`, а Dashboard показывает `Pending review`.

Tag `--upload-only` не отправляет update на review. Только receipt-bound
`cws-publish.yml`, который после повторной проверки выполняет
`--publish-only`, должен перевести update в `Pending review`. После
approval/publish запусти
`node scripts/check-cws-publication.mjs --expected-version X.Y.Z` и только
затем отмечай handoff complete. Локальный upload/publish не является обычным
путём; ограниченный recovery описан в canonical
`docs/operator-runbooks/chrome-web-store-submit.md`.
