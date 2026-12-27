#!/usr/bin/env node
/**
 * scripts/check-store-listing.mjs — phase1-w4-t5
 *
 * CI gate for the marketing/store/ launch assets. Asserts:
 *
 *   1. Every screenshot at marketing/store/screenshots/{eye-icons-gmail,
 *      link-warning,report,popup,onboarding}.png exists, is a valid
 *      PNG, measures EXACTLY 1280×800, and weighs < 1 MB. The small
 *      promotional tile (440×280) and marquee tile (1400×560) receive
 *      the same format and byte-budget checks. The optional YouTube-upload
 *      source must be a non-placeholder MP4 under 30 MB.
 *
 *   2. marketing/store/store-listing.md respects Chrome Web Store /
 *      Edge Add-ons character limits:
 *        - "Title"             ≤ 75 chars
 *        - "Short description" ≤ 132 chars
 *        - "Full description"  ≤ 16000 chars
 *      Counts measure the visible prose (markdown is stripped: headings,
 *      bullets, emphasis, code-fence backticks, links — `[text](url)`
 *      collapses to `text`). Trailing whitespace and code-fence content
 *      ARE counted (Chrome Web Store / Edge count whatever pixels you
 *      paste into their box; we mirror that).
 *
 *   3. marketing/store/store-listing.md contains the PRICING transparency
 *      block (the 4 Polar tiers + their prices, per
 *      docs/10-launch-checklist.md §1.5 / §10).
 *
 *   4. site/assets/{icon-128,apple-touch-icon,icon-512}.png exists and
 *      matches the browser favicon / Apple touch / social preview sizes.
 *
 *   5. marketing/store/privacy-practices.md exists and contains the
 *      data-type table headers from docs/10-launch-checklist.md §1.4
 *      ("Data type | Collected? | … | …"). Every row must have an exact
 *      uppercase YES/NO classification, and all canonical rows must match
 *      their expected classification (PII YES, Health NO, etc.).
 *
 *   6. All ten localized detailed descriptions retain the canonical product,
 *      plan, privacy, permission-scope, compatibility, source, policy, and
 *      support anchors. Known compatibility names may appear once in the
 *      opening paragraph of the detailed description.
 *
 *   7. All ten manifest locales provide a store-facing extension name and
 *      short description within CWS limits. English must match the canonical
 *      Title / Short description exactly.
 *
 * Exit code is 0 on success (with an ASCII summary table), 1 on the first
 * violation (with a per-violation diff line so a human can patch it).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageSize } from 'image-size';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STORE_DIR = path.join(ROOT, 'marketing/store');
const SHOT_DIR = path.join(STORE_DIR, 'screenshots');
const PUBLIC_ICON_DIR = path.join(ROOT, 'src/public/icons');
const SITE_ASSET_DIR = path.join(ROOT, 'site/assets');
const LISTING = path.join(STORE_DIR, 'store-listing.md');
const PRIVACY = path.join(STORE_DIR, 'privacy-practices.md');
const STORE_LOCALES_DIR = path.join(STORE_DIR, 'store-locales', '_locales');
const MANIFEST_LOCALES_DIR = path.join(ROOT, 'src', 'public', '_locales');

const SHOTS = ['eye-icons-gmail', 'link-warning', 'report', 'popup', 'onboarding'];
const PROMO_ASSETS = [
  { file: 'promo-small.png', width: 440, height: 280 },
  { file: 'promo-marquee.png', width: 1400, height: 560 },
];
const STORE_ICONS = [44, 128, 150, 300, 512];
const EXTENSION_ICONS = [16, 32, 48, 128];
const SITE_ICONS = [
  { file: 'icon-128.png', size: 128 },
  { file: 'apple-touch-icon.png', size: 180 },
  { file: 'icon-512.png', size: 512 },
];
const REQUIRED_W = 1280;
const REQUIRED_H = 800;
const MAX_BYTES = 1_000_000;
const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
const MIN_VIDEO_BYTES = 100_000;
const STORE_LOCALES = ['en', 'ru', 'de', 'es', 'fr', 'pt_BR', 'ja', 'zh_CN', 'it', 'ko'];

const LIMITS = {
  Title: 75,
  'Short description': 132,
  'Full description': 16_000,
};

const PRIVACY_ROW_CLASSIFICATIONS = new Map([
  ['Personally identifiable information', 'YES'],
  ['Health information', 'NO'],
  ['Financial / payment information', 'YES'],
  ['Authentication information', 'YES'],
  ['Personal communications', 'YES'],
  ['Location', 'YES'],
  ['Web history', 'YES'],
  ['User activity (clicks, navigation)', 'YES'],
  ['Website content', 'YES'],
]);

const LOCALE_CANONICAL_CLAIMS = [
  {
    label: 'current compatibility URL',
    patterns: [/https:\/\/mailshade\.org\/platform\//],
  },
  {
    label: 'network-blocking scope',
    patterns: [/<all_urls>/],
  },
  {
    label: 'plan, pricing, and export contract',
    patterns: [
      /(?:^|\D)7(?:\D|$)/,
      /14/,
      /30/,
      /CSV/,
      /(?:^|[^A-Za-z])Free(?:[^A-Za-z]|$)/,
      /(?:^|[^A-Za-z])Pro(?:[^A-Za-z]|$)/,
      /\$19/,
      /\$59/,
      /\$29/,
      /\$3\.99/,
    ],
  },
  {
    label: 'local/privacy implementation',
    patterns: [/IndexedDB/, /Chrome Sync/, /Lemon Squeezy|Polar/],
  },
  {
    label: 'canonical public contacts',
    patterns: [
      /AGPL-3\.0-or-later/,
      /https:\/\/mailshade\.org\/source\//,
      /https:\/\/mailshade\.org\/privacy\/?/,
      /support@mailshade\.org/,
    ],
  },
];

const LOCALE_SHIELD_CONTRACT = {
  en: [
    [/Shield is off by default/i, 'default-off'],
    [/does not download remote filter lists at runtime/i, 'no runtime filter download'],
    [/webmail-provider proxies remain detect-only/i, 'proxy detect-only'],
    [/not proof[^.]{0,160}network request[^.]{0,80}prevented/i, 'DOM timing limitation'],
  ],
  ru: [
    [/Shield по умолчанию выключен/i, 'default-off'],
    [/не загружает удалённые списки фильтров/i, 'no runtime filter download'],
    [/прокси[^.]{0,120}режиме обнаружения/i, 'proxy detect-only'],
    [/не доказывает[^.]{0,160}сетевой запрос[^.]{0,80}предотвращён/i, 'DOM timing limitation'],
  ],
  de: [
    [/Shield ist standardmäßig ausgeschaltet/i, 'default-off'],
    [/keine entfernten Filterlisten/i, 'no runtime filter download'],
    [/Proxys[^.]{0,120}nur erkennen/i, 'proxy detect-only'],
    [
      /beweist[^.]{0,80}nicht[^.]{0,160}Netzwerkanfrage[^.]{0,80}verhindert/i,
      'DOM timing limitation',
    ],
  ],
  es: [
    [/Shield está desactivado de forma predeterminada/i, 'default-off'],
    [/no descarga listas de filtros remotas/i, 'no runtime filter download'],
    [/proxies[^.]{0,120}solo detección/i, 'proxy detect-only'],
    [/no demuestra[^.]{0,160}solicitud de red/i, 'DOM timing limitation'],
  ],
  fr: [
    [/Shield est désactivé par défaut/i, 'default-off'],
    [/ne télécharge aucune liste de filtres distante/i, 'no runtime filter download'],
    [/proxys[^.]{0,120}détection seule/i, 'proxy detect-only'],
    [/ne prouve pas[^.]{0,160}requête réseau/i, 'DOM timing limitation'],
  ],
  pt_BR: [
    [/Shield vem desativado por padrão/i, 'default-off'],
    [/não baixa listas de filtros remotas/i, 'no runtime filter download'],
    [/proxies[^.]{0,120}somente detecção/i, 'proxy detect-only'],
    [/não comprova[^.]{0,160}solicitação de rede/i, 'DOM timing limitation'],
  ],
  ja: [
    [/Shield は既定でオフ/, 'default-off'],
    [/リモートのフィルターリストをダウンロードしません/, 'no runtime filter download'],
    [/プロキシ経由の画像は検出のみ/, 'proxy detect-only'],
    [/証明にはなりません/, 'DOM timing limitation'],
  ],
  zh_CN: [
    [/Shield 默认关闭/, 'default-off'],
    [/不会下载远程过滤列表/, 'no runtime filter download'],
    [/代理传送的图片仍然只检测/, 'proxy detect-only'],
    [/不能证明首次网络请求已被阻止/, 'DOM timing limitation'],
  ],
  it: [
    [/Shield è disattivato per impostazione predefinita/i, 'default-off'],
    [/non scarica elenchi di filtri remoti/i, 'no runtime filter download'],
    [/proxy[^.]{0,120}sola rilevazione/i, 'proxy detect-only'],
    [/non dimostra[^.]{0,160}richiesta di rete/i, 'DOM timing limitation'],
  ],
  ko: [
    [/Shield는 기본적으로 꺼져/, 'default-off'],
    [/원격 필터 목록을 다운로드하지 않습니다/, 'no runtime filter download'],
    [/프록시[^.]{0,120}감지만 합니다/, 'proxy detect-only'],
    [/첫 네트워크 요청이 방지되었다고 볼 수 없습니다/, 'DOM timing limitation'],
  ],
};

const STORE_METADATA_CLIENT_BRANDS = [
  ['Gmail', /\bGmail\b/i],
  ['Outlook', /\bOutlook(?:\.com)?\b/i],
  ['Microsoft 365', /\bMicrosoft 365\b/i],
  ['Superhuman', /\bSuperhuman(?: Mail)?\b/i],
  ['Yahoo', /\bYahoo(?: Mail)?\b/i],
  ['Proton Mail', /\bProton ?Mail\b/i],
];
const DESCRIPTION_COMPATIBILITY_BRANDS = new Set(['Proton Mail', 'Gmail', 'Outlook', 'Yahoo']);
const STANDALONE_CLIENT_BRAND_BULLET =
  /^\s*[-•]\s*(?:Gmail|Outlook(?:\.com)?|Microsoft 365(?: web)?|Superhuman(?: Mail)?|Yahoo(?: Mail)?|Proton ?Mail)\s*$/im;

function invalidDescriptionClientBrands(description) {
  const [opening, ...remainingParagraphs] = description.trim().split(/\n\s*\n/);
  const remainingText = remainingParagraphs.join('\n\n');
  return STORE_METADATA_CLIENT_BRANDS.filter(([brand, pattern]) => {
    if (!DESCRIPTION_COMPATIBILITY_BRANDS.has(brand)) return pattern.test(description);
    const openingCount = [...opening.matchAll(new RegExp(pattern.source, 'gi'))].length;
    return openingCount > 1 || pattern.test(remainingText);
  }).map(([brand]) => brand);
}

const PRICING_TIER_REGEX = [
  /\$19[\s\S]{0,120}Founders/i,
  /\$59[\s\S]{0,120}Lifetime/i,
  /\$29[\s\S]{0,120}Annual/i,
  /\$3\.99[\s\S]{0,120}Monthly/i,
];

const violations = [];

function violate(msg) {
  violations.push(msg);
}

// ── 1. screenshots ──────────────────────────────────────────────────

const shotResults = [];
for (const name of SHOTS) {
  const p = path.join(SHOT_DIR, `${name}.png`);
  if (!fs.existsSync(p)) {
    violate(`screenshot missing: ${path.relative(ROOT, p)}`);
    shotResults.push({ name, status: 'MISSING' });
    continue;
  }
  const buf = fs.readFileSync(p);
  let dim;
  try {
    dim = imageSize(buf);
  } catch (e) {
    violate(`screenshot ${name}.png: not a valid image (${e.message})`);
    shotResults.push({ name, status: 'INVALID' });
    continue;
  }
  if (dim.type !== 'png') {
    violate(`screenshot ${name}.png: type=${dim.type}, must be png`);
  }
  if (dim.width !== REQUIRED_W || dim.height !== REQUIRED_H) {
    violate(
      `screenshot ${name}.png: ${dim.width}×${dim.height}, must be exactly ${REQUIRED_W}×${REQUIRED_H}`,
    );
  }
  if (buf.byteLength >= MAX_BYTES) {
    violate(
      `screenshot ${name}.png: ${buf.byteLength} bytes, must be < ${MAX_BYTES} (1 MB Chrome Web Store cap)`,
    );
  }
  shotResults.push({
    name,
    status:
      dim.width === REQUIRED_W && dim.height === REQUIRED_H && buf.byteLength < MAX_BYTES
        ? 'OK'
        : 'FAIL',
    width: dim.width,
    height: dim.height,
    bytes: buf.byteLength,
  });
}

const promoResults = PROMO_ASSETS.map(({ file, width, height }) =>
  checkPngAsset(path.join(STORE_DIR, file), width, height, `marketing/store/${file}`, MAX_BYTES),
);
const promoVideoResult = checkMp4Asset(
  path.join(STORE_DIR, 'promo.mp4'),
  'marketing/store/promo.mp4',
);

// ── 1b. app / store icons ───────────────────────────────────────────

const storeIconResults = STORE_ICONS.map((size) =>
  checkSquarePng(
    path.join(STORE_DIR, `icon-${size}.png`),
    size,
    `marketing/store/icon-${size}.png`,
  ),
);
const extensionIconResults = EXTENSION_ICONS.map((size) =>
  checkSquarePng(path.join(PUBLIC_ICON_DIR, `${size}.png`), size, `src/public/icons/${size}.png`),
);
const siteIconResults = SITE_ICONS.map(({ file, size }) =>
  checkSquarePng(path.join(SITE_ASSET_DIR, file), size, `site/assets/${file}`),
);

// ── 2 + 3. store-listing.md ─────────────────────────────────────────

let listingResults = [];
let pricingOk = false;
let canonicalTitle = '';
let canonicalShortDescription = '';
let canonicalDashboardDescription = '';
if (!fs.existsSync(LISTING)) {
  violate(`store-listing.md missing: ${path.relative(ROOT, LISTING)}`);
} else {
  const raw = fs.readFileSync(LISTING, 'utf-8');
  const sections = parseSections(raw);
  for (const [label, limit] of Object.entries(LIMITS)) {
    const body = sections.get(label.toLowerCase());
    if (body === undefined) {
      violate(
        `store-listing.md: section "${label}" not found (expected a top-level "## ${label}" heading)`,
      );
      listingResults.push({ label, status: 'MISSING' });
      continue;
    }
    const stripped = stripMarkdown(body);
    if (label === 'Title') canonicalTitle = stripped;
    if (label === 'Short description') canonicalShortDescription = stripped;
    const count = stripped.length;
    if (count === 0) {
      violate(`store-listing.md: section "${label}" is empty after markdown stripping`);
      listingResults.push({ label, status: 'EMPTY', count, limit });
      continue;
    }
    if (count > limit) {
      violate(
        `store-listing.md: section "${label}" is ${count} chars, limit ${limit} (over by ${count - limit})`,
      );
    }
    listingResults.push({
      label,
      status: count > limit ? 'OVER' : 'OK',
      count,
      limit,
    });
  }
  // Pricing block — must contain ALL 4 tier prices.
  const fullBody = sections.get('full description') || '';
  canonicalDashboardDescription = canonicalFullToDashboardText(fullBody);
  pricingOk = PRICING_TIER_REGEX.every((rx) => rx.test(fullBody));
  if (!pricingOk) {
    const missing = PRICING_TIER_REGEX.map((rx, i) =>
      rx.test(fullBody) ? null : ['$19 Founders', '$59 Lifetime', '$29 Annual', '$3.99 Monthly'][i],
    ).filter(Boolean);
    violate(
      `store-listing.md "Full description" is missing the PRICING transparency block tiers: ${missing.join(', ')}`,
    );
  }

  for (const [brand, pattern] of STORE_METADATA_CLIENT_BRANDS) {
    if (pattern.test(canonicalShortDescription)) {
      violate(`store-listing.md "Short description" contains client brand "${brand}"`);
    }
  }
  const invalidClientBrands = invalidDescriptionClientBrands(canonicalDashboardDescription);
  if (invalidClientBrands.length) {
    violate(`store-listing.md "Full description" has unexpected client brand usage: ${invalidClientBrands.join(', ')}`);
  }
  if (STANDALONE_CLIENT_BRAND_BULLET.test(fullBody)) {
    violate('store-listing.md "Full description" contains a standalone client-brand bullet');
  }
  for (const [pattern, claim] of [
    [/Mailshade Shield is off by default/i, 'Shield is default-off'],
    [
      /packaged, pinned list of known ad-server (?:domains|servers)/i,
      'packaged pinned ad-server scope',
    ],
    [/only inside enabled webmail origins/i, 'enabled-webmail scope'],
    [/does not download remote filter lists at runtime/i, 'no runtime remote filters'],
    [/does not perform cosmetic page cleanup/i, 'network-only behavior'],
    [
      /provider-native ad row[^.]{0,100}placeholder may remain visible/i,
      'provider-native limitation',
    ],
    [/unknown pixels are detect-only by default/i, 'unknown-pixel safe default'],
    [
      /separate neutralization option[^.]{0,180}highest-confidence directly delivered/i,
      'conservative unknown-pixel opt-in',
    ],
    [
      /provider proxies remain detect-only|webmail-provider proxies remain detect-only/i,
      'proxy detect-only limitation',
    ],
    [
      /(?:not proof|does not prove)[^.]{0,160}(?:network request|request)[^.]{0,80}(?:prevented|blocked)/i,
      'DOM timing limitation',
    ],
  ]) {
    if (!pattern.test(fullBody)) {
      violate(`store-listing.md "Full description" is missing Shield claim: ${claim}`);
    }
  }
}

// ── 3b. manifest-localized store title / short description ─────────

const manifestLocaleResults = [];
for (const locale of STORE_LOCALES) {
  const file = path.join(MANIFEST_LOCALES_DIR, locale, 'messages.json');
  if (!fs.existsSync(file)) {
    violate(`manifest locale missing: ${path.relative(ROOT, file)}`);
    manifestLocaleResults.push({ locale, status: 'MISSING' });
    continue;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const appName = parsed?.appName?.message;
    const extName = parsed?.extName?.message;
    const extDescription = parsed?.extDescription?.message;
    const localeErrors = [];

    if (appName !== 'Mailshade') {
      localeErrors.push('appName must remain the short in-product name "Mailshade"');
    }
    if (typeof extName !== 'string' || extName.trim().length === 0) {
      localeErrors.push('extName.message is empty');
    } else {
      if (extName.length > LIMITS.Title) {
        localeErrors.push(`extName is ${extName.length} chars (limit ${LIMITS.Title})`);
      }
      if (!extName.startsWith('Mailshade')) {
        localeErrors.push('extName must preserve the Mailshade brand');
      }
    }
    if (typeof extDescription !== 'string' || extDescription.trim().length === 0) {
      localeErrors.push('extDescription.message is empty');
    } else if (extDescription.length > LIMITS['Short description']) {
      localeErrors.push(
        `extDescription is ${extDescription.length} chars (limit ${LIMITS['Short description']})`,
      );
    }
    if (typeof extDescription === 'string') {
      const clientBrands = STORE_METADATA_CLIENT_BRANDS.filter(([, pattern]) =>
        pattern.test(extDescription),
      ).map(([brand]) => brand);
      if (clientBrands.length) {
        localeErrors.push(`extDescription contains client brands: ${clientBrands.join(', ')}`);
      }
    }

    if (locale === 'en') {
      if (extName !== canonicalTitle) {
        localeErrors.push('extName does not match store-listing.md Title');
      }
      if (extDescription !== canonicalShortDescription) {
        localeErrors.push('extDescription does not match store-listing.md Short description');
      }
    }

    for (const error of localeErrors) {
      violate(`manifest locale ${locale}: ${error}`);
    }
    manifestLocaleResults.push({
      locale,
      status: localeErrors.length === 0 ? 'OK' : 'FAIL',
      titleCount: typeof extName === 'string' ? extName.length : null,
      shortCount: typeof extDescription === 'string' ? extDescription.length : null,
    });
  } catch (error) {
    violate(
      `manifest locale ${locale}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
    manifestLocaleResults.push({ locale, status: 'INVALID' });
  }
}

// ── 4. privacy-practices.md ─────────────────────────────────────────

let privacyOk = false;
if (!fs.existsSync(PRIVACY)) {
  violate(`privacy-practices.md missing: ${path.relative(ROOT, PRIVACY)}`);
} else {
  const violationCountBeforePrivacy = violations.length;
  const raw = fs.readFileSync(PRIVACY, 'utf-8');
  const table = parsePrivacyTable(raw);
  if (!table) {
    violate(
      `privacy-practices.md: header row "Data type | Collected? | …" not found — see launch-checklist §1.4`,
    );
  } else {
    const byLabel = new Map();
    for (const cells of table) {
      if (cells.length !== 5) {
        violate(
          `privacy-practices.md: row "${cells[0] || '(empty)'}" has ${cells.length} cells; expected exactly 5`,
        );
        continue;
      }
      const label = cells[0];
      const collected = cells[1];
      const classification = /^(YES|NO)(?:\s+—\s+\S[\s\S]*)?$/.exec(collected)?.[1];
      if (!classification) {
        violate(
          `privacy-practices.md: row "${label}" must declare an exact uppercase YES or NO classification; got "${collected}"`,
        );
      }
      if (byLabel.has(label)) {
        violate(`privacy-practices.md: duplicate data-type row "${label}"`);
      }
      byLabel.set(label, classification || null);
    }

    for (const [label, expected] of PRIVACY_ROW_CLASSIFICATIONS) {
      if (!byLabel.has(label)) {
        violate(`privacy-practices.md: missing canonical row label: ${label}`);
      } else if (byLabel.get(label) !== expected) {
        violate(
          `privacy-practices.md: "${label}" classification must be ${expected}; got ${byLabel.get(label) ?? 'INVALID'}`,
        );
      }
    }
  }
  for (const [pattern, claim] of [
    [/(?:Mailshade )?Shield/i, 'Shield identity'],
    [/off by default/i, 'default-off Shield mode'],
    [/adBlockingMode/, 'synced Shield setting'],
    [/unknownPixelAction/, 'synced unknown-pixel setting'],
    [/known ad-server/i, 'known ad-server request scope'],
    [/Peter Lowe/i, 'pinned list provenance'],
    [
      /(?:does not download|downloads no|no)[^.]{0,100}(?:remote )?filter[^.]{0,80}(?:runtime)?/i,
      'no runtime remote filters',
    ],
    [/\boutcome\b/, 'persisted event outcome'],
    [/\bdelivery\b/, 'persisted delivery classification'],
    [/detect-only/i, 'unknown-pixel default/proxy limitation'],
    [/high-confidence direct/i, 'conservative unknown-pixel action'],
    [
      /(?:not proof|does not prove|cannot prove)[^.]{0,160}(?:network request|request)[^.]{0,80}(?:prevented|blocked)/i,
      'DOM timing limitation',
    ],
  ]) {
    if (!pattern.test(raw)) {
      violate(`privacy-practices.md: missing Shield disclosure: ${claim}`);
    }
  }
  privacyOk = violations.length === violationCountBeforePrivacy;
}

// ── 5. localized detailed descriptions ─────────────────────────────

const localizedResults = [];
const STALE_STORE_CLAIMS = [
  /Nothing leaves your machine/i,
  /zero host permissions/i,
  /IP-hiding proxy/i,
  /github\.com\/mailshade\/mailshade/i,
];
for (const locale of STORE_LOCALES) {
  const file = path.join(STORE_LOCALES_DIR, locale, 'messages.json');
  if (!fs.existsSync(file)) {
    violate(`localized store description missing: ${path.relative(ROOT, file)}`);
    localizedResults.push({ locale, status: 'MISSING' });
    continue;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const message = parsed?.storeDesc?.message;
    if (typeof message !== 'string' || message.trim().length === 0) {
      violate(`localized store description ${locale}: storeDesc.message is empty`);
      localizedResults.push({ locale, status: 'EMPTY' });
      continue;
    }
    if (message.length > LIMITS['Full description']) {
      violate(
        `localized store description ${locale}: ${message.length} chars exceeds ${LIMITS['Full description']}`,
      );
    }
    if (message.length < 700) {
      violate(
        `localized store description ${locale}: ${message.length} chars is too short for the canonical product/privacy contract`,
      );
    }
    const stale = STALE_STORE_CLAIMS.find((pattern) => pattern.test(message));
    if (stale) violate(`localized store description ${locale}: stale claim matches ${stale}`);
    const clientBrands = invalidDescriptionClientBrands(message);
    if (clientBrands.length) {
      violate(
        `localized store description ${locale}: unexpected client brand usage: ${clientBrands.join(', ')}`,
      );
    }
    if (STANDALONE_CLIENT_BRAND_BULLET.test(message)) {
      violate(`localized store description ${locale}: contains a standalone client-brand bullet`);
    }
    const missingCanonicalClaims = LOCALE_CANONICAL_CLAIMS.filter(({ patterns }) =>
      patterns.some((pattern) => !pattern.test(message)),
    ).map(({ label }) => label);
    if (!/Mailshade Shield/.test(message)) {
      missingCanonicalClaims.push('Shield identity and localized limitations');
    }
    for (const [pattern, claim] of LOCALE_SHIELD_CONTRACT[locale] ?? []) {
      if (!pattern.test(message)) missingCanonicalClaims.push(`Shield ${claim}`);
    }
    if (locale === 'en' && message !== canonicalDashboardDescription) {
      violate(
        'localized store description en: storeDesc.message must exactly match canonical store-listing.md Full description',
      );
    }
    if (missingCanonicalClaims.length) {
      violate(
        `localized store description ${locale}: missing canonical claims: ${missingCanonicalClaims.join(', ')}`,
      );
    }
    localizedResults.push({
      locale,
      status:
        message.length >= 700 &&
        message.length <= LIMITS['Full description'] &&
        !stale &&
        clientBrands.length === 0 &&
        !STANDALONE_CLIENT_BRAND_BULLET.test(message) &&
        missingCanonicalClaims.length === 0 &&
        (locale !== 'en' || message === canonicalDashboardDescription)
          ? 'OK'
          : 'FAIL',
      count: message.length,
    });
  } catch (error) {
    violate(
      `localized store description ${locale}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
    localizedResults.push({ locale, status: 'INVALID' });
  }
}

// ── Render & exit ───────────────────────────────────────────────────

console.log('\nstore-assets check');
console.log('─'.repeat(72));

console.log('\nScreenshots (5 required @ 1280×800, < 1 MB each)');
for (const r of shotResults) {
  if (r.status === 'OK') {
    console.log(`  ✓ ${r.name.padEnd(20)}  ${r.width}×${r.height}  ${r.bytes.toLocaleString()} B`);
  } else if (r.status === 'MISSING') {
    console.log(`  ✗ ${r.name.padEnd(20)}  MISSING`);
  } else {
    console.log(
      `  ✗ ${r.name.padEnd(20)}  ${r.width || '?'}×${r.height || '?'}  ${(r.bytes || 0).toLocaleString()} B  ${r.status}`,
    );
  }
}

console.log('\nPromotional tiles');
for (const result of promoResults) printIconResult(result);
const promoVideoMark =
  promoVideoResult.status === 'OK' ? '✓' : promoVideoResult.status === 'SKIP' ? '–' : '✗';
console.log(
  `  ${promoVideoMark} ${promoVideoResult.label.padEnd(34)}  ${
    promoVideoResult.status === 'OK'
      ? `${promoVideoResult.bytes.toLocaleString()} B`
      : promoVideoResult.status === 'SKIP'
        ? 'OPTIONAL / MISSING'
        : promoVideoResult.status
  }`,
);

console.log('\nStore icons (Chrome Web Store / Edge / Discord)');
for (const r of storeIconResults) printIconResult(r);

console.log('\nExtension manifest icons');
for (const r of extensionIconResults) printIconResult(r);

console.log('\nSite favicon / social icons');
for (const r of siteIconResults) printIconResult(r);

console.log('\nstore-listing.md char limits');
for (const r of listingResults) {
  const mark = r.status === 'OK' ? '✓' : '✗';
  if (r.status === 'MISSING') {
    console.log(`  ${mark} ${r.label.padEnd(20)}  MISSING`);
  } else {
    console.log(
      `  ${mark} ${r.label.padEnd(20)}  ${String(r.count).padStart(5)} / ${String(r.limit).padStart(5)}`,
    );
  }
}
console.log(
  `  ${pricingOk ? '✓' : '✗'} ${'PRICING block'.padEnd(20)}  ${pricingOk ? 'all 4 tiers present' : 'missing tiers'}`,
);

console.log('\nManifest-localized store metadata');
for (const result of manifestLocaleResults) {
  const mark = result.status === 'OK' ? '✓' : '✗';
  const counts =
    typeof result.titleCount === 'number' && typeof result.shortCount === 'number'
      ? `${result.titleCount}/${LIMITS.Title} title · ${result.shortCount}/${LIMITS['Short description']} short`
      : result.status;
  console.log(`  ${mark} ${result.locale.padEnd(8)} ${counts}`);
}

console.log('\nprivacy-practices.md');
console.log(
  `  ${privacyOk ? '✓' : '✗'} data-type table  ${privacyOk ? 'all canonical rows have exact YES/NO classifications' : 'incomplete'}`,
);

console.log('\nLocalized store descriptions');
for (const result of localizedResults) {
  const mark = result.status === 'OK' ? '✓' : '✗';
  const count = typeof result.count === 'number' ? `${result.count} chars` : result.status;
  console.log(`  ${mark} ${result.locale.padEnd(8)} ${count}`);
}

console.log('');
if (violations.length) {
  console.log(`✗ ${violations.length} violation${violations.length === 1 ? '' : 's'}:`);
  for (const v of violations) console.log(`  - ${v}`);
  process.exit(1);
}

function checkPngAsset(p, width, height, label, maxBytes) {
  if (!fs.existsSync(p)) {
    violate(`image missing: ${label}`);
    return { label, status: 'MISSING', width, height };
  }
  const buf = fs.readFileSync(p);
  let dim;
  try {
    dim = imageSize(buf);
  } catch (e) {
    violate(`image ${label}: not a valid image (${e.message})`);
    return { label, status: 'INVALID', width, height };
  }
  if (dim.type !== 'png') {
    violate(`image ${label}: type=${dim.type}, must be png`);
  }
  if (dim.width !== width || dim.height !== height) {
    violate(`image ${label}: ${dim.width}×${dim.height}, must be exactly ${width}×${height}`);
  }
  if (typeof maxBytes === 'number' && buf.byteLength >= maxBytes) {
    violate(`image ${label}: ${buf.byteLength} bytes, must be < ${maxBytes}`);
  }
  return {
    label,
    status:
      dim.type === 'png' &&
      dim.width === width &&
      dim.height === height &&
      (typeof maxBytes !== 'number' || buf.byteLength < maxBytes)
        ? 'OK'
        : 'FAIL',
    width: dim.width,
    height: dim.height,
    bytes: buf.byteLength,
  };
}

function checkSquarePng(p, size, label) {
  return checkPngAsset(p, size, size, label);
}

function checkMp4Asset(p, label) {
  if (!fs.existsSync(p)) {
    return { label, status: 'SKIP', bytes: 0 };
  }
  const buffer = fs.readFileSync(p);
  const hasFtyp = buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp';
  if (!hasFtyp) violate(`video ${label}: invalid MP4 ftyp signature`);
  if (buffer.byteLength < MIN_VIDEO_BYTES) {
    violate(
      `video ${label}: ${buffer.byteLength} bytes looks like a placeholder (minimum ${MIN_VIDEO_BYTES})`,
    );
  }
  if (buffer.byteLength > MAX_VIDEO_BYTES) {
    violate(`video ${label}: ${buffer.byteLength} bytes exceeds ${MAX_VIDEO_BYTES} (30 MB budget)`);
  }
  return {
    label,
    status:
      hasFtyp && buffer.byteLength >= MIN_VIDEO_BYTES && buffer.byteLength <= MAX_VIDEO_BYTES
        ? 'OK'
        : 'FAIL',
    bytes: buffer.byteLength,
  };
}

function printIconResult(r) {
  if (r.status === 'OK') {
    console.log(`  ✓ ${r.label.padEnd(34)}  ${r.width}×${r.height}  ${r.bytes.toLocaleString()} B`);
  } else if (r.status === 'MISSING') {
    console.log(`  ✗ ${r.label.padEnd(34)}  MISSING`);
  } else {
    console.log(
      `  ✗ ${r.label.padEnd(34)}  ${r.width || '?'}×${r.height || '?'}  ${(r.bytes || 0).toLocaleString()} B  ${r.status}`,
    );
  }
}
console.log('✓ all store-assets gates passed.');
process.exit(0);

// ── helpers ─────────────────────────────────────────────────────────

function parsePrivacyTable(src) {
  const lines = src.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => {
    const cells = parseMarkdownTableRow(line);
    return cells?.[0] === 'Data type' && cells?.[1] === 'Collected?';
  });
  if (headerIndex === -1) return null;

  const separator = parseMarkdownTableRow(lines[headerIndex + 1] || '');
  if (
    !separator ||
    separator.length !== 5 ||
    !separator.every((cell) => /^:?-{3,}:?$/.test(cell))
  ) {
    return null;
  }

  const rows = [];
  for (let index = headerIndex + 2; index < lines.length; index += 1) {
    const cells = parseMarkdownTableRow(lines[index]);
    if (!cells) break;
    rows.push(cells);
  }
  return rows;
}

function parseMarkdownTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  return trimmed
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
}

/**
 * Split a markdown document by top-level `## Heading` blocks. Returns a
 * Map keyed by heading text (lowercased) → body string (the lines below
 * the heading, up to the next `##` heading or EOF).
 */
function parseSections(src) {
  const lines = src.split(/\r?\n/);
  const map = new Map();
  let currentKey = null;
  let buf = [];
  for (const line of lines) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      if (currentKey !== null) map.set(currentKey, buf.join('\n').trim());
      currentKey = m[1].toLowerCase();
      buf = [];
    } else if (currentKey !== null) {
      buf.push(line);
    }
  }
  if (currentKey !== null) map.set(currentKey, buf.join('\n').trim());
  return map;
}

/**
 * Strip the markdown syntax for character-count purposes.
 *
 *   - `[text](url)`     → `text`
 *   - `**bold**`        → `bold`
 *   - `*italic*`        → `italic`
 *   - `` `code` ``      → `code`
 *   - leading `- ` / `* ` / `1. ` / `> `  → removed
 *   - leading `### ` (sub-heading) → removed (but its text is kept)
 *   - HTML comments     → removed
 *   - code fences ```...``` → kept (the Chrome Web Store textarea counts
 *     every character you paste, including backticks; but a maintainer
 *     using triple-backtick fences would over-pay; we remove the fence
 *     marker lines only — `^```` lines — keeping the prose inside).
 *
 * Multiple consecutive blank lines collapse to one for counting purposes
 * — also mirrors what Chrome Web Store displays.
 */
function stripMarkdown(s) {
  let out = s;
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  out = out.replace(/^```.*$/gm, '');
  out = out.replace(/^#{1,6}\s+/gm, '');
  out = out.replace(/^>\s?/gm, '');
  out = out.replace(/^\s*[-*+]\s+/gm, '');
  out = out.replace(/^\s*\d+\.\s+/gm, '');
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
  out = out.replace(/(\*\*|__)(.+?)\1/g, '$2');
  out = out.replace(/(\*|_)(.+?)\1/g, '$2');
  out = out.replace(/`([^`]+)`/g, '$1');
  out = out.replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

function canonicalFullToDashboardText(text) {
  return text
    .replace(/^###\s+(.+)$/gm, (_, heading) => heading.toUpperCase())
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}
