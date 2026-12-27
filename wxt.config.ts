import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'wxt';
import { assertProductionBillingConfig } from './scripts/public-billing-config';

const PUBLIC_POLAR_ENV_ALIASES: Record<string, string> = {
  VITE_POLAR_API_BASE: 'POLAR_API_BASE',
  VITE_POLAR_ORG_ID: 'POLAR_ORG_ID',
};

const DEFAULT_POLAR_API_BASE = 'https://api.polar.sh/v1';
const DEFAULT_BILLING_API_BASE = 'https://auth.mailshade.org';
const CHECKOUT_SUCCESS_HOST_PERMISSION = 'https://mailshade.org/*';

function mirrorPublicPolarEnv(mode: string): void {
  const loaded = loadEnvFiles(mode);
  const env = { ...loaded, ...process.env };

  for (const [publicKey, privateKey] of Object.entries(PUBLIC_POLAR_ENV_ALIASES)) {
    const value = env[publicKey] || env[privateKey];
    if (value && !process.env[publicKey]) {
      process.env[publicKey] = value;
    }
  }
}

function loadEnvFiles(mode: string): Record<string, string> {
  return ['.env', '.env.local', `.env.${mode}`, `.env.${mode}.local`].reduce(
    (acc, name) => ({ ...acc, ...readEnvFile(resolve(process.cwd(), name)) }),
    {} as Record<string, string>,
  );
}

function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function readMergedEnv(mode: string): Record<string, string | undefined> {
  return { ...loadEnvFiles(mode), ...process.env };
}

function polarHostPermissions(mode: string): string[] {
  const env = readMergedEnv(mode);
  const apiBase = (env.VITE_POLAR_API_BASE || env.POLAR_API_BASE || DEFAULT_POLAR_API_BASE).trim();
  const polarApiOrigin = apiBase.includes('sandbox-api.polar.sh')
    ? 'https://sandbox-api.polar.sh/*'
    : 'https://api.polar.sh/*';
  return [polarApiOrigin, billingHostPermission(mode)];
}

function billingHostPermission(mode: string): string {
  const env = readMergedEnv(mode);
  return hostPermissionForBaseUrl(env.VITE_BILLING_API_BASE || DEFAULT_BILLING_API_BASE);
}

function hostPermissionForBaseUrl(value: string): string {
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1');
    return `${url.protocol}//${hostname}/*`;
  } catch {
    return 'https://auth.mailshade.org/*';
  }
}

// https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],

  // WXT generates options_ui automatically from src/entrypoints/options/,
  // but strips fields like `open_in_tab`. Re-attach it here so the settings
  // page opens in a real tab instead of the cramped chrome://extensions
  // modal — the UI has 9 sections and needs the room.
  hooks: {
    'build:manifestGenerated': (_wxt, manifest) => {
      if (manifest.options_ui) manifest.options_ui.open_in_tab = true;

      // WXT promotes matches from runtime content entrypoints to required
      // host permissions. The checkout-success bridge is deliberately
      // registered by the service worker only after this optional grant.
      manifest.host_permissions = (manifest.host_permissions ?? []).filter(
        (origin) => !origin.startsWith('https://mailshade.org/'),
      );
      manifest.optional_host_permissions = [
        ...new Set([
          ...(manifest.optional_host_permissions ?? []),
          CHECKOUT_SUCCESS_HOST_PERMISSION,
        ]),
      ];
    },
  },

  // Forced ASCII output — иначе Dexie `"￿"` sentinel ломает Chromium UTF-8 validation
  // (см. EXTENSIONS_PLAYBOOK §8 lessons learned).
  vite: ({ mode }) => {
    mirrorPublicPolarEnv(mode);
    if (mode === 'production') assertProductionBillingConfig(readMergedEnv(mode));
    return {
      esbuild: { charset: 'ascii' },
    };
  },

  manifest: ({ mode }) => ({
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    // matchOriginAsFallback on dynamically registered scripts is available
    // from Chrome 119 and is required for Outlook's opaque message frames.
    minimum_chrome_version: '119',

    permissions: [
      'storage',
      'declarativeNetRequest',
      'alarms',
      'contextMenus',
      'scripting',
      'activeTab',
    ],

    optional_host_permissions: [
      'https://mail.google.com/*',
      'https://outlook.live.com/*',
      'https://outlook.office.com/*',
      'https://outlook.office365.com/*',
      'https://mail.superhuman.com/*',
      'https://mail.yahoo.com/*',
      'https://mail.proton.me/*',
      CHECKOUT_SUCCESS_HOST_PERMISSION,
      ...polarHostPermissions(mode),
    ],

    action: {
      default_title: 'Mailshade (Alt+M)',
      default_icon: {
        '16': 'icons/16.png',
        '32': 'icons/32.png',
        '48': 'icons/48.png',
        '128': 'icons/128.png',
      },
    },

    commands: {
      // Reserved command opens the action popup natively on every supported
      // Chrome version; browser.action.openPopup() is not generally available
      // until Chrome 127.
      _execute_action: {
        suggested_key: { default: 'Alt+M', mac: 'Alt+M' },
        description: '__MSG_commandOpenPopup__',
      },
      'open-report': {
        suggested_key: { default: 'Alt+Shift+M', mac: 'Alt+Shift+M' },
        description: '__MSG_commandOpenReport__',
      },
    },

    declarative_net_request: {
      rule_resources: [
        // Read-only template. Background clones it into client-scoped dynamic
        // rules after the user enables an inbox.
        { id: 'pixels', enabled: false, path: 'rules/pixels.json' },
        { id: 'links', enabled: false, path: 'rules/links.json' },
        // Mailshade Shield keeps one static ad-server ruleset per client so
        // only inboxes with both user intent and a live host grant are enabled.
        // Every file is network-only, excludes main-frame navigation, and is
        // disabled until background synchronization opts it in.
        { id: 'inbox-ads-gmail', enabled: false, path: 'rules/inbox-ads-gmail.json' },
        { id: 'inbox-ads-outlook', enabled: false, path: 'rules/inbox-ads-outlook.json' },
        {
          id: 'inbox-ads-office365',
          enabled: false,
          path: 'rules/inbox-ads-office365.json',
        },
        {
          id: 'inbox-ads-superhuman',
          enabled: false,
          path: 'rules/inbox-ads-superhuman.json',
        },
        { id: 'inbox-ads-yahoo', enabled: false, path: 'rules/inbox-ads-yahoo.json' },
        {
          id: 'inbox-ads-protonmail',
          enabled: false,
          path: 'rules/inbox-ads-protonmail.json',
        },
      ],
    },

    web_accessible_resources: [
      {
        // trackerDb fetches vendors.json via chrome.runtime.getURL from the
        // content script's page world. Without an explicit WAR entry the
        // fetch fails with TypeError: Failed to fetch (CORS-style block on
        // chrome-extension://), so EVERY adapter loses its vendor → domain
        // mapping and no eye-icon is ever rendered. Restrict the match list
        // to the 7 email-client hosts we actually inject into, not <all_urls>.
        resources: ['trackers/vendors.json', '_locales/*/messages.json'],
        matches: [
          'https://mail.google.com/*',
          'https://outlook.live.com/*',
          'https://outlook.office.com/*',
          'https://outlook.office365.com/*',
          'https://mail.superhuman.com/*',
          'https://mail.yahoo.com/*',
          'https://mail.proton.me/*',
        ],
      },
    ],
  }),

  runner: {
    disabled: false,
    startUrls: ['https://mail.google.com/'],
  },
});
