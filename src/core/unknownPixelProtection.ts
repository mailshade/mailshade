/**
 * Parse provider proxy URLs for in-memory classification only.
 *
 * Unknown-pixel protection deliberately does not compile these values into
 * declarativeNetRequest rules: DNR cannot see rendered image dimensions and
 * would therefore turn a tracker-like URL on a legitimate large image into a
 * false-positive network block.
 */

/**
 * Recover the original image URL from a real Gmail proxy URL without accepting
 * userinfo/lookalike authorities. Returns undefined for every other URL.
 */
export function gmailProxyOriginalImageUrl(value: string): string | undefined {
  let proxy: URL;
  try {
    proxy = new URL(value);
  } catch {
    return undefined;
  }

  const proxyHost = proxy.hostname.toLowerCase();
  if (
    proxy.protocol !== 'https:' ||
    proxy.username ||
    proxy.password ||
    (proxyHost !== 'googleusercontent.com' && !proxyHost.endsWith('.googleusercontent.com')) ||
    !/^\/(?:proxy|meips)\//.test(proxy.pathname) ||
    proxy.hash.length <= 1
  ) {
    return undefined;
  }

  const rawFragment = proxy.hash.slice(1);
  const candidates = [rawFragment];
  try {
    const decoded = decodeURIComponent(rawFragment);
    if (decoded !== rawFragment) candidates.push(decoded);
  } catch {
    // A malformed percent escape is not a trustworthy embedded URL.
  }

  for (const candidate of candidates) {
    try {
      const original = new URL(candidate);
      if (
        (original.protocol === 'https:' || original.protocol === 'http:') &&
        !original.username &&
        !original.password &&
        original.hostname
      ) {
        return original.href;
      }
    } catch {
      // Try the next single-decoding candidate.
    }
  }
  return undefined;
}

/** Use the tracker origin, not googleusercontent.com, for DOM classification. */
export function imageClassificationUrl(value: string): string {
  return gmailProxyOriginalImageUrl(value) ?? value;
}
