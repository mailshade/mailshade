# API-интеграции

> Mailshade — это primarily-Chrome-API расширение. Внешние сервисы расширения: Polar и `auth.mailshade.org` для optional paid flows, плюс Hawk только после явного opt-in на crash reports. См. также [04-technical-architecture.md](04-technical-architecture.md).

## 1. Chrome `declarativeNetRequest` API

**Docs:** https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest

Главный block-engine. Network-level — Chrome сам блокирует запросы по bundled
rule templates до того, как они уходят с устройства. Packaged static rulesets
остаются disabled. После per-client enable + host grant background клонирует
pixel templates в dynamic rules только с `initiatorDomains` реально
enabled/granted clients. Те же settings создают higher-priority `allow` rules
для whitelisted tracker domains. Для Gmail из тех же path-aware templates
дополнительно строятся узкие `regexFilter` rules: request должен быть image к
`googleusercontent.com`, initiator — `mail.google.com`, а URL после fragment
должен содержать исходный reviewed tracker endpoint. Google proxy целиком не
блокируется; отдельные allow-regex сохраняют явный domain allowlist. Поэтому до
client opt-in нет ни network blocking для его origin, ни DOM
inspection/attribution/reporting.

### Bundled template (static ruleset disabled)

```json
// public/rules/pixels.json
[
  {
    "id": 1,
    "priority": 1,
    "action": { "type": "block" },
    "condition": {
      "urlFilter": "||list-manage.com/track/open.php^",
      "isUrlFilterCaseSensitive": true,
      "resourceTypes": ["image", "ping"]
    }
  }
]
```

Static template остаётся path-scoped и не содержит client origins. Production
dynamic copy добавляет `initiatorDomains` только для enabled/granted mail
clients, чтобы не блокировать до opt-in и не затрагивать tracker endpoints в
другом browsing context.

### Rule management

- Active production rules are reconciled through
  `chrome.declarativeNetRequest.updateDynamicRules`.
- Both packaged static rulesets remain disabled; production does not toggle
  them through `updateEnabledRulesets`.
- The active budget is the generated reviewed pixel catalog, cloned only for
  enabled/granted client origins, plus user-created tracker-domain allow
  entries.

### Production event attribution

```ts
const scan = collectDetectedTrackerScan(adapter, Date.now(), client, settings);
for (const event of scan.events) {
  await chrome.runtime.sendMessage({ type: 'event:report', event });
}
```

Packed extension не использует DNR-match feedback как источник отчёта. DNR
отвечает за network blocking, а content script независимо сопоставляет
rendered tracker resources с sender и opaque message/thread id. Production и
E2E используют один путь `event:report`.

## 2. Chrome `tabs` (runtime recovery)

После persistent `document_start` registration background проверяет runtime в
уже открытых supported tabs. Если exact top-frame acknowledgement отсутствует,
matching tab перезагружается один раз; late bundle execution не используется,
потому что не может опередить уже зарегистрированный provider Window-capture
handler. Sender/message attribution выполняется внутри content script точного
document/frame и не восстанавливается постфактум по одному `tabId`.

```ts
chrome.tabs.get(tabId).then(async (tab) => {
  const clientId = identifyClient(tab.url); // 'gmail' | 'outlook' | ...
  if (clientId && !(await probeExactTopFrameRuntime(tabId, clientId))) {
    await chrome.tabs.reload(tabId); // registration already persisted
  }
});
```

## 3. Chrome `scripting` API

Для persistent dynamic registration content-scripts на enabled-only client
domains:

```ts
chrome.scripting.registerContentScripts([
  {
    id: 'mailshade-content-gmail',
    matches: ['https://mail.google.com/*'],
    js: ['content-gmail.js'],
    runAt: 'document_start',
    persistAcrossSessions: true,
  },
]);
```

Mail-client scripts are runtime-registered because inbox access is opt-in per
client. The first-party checkout bridge follows the same least-privilege
model: after the explicit checkout action grants optional
`https://mailshade.org/*` access, background registers it only for
`https://mailshade.org/upgrade-success*`. Permission revocation removes that
registration.

## 4. DOM-инспекция per-client

Это не «API» в API-смысле — это набор CSS-selectors каждого mail-клиента, который мы maintaining руками. Источник истины — реальный DOM (через DevTools). Selectors живут в `src/content/clients/*.adapter.ts`.

### Gmail (mail.google.com)

| Цель                 | Selector            |
| -------------------- | ------------------- |
| Inbox row            | `tr.zA`             |
| Sender name in row   | `.yX.xY .zF[name]`  |
| Sender email in row  | `.yX.xY .zF[email]` |
| Opened email body    | `.ii.gt`            |
| From in opened email | `h3.iw .gD[email]`  |

### Outlook web (outlook.live.com)

| Цель         | Selector                                                                 |
| ------------ | ------------------------------------------------------------------------ |
| Inbox row    | `[role="listbox"] [role="option"][aria-label]`                           |
| Sender       | `[data-testid="sender-name"]`, fallback `span[title]` / row `aria-label` |
| Opened email | `div[role="main"] [aria-label*="Message body"]` plus tested fallbacks    |

### Office 365 (outlook.office.com)

Аналогично outlook.live.com — Microsoft использует похожий DOM. Адаптер маяки на тот же `outlook.adapter.ts`.

### Superhuman (mail.superhuman.com)

| Цель         | Selector                                              |
| ------------ | ----------------------------------------------------- |
| Inbox row    | `[data-testid="thread-row"]`, fallback grid row       |
| Sender       | `[data-testid="thread-row__sender"]`                  |
| Opened email | `[data-testid="conversation"]`, fallback main article |

> Superhuman активно меняет DOM. Selector regressions проверяются adapter
> fixtures и manual live-client QA. Hawk не получает selector-miss telemetry:
> его единственная роль в extension — optional crash reports после opt-in.

### Yahoo Mail (mail.yahoo.com)

| Цель         | Selector                                                                |
| ------------ | ----------------------------------------------------------------------- |
| Inbox row    | `[data-test-id="message-list-item"]`                                    |
| Sender       | `[data-test-id="message-list-item-from-name"]`, fallback `[data-email]` |
| Opened email | `[data-test-id="message-view-body"]`, fallback message article          |

### ProtonMail (mail.proton.me)

| Цель         | Selector                                                            |
| ------------ | ------------------------------------------------------------------- |
| Inbox row    | `[data-shortcut-target="item-container"]`                           |
| Sender       | `[data-testid="message-row:sender"]` / `message-row:sender-address` |
| Opened email | `[data-testid="message-view"]`, fallback message container          |

## 5. Link unwrapping patterns

`src/core/linkUnwrapper.ts` contains a fixed local pattern table. It never
makes `HEAD`, `GET`, or redirect-resolution requests.

| Representative pattern                  | Current local result                                                                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `*.list-manage.com/track/click*`        | recognized Mailchimp redirect; pass-through because the destination is opaque                                       |
| `*.mandrillapp.com/track/click/*`       | decodes only the vendor-defined fixed base64 destination slot; ambiguous extra destinations stay opaque             |
| `links.email-postman.com/c/*`           | decodes only the fixed base64 destination slot; it never tail-scans attacker-controlled suffixes                    |
| `t.co/*`                                | not classified as an email tracker; a generic shortener alone is not tracking evidence                              |
| `*.activehosted.com/lt.php*` / `track*` | recognized ActiveCampaign redirect; pass-through                                                                    |
| `*.hubspotemail.net/CL0/*`              | decodes the fixed CL0 destination slot; extra path/query/fragment destinations make the link opaque                 |
| `*.hubspot.com/e?u=*`                   | decodes a base64 `u` parameter when it is a valid HTTP(S) URL                                                       |
| `api.outreach.io/click?u=*`             | accepts a valid plain HTTP(S) `u` parameter                                                                         |
| `r.yahoo.com/*/RU=.../RK=*`             | recognizes only the structured Yahoo redirect path; decodes a valid HTTP(S) destination, otherwise pass-through     |
| `wl.spotify.com/ss/c/*`                 | recognized branded Spotify redirect; safe pass-through because the destination is opaque                            |
| `l.engage.canva.com/ss/c/*`             | recognized branded Canva redirect; safe pass-through because the destination is opaque                              |
| `links.wellfound.com/s/c/*`             | recognized branded Wellfound redirect; safe pass-through because the destination is opaque                          |
| `links.chess.com/uni/ls/click*`         | recognized branded Chess.com redirect; safe pass-through because the destination is opaque                          |
| `go.<arbitrary>.com/e/er*`              | not attributed to Marketo without an independently evidenced exact host; a vanity-CNAME shape alone is insufficient |
| `link.<brand>/e/c/tk1/<opaque-token>`   | warning-only structural fallback when independent host, route, length, character-set, and entropy gates pass        |

`unwrapUrl()` returns mode `param`, `base64-path`, or `pass-through`, plus
recognition `known`, `heuristic`, or `none`. Exact known patterns always win.
When local decoding succeeds, the warning can offer that direct destination.
Path-based decoders read only their vendor-specific destination slot. If a
suffix, query value, or fragment contains another possible HTTP(S)
destination, decoding fails closed and the original redirect remains behind
the warning.
For known opaque redirects the destination remains hidden and the UI offers an
explicit continuation through the tracked link rather than a fictitious
direct action.

The generic fallback is deliberately warning-only. It requires a supported
HTTPS URL shape with independent tracking-like host and route signals plus a
long high-entropy final token, while excluding auth, reset, invite,
unsubscribe, download/static routes, embedded destinations, credentials,
ports, IP/localhost, fragments, and malformed paths. It does not assign a
vendor and does not create a confirmed link event or increase report KPIs.
Known link events record that a recognized redirect is present, not that the
user clicked it, and persist only the redirect origin.

## 6. Polar — payments + license validation

**Docs:** https://polar.sh/docs/api

`https://api.polar.sh/*`, `https://auth.mailshade.org/*`, and
`https://mailshade.org/*` are optional host permissions. Direct license
activation requests Polar only, portal access requests Mailshade auth only,
and explicit checkout start requests all three origins because completion uses
the first-party success bridge and then validates the issued license. Refusal
keeps Free features intact. No paid origin is a required install-time host
permission.

### Products в Polar dashboard

1. **Mailshade Founders Lifetime** — $19, limit 1000 quantity
2. **Mailshade Lifetime** — $59
3. **Mailshade Annual** — $29
4. **Mailshade Monthly** — $3.99 recurring

### License key validation

Покупка из расширения идет через `auth.mailshade.org/billing/checkout`: расширение генерирует локальный одноразовый `activationToken`, backend создает Polar Checkout и кладет этот token в metadata. Перед созданием checkout user gesture запрашивает три optional origins и background регистрирует narrow runtime bridge только на `mailshade.org/upgrade-success*`. Success page получает только `checkout_id`; bridge отправляет его в extension, а extension добавляет локальный `activationToken` для запроса `auth.mailshade.org/billing/activate`, получает выданный license key и активирует Pro автоматически. Revoke `https://mailshade.org/*` снимает регистрацию bridge. Если расширение не установлено, grant/bridge отсутствует или покупка была начата с публичного сайта без локального token, fallback остается прежним: взять license key из Polar receipt / customer portal и вставить его в Mailshade Options → Upgrade.

```ts
// src/core/licensing.ts
const POLAR_API = 'https://api.polar.sh/v1';

export async function validateLicense(key: string): Promise<License | null> {
  const r = await fetch(`${POLAR_API}/customer-portal/license-keys/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, organization_id: env.POLAR_ORG_ID }),
  });
  if (!r.ok) return null;
  const data = await r.json();
  return {
    key,
    productId: data.product_id,
    activatedAt: Date.now(),
    expiresAt: data.expires_at ? new Date(data.expires_at).getTime() : null,
    isLifetime: !data.expires_at,
  };
}
```

### Cached validation

- При первой активации — validate, save в `chrome.storage.local`.
- Каждые 24 часа — re-validate (если ошибка сети — продолжаем работать в кеш-режиме до 7 дней).
- При revoke (refund) — Polar webhook отправит signal, который мы получаем через периодический re-check.

### Webhook handler

Для tracking founder quota (1000 max) и сразу деактивации после refund:

- **Endpoint:** Namecheap VPS на `https://auth.mailshade.org/polar/webhook` (тот же паттерн, что у Tabwell — `auth.tabwell.org/polar/webhook`; см. `vps-deploy` playbook).
- **Events:** `subscription.created`, `subscription.canceled`, `order.refunded`.
- Webhook-handler увеличивает founder counter в персистентном store, либо отмечает license как revoked.

### Refund flow

User просит refund через email → support помечает в Polar → webhook → наш VPS webhook-handler инвалидирует license → следующий 24h check у пользователя → extension переходит на Free tier с graceful UX («Subscription canceled. You're on Free tier now.»).

## 7. Hawk — optional crash reports

Hawk is disabled by default. Production constructs the SDK only after
`settings.telemetryEnabled === true`; a storage listener applies later opt-in
changes, and `beforeSend` returns `false` after opt-out even if an SDK instance
already exists.

Console tracking and automatic breadcrumbs are disabled. Before a report is
sent, a recursive filter masks URL-, email-, Polar-token-, and license-shaped
strings in nested fields. Reports use one shared product-level
`user.id = 'mailshade-crash-report'`, not a persistent installation id. This
reduces linkability but is not an anonymity guarantee: Hawk can still receive
ordinary network metadata such as source IP, plus error/stack, release, scope,
browser user agent, and window dimensions.

## 8. Tracker DB updates

Текущий контракт — bundled-only: vendor map и pixel/link templates меняются
только вместе с extension release. Runtime network fetch для tracker DB
отсутствует. `updateDynamicRules` используется не для remote feed, а чтобы
локально клонировать bundled pixel templates с origins enabled clients и
создать tracker-domain allow rules из synced settings.

Remote feed не является заявленной или запланированной функцией.

## 9. Сводка API

| API                          | Тип      | Используем                                                       | Min Chrome |
| ---------------------------- | -------- | ---------------------------------------------------------------- | ---------- |
| chrome.declarativeNetRequest | native   | block engine                                                     | 84         |
| chrome.tabs                  | native   | exact-tab health probe and guarded reload recovery               | все        |
| chrome.scripting             | native   | persistent inbox registration + optional checkout-success bridge | 88         |
| chrome.storage               | native   | settings/license                                                 | все        |
| chrome.permissions           | native   | runtime grants for enabled webmail and paid endpoints            | все        |
| chrome.alarms                | native   | license re-check                                                 | все        |
| chrome.contextMenus          | native   | right-click sender mute / strict-scan controls                   | все        |
| IndexedDB (Dexie)            | browser  | local detected-tracker event history                             | все        |
| Polar API                    | external | license validation                                               | n/a        |
| `auth.mailshade.org`         | external | optional checkout activation, portal, webhook + founder quota    | n/a        |
| Hawk                         | external | optional filtered crash reports after explicit opt-in            | n/a        |

## Источники

- [chrome.declarativeNetRequest](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest)
- [DNR — Performance and limits](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#performance)
- [EasyPrivacy list](https://easylist.to/easylist/easyprivacy.txt)
- [Trocker open source repo](https://github.com/AminSadeghi/Trocker)
- [Ugly Email open source repo](https://github.com/sonnylazuardi/ugly-email)
- [Gblock article — Gmail proxy evasion](https://www.gblock.app/articles/email-tracking-pixels-2026-gmail-proxy)
- [Polar API docs](https://polar.sh/docs/api)
- [Polar webhooks](https://polar.sh/docs/api/webhooks)
