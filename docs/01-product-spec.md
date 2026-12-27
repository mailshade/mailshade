# Product Specification — Mailshade

**Версия:** 0.1 (MVP plan)
**Дата:** май 2026
**Статус:** ТЗ для разработки

> Все данные о конкурентах в этом документе — из открытых источников Chrome Web Store, chrome-stats.com, GitHub-репозиториев, gblock.app/articles, обзоров. Детально — [06-competitor-analysis.md](06-competitor-analysis.md).

## 1. Концепция в одном предложении

> Universal email tracker blocker для Gmail + Outlook (web/365) + Superhuman + Yahoo + ProtonMail с **красивым reporting'ом** «кто пытался тебя отследить, когда, как часто» — категория, где лидеры покрывают только Gmail и не делают analytics dashboard.

## 2. Проблема

Из реальных недостатков конкурентов (см. [06-competitor-analysis.md](06-competitor-analysis.md)):

1. **Ugly Email** (50K+ users, 4.5★, open source) — Gmail only, не обновлялся годами, «warning system», не блокирует link tracking.
2. **PixelBlock** (low / 4.8★) — Gmail only, MV3 transition issues, инконсистентная поддержка.
3. **Trocker** (low / 4.7★) — близкий competitor (Gmail+Outlook+Yahoo), но не Superhuman, базовый UI без analytics.
4. **Gblock** (low / paid) — Gmail only, классный IP-proxy в Pro.
5. **Email Tracker + Pixelblock** (~100K) — multi-client, но они **сами трекают пользователя** = confusing positioning, 4.0★ low rating.

**Никто не делает beautiful reporting** — все показывают только icon или count. Это та фича, которую запрашивает privacy-aware аудитория: «покажи мне таблицу — кто меня трекал, как часто, последние трекеры в моих письмах».

## 3. Целевая аудитория

### Primary persona: «Privacy-conscious knowledge worker»

- 25–45 лет, dev/PM/designer/marketer/HR.
- Получает 50-200 email в день, понимает что в письмах есть pixels.
- Использует Gmail (web) или Outlook 365 (web) или Superhuman.
- Не любит «фильтры доверия» по умолчанию, ценит трансперентность и dashboards.
- Готов заплатить $3-5/мес за решение с reporting'ом + IP-hiding.

### Secondary persona: «Sales / customer-success professional»

- Получает много automated marketing emails (sequences, drip campaigns).
- Хочет видеть отчёт «кто из senders'ов меня агрессивно отслеживает» → чтобы либо unsubscribe, либо начать with care.

### Tertiary: «Open-source enthusiast / journalist / activist»

- Не доверяет closed-source privacy tools (PixelBlock, Gblock).
- Должен иметь возможность audit codebase.
- Реддит /r/privacy, /r/selfhosted, /r/degoogle.

### Размер рынка

- Ugly Email 50K + Email Tracker+ 100K + Trocker 30K + PixelBlock 20K + Gblock 10K + Tracker Blocker (small) = **~210K активных пользователей в категории**.
- Меньше чем Tabwell (5M) и Kliplet (2M), но **paid willingness намного выше** — privacy-aware аудитория готова платить.
- Реалистичная цель года 1: **15 000 установок**, trial→Pro конверсия 10-15% (выше чем у tabwell за счёт privacy ниши) = $5–7K MRR при $3.99/мес.

## 4. Цели и не-цели

### Цели MVP (4 недели)

- **Multi-client coverage**: Gmail, Outlook (web), Office 365 (web), Superhuman (web), Yahoo Mail (web), ProtonMail (web).
- **Block tracking pixels** через `chrome.declarativeNetRequest` (network-level, MV3-native).
- **Block tracking links** (link rewriting / unwrapping) — multi-domain blocklist (Mailchimp, SendGrid, ConvertKit, ActiveCampaign, HubSpot, Mailgun, Postmark, Salesforce, etc.).
- **In-page indicator** (red eye / shield icon) рядом с письмом / sender'ом, в котором найден tracker.
- **Beautiful dashboard report**: charts, sender table, trends, last-7-days breakdown.
- 14-day Pro trial → free tier (последние 7 дней report'ов) или Pro.
- MV3-native, минимальные permissions (declarativeNetRequest, activeTab, scripting на конкретные mail-домены).
- Локализация EN + RU.

### Цели фазы 2 (после MVP)

- **Mailshade Shield (candidate следующего release):** отдельная opt-in
  network-only блокировка рекламных доменов только внутри включённых webmail.
  Настройка `adBlockingMode` принимает `off | webmail` и по умолчанию равна
  `off`.
- **Unknown-pixel action (candidate следующего release):** отдельный opt-in
  `unknownPixelAction: detect-only | neutralize-high-confidence`. Default и
  миграция сохраняют `detect-only`; действие применяется только к прямому
  изображению в открытом письме при одновременных strongest URL + tiny/hidden
  сигналах. Provider proxies остаются detection-only.
- **IP-hiding proxy** для clicks (Pro feature, конкурируем с Gblock).
- Weekly digest по email — список топ-10 «кто трекал» за неделю.
- Sender-level block list (полный игнор всех писем от X).
- Custom block rules (regex по URL).
- Mobile (iOS Safari extension).
- Integration с ProtonMail Bridge для desktop client coverage.

### Не-цели

- ❌ Не делаем собственный mail-клиент (это область ProtonMail, FastMail).
- ❌ Не блокируем images в целом — только tracking. Обычные картинки в письмах должны грузиться.
- ❌ Не обещаем network-block для произвольного неизвестного 1×1. DNR не видит
  DOM-размер, а MutationObserver может сработать после начала запроса; поэтому
  новый outcome называется `dom-neutralized`, а не `blocked`.
- ❌ Shield candidate не является общебраузерным ad blocker: он не работает
  вне явно включённых webmail и не запрашивает `<all_urls>`.
- ❌ Cosmetic/provider-native ad-row removal пока не входит в Shield candidate.
  Network request может быть заблокирован, но first-party строка или placeholder
  провайдера может остаться видимой.
- ❌ Не делаем mobile app в MVP (iOS extension сложна).
- ❌ Не делаем own email tracking (наша аудитория этого не хочет, см. Email Tracker + Pixelblock fail).

## 5. Проверяемые отличия и цели

Этот раздел не является сравнительным результатом. Наличие функции у
конкурента, широта покрытия, скорость и качество блокировки подтверждаются
только датированными первичными источниками и общей методикой из
`benchmarks/email-tracker-blockers/`.

| Возможность                         | Состояние Mailshade                                                          | Что требуется для сравнительного вывода                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Локальный dashboard по отправителям | Реализован: события, периоды, история, inspectable export                    | UI-артефакт и проверка, что detection не выдан за network block                             |
| Шесть opt-in webmail-интеграций     | Gmail, Outlook.com, Microsoft 365, Superhuman, Yahoo, Proton Mail            | Полная browser-network матрица на каждом заявленном клиенте                                 |
| MV3 DNR endpoint blocking           | Реализован как path-aware динамический ruleset по выданным inbox permissions | Sourced corpus, paired precision controls и receiver-side capture                           |
| Mailshade Shield inbox ad blocking  | Реализован как candidate следующего release; default `off`, network-only     | Signed-package проверка шести client-scoped rulesets и live-client breakage/coverage matrix |
| Unknown-pixel DOM neutralization    | Candidate: отдельный opt-in, direct + high-confidence only; proxy detect-only | Receiver timing, paired tiny/large controls, iframe/runtime и authenticated client matrix   |
| Tracking-link protection            | Реализованы known-pattern bypass/warning и conservative heuristic warning    | Trusted-gesture тесты; automatic tracker reach является hard failure                        |
| Open source                         | Release-matched source под AGPL-3.0-or-later                                 | Package-to-source identity и точная версия публичного релиза                                |
| Data minimization                   | Core detection/history локальны; telemetry выключена по умолчанию            | Manifest review и sanitized page/service-worker egress capture                              |

Trocker, Gblock, Klopio и другие продукты также имеют сильные функции; их нельзя
называть «partial», «dead» или заведомо хуже без свежего воспроизводимого
результата. IP-proxy не входит в текущую поставляемую функциональность
Mailshade и не используется как differentiator.

## 6. Ключевые user stories MVP

1. Как пользователь Gmail / Outlook / Superhuman, я хочу что бы tracking pixels блокировались автоматически без моего участия.
2. Как пользователь, я хочу видеть рядом с письмом «icon если есть tracker» — чтобы понимать, какие отправители активно отслеживают меня.
3. Как пользователь, я хочу открыть dashboard и увидеть **chart по дням** «сколько trackers было заблокировано за последние 30 дней».
4. Как пользователь, я хочу увидеть **table sender'ов с counts**: «HubSpot — 12 emails с trackers; ConvertKit — 8; MailChimp — 5».
5. Как пользователь, я хочу при клике на link в письме видеть **«это link tracker, реальный URL: example.com»** и иметь возможность пройти напрямую.
6. Как пользователь, я хочу заблокировать все письма от конкретного sender'а после понимания, что он агрессивно трекает (Pro фича).
7. Как пользователь, я хочу export CSV всех blocked events за период.
8. Как пользователь, я хочу настройку «не блокировать tracking для этих доменов» (whitelist для важных рассылок).
9. Как пользователь, я хочу проверить permissions, локальное хранилище и перечень сетевых интеграций, чтобы убедиться, что Mailshade не отправляет inbox data на серверы.
10. Как пользователь, я хочу отдельно включить Mailshade Shield только для
    выбранных webmail-клиентов, не меняя основную защиту от email tracking и не
    предоставляя доступ ко всем сайтам.
11. Как пользователь, я хочу отдельно разрешить нейтрализацию наиболее
    уверенных неизвестных пикселей в открытом письме и видеть в истории, было
    ли изображение только обнаружено или DOM-нейтрализовано.

## 7. Объём MVP — четкие границы

### IN

- Manifest V3 для Chrome / Edge / Brave.
- Поддержка 6 mail clients: Gmail, Outlook (live.com), Office 365 (outlook.office.com), Superhuman (mail.superhuman.com), Yahoo Mail (mail.yahoo.com), ProtonMail (mail.proton.me).
- Versioned, source-reviewed `chrome.declarativeNetRequest` endpoint catalog и path-aware vendor map; каждый filter имеет provenance и synthetic positive probe, а multipurpose hosts — paired same-host benign control. Strict mode дополнительно отмечает подозрительные 1×1/hidden pixels, не выдавая heuristic за подтверждённый vendor match или network block. Отдельный default-off action может DOM-нейтрализовать только balanced high-confidence direct candidate; strict-only и proxy matches остаются detect-only.
- Content scripts на каждый mail client — для inserting in-page indicators.
- Link unwrapping (rewrite `t.co/xxx` → real URL).
- Dashboard popup + standalone report page с charts (Recharts).
- Settings page: whitelist senders / domains, choose blocking aggressiveness.
- Trial logic (14 days) + Pro gating (см. §9).
- Sender-level block (Pro).
- JSON export всех локальных данных во всех тарифах; filtered CSV export в Pro.
- Локализация EN + RU.

### OUT (фаза 2+)

- IP-hiding proxy для clicks (отдельный backend, фаза 2).
- Weekly digest по email (требует backend).
- Mobile (iOS Safari).
- ProtonMail Bridge integration (desktop).
- Custom regex block rules.
- Team / family plans.
- AI-anomaly detection («этот sender раньше трекал 1 раз/неделю, теперь 10/день»).

### Mailshade Shield — candidate следующего release

Первый increment реализован в release-candidate source tree, но этот документ
не утверждает, что он уже опубликован в Chrome Web Store.

- `adBlockingMode: 'off' | 'webmail'`; миграция и default сохраняют `off`.
- Шесть packaged static DNR rulesets — по одному для Gmail, Outlook.com,
  Microsoft 365, Superhuman, Yahoo Mail и Proton Mail. Каждый содержит 2 275
  доменов из pinned Peter Lowe snapshot с upstream-параметром
  `notrackers=1`.
- Ruleset конкретного клиента включается только при одновременном наличии
  пользовательского client intent, режима `webmail` и живого optional host
  permission в текущем browser profile.
- Rules не включают `main_frame`, поэтому Shield не блокирует переходы верхней
  вкладки. Дополнительные permissions и remote rule updates не добавлены.
- Shield имеет отдельный fail-open runtime: ошибка проверки permission или
  переключения ad rulesets выключает только Shield-owned rulesets и не
  отключает tracker protection.
- Cosmetic selectors и удаление provider-native first-party ad rows остаются
  на HOLD до воспроизводимых live-client fixtures. Поэтому некоторые рекламные
  строки или пустые placeholders могут оставаться видимыми даже при
  заблокированном matching ad-server request.

### Unknown-pixel DOM action — candidate следующего release

- `unknownPixelAction: 'detect-only' | 'neutralize-high-confidence'`; default и
  миграция — `detect-only`. Настройка независима от `aggressiveness`, sender
  strict-scan и `adBlockingMode`.
- Отдельный persistent `document_start` content script регистрируется только
  при explicit action, enabled client и живом optional host grant.
- Действие допустимо только внутри currently opened message root, при известном
  не-muted sender, не-whitelisted tracker domain, прямом внешнем HTTP(S) URL,
  explicit размере не больше 2×2 либо hidden-сигнале и одновременно
  tracker-like path + непустом recipient/campaign query key.
- Gmail и другие provider proxy deliveries остаются detection-only. Strict-only
  эвристика, inbox row, same-origin/data/blob/cid, неизвестный sender и любой
  неполный набор сигналов fail open без изменения изображения.
- Исходные `src/srcset/<picture source>` живут только в isolated-world WeakMap;
  DOM получает лишь boolean marker. Teardown не восстанавливает URL
  автоматически. History/JSON/CSV различают `detected` и `dom-neutralized`, но
  оба unknown outcomes сохраняют `confidence: suspected` и не входят в
  confirmed KPI.
- MutationObserver не является доказательством предотвращения первого network
  request. Публичный claim ограничен DOM-neutralization, пока receiver-side
  timing test не докажет более сильный результат на exact package.

## 8. Метрики успеха

- **Установки за 90 дней:** 5 000+
- **Активация** (первый blocked tracker замечен в reportе): 80%+
- **Trial → Pro конверсия:** 10–15% (privacy-aware audience).
- **Retention W4 платящих:** 80%+ (sticky utility).
- **ARPU (90 days):** $1.20+
- **Среднее число blocked trackers / user / неделя:** 50+
- **Рейтинг в Chrome Web Store:** 4.7+★ (планка лидеров — PixelBlock 4.8, Trocker 4.7).
- **Время до первого blocked tracker:** < 24 часа после установки (письма с трекерами приходят почти каждому).

## 9. Монетизация — Pro с day one + 14-day trial

> Точно как Kliplet / Tabwell — платный продукт с первого дня. Free tier — это «trial-после-trial», не самостоятельный продукт. Стандартная политика playbook'а.

### Trial — 14 дней full Pro

- Все Pro-features 14 дней без credit card.
- Banner в popup / dashboard: «X days left in trial».
- 3 дня до конца — gentle prompt с founder pricing.
- После trial — auto-downgrade на Free tier.

### Free tier (после trial)

- Блокировка pixels во всех supported clients (наш core differentiator — multi-client coverage остаётся free).
- In-page indicator работает.
- Dashboard report **последние 7 дней** (vs 90 дней на Pro).
- Без sender-level analytics (только simple count).
- Без CSV-export старее 7 дней.
- Без IP-hiding proxy (Pro фаза 2).

Free tier полезен для случайного пользователя, но **heavy privacy user (наш primary persona) увидит рамки и обновится** — особенно ради 90-дневной истории и sender analytics.

### Pro

- **Безлимит** dashboard history (vs 7 дней).
- **Sender-level analytics** с топ-30 трекеров за период.
- **Weekly email digest** (фаза 2 после backend).
- **CSV export** за любой период.
- **Sender block list** (полный игнор писем от X).
- **Custom whitelist rules** (не блокировать tracking для этих рассылок).
- **IP-hiding proxy для clicks** (фаза 2).
- **Priority support** через Discord и email.

### Цены

| Tier                  | Цена                      |
| --------------------- | ------------------------- |
| **Founders Lifetime** | **$19** (первым 1000)     |
| Lifetime              | $59                       |
| Annual                | $29 ($2.42/мес effective) |
| Monthly               | $3.99                     |

**30-day no-questions refund** для всех. **Payment processor: Polar** (см. EXTENSIONS_PLAYBOOK §6).

### Что НЕ за paywall (никогда)

- Core block of tracking pixels — наш differentiator multi-client coverage, free навсегда.
- In-page indicator (eye icon) — core UX.
- Export своих data — GDPR + trust.
- Open-source codebase — AGPL-3.0 forever.

## 10. Принципы продукта

- Receiving-side privacy не смешивается со скрытой sender-side аналитикой.
- Multi-webmail scope доказывается отдельным client fixture, а не количеством
  названий в listing.
- Detection в DOM не выдаётся за network block; сравнительный результат требует
  browser-network evidence.
- Shield network blocking не выдаётся за cosmetic removal: видимая first-party
  ad row может остаться, а её отсутствие не считается доказательством
  network block.
- Core protection, message indicator, data export и release-matched AGPL source
  не зависят от платного тарифа.
- Product analytics выключены; optional crash reporting требует явного opt-in.
- Факты о конкурентах берутся из датированного анализа и общего benchmark, а не
  из устаревших store reviews или неподтверждённых предположений.

## 11. Риски

Детально → [09-edge-cases-risks.md](09-edge-cases-risks.md). Главные:

- Gmail / Outlook меняют DOM-структуру → ломается content script. Митигация:
  versioned selectors с graceful fallback, adapter tests и ручной client smoke.
  Текущий Hawk охватывает только popup/options/report/onboarding UI pages и не
  наблюдает content scripts или background service worker.
- Apple MPP делает open rates бесполезными для senders → они могут переключиться на click tracking, которое мы тоже блокируем (хорошо для нас).
- Permissions review в Chrome Web Store — content script на mail.google.com / outlook.\* / superhuman.com требует обоснования; готовый text в [10-launch-checklist.md](10-launch-checklist.md).
- Конкуренция с встроенным Superhuman toggle — нам нужно явно отстраиваться value-prop'ом (dashboard report).
- Gmail proxy эволюционирует — fragment с исходным endpoint может исчезнуть или
  изменить формат. Митигация: узкие Gmail-only proxy rules, paired benign E2E и
  fail-closed claim для opaque formats.

## 12. Ссылки

- [02-screens-ui.md](02-screens-ui.md)
- [03-design-system.md](03-design-system.md)
- [04-technical-architecture.md](04-technical-architecture.md)
- [05-api-integrations.md](05-api-integrations.md)
- [06-competitor-analysis.md](06-competitor-analysis.md)
- [07-roadmap-4weeks.md](07-roadmap-4weeks.md)
- [08-data-model.md](08-data-model.md)
- [09-edge-cases-risks.md](09-edge-cases-risks.md)
- [10-launch-checklist.md](10-launch-checklist.md)
