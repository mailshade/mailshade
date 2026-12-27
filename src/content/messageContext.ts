import type { MessageContext } from '../core/types';

const MAX_PROVIDER_ID_LENGTH = 512;

export interface ContextAttributeSpec {
  message: readonly string[];
  thread: readonly string[];
}

/**
 * Read opaque provider ids from the supplied element and its structural
 * ancestors. A descendant fallback covers clients that put the id on a
 * wrapper inside an inbox row. We only inspect explicit id attributes: no
 * subject, aria-label, textContent, or message body is ever persisted.
 */
export function contextFromElement(
  element: HTMLElement,
  spec: ContextAttributeSpec,
): MessageContext | null {
  const messageId = readAttribute(element, spec.message);
  const threadId = readAttribute(element, spec.thread);
  return normalizeMessageContext({ messageId, threadId });
}

export function mergeMessageContexts(
  primary: MessageContext | null | undefined,
  fallback: MessageContext | null | undefined,
): MessageContext | null {
  return normalizeMessageContext({
    messageId: primary?.messageId ?? fallback?.messageId,
    threadId: primary?.threadId ?? fallback?.threadId,
  });
}

export function normalizeMessageContext(
  context: MessageContext | null | undefined,
): MessageContext | null {
  if (!context) return null;
  const messageId = normalizeProviderId(context.messageId);
  const threadId = normalizeProviderId(context.threadId);
  if (!messageId && !threadId) return null;
  return { ...(messageId ? { messageId } : {}), ...(threadId ? { threadId } : {}) };
}

export function messageContextsMatch(
  left: MessageContext | null | undefined,
  right: MessageContext | null | undefined,
): boolean {
  const a = normalizeMessageContext(left);
  const b = normalizeMessageContext(right);
  if (!a || !b) return false;
  // Message ids are stronger than conversation ids. If both sides expose a
  // message id, sharing a thread must not merge two distinct messages.
  if (a.messageId && b.messageId) return a.messageId === b.messageId;
  return Boolean(a.threadId && b.threadId && a.threadId === b.threadId);
}

export function messageContextKey(context: MessageContext | null | undefined): string {
  const normalized = normalizeMessageContext(context);
  if (!normalized) return '';
  return `m:${normalized.messageId ?? ''}|t:${normalized.threadId ?? ''}`;
}

export function contextFromCurrentUrl(patterns: {
  messageParam?: readonly string[];
  threadParam?: readonly string[];
  messagePath?: RegExp;
  threadPath?: RegExp;
}): MessageContext | null {
  let url: URL;
  try {
    url = new URL(window.location.href);
  } catch {
    return null;
  }

  const messageId =
    firstSearchParam(url, patterns.messageParam) ?? firstMatch(url, patterns.messagePath);
  const threadId =
    firstSearchParam(url, patterns.threadParam) ?? firstMatch(url, patterns.threadPath);
  return normalizeMessageContext({ messageId, threadId });
}

function readAttribute(element: HTMLElement, names: readonly string[]): string | undefined {
  let current: HTMLElement | null = element;
  for (let depth = 0; current && depth < 8; depth += 1) {
    const value = firstAttribute(current, names);
    if (value) return value;
    current = current.parentElement;
  }

  for (const name of names) {
    const descendant = element.querySelector<HTMLElement>(`[${name}]`);
    const value = descendant?.getAttribute(name);
    if (value) return value;
  }
  return undefined;
}

function firstAttribute(element: HTMLElement, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = element.getAttribute(name);
    if (value) return value;
  }
  return undefined;
}

function firstSearchParam(url: URL, names: readonly string[] | undefined): string | undefined {
  for (const name of names ?? []) {
    const value = url.searchParams.get(name);
    if (value) return value;
  }
  return undefined;
}

function firstMatch(url: URL, pattern: RegExp | undefined): string | undefined {
  if (!pattern) return undefined;
  const value = `${url.pathname}${url.hash}`;
  return pattern.exec(value)?.[1];
}

function normalizeProviderId(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let normalized = value.trim();
  if (!normalized || normalized.length > MAX_PROVIDER_ID_LENGTH) return undefined;
  try {
    normalized = decodeURIComponent(normalized);
  } catch {
    // Provider IDs may legitimately contain a bare '%' character.
  }
  normalized = normalized.trim();
  return normalized && normalized.length <= MAX_PROVIDER_ID_LENGTH ? normalized : undefined;
}
