import type { ImageDelivery } from '../core/types';
import { gmailProxyOriginalImageUrl, imageClassificationUrl } from '../core/unknownPixelProtection';

const RECIPIENT_QUERY_KEYS = [
  'id',
  'uid',
  'mid',
  'message_id',
  'campaign_id',
  'recipient',
  'email',
] as const;

// These hosts are controlled by the mail provider or its image delivery
// layer. Treating them as direct would let Mailshade take credit for an
// upstream request it cannot observe or prevent.
const PROVIDER_PROXY_HOST_SUFFIXES = [
  'googleusercontent.com',
  'office.net',
  'outlook.com',
  'microsoft.com',
  'proton.me',
  'protonmail.ch',
  'yahoo.com',
  'yahoodns.net',
] as const;

export interface PixelPresentation {
  width?: number;
  height?: number;
  hidden: boolean;
}

export interface UnknownPixelClassification {
  classificationUrl: string;
  delivery: ImageDelivery;
  highConfidenceUrl: boolean;
  tinyOrHidden: boolean;
  neutralizationEligible: boolean;
}

/**
 * Pure, conservative classification used before any DOM mutation.
 *
 * Neutralization requires two independent signals (presentation and URL) and
 * direct delivery. Strict detection settings never relax this action gate.
 */
export function classifyUnknownPixel(input: {
  renderedUrl: string;
  pageUrl: string;
  presentation: PixelPresentation;
}): UnknownPixelClassification {
  const classificationUrl = imageClassificationUrl(input.renderedUrl);
  const delivery = classifyImageDelivery(input.renderedUrl, input.pageUrl);
  const highConfidenceUrl = looksLikeHighConfidencePixelUrl(classificationUrl);
  const tinyOrHidden = isExplicitlyTinyOrHidden(input.presentation);
  return {
    classificationUrl,
    delivery,
    highConfidenceUrl,
    tinyOrHidden,
    neutralizationEligible: delivery === 'direct' && highConfidenceUrl && tinyOrHidden,
  };
}

export function classifyImageDelivery(renderedUrl: string, pageUrl: string): ImageDelivery {
  if (gmailProxyOriginalImageUrl(renderedUrl)) return 'gmail-proxy';

  let image: URL;
  try {
    image = new URL(renderedUrl);
  } catch {
    return 'unknown';
  }
  if (image.protocol !== 'http:' && image.protocol !== 'https:') return 'unknown';

  const imageHost = image.hostname.toLowerCase();
  if (isProviderProxyHost(imageHost)) return 'provider-proxy';

  try {
    const page = new URL(pageUrl);
    if ((page.protocol === 'http:' || page.protocol === 'https:') && page.origin === image.origin) {
      return 'provider-proxy';
    }
  } catch {
    // A related about:/data: frame is resolved by the caller when possible.
  }
  return 'direct';
}

export function looksLikeHighConfidencePixelUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  const pathSignal = /(?:^|[._/-])(?:open|pixel|beacon|track(?:ing)?)(?:[._/-]|$)/i.test(
    parsed.pathname,
  );
  if (!pathSignal) return false;
  return RECIPIENT_QUERY_KEYS.some((key) => {
    const value = parsed.searchParams.get(key);
    return value !== null && value.trim().length > 0;
  });
}

export function isExplicitlyTinyOrHidden(presentation: PixelPresentation): boolean {
  const tiny =
    presentation.width !== undefined &&
    presentation.height !== undefined &&
    presentation.width >= 0 &&
    presentation.height >= 0 &&
    presentation.width <= 2 &&
    presentation.height <= 2;
  return tiny || presentation.hidden;
}

function isProviderProxyHost(hostname: string): boolean {
  return PROVIDER_PROXY_HOST_SUFFIXES.some(
    (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
  );
}
