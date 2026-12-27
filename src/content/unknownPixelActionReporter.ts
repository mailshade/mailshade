import type {
  BlockedEvent,
  ClientId,
  MessageContext,
  RuntimeMessage,
  SenderRef,
} from '../core/types';
import { canonicalNonUrlText } from '../core/nonUrlText';
import type { ClientAdapter } from './injector';
import type { NeutralizedPixelRecord } from './unknownPixelState';

/** Build one origin-only event for the image whose DOM mutation succeeded. */
export function createUnknownPixelActionEvent(input: {
  adapter: ClientAdapter;
  root: HTMLElement;
  client: ClientId;
  sender: SenderRef;
  record: NeutralizedPixelRecord;
  timestamp?: number;
}): BlockedEvent | undefined {
  let parsed: URL;
  try {
    parsed = new URL(input.record.classificationUrl);
  } catch {
    return undefined;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    return undefined;
  }

  const message = actionMessageContext(input.adapter, input.root);
  return {
    id: `action-${input.record.elementId}`,
    timestamp: input.timestamp ?? Date.now(),
    type: 'pixel',
    evidenceKind: 'heuristic-pixel',
    confidence: 'suspected',
    outcome: 'dom-neutralized',
    delivery: 'direct',
    url: `${parsed.origin}/`,
    domain: parsed.hostname.toLowerCase(),
    client: input.client,
    tabId: -1,
    sender: input.sender,
    ...(message ? { message } : {}),
    occurrenceId: `view-${input.record.elementId}`,
  };
}

/** Retry-safe transport for an already sanitized, scoped action event. */
export async function reportUnknownPixelAction(event: BlockedEvent): Promise<boolean> {
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome
    ?.runtime;
  if (!runtime || typeof runtime.sendMessage !== 'function') return false;
  const message: RuntimeMessage = { type: 'event:report', event };
  try {
    const response = (await chrome.runtime.sendMessage(message)) as { ok?: unknown } | undefined;
    return response?.ok === true;
  } catch {
    return false;
  }
}

function actionMessageContext(
  adapter: ClientAdapter,
  root: HTMLElement,
): MessageContext | undefined {
  const raw = adapter.extractMessageContext(root, 'opened');
  if (!raw) return undefined;
  const messageId = boundedProviderId(raw.messageId);
  const threadId = boundedProviderId(raw.threadId);
  return messageId || threadId
    ? { ...(messageId ? { messageId } : {}), ...(threadId ? { threadId } : {}) }
    : undefined;
}

function boundedProviderId(value: string | undefined): string | undefined {
  return canonicalNonUrlText(value, 512);
}
