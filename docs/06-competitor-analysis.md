# Конкурентный анализ — проверяемый срез

**Даты ревизии:** статус Mailshade — 2026-08-21; остальные конкурентные
источники — 2026-08-16.

**Канонический публичный обзор:**
`landing-seo/data/seo/compare/006-best-email-tracker-blocker.json`

**Методика и raw evidence:** `benchmarks/email-tracker-blockers/`

Этот документ фиксирует только сведения, которые можно связать с официальной
карточкой продукта, репозиторием, извлечённым manifest/package или
воспроизводимым benchmark artifact. Число пользователей, рейтинг, отзывы и
маркетинговые заявления не используются как доказательство эффективности.

## Категория

Для claim «multi-webmail tracker blocker for Chrome» продукт должен:

1. быть Chrome-расширением;
2. заявлять receiving-side блокировку email trackers;
3. поддерживать минимум три названных webmail-клиента;
4. быть проверен в чистом Chrome-профиле на одной версии corpus и методики;
5. не иметь неразрешённого tracker leak, false positive или privacy-egress
   hard failure.

Gmail-only продукты остаются полезными reference-кандидатами, но не могут
выиграть multi-webmail категорию за счёт сильного результата только в Gmail.

## Датированный продуктовый срез

| Продукт                                       |                              Зафиксированная версия | Заявленный receiving-side scope                                                                 | Публичный source    | Роль в тесте                                                         |
| --------------------------------------------- | --------------------------------------------------: | ----------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------- |
| Mailshade                                     | 1.1.0 current-public с 2026-08-19; 1.0.8 superseded | Gmail, Outlook.com, Microsoft 365, Superhuman, Yahoo, Proton Mail                               | AGPL-3.0-or-later   | Прямой кандидат; current-public benchmark evidence ещё не завершён   |
| Trocker                                       |                                               3.4.1 | Known trackers broadly; enhanced Gmail, Yahoo, Outlook.com                                      | Apache-2.0          | Прямой кандидат                                                      |
| Email Tracker + Pixelblock Detector & Blocker |                                              5.0.58 | Gmail, Outlook, Hotmail, Office 365, Yahoo; free/default — detector-only, blocker — платный Pro | В listing не указан | Free tier — reference; Pro может войти в cohort только отдельным run |
| Ugly Email                                    |                      4.1.2 в официальном repository | Gmail; detection и blocking                                                                     | MIT                 | Gmail reference                                                      |
| PixelBlock                                    |                                          2025.12.01 | Gmail; blocking и red-eye marker                                                                | В listing не указан | Gmail reference                                                      |
| Gblock                                        |                                               0.4.0 | Gmail; pixel blocking, link cleaning, proxy/dynamic discovery                                   | В listing не указан | Gmail reference                                                      |
| Klopio                                        |                                                 1.2 | Gmail; pixel blocking, tracker identity, pre-open badges, weekly report                         | В listing не указан | Gmail reference                                                      |
| cloudHQ Email Privacy Protector               |                                             1.0.2.3 | Gmail; blocking, shield indicator, per-message unblock                                          | В listing не указан | Gmail reference                                                      |
| GMass Tracker Blocker                         |                                               2.0.1 | Gmail; vendor-specific GMass pixel blocking                                                     | В listing не указан | Gmail reference                                                      |
| XMail                                         |                                               1.3.7 | Gmail; pixel blocking                                                                           | В listing не указан | Gmail reference                                                      |

Версии и доступность перепроверяются перед каждым финальным прогоном. Mailshade
`1.1.0` подтверждён как current-public на существующем Chrome Web Store item
2026-08-19; frozen release source — commit
`a9f2374c6a5816c864143372552b924e001cc15f`. Старые `1.0.6`/`1.0.7`
current-public и pending-review формулировки теперь только исторические.
Публикация не завершает сравнительный benchmark: incomplete артефакты не
доказывают лидерство, canonical winner остаётся `null`, а public leadership
claim — на HOLD. Mailshade Shield является unreleased successor candidate и не
входит в current-public `1.1.0` или его сравнительные claims.

## Исправленные ошибки прежнего анализа

- Ugly Email не является warning-only: официальный FAQ описывает блокировку
  обнаруженного tracking pixel.
- Trocker использует Apache-2.0, активно обновляется и не ограничивается тремя
  клиентами. Его список open trackers используется как один из полных
  provenance strata, а не как несколько удобных примеров.
- PixelBlock обновлялся 2025-12-01; утверждение «умирает на MV3» удалено до
  свежего воспроизводимого теста.
- Gblock 0.4.0 заявляет link cleaning, proxy resolution и dynamic discovery;
  его нельзя описывать как pixel-only.
- Klopio, cloudHQ Email Privacy Protector, GMass Tracker Blocker, XMail и
  hybrid Email Tracker + Pixelblock нельзя исключать из рыночного обзора,
  даже если их scope или активный tier уже категории.
- Store ratings/users не являются quality score и исключены из вывода.

## Что сравнивает benchmark

Весовые коэффициенты фиксируются до ввода результатов:

| Измерение                                               | Вес |
| ------------------------------------------------------- | --: |
| Blocking efficacy на актуальном sourced pixel corpus    |  35 |
| Precision на paired same-host benign controls           |  25 |
| Реально выполненная multi-webmail матрица               |  15 |
| Trusted-gesture tracking-link protection                |  10 |
| Permission/data minimization и sanitized egress capture |   8 |
| Локальные indicators/history/export evidence            |   7 |

Hard failure нельзя перекрыть баллами. Автоматический запрос к известному
tracker endpoint, заблокированное benign-содержимое или необъявленный вывод
message/sender/recipient data закрывают winner eligibility.

## Текущая стратегия Mailshade

- Rule quality важнее количества. Проверка «минимум 100 доменов» удалена.
- Один generated v2 catalog связывает каждый DNR filter с vendor, source
  revision, positive case и, для multipurpose host, same-host benign case.
- Whole-host block допустим только для явно reviewed dedicated tracking
  infrastructure; корпоративные корни вроде `activecampaign.com`,
  `customer.io`, `mailgun.com` и `mailjet.com` не блокируются целиком.
- Текущий Trocker open-tracker stratum импортирован целиком в пределах
  актуальных resolving/representable endpoints по Apache-2.0, затем дополнен
  independently sourced path-scoped cases.
- Tracking-link UX проверяет обычный, keyboard, modifier и middle-click;
  context menu остаётся нетронутым. Warning-only не считается полным bypass.
- Доступ к каждому inbox остаётся opt-in; package, setup, runtime extension ID
  и raw captures должны быть связаны хешами в одном run manifest.

## Источники

- [Mailshade Chrome Web Store](https://chromewebstore.google.com/detail/mailshade/opdjbaphkkfkngiaafcdaommanebfamn)
- [Mailshade versioned source and checksums](https://mailshade.org/source/)
- [Ugly Email](https://uglyemail.com/)
- [Trocker Chrome Web Store](https://chromewebstore.google.com/detail/trocker/bjojfeillmmoeadgobbcknkgdkngbcdb)
- [Trocker source](https://github.com/trockerapp/trocker)
- [PixelBlock Chrome Web Store](https://chromewebstore.google.com/detail/pixelblock/jmpmfcjnflbcoidlgapblgpgbilinlem)
- [Gblock Chrome Web Store](https://chromewebstore.google.com/detail/gblock-%E2%80%94-block-email-trac/jlnjoejlgadiipndbpilnicleimjfhcb)
- [Email Tracker + Pixelblock Detector & Blocker](https://chromewebstore.google.com/detail/email-tracker-+-pixelbloc/bnompdfnhdbgdaoanapncknhmckenfog)
- [Email Tracker Pro feature page](https://emailtracker.website/pro)
- [GMass Tracker Blocker](https://chromewebstore.google.com/detail/tracker-blocker-stop-trac/okacfeiojkgmcaonaikblpicellplcdn)
- [XMail](https://chromewebstore.google.com/detail/xmail-gmail-pixel-blocker/coddjkeoeaeacbkmnngnamcemaeclfok)
- [Chrome declarativeNetRequest](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest)
- Exact source URLs and pinned revisions for rule evidence are generated in
  `src/core/__tests__/fixtures/tracker-rules.v2.json`.
