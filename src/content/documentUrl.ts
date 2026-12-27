/**
 * Resolve the provider page URL for ordinary and origin-fallback frames.
 *
 * Outlook/Proton can render a message in about:/data:/blob: related frames.
 * Using that opaque frame URL would misclassify provider-origin images as
 * direct external delivery, so prefer the matching ancestor/top HTTP origin.
 */
export function effectiveDocumentUrl(): string {
  const currentUrl = safeRead(() => window.location.href) ?? '';
  const ancestorUrl = safeRead(() => window.location.ancestorOrigins?.[0]);
  const topUrl = safeRead(() => window.top?.location.href);
  return resolveEffectiveDocumentUrl({ currentUrl, ancestorUrl, topUrl });
}

/** @internal Pure resolver exported for boundary tests. */
export function resolveEffectiveDocumentUrl(input: {
  currentUrl: string;
  ancestorUrl?: string;
  topUrl?: string;
}): string {
  if (isHttpUrl(input.currentUrl)) return input.currentUrl;
  if (isHttpUrl(input.ancestorUrl)) return input.ancestorUrl as string;
  if (isHttpUrl(input.topUrl)) return input.topUrl as string;
  return input.currentUrl;
}

function safeRead(read: () => string | undefined): string | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function isHttpUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}
