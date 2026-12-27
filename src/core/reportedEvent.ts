import type {
  BlockedEvent,
  ClientId,
  ImageDelivery,
  MessageContext,
  SenderRef,
  Settings,
} from './types';
import { canonicalNonUrlText } from './nonUrlText';

type RuntimeReportedEvent = Omit<BlockedEvent, 'delivery' | 'outcome'> & {
  delivery?: unknown;
  outcome?: unknown;
};

const REPORTED_DELIVERIES: readonly ImageDelivery[] = [
  'direct',
  'gmail-proxy',
  'provider-proxy',
  'unknown',
];
const REPORTED_CLIENTS: readonly ClientId[] = [
  'gmail',
  'outlook',
  'office365',
  'superhuman',
  'yahoo',
  'protonmail',
];
const OPAQUE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function isReportedDelivery(value: unknown): value is ImageDelivery {
  return REPORTED_DELIVERIES.includes(value as ImageDelivery);
}

function isReportedClient(value: unknown): value is ClientId {
  return REPORTED_CLIENTS.includes(value as ClientId);
}

function canonicalOpaqueToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const token = value.trim();
  return OPAQUE_TOKEN.test(token) ? token : undefined;
}

function canonicalBoundedText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text && text.length <= maxLength && !hasControlCharacter(text) ? text : undefined;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function evidenceMatchesType(event: RuntimeReportedEvent): boolean {
  if (event.evidenceKind === undefined) return true;
  if (event.type === 'pixel') {
    return (
      event.evidenceKind === 'known-pixel-endpoint' || event.evidenceKind === 'heuristic-pixel'
    );
  }
  return event.type === 'link' && event.evidenceKind === 'known-link-redirect';
}

function isGmailImageProxyUrl(parsed: URL): boolean {
  const hostname = parsed.hostname.toLowerCase();
  const googleusercontentHost =
    hostname === 'googleusercontent.com' || hostname.endsWith('.googleusercontent.com');
  return (
    googleusercontentHost &&
    (parsed.pathname === '/proxy' ||
      parsed.pathname.startsWith('/proxy/') ||
      parsed.pathname === '/meips' ||
      parsed.pathname.startsWith('/meips/'))
  );
}

function canonicalHttpOrigin(
  value: unknown,
): { url: string; domain: string; gmailProxy: boolean } | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return {
      url: `${parsed.origin}/`,
      domain: parsed.hostname.toLowerCase(),
      gmailProxy: isGmailImageProxyUrl(parsed),
    };
  } catch {
    return undefined;
  }
}

function canonicalSender(value: unknown): SenderRef | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const reported = value as Partial<SenderRef>;
  const rawName = typeof reported.name === 'string' ? reported.name.trim() : undefined;
  const name = rawName === '' ? '' : canonicalNonUrlText(rawName, 256);
  const email = canonicalBoundedText(reported.email, 320)?.toLowerCase();
  if (name === undefined || !email || /\s/.test(email)) return undefined;
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1 || email.indexOf('@') !== at) return undefined;
  const emailDomain = email.slice(at + 1);
  if (
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?))+$/i.test(
      emailDomain,
    )
  ) {
    return undefined;
  }

  const sender: SenderRef = {
    name,
    email,
    emailDomain,
  };
  const vendor = canonicalNonUrlText(reported.vendor, 128);
  if (vendor) sender.vendor = vendor;
  return sender;
}

function canonicalMessage(value: unknown): MessageContext | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const reported = value as Partial<MessageContext>;
  const message: MessageContext = {};
  const messageId = canonicalProviderId(reported.messageId);
  const threadId = canonicalProviderId(reported.threadId);
  if (messageId) message.messageId = messageId;
  if (threadId) message.threadId = threadId;
  return messageId || threadId ? message : undefined;
}

function canonicalProviderId(value: unknown): string | undefined {
  return canonicalNonUrlText(value, 512);
}

/**
 * Rebuild a content-script report at the service-worker trust boundary.
 *
 * The content script is allowed to report an observation, but it cannot
 * promote heuristic evidence, claim an unsupported action, or choose the
 * persisted URL/domain representation. Malformed type/evidence pairs and
 * non-HTTP(S) origins are rejected instead of entering history.
 */
export function canonicalizeReportedEvent(
  event: BlockedEvent,
  settings: Settings,
): BlockedEvent | undefined {
  if (!event || typeof event !== 'object') return undefined;

  const reported = event as unknown as RuntimeReportedEvent;
  if ((reported.type !== 'pixel' && reported.type !== 'link') || !evidenceMatchesType(reported)) {
    return undefined;
  }
  const id = canonicalOpaqueToken(reported.id);
  const occurrenceId =
    reported.occurrenceId === undefined ? undefined : canonicalOpaqueToken(reported.occurrenceId);
  if (
    !id ||
    (reported.occurrenceId !== undefined && !occurrenceId) ||
    !Number.isSafeInteger(reported.timestamp) ||
    reported.timestamp < 0 ||
    !isReportedClient(reported.client)
  ) {
    return undefined;
  }

  const origin = canonicalHttpOrigin(reported.url);
  if (!origin) return undefined;

  const pixelEvent = reported.type === 'pixel';
  const hasDelivery = pixelEvent && Object.prototype.hasOwnProperty.call(reported, 'delivery');
  const reportedDelivery =
    pixelEvent && isReportedDelivery(reported.delivery) ? reported.delivery : undefined;
  const gmailProxy = pixelEvent && (origin.gmailProxy || reportedDelivery === 'gmail-proxy');
  const delivery: ImageDelivery | undefined = gmailProxy ? 'gmail-proxy' : reportedDelivery;

  const heuristicPixel = pixelEvent && reported.evidenceKind === 'heuristic-pixel';
  const directDelivery = hasDelivery && reportedDelivery === 'direct';
  const neutralizationEnabled = settings.unknownPixelAction === 'neutralize-high-confidence';
  const outcome =
    reported.outcome === 'dom-neutralized' &&
    heuristicPixel &&
    neutralizationEnabled &&
    directDelivery &&
    !gmailProxy
      ? 'dom-neutralized'
      : 'detected';

  const confidence =
    reported.confidence === 'confirmed' &&
    ((reported.type === 'pixel' && reported.evidenceKind === 'known-pixel-endpoint') ||
      (reported.type === 'link' && reported.evidenceKind === 'known-link-redirect'))
      ? 'confirmed'
      : 'suspected';

  // Reconstruct from an explicit schema allowlist. Never spread the runtime
  // report: it is an untrusted transport object and may contain private image
  // URLs or future content-only fields that must not enter persisted history.
  const canonical: BlockedEvent = {
    id,
    timestamp: reported.timestamp,
    type: reported.type,
    confidence,
    outcome,
    url: origin.url,
    domain: origin.domain,
    client: reported.client,
    // The runtime cannot attest its own tab id; background overwrites this
    // from MessageSender immediately after canonicalization.
    tabId: -1,
  };
  canonical.evidenceKind = reported.evidenceKind;
  if (delivery !== undefined) canonical.delivery = delivery;
  const trackerVendor = canonicalNonUrlText(reported.trackerVendor, 128);
  if (trackerVendor) canonical.trackerVendor = trackerVendor;
  const sender = canonicalSender(reported.sender);
  if (sender) canonical.sender = sender;
  const message = canonicalMessage(reported.message);
  if (message) canonical.message = message;
  if (occurrenceId) canonical.occurrenceId = occurrenceId;
  return canonical;
}
