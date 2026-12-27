# Модель данных

> Состояние схемы на 2026-07-14. Источник истины для TypeScript-полей —
> `src/core/types.ts`; для IndexedDB — `src/core/db.ts`.

## `BlockedEvent`

Одна локальная запись о tracker resource, найденном content script в
конкретном rendered message view. Название типа историческое: запись означает
**детекцию**, а не доказательство, что каждый такой resource был заблокирован
DNR. Известные pixel domains блокируются отдельным bundled DNR ruleset.

```ts
type BlockedEvent = {
  id: string; // deterministic local id for one resource occurrence
  timestamp: number; // unix ms
  type: 'pixel' | 'link';
  evidenceKind?: 'known-pixel-endpoint' | 'heuristic-pixel' | 'known-link-redirect';
  confidence?: 'confirmed' | 'suspected';
  outcome?: 'detected' | 'dom-neutralized';
  delivery?: 'direct' | 'gmail-proxy' | 'provider-proxy' | 'unknown';

  url: string; // tracker origin only, e.g. "https://example.com/"
  domain: string; // normalized tracker hostname
  trackerVendor?: string;

  client: ClientId;
  tabId: number; // numeric Chrome tab id, -1 when unavailable
  sender?: SenderRef;
  message?: MessageContext;
  occurrenceId?: string; // one mounted/opened DOM view
};

type ClientId = 'gmail' | 'outlook' | 'office365' | 'superhuman' | 'yahoo' | 'protonmail';

type SenderRef = {
  name: string;
  email: string;
  emailDomain: string;
  vendor?: string;
};

type MessageContext = {
  messageId?: string; // opaque provider identifier
  threadId?: string; // opaque provider identifier
};
```

Full page, image, tracking-link, and decoded destination URLs are handled in
memory. They are not persisted as readable event fields: `url` is reduced to
`URL.origin + '/'`. Full resource URL and current page location can influence
the derived `id` / `occurrenceId`; a DOM-neutralized heuristic instead uses an
cryptographically random opaque per-element id held in the isolated-world
WeakMap and reused for bounded delivery retries. Raw paths, queries,
fragments, tab URLs, and decoded destinations are not stored. There are no persisted `tabUrl`,
`linkOriginal`, `linkResolved`, or `userAction` fields.

`dom-neutralized` означает замену rendered image source на inert data URL и не
доказывает, что MutationObserver успел предотвратить первый network request.
Heuristic pixels всегда `suspected`; Gmail/provider proxy delivery не может
получить этот outcome и остаётся `detected`.

Content scripts inspect image/link elements and sender metadata, but do not
read or persist subject text, body text, attachments, or recipient lists.

## `SenderStat`

`senderStats` is a local materialized summary keyed by sender email domain.
User-facing report ranges and filters are computed from `events`; they do not
depend on stale all-time summary values.

```ts
type SenderStat = {
  emailDomain: string;
  vendor?: string;
  totalEvents: number;
  pixelEvents: number;
  linkEvents: number;
  uniqueSenders: number;
  firstSeen: number;
  lastSeen: number;
  last7days: number;
  last30days: number;
  last90days: number;
};
```

When retention deletes old events, the table is rebuilt from the surviving
event rows in the same Dexie transaction.

## `TrackerVendor`

The bundled vendor map is used locally.

```ts
type TrackerVendor = {
  domain: string;
  vendor: string;
  category: 'marketing' | 'sales' | 'crm' | 'analytics' | 'support' | 'other';
  icon?: string;
};
```

## `Settings`

```ts
type Settings = {
  clients: Record<ClientId, boolean>;
  adBlockingMode: 'off' | 'webmail';
  unknownPixelAction: 'detect-only' | 'neutralize-high-confidence';
  aggressiveness: 'strict' | 'balanced' | 'permissive';
  blockLinkTrackers: boolean;
  showInPageIndicator: boolean;
  showLinkWarning: boolean;
  whitelistedSenders: string[]; // legacy key: mute local detection/link warning
  blockedSenders: string[]; // legacy key: force strict heuristic scan
  whitelistedDomains: string[]; // network allow + suppress local detection/warning
  defaultDateRange: '7d' | '30d' | '90d' | 'all';
  theme: 'light' | 'dark' | 'auto';
  locale: 'en' | 'ru' | 'es' | 'de' | 'fr' | 'pt_BR' | 'ja' | 'zh_CN' | 'it' | 'ko' | 'auto';
  reduceMotion: boolean;
  showToasts: boolean;
  telemetryEnabled: boolean; // crash-report opt-in, default false
  shortcuts: {
    openPopup: string;
    openReport: string;
  };
};
```

The complete settings object is stored in `chrome.storage.sync`; Chrome may
sync it across the user's signed-in browser instances. This includes enabled
clients, both independent default-off action intents, and user-created
sender/domain lists. A muted sender can suppress local
detection/UI/link interception but cannot undo a known pixel request that DNR
blocked before sender attribution. A strict-scan sender forces strict pixel
heuristics; it does not block the email or enable DOM-neutralization.
Tracker-domain allow entries create
higher-priority DNR allow rules and suppress local detection/link warning.
Secrets and license state are not part of `Settings`.

## `LicenseState` and checkout state

```ts
type LicenseState = {
  installedAt: number;
  trialEndsAt: number;
  trialMinDaysSeen?: number;
  trialDismissedUpgradePrompt?: number;
  licenseKey?: string;
  licenseProductId?: string;
  licenseCustomerId?: string;
  licenseActivatedAt?: number;
  licenseLastValidatedAt?: number;
  licenseExpiresAt?: number | null;
  licenseIsLifetime?: boolean;
  licenseIsFounder?: boolean;
  licenseRevoked?: boolean;
  historyRetentionGraceEndsAt?: number;
};

type PendingCheckoutActivation = {
  activationToken: string;
  checkoutId?: string;
  plan?: 'founders' | 'lifetime' | 'annual' | 'monthly';
  createdAt: number;
};
```

License/trial, onboarding, and pending checkout activation records live in
`chrome.storage.local`. Pending checkout state expires after 48 hours.

## Runtime messaging

The production reporting path is `event:report`; it is independent of DNR
feedback callbacks.

```ts
type RuntimeMessage =
  | { type: 'event:report'; event: BlockedEvent }
  | { type: 'event:list'; filter: EventFilter }
  | { type: 'report:get'; filter: ReportFilter }
  | { type: 'sender:block'; emailDomain: string }
  | { type: 'sender:whitelist'; emailDomain: string }
  | { type: 'sender:resolve'; tabId: number }
  | { type: 'link:unwrap'; url: string }
  | { type: 'settings:get' }
  | { type: 'settings:update'; patch: Partial<Settings> }
  | { type: 'license:get' }
  | { type: 'license:activate'; key: string; provider?: 'polar' | 'lemonsqueezy' }
  | { type: 'license:deactivate' }
  | { type: 'billing:checkout'; plan: 'founders' | 'lifetime' | 'annual' | 'monthly' }
  | { type: 'billing:activate'; checkoutId: string }
  | { type: 'billing:portal' }
  | { type: 'export:csv'; filter: ReportFilter }
  | { type: 'data:export' }
  | { type: 'data:clear-history' }
  | { type: 'data:clear-all' };
```

`event:report` carries the already minimized event. The background fills only
the numeric `tabId` from `runtime.MessageSender` when it was unavailable,
deduplicates by `id`, writes IndexedDB, and broadcasts `blockedEvent:new` after
a successful insert. `sender:block` and `sender:whitelist` are legacy wire
names: the former adds a strict-scan sender, while the latter mutes local
detection/UI/link warning for a sender; neither action blocks the email itself.
`billing:activate` from the first-party success page is reachable only through
the narrow checkout bridge that background dynamically registers after the
optional `https://mailshade.org/*` checkout grant and removes on grant revoke.

## Storage layout

| Storage                 | Data                                        | Transmission / retention                                                                                                 |
| ----------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `chrome.storage.sync`   | `mailshade.settings`                        | Chrome may sync it according to the user's Chrome Sync settings                                                          |
| `chrome.storage.local`  | license/trial, onboarding, pending checkout | Local browser profile; paid fields are transmitted only during the optional paid actions described in the privacy policy |
| IndexedDB `MailshadeDB` | `BlockedEvent[]`, `SenderStat[]`            | Local only; Free UI shows seven days; see the 14-day post-entitlement retention grace below                              |
| Bundled JSON            | vendor map and DNR rules                    | Packaged with the extension; no runtime rule-feed request                                                                |

```ts
class MailshadeDB extends Dexie {
  events!: Table<BlockedEvent, string>;
  senderStats!: Table<SenderStat, string>;

  constructor() {
    super('MailshadeDB');
    this.version(1).stores({
      events: 'id, timestamp, type, client, domain, [client+timestamp]',
      senderStats: 'emailDomain, lastSeen, totalEvents',
    });
  }
}
```

There is no settings table in IndexedDB.

## Deduplication and message attribution

- A mounted/opened DOM view receives an `occurrenceId`; repeated polling of
  that view reuses the same id.
- Closing/reopening or remounting creates a new occurrence and can produce a
  new legitimate event.
- An inbox eye matches only an equal opaque `messageId` or `threadId`. Sender
  domain is deliberately not a fallback, so unrelated messages from one sender
  do not inherit each other's event.
- The opened-message banner receives only events detected inside the current
  opened-message root during that scan.
- A `link` event means a recognized tracking redirect was present in the
  message; it is not a persisted click history or user-action record.

## Reports and retention

Report queries aggregate the requested event rows at read time. The trusted
background boundary applies tier limits:

- Free: rolling seven-day history and top 10 sender domains;
- active trial / Pro: all available history and top 30 sender domains;
- CSV export: active trial / Pro only;
- muted/strict-scan sender controls: active trial / Pro only;
- link detection/local decoding and tracker-domain network allow rules: every tier;
- complete JSON privacy export: every tier.

Free visibility remains seven days immediately after a trial or paid entitlement
ends. Local rows outside that visible window may remain only through a fixed
14-day post-entitlement recovery/export grace; this does not restore Pro report,
CSV, or sender-control access. The complete JSON privacy export can include rows
that are still retained during the grace.

Background boot maintenance and the hourly `history-prune` alarm skip physical
deletion through the exact grace boundary. After the grace ends, scheduled
maintenance deletes rows older than seven days and rebuilds `senderStats`.
Active trial/Pro history has no application-level age cutoff.

## Export and deletion

The Pro CSV schema is:

```text
time,sender_name,sender_email,tracker_domain,tracker_vendor,type,client
```

CSV deliberately contains the minimized tracker domain, not a full resource
URL.

The every-tier JSON export contains the current `events`, `senderStats`, merged
`settings`, extension version, and raw Mailshade-owned `chrome.storage.sync`
and `chrome.storage.local` objects. A complete export can therefore include a
license key and pending checkout token.

- `Clear history` deletes IndexedDB events and sender statistics only.
- `Clear all data` deletes those tables and Mailshade's sync/local storage.
- Host-permission grants are managed by Chrome and are not deleted as a
  Mailshade storage record.
