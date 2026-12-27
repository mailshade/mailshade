# Launch Checklist

> Historical launch timeline plus current release gates. For CWS submission,
> the canonical sources are [CWS-LISTING-PASTE.md](CWS-LISTING-PASTE.md),
> [store-listing.md](../marketing/store/store-listing.md),
> [privacy-practices.md](../marketing/store/privacy-practices.md), and
> [release-pipeline.md](release-pipeline.md); do not paste older prose from this
> checklist into the dashboard.

**Current state (2026-08-19):** `1.1.0` is current-public on the existing CWS
item. Mailshade Shield is an unreleased source candidate and must use a greater
version plus a separately verified exact package before any next submission.
Legal, domain, and commercial review was confirmed by the operator after
consultation with counsel. See [launch-status.md](launch-status.md) for current
facts; unchecked historical boxes below are not, by themselves, evidence of
unfinished work.

## 0. Pre-launch — за 2 недели до submit

### Бизнес-операции

- [x] Legal/brand review with counsel confirmed by the operator; any private
      filing or entity follow-up is tracked outside the repository.
- [ ] Резервировать @mailshade на Twitter/X, GitHub-org, npm.
- [x] Defensive-domain decision reviewed with counsel; only `mailshade.org` is
      a production launch requirement.
- [ ] Настроить email forwarding в Namecheap: hello@, support@, privacy@, security@, dmca@ → личный inbox.

### Инфраструктура

- [ ] **Namecheap VPS provisioning:** deploy-user `mailshade` на `server1.koviapps.com` (`159.198.66.186`), Docker-префикс `mailshade_`, nginx vhost, ed25519 deploy-key (см. [deploy.md](deploy.md)).
- [x] **Namecheap:** домен `mailshade.org` + DNS (A `@`/`www`/`auth` → `159.198.66.186`) + email forwarding. Лендинг и Polar webhook — на VPS. (Operator-confirmed; DNS and public endpoints rechecked 2026-08-02.)
- [ ] (Optional crash reporting) Hawk.so account (`garage.hawk.so`, под `[operator email withheld]`): workspace "Mailshade" + проект "mailshade-extension"; production integration configured through `VITE_HAWK_TOKEN`.
- [ ] (Optional, post-launch) Community feedback channel — Discord, `support@mailshade.org`, CWS support/Q&A, or direct outreach. Operator's choice; not a submit gate. Discord runbook stays in `docs/operator-runbooks/discord-setup.md` if chosen.
- [x] Polar account: KYC verification, 4 products (Founders Lifetime $19 limit 1000, Lifetime $59, Annual $29, Monthly $3.99). (Operator-confirmed commercial review; sandbox four-tier roundtrip was previously verified.)

### Юридическое

- [x] Privacy Policy из [site/legal/privacy.md](../site/legal/privacy.md) опубликована на `https://mailshade.org/privacy`.
- [x] Terms of Service из [site/legal/terms.md](../site/legal/terms.md) опубликованы на `https://mailshade.org/terms`.
- [x] Refund Policy из [site/legal/refund.md](../site/legal/refund.md) опубликована на `https://mailshade.org/refund`.

## 1. Chrome Web Store — обязательные тексты

### 1.1 Store listing title (max 75 chars)

`marketing/store/store-listing.md` — canonical source; dashboard-ready
format находится в `docs/CWS-LISTING-PASTE.md`.

```
Mailshade — Email Tracker Blocker
```

(33 chars)

### 1.2 Short description (max 132 chars)

```
Block known email tracking pixels and see who tried to track you, with tracking-link warnings and local reports.
```

(112 chars)

### 1.3 Permissions justification — canonical source only

Не копировать permission prose из этого checklist. Verbatim-тексты лежат в
[permissions-justification.md](permissions-justification.md), а порядок полей
dashboard — в [CWS-LISTING-PASTE.md](CWS-LISTING-PASTE.md).

Текущий inventory:

- required permissions: `declarativeNetRequest`, `storage`, `alarms`,
  `scripting`, `contextMenus`, `activeTab`;
- optional webmail hosts: 7 origins для 6 клиентов — Gmail, Outlook consumer,
  Microsoft 365 web, Superhuman Mail, Yahoo Mail, Proton Mail;
- optional paid-flow hosts: `https://api.polar.sh/*` и
  `https://auth.mailshade.org/*`;
- optional first-party checkout host grant: `https://mailshade.org/*`; runtime
  registration использует `/upgrade-success*` только чтобы пропустить query
  string. Content bundle и background независимо проверяют exact path
  `/upgrade-success` или `/upgrade-success/` до activation.

Все host grants запрашиваются во время соответствующего user action; install-time
host access и `<all_urls>` отсутствуют.

`activeTab` активируется только жестом открытия popup: background использует
его для определения поддерживаемого клиента и локальной health-проверки. URL,
title и page text не возвращаются UI, не логируются и не сохраняются.

### 1.4 Privacy practices declaration

Chrome считает локальную и in-memory обработку data handling. Поэтому canonical
ответы ниже содержат восемь **YES**; единственный **NO** — Health information.
Полные explanations и transmission/optional columns брать только из
[marketing/store/privacy-practices.md](../marketing/store/privacy-practices.md).

| Data type                           | Canonical CWS answer            |
| ----------------------------------- | ------------------------------- |
| Personally identifiable information | YES — processed locally         |
| Health information                  | NO                              |
| Financial / payment information     | YES — optional paid flow        |
| Authentication information          | YES                             |
| Personal communications             | YES — processed locally         |
| Location                            | YES — optional network metadata |
| Web history                         | YES — processed locally         |
| User activity (clicks, navigation)  | YES — processed in memory       |
| Website content                     | YES — processed locally         |

**Дополнительно:**

- [ ] I do not sell or transfer user data to third parties.
- [ ] I do not use or transfer user data for unrelated purposes.
- [ ] I do not use or transfer user data to determine creditworthiness.

### 1.5 Full description (max 16K chars)

Canonical description: [marketing/store/store-listing.md](../marketing/store/store-listing.md).
Dashboard-ready plain text: [CWS-LISTING-PASTE.md](CWS-LISTING-PASTE.md).
Она должна оставаться синхронной с шестью webmail clients, optional host
permissions, explicit opt-in crash reports from extension UI pages, pricing и corresponding-source
archive. Gate: `pnpm store:check`.

## 2. Hawk.so optional crash reporting

Hawk — optional crash reporting для popup/options/report/onboarding UI pages,
не product analytics. Он выключен по умолчанию и инициализируется только после
explicit user opt-in. Content scripts и background service worker не запускают
SDK, поэтому их errors не входят в Hawk coverage. Runtime contract реализован в `src/utils/hawk.ts`; privacy copy — в
`marketing/store/privacy-practices.md`.

- [ ] `crashReportsOptIn` unset/false в clean profile; Hawk client не
      создаётся даже в production build с configured token.
- [ ] После explicit opt-in sanitized UI-page test event проходит; после
      opt-out новые reports не отправляются.
- [ ] URL-, email-, Polar-token- и license-shaped strings фильтруются во всём
      event payload.
- [ ] `consoleTracking: false`; automatic click/navigation/fetch breadcrumbs
      disabled.
- [ ] Shared product-level id используется вместо persistent per-install id;
      reports не называются anonymous.
- [ ] `initHawk('background')` остаётся intentional no-op; runbook и monitoring
      не обещают service-worker coverage.
- [ ] `pnpm check:hawk` и Hawk unit tests зелёные в immutable tag pipeline.

## 3. Post-public community validation

Это post-public feedback target, не CWS submit gate. Discord optional; можно
использовать CWS support/Q&A, `support@mailshade.org` или другой выбранный
community channel. Операторский flow:
[operator-runbooks/beta-recruitment.md](operator-runbooks/beta-recruitment.md).

**Subject:** "Feedback wanted: Mailshade {{version}} for six opt-in webmails"

**Body:**

```
Mailshade {{version}} blocks requests to known email tracking-pixel domains and
keeps a local sender report across six separately enabled integrations: Gmail,
Outlook.com, Microsoft 365 web, Superhuman Mail, Yahoo Mail, and Proton Mail.

I'm looking for people willing to install this exact release and report the
mail client they tested plus one concrete result: whether access was requested
only after enabling that client, whether the extension loaded cleanly, or
whether a controlled known-domain tracker test was blocked and represented
locally. Stable message attribution depends on the identity exposed by each
webmail.

There is no product analytics. Chrome may sync preferences; optional paid
actions use the disclosed Polar/Mailshade-auth paths, and privacy-filtered
Hawk crash reports from extension UI pages are sent only after opt-in. Content
scripts and the background service worker do not start Hawk. Release-matched source is published under
AGPL-3.0-or-later.

Install: {{install_url}}
Feedback: {{feedback_url}}
```

**Possible channels (after publication):**

- /r/privacy
- /r/selfhosted
- /r/degoogle
- /r/chrome
- Hacker News
- CWS support/Q&A, `support@mailshade.org`, Discord, or direct outreach

Target: at least five versioned install confirmations within 14 days of the
public release. Result is recorded even if the target is missed; it never
blocks an existing listing or package submission.

## 4. Pre-submit QA gates

- [ ] Canonical CWS copy согласована между
      `marketing/store/store-listing.md`,
      `marketing/store/privacy-practices.md`,
      `docs/permissions-justification.md` и
      `docs/CWS-LISTING-PASTE.md`; `pnpm store:check` зелёный
- [ ] Privacy Policy live на `https://mailshade.org/privacy`
- [ ] Terms of Service и Refund Policy live
- [ ] `pnpm check:hawk` зелёный; если Hawk включён в production, clean-profile
      default-off, opt-in test event и opt-out проверены
- [x] Bundle sizes: popup ≤ 150KB, report ≤ 280KB, content scripts ≤ 80KB each
- [ ] Manual QA по матрице — Gmail, Outlook consumer, Office 365 web,
      Superhuman, Yahoo Mail, ProtonMail
- [x] Lighthouse audit лендинга: P ≥ 90, A11y ≥ 95
- [x] Screenshots 1280×800 готовы (5 шт.): message protection hero, link
      warning, report dashboard, popup, mail-client picker
- [ ] Small promo tile 440×280 и marquee promo tile 1400×560 готовы и
      проверены в масштабе карточки CWS
- [x] (Optional, не submit gate) Caption-led promo candidate: 25 секунд,
      1280×720, `.mp4` ≤ 30MB; после визуальной проверки его можно загрузить
      на YouTube как Unlisted
- [ ] (Optional, не submit gate) Beta-tester install confirmations собраны
- [ ] (Conditional) Если Hawk включён, sanitized opt-in UI-page report виден
      без inbox data; отсутствие reports при default-off не считается ошибкой
- [ ] **i18n smoke test:** выбрать `Русский` в General — Options, Report,
      Onboarding, Popup и уже открытые content widgets переключаются без
      перезагрузки; после перезапуска выбор сохраняется, `html.lang === 'ru'`,
      ноль `{{key}}`-fallback'ов
- [ ] **LLM translations** на 8 локалей (es/de/fr/pt_BR/ja/zh_CN/it/ko) сгенерированы
- [ ] **Native review топ-3** (DE/JA/ES) через Fiverr, $20-50 per язык — done

## 5. Release/update day — existing Chrome Web Store item

- [x] Existing item identity подтверждена: ID
      `opdjbaphkkfkngiaafcdaommanebfamn`, account
      `[operator email withheld]`; baseline на 2026-07-27 — публично `Published`
      version `1.0.3`, Updated July 27, 2026
- [ ] Public publisher display name осознанно утверждён для бренда Mailshade
- [x] Dashboard показывает verified Official URL `https://mailshade.org` и
      support contact `support@mailshade.org`
- [x] Release создан как annotated immutable tag `v1.0.5`; tag workflow
      полностью зелёный (`30750924497`)
- [x] Actions artifact `mailshade-v1.0.5-chrome` скачан; checksum
      `.output/SHA256SUMS` подтверждает
      `.output/mailshade-1.0.5-chrome.zip`
- [x] Corresponding source
      `site/downloads/mailshade-v1.0.5-source.tar.gz` из того же tag опубликован
      через `https://mailshade.org/source/`
- [x] Открыт existing item; **+ New item не используется**
- [x] Поля заполнены по `docs/CWS-LISTING-PASTE.md`; permission и privacy
      ответы совпадают с canonical sources, включая восемь YES и единственный
      Health = NO
- [x] Category: `Make Chrome Yours` → `Privacy & Security`
- [x] Pricing: Free
- [x] Audience: All users
- [x] Для listing-only update использован dashboard **Submit for Review**; для
      package + listing update dashboard submit заранее не нажат, а
      checksum-verified `.output/mailshade-X.Y.Z-chrome.zip` прошёл
      `scripts/release/cws-submit.ts --dry-run` и единственный `--upload-only`
      внутри tag-triggered `release.yml`; затем выполнены ручная
      Dashboard-проверка и отдельный receipt-bound **CWS publish** workflow с
      matching tag/run/version/confirmation (package повторно не загружался)
- [x] Dashboard сохранил canonical item ID и показывает `Pending review` для
      `1.0.5`; evidence сохранён по
      [chrome-web-store-submit.md](operator-runbooks/chrome-web-store-submit.md)
- [x] Новая version не анонсируется как доступная, пока public item не станет
      `Published` на `1.0.5`

## 6. Publication day — release handoff and marketing

- [ ] `node scripts/check-cws-publication.mjs --expected-version X.Y.Z`
      подтверждает exact item ID, public `Add to Chrome` и version `X.Y.Z`
- [ ] `https://mailshade.org/source/` показывает versioned source archive и
      checksum для `vX.Y.Z`
- [ ] README и mailshade.org ведут на canonical existing CWS item
- [ ] **00:01 PST: Hacker News Show HN** (по шаблону §3)
- [ ] **+1h: Twitter/X thread** со скриншотами dashboard
- [ ] **+2h: Reddit posts** в /r/privacy /r/selfhosted /r/degoogle /r/chrome
- [ ] Активно отвечать первые 24 часа

## 7. После запуска — первые 14 дней

### Daily

- [ ] Hawk.so UI-page check, если optional crash reporting включён и есть opt-in users; content/background errors проверяются отдельно по local diagnostics
- [ ] Reply Chrome Web Store reviews
- [ ] Private operator bug tracker triaged в течение 24h; public entry point — `support@mailshade.org`
- [ ] Reddit/HN comments

### Week 1

- [ ] Hotfix release с накопленными багами
- [ ] Update changelog на mailshade.org/changelog
- [ ] Newsletter signup на лендинге

### Week 2

- [ ] Анализ метрик: установки, retention W1, trial→Pro conversion (для Mailshade target 10-15%)
- [ ] Decide: достаточно validation для следующего minor release?
- [ ] Transparency post «2 weeks update» в Twitter с метриками

## 8. Privacy Policy template

Repository source: [site/legal/privacy.md](../site/legal/privacy.md). Проверять
его против [marketing/store/privacy-practices.md](../marketing/store/privacy-practices.md)
и публиковать без заимствований из внешних project templates. Контакт:
`privacy@mailshade.org`.

## 9. Terms of Service template

Repository source: [site/legal/terms.md](../site/legal/terms.md). Refund source:
[site/legal/refund.md](../site/legal/refund.md). Контакт:
`hello@mailshade.org`.

## 10. Pricing / Business — launch критично

> Mailshade — платный с day one. См. §9 [01-product-spec.md](01-product-spec.md).

### Pricing на launch

| Tier                  | Цена    | Notes                              |
| --------------------- | ------- | ---------------------------------- |
| **Founders Lifetime** | **$19** | Первым 1000, urgency на launch day |
| Lifetime              | $59     | После исчерпания founders          |
| Annual                | $29     | $2.42/мес                          |
| Monthly               | $3.99   | Entry-point                        |

**30-day no-questions refund** для всех.

### Polar setup checklist

- [ ] Polar account зарегистрирован, KYC verification пройдена
- [ ] 4 products созданы
- [ ] License key generation enabled на каждом
- [ ] Webhook → Namecheap VPS endpoint (`auth.mailshade.org/polar/webhook`) для founder quota tracking
- [ ] Test mode пройден: extension checkout → auto-activation → clean-profile restore by license key → Manage purchase → revoke → deactivation
- [x] Live Founders refund/revoke пройден 2026-05-27: extension checkout → `EUR 16.00` → license key granted → auto-activation stored active lifetime license → Polar refund with `Revoke Benefits` → order `refunded` → license `revoked` → founder quota `used: 0`.
- [ ] EU VAT handled by Polar (MoR)
- [ ] Refund policy URL в Polar settings: `https://mailshade.org/refund`

### Chrome Web Store — paid extension transparency

В full description обязательно блок «PRICING» с явным указанием trial + tier'ов
из canonical description в §1.5 выше.

### Sustainability triggers

- **Week 1**: 50+ paying customers (founder lifetime) — proof of demand
- **Month 1**: $500+ revenue → планируем следующий minor release
- **Month 3**: $2K+ MRR → part-time helper
- **Month 6**: $5K+ MRR → миграция payment processor с Polar на Stripe (если выгодно по комиссии)
- **Если Month 3 < $500 MRR**: реассесс позиционирования

### Founder quota tracking

После 1000-й Founder Lifetime purchase в Polar — деактивируем $19 tier (остаётся $59 Lifetime). Counter в персистентном store на Namecheap VPS, increment по webhook. Founder badge (`★ Founder`) в UI рядом с Pro.

---

## TL;DR — что положить в bookmarks

- [ ] mailshade.org → live (лендинг + privacy + terms + refund) на Namecheap VPS
- [ ] Polar: 4 products live
- [ ] Polar webhook-handler на Namecheap VPS (`auth.mailshade.org/polar/webhook`) для webhook + founder quota
- [ ] License validation logic в extension
- [ ] (Optional) Hawk production integration настроена; UI-page crash
      reporting default-off и explicit opt-in проверены; content/background excluded
- [ ] Canonical store/permissions/privacy copy проходит `pnpm store:check`
- [ ] Immutable `vX.Y.Z` tag и Actions artifact
      `mailshade-vX.Y.Z-chrome` готовы; локально пересобранный zip не используется
- [ ] (Optional, deferred) Beta-tester install confirmations — through any available channel (CWS support/Q&A, support email, Discord, or direct outreach). Target ≥ 5 within 14 days post-launch; not a submit gate.
- [ ] Existing CWS item `opdjbaphkkfkngiaafcdaommanebfamn` подтверждён;
      новый item не создаётся
- [ ] Screenshots и promo tiles визуально проверены
- [x] (Optional, не submit gate) 25-секундный caption-led promo candidate
      подготовлен; отсутствие YouTube URL не блокирует listing update
- [ ] HN / Reddit posts черновики готовы
- [ ] Pricing transparency в Chrome Web Store full description
- [ ] LLM translations на 8 локалей + native review топ-3
