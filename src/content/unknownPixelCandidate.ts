import { isTrackerDbAvailable, lookupVendorByUrl } from '../core/trackerDb';
import { canonicalNonUrlText } from '../core/nonUrlText';
import type { ClientId, SenderRef, Settings } from '../core/types';
import {
  classifyUnknownPixel,
  type UnknownPixelClassification,
  type PixelPresentation,
} from './pixelClassifier';

export interface UnknownPixelActionShape {
  renderedUrl: string;
  classification: UnknownPixelClassification;
}

export interface UnknownPixelActionCandidate extends UnknownPixelActionShape {
  sender: SenderRef;
}

/**
 * Objective single-owner partition for an unknown-pixel DOM action.
 *
 * The base reporter yields this shape even while a provider's sender header
 * is still mounting. The dedicated runtime then layers sender parsing and its
 * allowlist immediately before mutation. This prevents a late sender from
 * turning one image into separate base and action events without relaxing the
 * fail-closed mutation gate.
 */
export function actionOwnedUnknownDirect(input: {
  image: HTMLImageElement;
  pageUrl: string;
  client: ClientId;
  settings: Settings;
  openedMessage: boolean;
}): UnknownPixelActionShape | undefined {
  if (
    !input.openedMessage ||
    input.settings.unknownPixelAction !== 'neutralize-high-confidence' ||
    !input.settings.clients[input.client] ||
    !isTrackerDbAvailable()
  ) {
    return undefined;
  }

  const renderedUrl = resolveRenderedImageUrl(input.image);
  const classification = classifyUnknownPixel({
    renderedUrl,
    pageUrl: input.pageUrl,
    presentation: imagePresentation(input.image),
  });
  if (!classification.neutralizationEligible) return undefined;
  if (lookupVendorByUrl(classification.classificationUrl)) return undefined;
  if (
    domainMatchesList(
      safeHostname(classification.classificationUrl),
      input.settings.whitelistedDomains,
    )
  ) {
    return undefined;
  }

  return { renderedUrl, classification };
}

/** Mutation authorization layered on the objective single-owner partition. */
export function actionEligibleUnknownDirect(input: {
  image: HTMLImageElement;
  pageUrl: string;
  client: ClientId;
  settings: Settings;
  rawSender: { name: string; email: string } | null | undefined;
  openedMessage: boolean;
}): UnknownPixelActionCandidate | undefined {
  const owned = actionOwnedUnknownDirect(input);
  if (!owned) return undefined;
  const sender = normalizedSender(input.rawSender);
  if (!sender || senderMatchesList(sender.email, input.settings.whitelistedSenders)) {
    return undefined;
  }
  return { ...owned, sender };
}

function normalizedSender(
  raw: { name: string; email: string } | null | undefined,
): SenderRef | undefined {
  if (!raw) return undefined;
  const email = raw.email.trim().toLowerCase();
  if (/\s/.test(email)) return undefined;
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

  const name = canonicalNonUrlText(raw.name, 256, true) ?? '';
  return { name, email, emailDomain };
}

function imagePresentation(image: HTMLImageElement): PixelPresentation {
  const style = image.style;
  return {
    width: explicitDimension(image, 'width'),
    height: explicitDimension(image, 'height'),
    hidden:
      image.hidden ||
      image.getAttribute('aria-hidden') === 'true' ||
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0',
  };
}

function explicitDimension(
  image: HTMLImageElement,
  dimension: 'width' | 'height',
): number | undefined {
  const inlineStyle = image.style[dimension].trim().toLowerCase();
  if (inlineStyle) {
    const match = /^(?:(?:\d+(?:\.\d+)?|\.\d+)px|0(?:\.0+)?)$/.exec(inlineStyle);
    if (!match) return undefined;
    const value = Number.parseFloat(inlineStyle);
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  const attribute = image.getAttribute(dimension)?.trim() ?? '';
  if (!/^\d+$/.test(attribute)) return undefined;
  const value = Number(attribute);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function resolveRenderedImageUrl(image: HTMLImageElement): string {
  const current = image.currentSrc;
  if (/^https?:/i.test(current)) return current;

  // currentSrc can lag one microtask behind a provider's srcset reassignment.
  // A single responsive candidate is unambiguous; multiple candidates cannot
  // be mapped to the active DPR/media branch and therefore fail open.
  const sets = [image.getAttribute('srcset') ?? ''];
  if (image.parentElement?.tagName === 'PICTURE') {
    sets.push(
      ...Array.from(image.parentElement.querySelectorAll<HTMLSourceElement>('source[srcset]')).map(
        (source) => source.getAttribute('srcset') ?? '',
      ),
    );
  }
  const responsiveCandidates = new Set<string>();
  const hasResponsiveSource = sets.some((set) => set.trim().length > 0);
  for (const set of sets) {
    for (const candidate of set.split(',')) {
      const url = candidate.trim().split(/\s+/, 1)[0] ?? '';
      if (/^https?:/i.test(url)) responsiveCandidates.add(url);
    }
  }
  if (hasResponsiveSource) {
    return responsiveCandidates.size === 1 ? [...responsiveCandidates][0]! : '';
  }

  const src = image.src || image.getAttribute('src') || '';
  return /^https?:/i.test(src) ? src : current || src;
}

function senderMatchesList(emailValue: string, entries: readonly string[]): boolean {
  const email = emailValue.trim().toLowerCase();
  const domain = email.split('@')[1] ?? '';
  return entries.some((raw) => {
    const value = raw
      .trim()
      .toLowerCase()
      .replace(/^mailto:/, '')
      .replace(/^\*?@/, '');
    if (!value) return false;
    if (value.includes('@')) return email === value;
    return domain === value || domain.endsWith(`.${value}`);
  });
}

function domainMatchesList(hostname: string, entries: readonly string[]): boolean {
  const host = hostname.trim().toLowerCase();
  return entries.some((raw) => {
    const value = raw
      .trim()
      .toLowerCase()
      .replace(/^\*\.?/, '');
    return Boolean(value && (host === value || host.endsWith(`.${value}`)));
  });
}

function safeHostname(value: string): string {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return '';
  }
}
