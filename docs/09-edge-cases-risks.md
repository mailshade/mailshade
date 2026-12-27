# Edge cases и риски

> Список реальных сценариев. Конкурентные факты сверяются с датированным
> анализом в `docs/06-competitor-analysis.md`; старые claims вроде «Ugly Email
> warning-only» и неподтверждённых PixelBlock MV3 failures не используются.

## 1. Edge cases работы с mail-клиентами

### 1.1 Gmail proxy (Google CDN для images)

**Сценарий:** Gmail может представить image как
`https://ci*.googleusercontent.com/(proxy|meips)/<token>#<original URL>`.
Tracker pixel тогда загружается через Google, а не напрямую с исходного host.

**Текущее поведение:** когда Gmail включён и его optional host permission
выдан, Mailshade создаёт узкие dynamic DNR rules для этого формата. Rule требует
image request к `googleusercontent.com` с initiator `mail.google.com` и
блокирует proxy только тогда, когда URL после `#` совпадает с конкретным
reviewed tracker endpoint. Real-Chromium E2E на неизменённом production build
подтверждает, что такой request отменяется до network route, а обычный Gmail
proxy image и benign sibling path на том же vendor host продолжают загружаться.

Это не универсальный обход любого Gmail proxy: opaque/изменённые форматы без
исходного URL в fragment остаются вне этого правила. Блокировка доказывает
отсутствие receiver-side proxy request из открытой страницы, но не делает
утверждений о возможном предварительном cache fetch со стороны Gmail. DOM
event по-прежнему означает local detection, а не production DNR-match callback.

### 1.2 DOM-структура mail-клиента меняется

**Сценарий:** Gmail выкатывает редизайн → наши selectors ломаются → eye-icon не вставляется.

**Поведение:**

- Adapter fixtures покрывают known DOM variants и message attribution.
- Signed-in manual live-client matrix перед store release ловит изменения,
  которые fixtures не моделируют.
- Hawk не получает selector-miss telemetry; после явного opt-in он используется
  только для filtered runtime crash reports.
- Адаптеры в `src/content/clients/*.adapter.ts` изолированы, поэтому regression
  можно исправить per client.

### 1.3 Superhuman heavy re-rendering

**Сценарий:** Superhuman использует React с heavy virtual DOM — DOM меняется каждые 100ms.

**Поведение:** scoped `MutationObserver` следит за Superhuman grid,
reconciliation debounce равен 250 ms, дополнительно работает 5-second poll.
Shared page/frame lifecycle sentinel не допускает вторую активную
инициализацию bundle; reconciliation обновляет или удаляет существующие
Mailshade widgets вместо дублирования.

### 1.4 Outlook 365 and Proton Mail — message iframes

**Сценарий:** Outlook 365 и Proton Mail рендерят email body внутри связанных с mail origin `about:`/opaque `<iframe sandbox="...">`. Main-frame listener может обнаружить такой DOM уже после того, как provider зарегистрировал свой click handler.

**Поведение:** persistent runtime-регистрации Outlook/OWA и Proton Mail включают `allFrames: true` + `matchOriginAsFallback: true`. В `chrome.scripting.RegisteredContentScript` нет отдельного `matchAboutBlank`; `matchOriginAsFallback` покрывает `about:`, `data:`, `blob:` и `filesystem:`-фреймы и заменяет более узкий about-blank режим. Поэтому scoped capture interceptor запускается в message frame на `document_start` и отменяет tracker navigation до provider handler. Child runtime не создаёт вторую attribution/UI reconciliation; warning рендерится в same-origin top document и не обрезается границами message iframe. Opaque destination остаётся fail-closed до явного решения пользователя. Catch-up не исполняет bundle поздно: после регистрации он один раз перезагружает missing-runtime tab, поэтому Chrome применяет ту же registration к matching/related frames. Page-side lifecycle sentinel гарантирует одну активную инициализацию bundle на frame/document. Отдельное `webNavigation` permission не требуется.

### 1.5 Пользователь в нескольких mail-клиентах одновременно

**Сценарий:** Gmail + Outlook + Superhuman открыты в разных вкладках. Все три имеют permissions.

**Поведение:** каждый content script изолирован per-tab, а event несёт свой
`client` и numeric `tabId`. Background deduplication защищает IndexedDB от
повторной вставки одного deterministic event id при пересекающихся scans.

### 1.6 Mail-клиент grouping писем (Gmail conversation threads)

**Сценарий:** Gmail группирует несколько писем в один thread. 5 писем = 5 разных tracker'ов от разных sender'ов.

**Поведение:** каждый найденный opened-message root сканируется отдельно.
Detection связывается только с opaque `messageId`/`threadId`, который реально
выставил provider. Inbox eye появляется только при точном совпадении такого
контекста; sender fallback не используется.

### 1.7 Reply / forward email с inline embedded original

**Сценарий:** в reply содержится original message с tracking pixel.

**Поведение:** request к reviewed tracker endpoint всё ещё может быть
network-blocked, а DOM scan может зарегистрировать detection. Отдельная
атрибуция original sender
возможна только если webmail exposes его sender/context metadata; Mailshade не
угадывает её из quoted body text.

### 1.8 ProtonMail blocks images by default

**Сценарий:** ProtonMail имеет built-in privacy — блокирует все images by default, требуя click «Load images».

**Поведение:** пока image request не создан, DNR нечего блокировать. После
«Load images» request к reviewed tracker endpoint блокируется, если Chrome
видит enabled Proton Mail origin как initiator; content script независимо
выполняет local detection/attribution. Для proxied/rewritten resources не
заявляется универсальный network block.

## 2. Edge cases declarativeNetRequest

### 2.1 Рост базы правил

**Сценарий:** curated список со временем вырастает и приближается к лимитам MV3 либо начинает давать false positives.

**Поведение:**

- Текущий public tracker protection intentionally ограничен reviewed generated
  catalog; количество правил не является quality gate.
- Новые правила добавляются только с pinned provenance, source-derived probe, paired benign control для multipurpose host и Chrome fixture; доставляются через Chrome Web Store release.
- Dynamic/remote rule feed отсутствует и не запланирован; product claims
  ограничены bundled rules из подписанного extension release.
- Shield candidate отдельно содержит 2 275 tracker-excluded ad domains в каждом
  из шести client-scoped static rulesets (13 650 rules при включении всех шести).
  Его pinned source, generated hashes и packed-manifest contract проверяются до
  release; runtime не загружает удалённые фильтры.

### 2.2 Rule conflict с другим расширением

**Сценарий:** пользователь установил uBlock Origin + Mailshade. Обе используют DNR.

**Поведение:** Chrome объединяет rules разных extensions. Known request может
быть заблокирован любым из них. Mailshade report не зависит от DNR feedback:
content script локально детектирует rendered resource и связывает его с
message context. Поэтому report — журнал detections, а не атрибуция того,
какое расширение выполнило network block.

### 2.3 Нет production DNR-match callback

**Сценарий:** packed extension не может строить user-facing history из
debug-only DNR feedback.

**Поведение:** production attribution всегда идёт через content-side DOM scan
и `event:report`. DNR network blocking и local detection проверяются в E2E как
две отдельные обязанности.

### 2.4 Rule misfire (false positive)

**Сценарий:** legit image на subdomain совпадает с tracker pattern.

**Поведение:**

- Path-aware URL filters с explicit separator boundary; например,
  `||list-manage.com/track/open.php^` не захватывает обычные assets или
  sibling-paths.
- Dynamic rules ограничены origins enabled/granted mail clients.
- Tracker domain whitelist создаёт higher-priority dynamic allow rule и также
  исключает local detection/link warning для этого domain.
- Новые bundled rules требуют fixtures/tests и ship только с extension release;
  автоматической Hawk telemetry о false positives нет.

### 2.5 Shield candidate: блокировка рекламы и видимый provider UI

**Сценарий:** пользователь включает Shield, но рекламная строка остаётся в
inbox либо shared ad domain обслуживает нужный webmail resource.

**Поведение и границы:**

- `adBlockingMode` принимает только `off | webmail` и по умолчанию равен
  `off`. Shield не включается вслед за tracker protection автоматически.
- Один из шести static rulesets активируется только при совпадении трёх условий:
  режим `webmail`, enabled client intent и живой optional host grant текущего
  browser profile. Потеря intent или grant выключает соответствующий ruleset.
- Все 2 275 rules каждого ruleset ограничены client `initiatorDomains` и не
  включают `main_frame`. Shield не блокирует top-level navigation и не работает
  на других сайтах.
- Ошибка permission lookup или DNR update переводит Shield в fail-open:
  background best-effort отключает только Shield-owned rulesets. Основная
  tracker protection синхронизируется независимо и не выключается из-за этой
  ошибки.
- Peter Lowe snapshot запрошен с `notrackers=1`, поэтому ad corpus не подменяет
  reviewed tracker catalog. Domain-level ad rule всё равно может затронуть
  legitimate resource; default-off и точный initiator scope уменьшают,
  но не устраняют этот residual breakage risk.
- Cosmetic selectors и удаление provider-native first-party ad rows намеренно
  на HOLD до воспроизводимых live-client fixtures. Network block не обещает,
  что провайдер уберёт строку, label или пустой placeholder из DOM.

### 2.6 Unknown pixel: URL shape, DOM size и уже начавшийся request

**Сценарий:** неизвестный `open.gif?id=…` может быть tracking pixel 1×1 либо
легитимным изображением 320×180; provider proxy мог забрать original URL ещё до
открытия письма.

**Поведение и границы:**

- Default/migration — `unknownPixelAction = detect-only`. Ни `strict`, ни sender
  strict-scan, ни Shield ad mode автоматически не включают действие.
- URL-only DNR rule запрещён: DNR не видит rendered dimensions и заблокировал бы
  paired large benign control.
- DOM action требует одновременно opened-message root, parsed не-muted sender,
  не-whitelisted domain, direct external HTTP(S), explicit ≤2×2/hidden и
  tracker path + непустой recipient/campaign query key. Любой missing signal
  оставляет изображение неизменённым.
- Gmail/provider proxy, same-origin/data/blob/cid, inbox row, spacer, large
  exact-shape control, lookalike/userinfo URL и strict-only match не
  action-eligible.
- Original `src/srcset/<picture source>` хранится только в WeakMap. DOM marker
  boolean и не содержит URL/token. Teardown/revoke не восстанавливает original
  автоматически; иначе отключение защиты само инициировало бы запрос.
- Provider reuse того же `<img>` пересматривается: новый high-confidence source
  нейтрализуется заново, новый benign source снимает old record/marker и не
  наследует ложный outcome.
- Base detection сначала применяет objective single-owner partition: точный
  opened/direct/high-confidence shape уступается dedicated runtime даже пока
  sender header ещё монтируется. Dedicated runtime отдельно требует parsed
  non-allowlisted sender непосредственно перед mutation. Row, proxy, known и
  остальные incomplete observations остаются base-owned; навсегда unresolved
  sender даёт допустимый missing-detection residual, а не две persisted rows.
  Action runtime отправляет один origin-only event после успешной mutation и
  ограниченно повторяет его с тем же opaque WeakMap id. Если dedicated runtime
  вообще не стартовал, такой candidate может отсутствовать в suspected history,
  но ложный action outcome не создаётся; registration health и packed E2E
  являются release gates для этого availability residual.
- History сохраняет `heuristic-pixel / suspected` и различает `detected` от
  `dom-neutralized`; suspected не входит в confirmed KPI. MutationObserver не
  является доказательством receiver hit = 0, поэтому network-block claim
  остаётся HOLD.

## 3. Edge cases link unwrapping

### 3.1 Resolved URL уходит на phishing

**Сценарий:** real URL за tracking redirect ведёт на malicious site.

**Поведение:** мы показываем real URL в modal, user сам решает. Мы не делаем safe-browsing check (не наш scope, есть Google Safe Browsing на уровне Chrome).

### 3.2 Tracking link с required parameters

**Сценарий:** unsubscribe ссылка проходит через tracking, но если её strip — unsubscribe не сработает.

**Текущее поведение:** отдельного automatic unsubscribe bypass нет.
Recognized redirect проходит через тот же warning. Пользователь может открыть
original URL или добавить tracker domain в whitelist. Modifier/middle-click
тоже сначала остаётся локальным и получает тот же warning; `click` + `auxclick`
от одного middle gesture оба отменяются, но создают только один modal. Исходный
или прямой переход выполняется лишь после явного выбора.

### 3.3 Many link trackers в одном письме

**Сценарий:** marketing email с 30 ссылками, все через tracker.

**Поведение:** модал показываем только на click — не bombing user upfront. Click → modal → user choice.

### 3.4 Opaque redirect нельзя раскрыть локально

**Сценарий:** destination отсутствует в readable query/path (например,
Mailchimp opaque ids или `t.co`).

**Поведение:** link unwrapper не делает network request и возвращает
`pass-through`: direct и original destination совпадают с recognized tracker
URL. UI предупреждает, но не утверждает, что opaque redirect раскрыт.

## 4. Edge cases UX

### 4.1 Heavy email user (1000+ trackers per week)

**Текущее поведение:** report query возвращает максимум 50 recent rows; top
sender table ограничен 10 строками на Free и 30 на active trial/Pro. Отдельной
virtualization/pagination реализации нет.

### 4.2 Empty state — ни одного detected tracker event

**Поведение:** «All clear today» с зелёным glow, last detection time → social proof «Mailshade is watching».

### 4.3 Trial expiry в середине work

**Поведение:** non-intrusive banner в popup, не блокируем core functionality. Free tier downgrade — лимит на report history (7 дней), но pixels продолжают блокироваться.

### 4.4 Newly installed, нет events ещё

**Поведение:** Onboarding шаг 4 — «Открой Gmail, мы должны зарегистрировать первый event». Toast с подтверждением «Connected to Gmail. Open an email to test.»

## 5. Edge cases storage

### 5.1 IndexedDB переполнение (>500MB events за год для heavy user)

**Поведение:**

- Free: auto-purge >7 days.
- Active trial/Pro: application-level age cutoff отсутствует; доступен весь
  surviving local history.
- JSON export и explicit clear actions доступны в Privacy settings. Отдельного
  storage-quota banner сейчас нет, поэтому browser quota остаётся residual risk.

### 5.2 Corrupted IndexedDB

**Текущее поведение:** automatic salvage/recovery dialog не реализован. Dexie
operation fails; если Options остаётся доступным, user может вызвать Clear all
data. Corruption recovery остаётся manual-QA/residual risk.

### 5.3 chrome.storage.sync переполнен (>100KB settings)

**Текущее поведение:** настройки и lists пишутся в `chrome.storage.sync`;
automatic fallback в local storage не реализован. Sync quota error должен быть
видимым write failure, а не silently split storage contract. Large-list limits
остаются отдельной product/QA задачей.

## 6. Privacy / Безопасность

### 6.1 Mail-клиент видит наши content-script изменения?

**Сценарий:** Gmail JS может видеть наши `mailshade-eye` элементы.

**Поведение:** да, inserted elements находятся в page DOM. Текущая реализация
использует namespaced classes/data attributes и не обещает Shadow DOM.

### 6.2 Утечка emails в Hawk.so

**Поведение:** crash reporting off by default. После explicit opt-in
`beforeSend` рекурсивно маскирует URL-, email-, Polar-token- и license-shaped
strings. Console capture и automatic breadcrumbs выключены. Filtering снижает
риск accidental exposure, но не является обещанием анонимности. Hawk получает
shared product-level id, а не generated persistent per-install id.

### 6.3 License key утечка в logs

**Поведение:** paid flows не log license key или response body. Shared logger
маскирует `polar_*` API-token patterns; Hawk `beforeSend` отдельно маскирует
license-shaped values. Complete JSON privacy export намеренно включает local
license state и поэтому не считается sanitized diagnostic log.

### 6.4 Pegasus scenario: malicious update

**Поведение:** release workflow собирает extension archive и corresponding
AGPL source archive из одного immutable tag и публикует SHA-256 checksums.
Release source находится на `https://mailshade.org/source/`. Это обеспечивает
повторяемый source-to-artifact pipeline; утверждать независимое совпадение с
CWS binary можно только после отдельной проверки downloaded store package.

## 7. Юридические нюансы

### 7.1 Trademark на названия mail-клиентов

**Сценарий:** «Mailshade для Gmail, Outlook, Superhuman» — употребляем их trademarks.

**Поведение:** nominative fair use — разрешено указывать имена для compatibility. Не используем их логотипы в UI (только в onboarding для recognition).

### 7.2 Privacy Policy

- Inbox tracker events and sender statistics remain in local IndexedDB;
  readable URL persistence is origin-only.
- Settings and user-created lists use Chrome Sync and can be synced by Chrome.
- Polar / `auth.mailshade.org` receive only optional paid-flow fields; auth
  uses request IP for rate limiting and sends buyer IP to Polar at checkout.
- `https://mailshade.org/*` is an optional checkout-time grant, not install-time
  site access. Background registers the bridge only for `/upgrade-success*`
  while that grant exists and removes it on revoke.
- Hawk filtered crash reports require explicit opt-in; no anonymity claim.
- Контакт: `privacy@mailshade.org`.

### 7.3 Chrome Web Store Single Purpose

Текущее публичное единое назначение — block known email tracking pixels, warn
on recognized tracking redirects и показывать local report о detected
trackers. Report dashboard — presentation тех же local events, не отдельная
purpose.

Для следующего release candidate Mailshade Shield остаётся внутри той же узкой
webmail-protection purpose: по отдельному opt-in он блокирует известные
ad-server domains только на тех же supported inbox origins. Он не является
general-purpose browser ad blocker, не работает на произвольных сайтах и не
добавляет permissions. CWS Single purpose и detailed description можно менять
под Shield только одновременно с exact package, который содержит эту функцию;
source candidate не является доказательством публикации.

### 7.4 «Block» vs «Show but don't load»

Known pixel requests блокируются DNR только для enabled/granted client origins.
Content script также добавляет indicators/warnings в rendered UI и локально
детектирует resources, которые не обязательно совпали с DNR rule. Store copy
должен различать «blocked known request» и «detected tracker».

## 8. Бизнес-риски

### 8.1 Google встраивает Mailshade-like фичу в Gmail

**Вероятность:** средняя. Gmail уже proxирует images.

**Митигация:** наш differentiator — **multi-client** (Outlook, Superhuman, Yahoo, ProtonMail) + **dashboard reporting**. Google не сделает analytics dashboard по приватности.

### 8.2 Apple MPP-стиль на Chrome side?

**Вероятность:** низкая (Google зарабатывает на ad tech, отключение tracking противоречит модели).

### 8.3 Маленькая категория = маленький рынок

**Реальность:** категория заметно уже массовых utility extensions, но current
user counts и ratings нестабильны и не используются как product-quality
evidence. Paid willingness и ARPU проверяются отдельно через реальные
conversion/retention данные.

### 8.4 Конкуренция с встроенным Superhuman block

**Сценарий:** Superhuman делает свой block default ON и встроит analytics.

**Митигация:** Superhuman не покрывает other clients, не делает cross-client report. Наша позиция «one extension for all your email» остаётся уникальной.

## 9. Проверяемые отличия, а не claims за конкурентов

| Измерение           | Mailshade contract                                          | Нужное comparative evidence                        |
| ------------------- | ----------------------------------------------------------- | -------------------------------------------------- |
| Webmail scope       | Шесть отдельно opted-in origins и dedicated adapters        | Полный client matrix в clean profiles              |
| Pixel block         | Reviewed path-aware DNR catalog                             | Tracker reached/blocked + paired benign controls   |
| Links               | Direct/original choice для known patterns; trusted gestures | Original tracker absent и destination observed     |
| Reporting           | Per-message indicator, local sender history, JSON/CSV paths | Screenshot/DOM/export artifacts exact tested build |
| Permissions         | Нет install-time inbox host access; grant per client        | Exact manifest + runtime permission snapshot       |
| Privacy             | Origin-only event storage; no product analytics             | Sanitized page/extension/SW egress capture         |
| Source auditability | Available versioned AGPL archives + rule provenance         | Exact package/source/tree hashes in run manifest   |

Ugly Email и PixelBlock остаются сильными Gmail references; Trocker и hybrid
Email Tracker + Pixelblock — прямые multi-webmail candidates. Gblock, Klopio и
cloudHQ также входят в market overview. Ни один competitor gap не считается
доказанным только по feature table или store copy.

## 10. Что НЕ решаем сейчас

- ❌ Tracking pixels в desktop email клиентах (Outlook desktop, Apple Mail, Thunderbird) — не имеем browser context.
- ❌ Mobile mail apps — нет content script доступа.
- ❌ Email signature analysis.
- ❌ Phishing detection (Google Safe Browsing already).
- ❌ Spam filtering.
- ❌ Outgoing email obfuscation (это другая категория).
