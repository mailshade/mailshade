import { defineConfig } from '@playwright/test';

// Per `.dev-profile/common-issues/playwright.md` (forbidden_paths section):
// every e2e spec MUST be reachable via `pnpm test:e2e` (i.e. `playwright test`)
// with NO `-c override.config.ts` flag. Named projects with explicit
// `testMatch` regexes keep that invariant honest as more specs are added.
//
// phase1-w2-t7 wiring: registers every spec authored this week.
//   - extension-load.spec.ts  (t2 — Week 1 DoD#6 smoke under unpacked MV3)
//   - gmail-adapter.spec.ts   (t3 — addInitScript-based fixture spec)
//   - **/*-adapter.spec.ts    (t4/t5 — any future per-client fixture spec
//                              authored against tests/fixtures/*; the glob
//                              currently picks up gmail-adapter.spec.ts and
//                              no-ops harmlessly if t4/t5 ship none)
//   - popup.spec.ts           (phase1-w3-fix-popup-e2e — closes
//                              phase1-w2 DoD #3: KPI cards re-render ≤500 ms
//                              after a blockedEvent:new broadcast)
//   - report.spec.ts          (phase1-w3-fix-report-e2e — closes
//                              phase1-w2 DoD #4: Recharts AreaChart
//                              actually mounts with 30 data points, the
//                              client filter narrows the SendersTable,
//                              Export CSV download has the RFC 4180
//                              header + correct row count)
//
// phase1-w3-t8 wiring (Week-3 surfaces). Each entry corresponds to a single
// feature DoD line and a single owning task — see docs/e2e-playwright.md
// "Week 3 spec inventory" for the table.
//   - link-warning.spec.ts        (t8 — modal opens + Open directly navigation)
//   - onboarding-flow.spec.ts     (t4 — 4 steps + firstRunCompletedAt + trial)
//   - options-whitelist.spec.ts   (t5 — Senders/whitelist persists across reload)
//
// phase1-w4 wiring. See docs/e2e-playwright.md "Week 4 spec inventory" for
// the table:
//   - contextmenu-resolver.spec.ts (phase1-w4-fix-contextmenu-resolver —
//                                   chrome.contextMenus round-trip closes
//                                   phase1-w3 DoD#8)
//
// phase1-w4-t3 (day-19 launch-acceptance scenarios) — five Playwright e2e
// scenarios from docs/07-roadmap-4weeks.md §День 19. link-warning is
// EXTENDED (Iterable real != original navigation); the other four are
// net-new. Existing W3 link-warning.spec.ts entry above keeps the same
// filename; do not duplicate it.
//   - install-onboarding-gmail.spec.ts (#1 — install → onboarding → eye + banner)
//   - trial-expiry-upgrade.spec.ts     (#3 — trial expired → Pro-disabled → CTA)
//   - license-key-activation.spec.ts   (#4 — paste key → idle→loading→valid → unlock)
//   - edge-cases.spec.ts               (#5 — 0 trackers / 1000+ trackers)
//   - checkout-auto-activation.spec.ts (post-checkout success page resolves
//                                       checkout_id and activates Pro in the
//                                       installed extension)
//   - protonmail-message-iframe.spec.ts (modern about:blank #proton-root:
//                                        detection + capture before Proton)
//
// All specs run under a single project — none of them currently need a
// distinct launchOptions: extension-load / onboarding-flow / options-whitelist /
// contextmenu-resolver each construct their own `launchPersistentContext`
// with the `--load-extension` flags, while the adapter and link-warning
// specs launch a plain headless `chromium` and load the bundle via
// `page.addInitScript`. Both patterns are spec-local; no project-level
// option would help.
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 5_000 },
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  projects: [
    {
      name: 'chromium-extension',
      testMatch: [
        'extension-load.spec.ts',
        'gmail-adapter.spec.ts',
        '**/*-adapter.spec.ts',
        'popup.spec.ts',
        'report.spec.ts',
        'link-warning.spec.ts',
        'onboarding-flow.spec.ts',
        'options-whitelist.spec.ts',
        'options-appearance.spec.ts',
        'options-locale.spec.ts',
        'contextmenu-resolver.spec.ts',
        'install-onboarding-gmail.spec.ts',
        'dynamic-content-registration.spec.ts',
        'unknown-pixel-neutralization.spec.ts',
        'gmail-proxy-dnr.spec.ts',
        'protonmail-message-iframe.spec.ts',
        'trial-expiry-upgrade.spec.ts',
        'license-key-activation.spec.ts',
        'checkout-auto-activation.spec.ts',
        'edge-cases.spec.ts',
      ],
    },
  ],
});
