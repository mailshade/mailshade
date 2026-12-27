# Поэкранное описание UI

> Спроектировано на основе анализа реальных конкурентов: PixelBlock (eye-icon стал стандартом), Trocker (shield + count), все клиенты не делают analytics dashboard. Подробности → [06-competitor-analysis.md](06-competitor-analysis.md).

Расширение состоит из 7 поверхностей:

1. **Browser action popup** — компактный обзор today + CTA «Open report».
2. **Standalone report page** — полноценный dashboard с charts + sender table (открывается в новой вкладке).
3. **In-page indicator** (content script) — eye icon рядом с письмами / sender'ами в каждом mail client.
4. **In-page link warning modal** — при клике на link tracker.
5. **Options page** — настройки, whitelist, blocking aggressiveness, Pro upgrade.
6. **Onboarding flow** — первый запуск, выбор mail client'ов, опт-ин permissions.
7. **Toast notifications** — короткие confirmations (blocked, opened from tracker).

---

## 1. Browser action popup

**Размер:** 360×440 px.
**Триггер:** клик иконки в toolbar или `Alt+M`.

### Layout

```
┌──────────────────────────────────────┐
│ 🛡 Mailshade            [⚙]          │
├──────────────────────────────────────┤
│ Gmail                                │
│ Connected to this inbox tab.         │
├──────────────────────────────────────┤
│ TODAY                                │
│ ┌──────────┬──────────┬──────────┐   │
│ │   12     │    8     │    4     │   │
│ │ trackers │ senders  │  links   │   │
│ │ blocked  │ tracked  │  found   │   │
│ └──────────┴──────────┴──────────┘   │
│                                      │
│ THIS WEEK (top trackers)             │
│ ◉ HubSpot Inc.          18 ▆▆▆▆     │
│ ◉ MailChimp             12 ▆▆▆      │
│ ◉ ConvertKit             8 ▆▆       │
│ ◉ Show all 14 senders…              │
│                                      │
│ ┌─[ Open full report ↗ ]─────────┐   │
│ └────────────────────────────────┘   │
│                                      │
│ ✦ TRIAL: 11 days left  [Upgrade]    │
└──────────────────────────────────────┘
```

### Поля

- **3 today counters**: tracker events, unique senders с трекерами, recognized
  tracking links found. Счётчик ссылок не обещает, что opaque redirect был
  очищен или обойдён.
- **Active-tab status** — для supported inbox показывает connected / restored,
  disabled, permission required или unavailable. Background сам определяет
  активную вкладку; popup не передаёт URL или tab id. Если runtime отсутствует
  при enabled client + persistent host grant, recovery один раз перезагружает
  exact supported tab после установки persistent `document_start`
  registration. `restored` показывается только после health acknowledgement
  нового document; при unavailable остаётся безопасный Retry.
- **Top week senders** — мини-список с bars (всего 3-5 в popup).
- **«Open full report ↗»** — primary CTA, открывает standalone report.
- **Trial banner** при active trial. Post-trial: «Free tier — last 7 days only [Upgrade]».

### Empty state

При первом запуске или если 0 blocked за today:

```
┌──────────────────────────────────────┐
│ 🛡 Mailshade            [⚙]          │
├──────────────────────────────────────┤
│                                      │
│  No supported trackers detected      │
│                                      │
│   No supported tracker activity was  │
│   recorded in enabled inboxes today. │
│                                      │
│   Last detection: 2 days ago         │
│   from MailChimp                     │
│                                      │
│   [ Open full report ↗ ]             │
└──────────────────────────────────────┘
```

Нулевой счётчик не трактуется как доказательство «чистого» письма. Когда
активна вкладка Proton, под empty state появляется отдельная оговорка: Proton
может удалить tracking pixels или проксировать remote images до того, как DOM
доступен Mailshade.

### Запрос честного отзыва

После первого подтверждённого события в почтовом ящике Mailshade может
предложить в popup оставить честный отзыв в Chrome Web Store. Подтверждением служит
известный пиксель или опознанная ссылка слежения. На время показа карточка
заменяет предложение перейти на Pro.

- Порог и состояние вычисляются и хранятся только локально.
- «Не сейчас» откладывает повтор на 14 дней.
- «Больше не показывать» и переход к странице отзывов отключают будущие показы.
- Всего допускается не более двух показов за весь срок установки.
- В unpacked-сборках и сборках не с production ID Mailshade запрос не показывается.

---

## 2. Standalone report page

**URL:** `chrome-extension://<id>/report.html`
**Триггер:** клик «Open full report» в popup или badge-counter иконки.
**Размер:** full tab, max-width 1200px центрированно.

### Layout

```
┌─────────────────────────────────────────────────────────────┐
│ 🛡 Mailshade — Tracker Report                  [⚙]          │
├─────────────────────────────────────────────────────────────┤
│ [Last 7 days ▾]  [All clients ▾]    [Export CSV] [⚙]        │
├─────────────────────────────────────────────────────────────┤
│ ┌──────────┬──────────┬──────────┬──────────┐               │
│ │   87     │   34     │   18     │  vs prev: │               │
│ │ blocked  │ senders  │ link     │  ▲ +24%   │               │
│ │ pixels   │ unique   │ trackers │           │               │
│ └──────────┴──────────┴──────────┴──────────┘               │
│                                                              │
│ ─── Activity over time ────────────────────────────          │
│   30 ┤                              ╭─╮                      │
│   20 ┤                  ╭───╮      ╭╯ ╰╮                     │
│   10 ┤    ╭────────────╯   ╰──────╯    ╰────                 │
│    0 └─Mon───Tue───Wed───Thu───Fri───Sat───Sun────           │
│                                                              │
│ ─── Top senders ───────────────────────────────              │
│ SENDER                  TRACKERS  LAST SEEN  ACTION          │
│ ─────────────────────── ───────── ────────── ──────          │
│ HubSpot Inc.            18 ▆▆▆▆▆ 2h ago     [Block ▾]       │
│ MailChimp               12 ▆▆▆▆  4h ago     [Block ▾]       │
│ ConvertKit               8 ▆▆▆   Yest.       [Block ▾]       │
│ ActiveCampaign           7 ▆▆▆   Yest.       [Block ▾]       │
│ Customer.io              5 ▆▆    2d ago      [Block ▾]       │
│ Mailgun                  4 ▆▆    2d ago      [Block ▾]       │
│ ... (Pro: 30 more senders; Free: limited)                    │
│                                                              │
│ ─── Recent activity (last 50) ─────────────────              │
│ TIME      SENDER          TRACKER             CLIENT         │
│ 14:23     HubSpot Inc     hubspot.com/o/_xx   Gmail          │
│ 14:18     MailChimp       mailchimp.com/...   Outlook        │
│ 14:02     ConvertKit      convertkit.com/...  Gmail          │
│ 13:45     ActiveCampaign  ac.com/track/...    Superhuman     │
│ ... (Free: 7 days; Pro: unlimited)                           │
└─────────────────────────────────────────────────────────────┘
```

### Поля

- **Top filter bar:** date range (Today / 7d / 30d / 90d / All / Custom), client filter (All / Gmail / Outlook / etc), Export, settings.
- **4 KPI cards:** tracker events total (pixels + recognized tracking links), unique senders,
  link trackers, vs prev period delta с цветом (зелёный если меньше — лучше).
- **Activity chart** (Recharts area chart) по дням.
- **Top senders table** — sortable, paginated. На Free — top 10; на Pro — top 30.
- **Recent activity log** — последние 50 событий с time/sender/tracker/client. На Free — 7 дней истории; на Pro — unlimited.
- **«Block ▾»** menu на каждом sender — quick-block (Pro) / mark important / whitelist.

### Dark mode

Все цвета через CSS-переменные. Recharts темы через theme prop.

---

## 3. In-page indicator (content script)

**Триггер:** content script запущен на mail.google.com / outlook.live.com / outlook.office.com / mail.superhuman.com / mail.yahoo.com / mail.proton.me.

### Gmail (пример)

В list view рядом с sender:

```
☐ ◉ HubSpot Inc.    Your weekly report           14:23
☐ ◉ ConvertKit      New subscriber signed up     13:45
☐   Boss            Re: Q4 planning             12:15
```

`◉` = red eye icon, hover → tooltip «Tracker detected from HubSpot».

В opened email — outline сверху:

```
┌─────────────────────────────────────────┐
│ 🛡 Mailshade blocked 2 tracking pixels  │
│    and 1 link tracker in this email.    │
│    Sender: HubSpot Inc.   [Details ▾]  │
└─────────────────────────────────────────┘
```

`Details` раскрывает внутри баннера дедуплицированный список распознанных
трекеров в формате `vendor — domain`; повторный клик сворачивает список.

### Outlook / O365 / Superhuman / Yahoo / ProtonMail

Аналогичный паттерн через selectors каждого клиента. Список selectors в [04-technical-architecture.md](04-technical-architecture.md).

---

## 4. Link warning modal

**Триггер:** пользователь кликает на link, который Mailshade распознал точным
паттерном или консервативно классифицировал как possible opaque email redirect.

```
┌──────────────────────────────────────┐
│  ⚠ This link is a tracker            │
│                                      │
│  Original URL:                       │
│  https://t.co/aBcDeFg                │
│                                      │
│  Real destination:                   │
│  https://example.com/article         │
│                                      │
│  Open the destination directly       │
│  without visiting the recognized     │
│  tracking redirect.                  │
│                                      │
│  [ Open directly ]  [ Open original ]│
│                                      │
│  [ Allow this tracker domain ]       │
└──────────────────────────────────────┘
```

Behavior:

- Для locally decoded links показываются real destination, «Open directly» и
  «Open original»; toast об обходе redirect доступен только этому режиму.
- Для known opaque redirects real destination и «Open directly» отсутствуют;
  доступны безопасная «Cancel» и явное «Continue through tracked link».
- Для structural heuristic заголовок говорит «Possible tracking redirect»,
  vendor не выдумывается, а результат не попадает в confirmed KPIs.
- Явная кнопка Allow добавляет origin в domain whitelist. Скрытой checkbox,
  которая одновременно меняет DNR и статистику, нет.

---

## 5. Options page

Layout: sidebar nav слева + content справа.

### 5.1 General

- Theme: Light / Dark / Auto
- Locale: EN / RU / Auto
- Default popup mode: «Today summary» / «Full report»
- Hotkey display: `Alt+M`

### 5.2 Clients

Список supported mail clients с toggle:

- ☑ Gmail (mail.google.com)
- ☑ Outlook (outlook.live.com)
- ☑ Office 365 (outlook.office.com)
- ☑ Superhuman (mail.superhuman.com)
- ☑ Yahoo Mail (mail.yahoo.com)
- ☑ ProtonMail (mail.proton.me)
- ☐ Add custom domain (Pro)

### 5.3 Blocking

- Block aggressiveness: **Strict / Balanced / Permissive**
- Block link trackers: toggle (default ON)
- Show in-page indicator: toggle (default ON)
- Show link warning modal: toggle (default ON)
- Auto-strip tracking from outgoing replies (Pro): toggle

### 5.4 Senders (Pro)

- Sender block list: senders never see your activity
- Sender whitelist: don't block trackers from these senders (for important newsletters)
- Search / add / remove

### 5.5 Domains (Pro)

- Custom block domain list — add your own tracker domains
- Whitelist domains
- Import / export rules

### 5.6 Reports

- Default date range
- Default chart type
- Show Pro features in Report: toggle (для разработки)

### 5.7 Privacy

- **Telemetry: OFF** (default, opt-in)
- Storage info («Mailshade is using 4.2 MB locally»)
- Export all data (JSON / CSV)
- Clear all data (with confirmation)

### 5.8 Upgrade (если Free)

- Pro tier benefits таблица
- 3 цены: Founder Lifetime $19 / Annual $29 / Monthly $3.99
- Buy now → Polar checkout

### 5.9 About

- Версия, GitHub link, changelog, support, license.

---

## 6. Onboarding flow

**Триггер:** первая установка.

### Шаг 1 / 4 — Welcome

```
┌──────────────────────────────────────┐
│           🛡                          │
│         Welcome to Mailshade          │
│                                      │
│ Stop email tracking pixels and       │
│ see who tried to track you.          │
│                                      │
│      [ Get started → ]               │
└──────────────────────────────────────┘
```

### Шаг 2 / 4 — Choose your mail clients

Mailshade нужно запросить permissions на каждый mail client домен. User explicitly opt-in'ит per-client:

```
┌──────────────────────────────────────┐
│ Which email clients do you use?      │
│                                      │
│ ☑ Gmail (mail.google.com)            │
│ ☑ Outlook (outlook.live.com)         │
│ ☐ Office 365 (outlook.office.com)    │
│ ☐ Superhuman (mail.superhuman.com)   │
│ ☐ Yahoo Mail (mail.yahoo.com)        │
│ ☐ ProtonMail (mail.proton.me)        │
│                                      │
│ [ Continue → ]                       │
└──────────────────────────────────────┘
```

После выбора — Chrome покажет permission prompt для каждого выбранного домена.

### Шаг 3 / 4 — Trial activated

```
┌──────────────────────────────────────┐
│           ✦                          │
│   Pro trial — 14 days, all features  │
│                                      │
│ • Unlimited report history           │
│ • Sender-level analytics             │
│ • Custom whitelist / block list      │
│ • CSV export                         │
│                                      │
│ No credit card required.             │
│                                      │
│ [ Continue → ]                       │
└──────────────────────────────────────┘
```

### Шаг 4 / 4 — First action

```
┌──────────────────────────────────────┐
│ Mailshade is now protecting you.     │
│                                      │
│ Open Gmail or Outlook — you'll see   │
│ red eye icons (◉) next to senders    │
│ who tried to track you.              │
│                                      │
│ [ Open Gmail ]   [ View dashboard ]  │
│                                      │
│ Use Alt+M to open Mailshade anytime. │
└──────────────────────────────────────┘
```

---

## 7. Toast notifications

В нижнем-правом углу страницы:

- **«🛡 3 trackers blocked»** — после открытия письма с найденными трекерами (3 sec, fade out).
- **«⚡ Tracking redirect bypassed: opened real URL»** — только после click
  directly для ссылки с locally decoded destination.
- **«✨ Whitelisted: Patagonia newsletter»** — после добавления в whitelist.

Все настраиваются (можно отключить toasts полностью в Options).

---

## Аксессибилити

- Все элементы keyboard-navigable.
- ARIA-метки на icon-only кнопках.
- Charts имеют data-table альтернативу для screen readers.
- `prefers-reduced-motion` отключает анимации.
- `prefers-color-scheme` light/dark.
- WCAG AA контраст.

## Локализация

EN + RU в MVP. По playbook §7 — i18n infrastructure с day 1 через `useT()`. Все строки в `_locales/<lang>/messages.json`. Даты через `Intl.DateTimeFormat`, плюрализация через `Intl.PluralRules` (важно для RU: «1 tracker», «3 trackers», «5 trackers»).
