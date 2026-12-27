# Roadmap — 4 недели до публикации MVP

> Для 1 fullstack-разработчика (TS/React, опыт MV3 + DNR) + 0.25 дизайнера + 0.25 QA.

**Historical plan.** Mailshade has shipped beyond this implementation roadmap.
Unchecked boxes below describe the original build sequence and must not be
interpreted as current product debt. See [launch-status.md](launch-status.md)
for the live release state.

## Допущения

- Опыт с MV3 + content scripts. Если нет — +5 дней.
- Дизайн-моки готовы ([design/mockups.md](../design/mockups.md)).
- Домен `mailshade.org` куплен на Namecheap.
- GitHub-репо создан.
- Polar account активирован.
- i18n infrastructure (useT, \_locales, ESLint guard) с day 1 (см. EXTENSIONS_PLAYBOOK §7).

## Неделя 1: фундамент + первый working block

### День 1 (Mon)

- [ ] `pnpm create wxt@latest` → React + TS
- [ ] Настройка Tailwind, ESLint (+ jsx-no-literals), Prettier
- [ ] Структура папок [04-technical-architecture.md](04-technical-architecture.md) §3
- [ ] GitHub Actions skeleton

### День 2 (Tue) — i18n с day 1

- [ ] `manifest.json` с DNR + optional_host_permissions ([04-technical-architecture.md](04-technical-architecture.md) §4)
- [ ] Hello-world popup / options / onboarding (рендер React)
- [ ] Background service worker
- [ ] **i18n infrastructure:** `src/utils/i18n.ts` (useT, plural, formatDate), ESLint react/jsx-no-literals активен
- [ ] `_locales/en/messages.json` с базовыми ключами (appName, appDescription, popupTitle)

### День 3 (Wed) — TypeScript types + Dexie

- [ ] Описать типы из [08-data-model.md](08-data-model.md)
- [ ] Dexie schema (`events`, `senderStats`); settings остаются в `chrome.storage.sync`
- [ ] CRUD-функции + unit-тесты

### День 4 (Thu) — DNR engine + tracker DB

- [ ] `core/blockEngine.ts`: загрузка bundled pixel templates и reconciliation client-scoped dynamic block/allow rules
- [ ] Bundled `public/rules/pixels.json` (минимум 100 доменов на старт — Mailchimp, SendGrid, ConvertKit, ActiveCampaign, HubSpot, Mailgun, etc.)
- [ ] `core/trackerDb.ts`: lookup по домену → identify sender
- [ ] Unit-тесты на rule generation

### День 5 (Fri) — событийная регистрация

- [ ] Sync client-scoped dynamic pixel rules после runtime permission grant; до opt-in rules для client origin отсутствуют
- [ ] Content adapters отправляют origin-only detected events через production `event:report`
- [ ] Background deduplicates, пишет Dexie и broadcasts `blockedEvent:new`
- [ ] Smoke test отдельно доказывает network block и persistence через `event:report`

**Веха недели 1:** DNR блокирует known pixels на enabled clients, DOM detections сохраняются в DB.

## Неделя 2: content scripts + UI popup + dashboard

### День 6 (Mon) — Gmail adapter

- [ ] `src/content/clients/gmail.adapter.ts` со всеми selectors
- [ ] `src/entrypoints/content-gmail.ts` — entry script
- [ ] Insert eye icons в inbox rows
- [ ] Insert opened-email banner
- [ ] Все строки через useT()

### День 7 (Tue) — Outlook + Office 365 adapter

- [ ] `outlook.adapter.ts` (один на live.com и office.com)
- [ ] `content-outlook.ts`
- [ ] Тест на реальном Outlook test-аккаунте

### День 8 (Wed) — Superhuman + Yahoo + ProtonMail adapters

- [ ] Superhuman adapter (отдельная сложность — много dynamic re-rendering)
- [ ] Yahoo adapter
- [ ] ProtonMail adapter
- [ ] Все 6 клиентов работают в smoke test

### День 9 (Thu) — Popup UI

- [ ] Popup по [02-screens-ui.md](02-screens-ui.md) §1
- [ ] 3 KPI cards (today blocked / senders / link trackers)
- [ ] Top senders mini-list
- [ ] Дизайн-токены [03-design-system.md](03-design-system.md)
- [ ] Light + dark theme

### День 10 (Fri) — Standalone Report page

- [ ] `entrypoints/report/` — full dashboard
- [ ] KPI cards + Activity chart (Recharts Area)
- [ ] Top senders table
- [ ] Recent activity log
- [ ] Filter bar (date range, client)
- [ ] Export CSV

**Веха недели 2:** все 6 клиентов работают, popup + report dashboard готовы.

## Неделя 3: link unwrapper + onboarding + Polar trial

### День 11 (Mon) — Link unwrapper

- [ ] `core/linkUnwrapper.ts`: 30+ patterns (Mailchimp, Mandrill, t.co, HubSpot, etc.)
- [ ] Link warning modal в content scripts
- [ ] «Open directly» / «Open original» / domain whitelist
- [ ] Unit-тесты на patterns

### День 12 (Tue) — Onboarding flow

- [ ] 4 шага по [02-screens-ui.md](02-screens-ui.md) §6
- [ ] Per-client permissions request через `chrome.permissions.request`
- [ ] First-launch detection
- [ ] Trial activation (set trialEndsAt)

### День 13 (Wed) — Trial logic + Pro gating

- [ ] `core/licensing.ts`: trial tracking + license validation
- [ ] `core/featureGate.ts`: isPro() checks везде
- [ ] Применить gating:
  - Free: report history 7 дней (vs all available retained history для trial/Pro)
  - Free: top 10 senders в таблице (vs 30 Pro)
  - Free: no sender mute / strict-scan controls
  - Tracker-domain allow rules остаются core и доступны всем tiers
- [ ] Trial banner в popup + report

### День 14 (Thu) — Polar integration

- [ ] Polar account: 4 products created (Founders / Lifetime / Annual / Monthly)
- [ ] Settings → Upgrade page с pricing
- [ ] License key input + validation
- [ ] Checkout-time optional `mailshade.org` grant + runtime registration of
      the narrow `/upgrade-success*` bridge; unregister on permission revoke
- [ ] Webhook handler на Namecheap VPS (`auth.mailshade.org/polar/webhook`) для founder quota
- [ ] Test mode: успешная покупка → license activation

### День 15 (Fri) — Options page

- [ ] Settings page full (8 секций из [02-screens-ui.md](02-screens-ui.md) §5)
- [ ] Muted-sender и strict-scan sender lists (Pro)
- [ ] Privacy settings, export, clear data
- [ ] Context menu: right-click sender → mute local detections / force strict scan

**Веха недели 3:** link warning, onboarding, trial + Pro, options.

## Неделя 4: i18n audit + landing + QA + submit

### День 16 (Mon) — i18n + LLM translations

- [ ] Финальный audit: production build без hardcoded JSX strings (jsx-no-literals warnings = 0)
- [ ] `_locales/en` complete, `_locales/ru` параллельно
- [ ] LLM translation pass (Claude/GPT-4o): es, de, fr, pt_BR, ja, zh_CN, it, ko (см. EXTENSIONS_PLAYBOOK §7)
- [ ] Smoke test в `chrome.i18n.getUILanguage() === 'ru'`

### День 17 (Tue) — Polish UI

- [ ] Empty states (all clear, no senders yet, etc)
- [ ] Toasts (tracker detected, link opened directly, whitelisted)
- [ ] Confirmation dialogs
- [ ] Tooltips
- [ ] Loading states для report
- [ ] Native review топ-3 paid markets (DE/JA/ES) через Fiverr

### День 18 (Wed) — Domain stack + landing

- [ ] **Domain stack пояснение:** домен `mailshade.org` куплен у **Namecheap**.
  - DNS на Namecheap (free, default), A-записи `@`/`www`/`auth` → `159.198.66.186`
  - Hosting: **Namecheap VPS** `server1.koviapps.com` (`159.198.66.186`) — static landing + Polar webhook, deploy через `scripts/deploy.sh` (см. `vps-deploy` playbook)
  - Email forwarding в Namecheap (free): hello@, support@, privacy@, security@
  - Polar webhook + license proxy: тот же **Namecheap VPS** (`auth.mailshade.org/polar/webhook`)
- [ ] Лендинг `mailshade.org`: hero + GIF demo (eye icon → detected) + comparison table (vs Ugly Email/PixelBlock/Trocker/Gblock) + pricing section + release-source link (`https://mailshade.org/source/`)
- [ ] Polar webhook-handler на `auth.mailshade.org/polar/webhook` (Namecheap VPS) deploy

### День 19 (Thu) — QA full

- [ ] QA matrix по [04-technical-architecture.md](04-technical-architecture.md) §12 — все 6 клиентов
- [ ] Test scenarios:
  - Установка → onboarding → opt-in Gmail → открытие test inbox → eye icons → click email → banner
  - Link tracker → modal → open directly
  - Trial flow: 14 days → auto-downgrade → upgrade prompt → Polar checkout → license activation → unlock features
  - License revocation (refund test mode)
  - Edge cases: 0 trackers, 1000+ trackers in single email, network offline, slow Gmail load
- [ ] E2E Playwright на 5 ключевых
- [ ] Bug fixes

### День 20 (Fri) — Submit prep

- [ ] Final polish
- [ ] Screenshots Chrome Web Store 1280×800: popup, report dashboard, eye icons в Gmail, link warning modal, onboarding
- [ ] 30-секундное промо-видео
- [ ] Store listing copy:
  - Title and Short description: use the packaged canonical values from
    [CWS-LISTING-PASTE.md](CWS-LISTING-PASTE.md); do not reuse client-brand
    keyword lists from historical drafts.
  - Full desc (16K) с pricing transparency
- [ ] Permissions justification text из
  [permissions-justification.md](permissions-justification.md)
- [ ] Privacy practices declaration

### День 21 (Mon — буфер)

- [ ] Submit в Chrome Web Store
- [ ] Submit в Edge Add-ons
- [ ] Corresponding release source + checksum published at `https://mailshade.org/source/`
- [ ] Активировать Founder $19 lifetime в Polar
- [ ] Лендинг, changelog, comparison page live

**Финальная веха:** Mailshade в Chrome Web Store на review.

## Что НЕ делаем в MVP

- ❌ IP-hiding proxy — не входит в текущий product contract; backend для него не запланирован
- ❌ Weekly email digest — не входит в текущий product contract; backend для него не запланирован
- ❌ Mobile / Safari (фаза 2)
- ❌ ProtonMail Bridge для desktop (фаза 2)
- ❌ AI-anomaly detection
- ❌ Custom regex block rules (фаза 2)
- ❌ Team / family plans

## Free vs Pro в MVP

| Фича                            | Free   | Trial (14 дней) / Pro |
| ------------------------------- | ------ | --------------------- |
| Block pixels во всех 6 клиентах | ✓      | ✓                     |
| In-page eye icon                | ✓      | ✓                     |
| Link warning modal              | ✓      | ✓                     |
| Today summary в popup           | ✓      | ✓                     |
| Report history                  | 7 дней | available history     |
| Top senders в таблице           | 10     | 30                    |
| CSV export                      | ✗      | full                  |
| Strict-scan sender list         | ✗      | ✓                     |
| Muted-sender list               | ✗      | ✓                     |
| Tracker-domain allow rules      | ✓      | ✓                     |

## Контроль рисков

| Риск                                                         | Вероятность   | Митигация                                                                                               |
| ------------------------------------------------------------ | ------------- | ------------------------------------------------------------------------------------------------------- |
| Gmail/Outlook DOM меняется                                   | высокая       | Adapter fixtures + signed-in manual live-client matrix; optional Hawk reports runtime crashes only      |
| Chrome Web Store review отклоняет content scripts на mail.\* | средняя       | optional_host_permissions per-client (user opt-in), готовый justification text                          |
| DNR limit 30K rules                                          | низкая        | приоритизируем top tracker domains                                                                      |
| Polar webhook нестабильность                                 | низкая        | cached license validation 7 дней при network fail                                                       |
| Конкуренция с Superhuman built-in toggle                     | средняя       | наш differentiator — report dashboard, multi-client                                                     |
| Apple MPP делает opens бесполезными для senders              | (нам полезно) | senders переходят на click tracking; recognized redirects Mailshade предупреждает и локально декодирует |
