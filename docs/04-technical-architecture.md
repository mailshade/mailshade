# Техническая архитектура

> Решения опираются на: официальную документацию `chrome.declarativeNetRequest`, опыт Trocker / Ugly Email (open source) для content script patterns, gblock.app technical articles о Gmail proxy evasion (2026), академическую публикацию «Hard to See, Harder to Block» (ResearchGate, 2024) о detection challenges. Источники → [06-competitor-analysis.md](06-competitor-analysis.md).

**Shield status:** разделы о Mailshade Shield описывают candidate следующего
release в текущем source tree, а не уже опубликованную Chrome Web Store
функциональность.

## 1. Стек

| Слой            | Технология                                               | Notes                                          |
| --------------- | -------------------------------------------------------- | ---------------------------------------------- |
| Framework       | **WXT** ^0.19                                            | MV3-first                                      |
| Язык            | **TypeScript 5.x strict**                                |                                                |
| UI              | **React 18 + Tailwind 3**                                |                                                |
| Charts          | **Recharts** ^2.x                                        | LineChart, BarChart, AreaChart                 |
| Storage         | **IndexedDB через Dexie 4**                              | События блокировки, sender stats               |
| Block engine    | **`chrome.declarativeNetRequest`**                       | Network-level pixel block, MV3-native          |
| Tracker DB      | Generated reviewed vendor records + DNR endpoint rules   | Bundled; provenance-gated per release          |
| Shield ad DB    | Peter Lowe tracker-excluded pinned snapshot + static DNR | Six client-scoped, opt-in rulesets             |
| Content scripts | **Per-client modules**                                   | Gmail / Outlook / Superhuman / etc — селекторы |
| i18n            | `chrome.i18n` + `useT()` helper                          | Day 1                                          |
| Tests           | Vitest + Playwright                                      |                                                |
| Linter          | ESLint + Prettier                                        | + `react/jsx-no-literals` для i18n guard       |
| CI              | GitHub Actions                                           |                                                |
| Payment         | **Polar**                                                | License validation via API                     |

## 2. Высокоуровневая схема

```
┌──────────────────────────────────────────────────────────────────┐
│                        CHROME BROWSER                            │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │ MAILSHADE EXTENSION (MV3)                                │   │
│  │                                                          │   │
│  │  [Popup] (chrome.action)                                 │   │
│  │   ↑                                                      │   │
│  │  [Report page] (report.html in new tab)                  │   │
│  │   ↑                                                      │   │
│  │  [Options page]                                          │   │
│  │   ↑   ↑   ↑                                              │   │
│  │   chrome.runtime.sendMessage                             │   │
│  │   ↓                                                      │   │
│  │  [Service Worker (background.ts)]                        │   │
│  │   - chrome.declarativeNetRequest управление              │   │
│  │   - License validation polling                           │   │
│  │   - Free-history retention                               │   │
│  │   - event:report persistence and aggregation             │   │
│  │                                                          │   │
│  │  [Content scripts] — per-client modules:                 │   │
│  │   - gmail.ts (на mail.google.com)                        │   │
│  │   - outlook.ts (на outlook.live.com / .office.com)       │   │
│  │   - superhuman.ts (на mail.superhuman.com)               │   │
│  │   - yahoo.ts (на mail.yahoo.com)                         │   │
│  │   - protonmail.ts (на mail.proton.me)                    │   │
│  │   Каждый: вставляет eye-icon, link-warning, считывает   │   │
│  │   sender → отправляет event в background                 │   │
│  │                                                          │   │
│  │  [Core modules]                                          │   │
│  │   ├ trackerDb.ts        — bundled domains list           │   │
│  │   ├ blockEngine.ts      — DNR rules management           │   │
│  │   ├ clientScope.ts      — intent + live-grant scope      │   │
│  │   ├ inboxAdRules.ts     — Shield static ruleset sync     │   │
│  │   ├ linkUnwrapper.ts    — local match/decode/pass-through│   │
│  │   ├ reportEngine.ts     — aggregation queries            │   │
│  │   ├ dataManagement.ts   — export/clear/retention          │   │
│  │   ├ checkoutSuccessBridge.ts — runtime success bridge     │   │
│  │   └ licensing.ts        — trial + Polar validation       │   │
│  │                                                          │   │
│  │  [Storage]                                               │   │
│  │   ├ chrome.storage.sync   — settings (~5KB)              │   │
│  │   ├ chrome.storage.local  — license, trial state         │   │
│  │   └ IndexedDB (Dexie)     — detected events, sender stats│   │
│  │                                                          │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

## 3. Структура репозитория

```
mailshade/
├── package.json, wxt.config.ts, tsconfig.json, ...
├── docs/ (см. README)
├── design/mockups.md
├── src/public/
│   ├── icon.svg
│   ├── _locales/{en,ru,...}/messages.json
│   ├── rules/
│   │   ├── pixels.json          ← generated reviewed block-rule templates
│   │   ├── links.json           ← 2 disabled link-rule templates
│   │   ├── inbox-ads-*.json     ← 6 Shield client-scoped static rulesets
│   │   └── inbox-ads.provenance.json
│   └── trackers/vendors.json    ← generated domain/path-aware vendor mappings
├── scripts/init-and-push.sh
├── src/
│   ├── entrypoints/
│   │   ├── background.ts        ← service worker
│   │   ├── content-gmail.ts
│   │   ├── content-outlook.ts
│   │   ├── content-superhuman.ts
│   │   ├── content-yahoo.ts
│   │   ├── content-protonmail.ts
│   │   ├── mailshade-success.content.ts ← runtime-only checkout bridge
│   │   ├── popup/
│   │   ├── options/
│   │   ├── report/              ← standalone dashboard tab
│   │   └── onboarding/
│   ├── core/
│   │   ├── types.ts
│   │   ├── trackerDb.ts
│   │   ├── blockEngine.ts
│   │   ├── clientScope.ts
│   │   ├── inboxAdRules.ts
│   │   ├── linkUnwrapper.ts
│   │   ├── reportEngine.ts
│   │   ├── dataManagement.ts
│   │   ├── checkoutSuccessBridge.ts
│   │   ├── licensing.ts
│   │   └── db.ts                ← Dexie schema
│   ├── ui/
│   │   ├── components/          ← KPI, SenderRow, Chart, Toast, Eye, LinkWarning
│   │   └── styles/global.css
│   ├── content/                 ← shared content-script utilities
│   │   ├── injector.ts          ← inject Eye / Toast / Modal
│   │   └── clients/
│   │       ├── gmail.adapter.ts ← selectors, sender extraction
│   │       ├── outlook.adapter.ts
│   │       └── ... (per client)
│   └── utils/
│       ├── messaging.ts
│       ├── storage.ts
│       ├── i18n.ts
│       └── logger.ts
└── tests/
    ├── unit/
    └── e2e/
```

## 4. Manifest V3

```json
{
  "manifest_version": 3,
  "name": "Mailshade",
  "version": "1.0.0",
  "description": "Block email tracking pixels. See who tried to track you. Gmail, Outlook, Superhuman, Yahoo, ProtonMail.",
  "default_locale": "en",
  "minimum_chrome_version": "119",
  "permissions": [
    "storage",
    "declarativeNetRequest",
    "alarms",
    "contextMenus",
    "scripting",
    "activeTab"
  ],
  "optional_host_permissions": [
    "https://mail.google.com/*",
    "https://outlook.live.com/*",
    "https://outlook.office.com/*",
    "https://outlook.office365.com/*",
    "https://mail.superhuman.com/*",
    "https://mail.yahoo.com/*",
    "https://mail.proton.me/*",
    "https://mailshade.org/*",
    "https://api.polar.sh/*",
    "https://auth.mailshade.org/*"
  ],
  "action": {
    "default_title": "Mailshade (Alt+M)",
    "default_popup": "popup.html"
  },
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "options_page": "options.html",
  "commands": {
    "_execute_action": {
      "suggested_key": { "default": "Alt+M", "mac": "Alt+M" },
      "description": "Open Mailshade popup"
    },
    "open-report": {
      "suggested_key": { "default": "Alt+Shift+M", "mac": "Alt+Shift+M" },
      "description": "Open full report"
    }
  },
  "declarative_net_request": {
    "rule_resources": [
      { "id": "pixels", "enabled": false, "path": "rules/pixels.json" },
      { "id": "links", "enabled": false, "path": "rules/links.json" },
      { "id": "inbox-ads-gmail", "enabled": false, "path": "rules/inbox-ads-gmail.json" },
      { "id": "inbox-ads-outlook", "enabled": false, "path": "rules/inbox-ads-outlook.json" },
      { "id": "inbox-ads-office365", "enabled": false, "path": "rules/inbox-ads-office365.json" },
      { "id": "inbox-ads-superhuman", "enabled": false, "path": "rules/inbox-ads-superhuman.json" },
      { "id": "inbox-ads-yahoo", "enabled": false, "path": "rules/inbox-ads-yahoo.json" },
      { "id": "inbox-ads-protonmail", "enabled": false, "path": "rules/inbox-ads-protonmail.json" }
    ]
  },
  "web_accessible_resources": [
    {
      "resources": ["trackers/vendors.json"],
      "matches": [
        "https://mail.google.com/*",
        "https://outlook.live.com/*",
        "https://outlook.office.com/*",
        "https://outlook.office365.com/*",
        "https://mail.superhuman.com/*",
        "https://mail.yahoo.com/*",
        "https://mail.proton.me/*"
      ]
    }
  ]
}
```

### Important nuances

- **Webmail `optional_host_permissions`** — пользователь выдаёт отдельный runtime grant для каждого выбранного клиента. Без grant нет network rules для этого client origin, content script не читает DOM и не строит attribution/UI/reporting.
- **Paid `optional_host_permissions`** — direct license activation запрашивает только `https://api.polar.sh/*`, customer portal — только `https://auth.mailshade.org/*`, а явный старт checkout одним user gesture запрашивает `https://auth.mailshade.org/*`, Polar API и `https://mailshade.org/*`. Отказ не мешает Free-функциям.
- **First-party checkout bridge** — install-time site registration отсутствует. После checkout grant background динамически регистрирует script только на `https://mailshade.org/upgrade-success*`; при revoke optional host grant регистрация удаляется. Bridge передаёт extension Polar checkout id из same-origin success message и публикует странице только итоговый success/error status, не license key.
- **`declarativeNetRequest` для tracker protection** — `pixels` и `links`
  остаются disabled templates. Background строит dynamic pixel-block rules
  только для origins реально enabled/granted clients и higher-priority dynamic
  allow rules для whitelisted tracker domains. Для Gmail тот же reviewed
  catalog порождает отдельные proxy-fragment regex rules, scoped к
  `mail.google.com`; ordinary `googleusercontent.com` images не блокируются.
- **`declarativeNetRequest` для Shield candidate** — шесть packaged static
  rulesets по умолчанию disabled. При `adBlockingMode === 'webmail'` background
  включает только ruleset клиента, для которого одновременно есть enabled
  intent и живой `chrome.permissions.contains` grant в этом browser profile.
  Каждый ruleset содержит те же 2 275 tracker-excluded Peter Lowe ad domains,
  но собственный `initiatorDomains`; `main_frame` отсутствует в
  `resourceTypes`. Режим `off` выключает все Shield-owned rulesets.
- **Новые permissions не нужны** — Shield использует уже объявленные
  `declarativeNetRequest` и точечные optional webmail hosts; `<all_urls>` и
  remote rule feed не добавляются.
- **Unknown-pixel action не компилируется в DNR.** URL-only DNR не видит
  rendered dimensions и создал бы hard false positive для large benign image с
  тем же tracker-like URL. Отдельная настройка по умолчанию `detect-only`; её
  opt-in guard меняет DOM только после проверки opened root, sender/domain
  allowlists, direct delivery, explicit tiny/hidden presentation и сильного
  path + recipient/campaign URL shape. Base bundle заранее уступает только
  объективно action-shaped opened image, независимо от позднего sender header;
  dedicated bundle всё равно требует разобранного не-allowlisted sender прямо
  перед mutation. Это фиксирует single ownership между isolated bundles.
- **`scripting`** — для persistent dynamic registration content scripts на
  enabled-only clients с `runAt: document_start`. Late `executeScript` для
  inbox bundles запрещён: он не может гарантировать порядок перед page capture
  handlers. Outlook/OWA и Proton Mail дополнительно используют `allFrames` +
  `matchOriginAsFallback`, чтобы scoped interceptor стартовал внутри связанных
  opaque message frames до provider Window-capture listener.
- **`activeTab`** — только по жесту открытия toolbar popup: background определяет,
  относится ли active tab к exact supported webmail host, затем при наличии
  enabled intent и persistent host grant проверяет content runtime и может один
  раз перезагрузить exact matching tab после установки persistent registration.
  `restored` возвращается только после health acknowledgement нового document.
  Popup получает только fixed status + client id;
  URL, title, page text и browser errors не возвращаются, не логируются и не
  сохраняются.
- Production-reporting не зависит от DNR-match feedback. Content scripts детектируют tracker resources в DOM и отправляют атрибутированные `event:report` сообщения после соответствующего client grant.

## 5. Поток данных — Email opened

```text
[User opens email in Gmail]
       │
       ↓
[Client enabled + optional host permission granted]
       │
       ├──> [Background installs client-scoped dynamic pixel rules]
       │         └── known match ──> [request BLOCKED]
       │
       └──> [Content script may inspect this client DOM]

[Content script scans rendered image/link URLs + sender metadata]
       │
       ↓
[Local vendor DB / strict pixel heuristic]
       │
       ↓
[Bind detection to opaque provider message/thread id + opened occurrence]
       │
       ↓ event:report
[Background deduplicates and inserts origin-only BlockedEvent in Dexie]
       │
       ├──> [blockedEvent:new → live popup/report refresh]
       └──> [exact message/thread match → inbox eye / opened banner]
```

### 5.1 Независимый поток Mailshade Shield candidate

```text
[adBlockingMode = webmail]
       +
[client enabled intent]
       +
[live optional host permission]
       │
       ↓
[Enable that client's packaged static ad ruleset]
       │
       ├── matching non-main-frame request ──> [request BLOCKED]
       └── setting/grant removed ────────────> [ruleset DISABLED]
```

Именно Shield ad-blocking stream не пишет ad events в tracker history и не
меняет DOM. Независимый unknown-pixel action ниже относится к tracker
protection, а не к cosmetic ad removal. Ошибка permission
lookup или `updateEnabledRulesets` приводит к best-effort отключению только
Shield-owned rulesets; tracker runtime продолжает применять тот же settings
revision независимо. Это deliberate fail-open для рекламы, а не ослабление
tracker protection.

### 5.2 Независимый поток unknown-pixel DOM action

```text
[unknownPixelAction = neutralize-high-confidence]
       +
[client enabled + live optional host grant]
       │
       ↓
[Register separate document_start neutralizer]
       │
       ↓ settings + opened root + allowlists + direct delivery
[explicit <=2x2/hidden] + [tracker path + recipient/campaign query]
       │
       ├── all gates pass ──> [save original attrs in WeakMap]
       │                       [remove srcset; set inert data URL]
       │                       [one scoped event: suspected / dom-neutralized]
       └── missing/proxy/strict-only signal ──> [no DOM change]
                                                [detection may remain suspected]
```

При opt-in base reporter уступает отдельному bundle только opened-image,
который проходит тот же shared action predicate целиком. Inbox rows, known
endpoints, proxy и любой неполный candidate остаются base-owned. Neutralizer
после успешной mutation создаёт origin-only event только для изменённого
элемента; opaque `id`/`occurrenceId` живут в его WeakMap и повторная доставка
использует те же значения. Полного повторного DOM scan из action bundle нет,
поэтому known pixels/links и action observation не удваиваются между bundles.

Background заново канонизирует content event: heuristic всегда `suspected`,
`dom-neutralized` принимается только при current opt-in и explicit direct
delivery, proxy/invalid/missing delivery понижается до `detected`, а readable
URL снова сводится к origin. Original path/query, recipient token и restored
attributes не пишутся в DOM marker, storage или log. Teardown отключает новые
действия, но не восстанавливает уже нейтрализованный URL и тем самым не запускает
отложенный tracking request. Этот поток не заявляет prevention уже начавшегося
network request. Base banner может подхватить recent action только для всё ещё
inert изображения с пустым boolean marker, exact `client`/`messageId`/sender,
каноничным direct action tuple и возрастом не более 30 секунд; неоднозначное
число marker/event matches оставляет UI без такого merge.

## 6. Tracker DB (rule files)

### Состав bundled DB

- `scripts/generate-tracker-rules.mjs` — единый provenance-bearing source of truth; broad corporate roots запрещены, whole-host rules требуют reviewed dedicated infrastructure.
- `src/core/__tests__/fixtures/tracker-rules.v2.json` — generated review snapshot с source revisions, source-derived synthetic probes и paired benign controls.
- `src/public/trackers/vendors.json` — generated domain/path-aware vendor records.
- `src/public/rules/pixels.json` — generated reviewed DNR pixel rules.
- `src/public/rules/links.json` — 2 disabled templates; production не включает navigation DNR, link UX работает в content script.
- Большие generic privacy-листы намеренно не импортируются в tracker catalog:
  domain-level правило в webmail слишком легко ломает легитимные изображения.
  Неизвестные 1×1/hidden pixels обрабатываются strict DOM heuristic без ложного
  заявления, что домен есть в bundled tracker DB.

### Mailshade Shield candidate corpus

- `third_party/peter-lowe/adservers-2026-08-17-ads-only.txt` — pinned,
  canonicalized snapshot Peter Lowe с `notrackers=1`; 2 275 уникальных доменов.
- `scripts/generate-inbox-ad-rules.mjs` — проверяет count, canonical domain hash,
  upstream date и forbidden provider roots, затем детерминированно генерирует
  шесть rulesets.
- `src/public/rules/inbox-ads-<client>.json` — 2 275 static block rules с
  `requestDomains`, exact client `initiatorDomains` и non-main-frame resource
  types.
- `src/public/rules/inbox-ads.provenance.json` — source identity, transform
  semantics и SHA-256 каждого generated ruleset.
- Runtime никогда не скачивает filter list. Cosmetic selectors и удаление
  provider-native first-party ad rows не входят в candidate: после network
  block строка или placeholder провайдера может остаться видимой.

### Format (Chrome MV3 DNR rules)

```json
[
  {
    "id": 1,
    "priority": 1,
    "action": { "type": "block" },
    "condition": {
      "urlFilter": "||hubspot.com^",
      "resourceTypes": ["image", "ping"]
    }
  },
  {
    "id": 2,
    "priority": 1,
    "action": { "type": "block" },
    "condition": {
      "urlFilter": "||list-manage.com^",
      "resourceTypes": ["image"]
    }
  }
]
```

### Updates strategy

- **Текущий production:** только bundled JSON; обновления приходят вместе с подписанным Chrome Web Store release.
- **Shield candidate:** source snapshot и все шесть generated static rulesets
  также меняются только вместе с будущим подписанным extension release; текущий
  source tree сам по себе не доказывает публикацию.
- **Не реализовано и не запланировано:** remote rules/CDN updates. Текущая
  документация и store copy обещают только обновления вместе с подписанным
  extension release.

## 7. Per-client adapters

Каждый mail-клиент имеет уникальную DOM-структуру. Адаптер инкапсулирует
client-specific DOM lookup, sender extraction, opaque message context и widget
insertion. Текущий contract:

```ts
interface ClientAdapter {
  id: ClientId;
  match: RegExp;
  findEmailRows(): HTMLElement[];
  extractSender(row: HTMLElement): { name: string; email: string } | null;
  extractMessageContext(element: HTMLElement, surface: 'row' | 'opened'): MessageContext | null;
  insertEyeIndicator(row: HTMLElement, event: BlockedEvent): void;
  findOpenedEmail(): HTMLElement | null;
  findOpenedEmails?(): HTMLElement[];
  insertOpenedBanner(emailEl: HTMLElement, events: BlockedEvent[]): void;
}
```

Implementations live in `src/content/clients/*.adapter.ts` for Gmail, Outlook
(consumer + Office 365), Superhuman, Yahoo, and Proton Mail. Provider
`messageId` / `threadId` values come only from DOM attributes/current URL, not
subject or body text. Inbox eyes match that opaque context; sender domain is
not an attribution fallback. `findOpenedEmails` preserves every simultaneously
expanded message as a separate attribution/banner root. Shared visibility
checks use actual DOM/CSS rendering; provider-specific collapse markers are
interpreted only inside each adapter's message container.

## 8. Link unwrapper

`src/core/linkUnwrapper.ts` содержит локальную таблицу известных паттернов и
консервативный structural fallback для ранее неизвестных opaque email
redirects. Fallback требует независимых сигналов в HTTPS host, route и длинном
high-entropy token; auth/reset/download/static routes, embedded destinations,
userinfo, ports, IP/localhost и look-alike формы отклоняются. Он не содержит
brand-specific список для каждого магазина и никогда не делает HEAD/GET.

`unwrapUrl()` возвращает original URL, locally decoded `real` URL,
vendor/pattern, mode `param | base64-path | pass-through` и recognition
`known | heuristic | none`. `known` опирается на точный паттерн и может быть
записан как origin-only link detection. `heuristic` только вызывает честное
предупреждение «possible tracking redirect», не получает vendor attribution и
не увеличивает подтверждённые tracker counts.

Обычный left click перехватывается и показывает warning (если feature/settings
не отключены); modifier/middle navigation также отменяется до решения user, а
парные `click` + `auxclick` одного middle gesture дают один warning. Для
locally decoded URL доступны direct destination и original redirect. Для
opaque URL destination не выдумывается: пользователь может отменить переход,
осознанно продолжить через исходную tracked/possible link или allow domain.
Click choice не сохраняется.

## 9. Report engine

`reportEngine` aggregates event rows for an inclusive time range and optional
client filter. It returns event count, distinct sender domains, detected link
count, day buckets, top sender domains, and at most 50 recent rows. Background
applies tier limits before every report/event-list/CSV query: Free receives a
rolling seven-day range and top 10 sender domains; active trial/Pro receives
all available history and top 30. The internal fields `BlockedEvent` and
`totalBlocked` are legacy identifiers; public copy calls the aggregate
detected trackers because DOM detections are not proof of a DNR match.

## 10. Безопасность / Privacy

- **No product analytics.** Crash reporting выключен по умолчанию. После явного opt-in Hawk может получить filtered error/stack, release, extension scope, browser user agent, window dimensions и ordinary network metadata. URL/email/license-like strings фильтруются; console capture и automatic breadcrumbs выключены. SDK получает один shared product-level user id вместо persistent per-install id; анонимность не обещается.
- **No `<all_urls>`.** Webmail, Polar API, Mailshade auth и first-party
  checkout-success grants запрашиваются runtime только для выбранной функции.
- **Local inbox event path.** Tracker events и sender statistics остаются в IndexedDB. Preferences, `adBlockingMode`, `unknownPixelAction`, muted/strict-scan sender lists и tracker-domain allow list лежат в `chrome.storage.sync`, поэтому Chrome может синхронизировать их по настройкам аккаунта пользователя. Синхронизированное значение режима — только intent; browser profile всё равно должен иметь живой optional host grant. Sender mute влияет на local detection/UI/link warning/unknown-pixel action, но не может отменить уже выполненный DNR block; strict-scan sender не блокирует письмо и не расширяет автоматическую DOM-нейтрализацию.
- **Optional paid network path.** Direct validation отправляет license key + Mailshade organization id в Polar. Checkout/activation/portal отправляют только соответствующие paid fields в `auth.mailshade.org`; endpoint использует request IP для rate limiting и передаёт buyer IP в Polar при checkout. Emails, sender lists, message content и tracker history не отправляются.
- **Origin-only persistence.** Full page/image/link URLs используются в памяти, но readable event fields хранят только tracker origin/domain; tab URL и decoded link destination не сохраняются.
- **Open source AGPL-3.0** — corresponding release source и checksum доступны на `https://mailshade.org/source/`.

## 11. Производительность

- **Popup bundle** ≤ 150KB gzip.
- **Report page bundle** ≤ 280KB gzip (с Recharts).
- **Content script bundle** ≤ 80KB gzip per client (lazy-loaded by client).
- **Bundled tracker assets**: около 61KB uncompressed для pixel/link templates и vendor map; static rulesets disabled, active client-scoped copies живут в dynamic rules.
- **Shield candidate assets:** 13 650 packaged static rules (2 275 × 6)
  по умолчанию disabled; включённые client-scoped rules исполняются в native DNR
  path и не добавляют DOM observer.
- **Unknown-pixel action:** отдельный ~40KB unlisted bundle регистрируется
  только при explicit opt-in. Observer обрабатывает added image nodes и
  security-relevant attributes; opened roots переобнаруживаются, Proton iframe
  document наблюдается top-frame owner. Full URLs остаются в WeakMap.
- Network decisions execute in Chrome's native DNR path; repository tests do
  not claim a millisecond SLA for browser/network behavior.
- Content reconciliation is debounced and periodically retried per client;
  live-client latency must be measured in the manual QA matrix, not inferred
  from fixtures.

## 12. Тестирование

### Unit (Vitest)

- linkUnwrapper.ts — все 30+ patterns
- content clients/messageContext — per-client attribution cases
- reportEngine.ts — aggregation correctness
- licensing.ts — trial expiry edge cases
- inboxAdRules.ts — default-off selection, client/grant scoping, idempotence,
  serialization и fail-open cleanup только Shield-owned rulesets
- generated Shield corpus — pinned canonical hash/count, forbidden provider
  roots, six manifest resources, exact packed rule count и no `main_frame`
- pixelClassifier/pixelNeutralizer — paired 1×1/large URL controls,
  spacer/lookalike/proxy/allowlist negatives, `srcset/<picture>`, reused image,
  teardown/no-restore, marker-only privacy и cross-document root
- reportedEvent — fail-closed evidence/confidence/outcome/delivery + origin-only
  canonicalization at the service-worker boundary

### E2E (Playwright)

- Built MV3 boot and manifest-permission smoke.
- A known pixel request is independently proven blocked by the enabled DNR path.
- Production `event:report` is persisted by the service worker to IndexedDB.
- Popup reads persisted KPI data and refreshes through the real
  `blockedEvent:new` broadcast within 500 ms.
- Adapter fixtures exercise message attribution and UI behavior without live
  webmail credentials.

### Manual live-client QA

Unit/fixture coverage is not a substitute for a signed-in live-client pass.
Before store submission, record date/build/browser plus results for inbox eye,
opened banner, link warning, allow/block settings, and report refresh on each
of Gmail, Outlook, O365, Superhuman, Yahoo, and Proton Mail. Do not mark this
matrix complete from fixtures alone.

## 13. Деплой

- Chrome Web Store + Edge Add-ons через GitHub Actions.
- Firefox AMO — Phase 2 (DNR имеет нюансы в Firefox).
- GitHub Releases с tagged zip.
