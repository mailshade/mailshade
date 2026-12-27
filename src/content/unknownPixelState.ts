import type { ImageDelivery } from '../core/types';

export const UNKNOWN_PIXEL_DOM_MARKER = 'data-mailshade-pixel-neutralized';
export const UNKNOWN_PIXEL_INERT_SRC = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
const UNKNOWN_PIXEL_STATE_KEY = '__mailshadeUnknownPixelStateV1';

export interface SavedPictureSource {
  element: HTMLSourceElement;
  srcset: string | null;
  sizes: string | null;
}

export interface NeutralizedPixelRecord {
  /** Kept only in this document's isolated-world WeakMap. Never persisted. */
  originalUrl: string;
  classificationUrl: string;
  delivery: ImageDelivery;
  elementId: string;
  originalSrc: string | null;
  originalSrcset: string | null;
  originalSizes: string | null;
  pictureSources: SavedPictureSource[];
}

interface UnknownPixelDocumentState {
  records: WeakMap<HTMLImageElement, NeutralizedPixelRecord>;
  sequence: number;
  nonce: string;
}

function state(): UnknownPixelDocumentState {
  const holder = globalThis as typeof globalThis & {
    [UNKNOWN_PIXEL_STATE_KEY]?: UnknownPixelDocumentState;
  };
  if (!holder[UNKNOWN_PIXEL_STATE_KEY]) {
    Object.defineProperty(holder, UNKNOWN_PIXEL_STATE_KEY, {
      configurable: true,
      value: {
        records: new WeakMap<HTMLImageElement, NeutralizedPixelRecord>(),
        sequence: 0,
        nonce: createOpaqueNonce(),
      },
    });
  }
  return holder[UNKNOWN_PIXEL_STATE_KEY] as UnknownPixelDocumentState;
}

export function getNeutralizedPixelRecord(
  image: HTMLImageElement,
): NeutralizedPixelRecord | undefined {
  return state().records.get(image);
}

export function createNeutralizedPixelRecord(
  image: HTMLImageElement,
  input: Pick<NeutralizedPixelRecord, 'originalUrl' | 'classificationUrl' | 'delivery'>,
): NeutralizedPixelRecord {
  const shared = state();
  shared.sequence += 1;
  const picture = image.parentElement?.tagName === 'PICTURE' ? image.parentElement : null;
  return {
    ...input,
    elementId: `px-${shared.nonce}-${shared.sequence.toString(36)}`,
    originalSrc: image.getAttribute('src'),
    originalSrcset: image.getAttribute('srcset'),
    originalSizes: image.getAttribute('sizes'),
    pictureSources: picture
      ? Array.from(picture.querySelectorAll<HTMLSourceElement>('source')).map((element) => ({
          element,
          srcset: element.getAttribute('srcset'),
          sizes: element.getAttribute('sizes'),
        }))
      : [],
  };
}

export function rememberNeutralizedPixel(
  image: HTMLImageElement,
  record: NeutralizedPixelRecord,
): void {
  state().records.set(image, record);
}

export function forgetNeutralizedPixel(image: HTMLImageElement): void {
  state().records.delete(image);
}

/** Observable inert state shared with the base bundle without exposing raw URL data. */
export function imageHasNeutralizedPixelDomState(image: HTMLImageElement): boolean {
  const picture = image.parentElement?.tagName === 'PICTURE' ? image.parentElement : null;
  return (
    image.getAttribute('src') === UNKNOWN_PIXEL_INERT_SRC &&
    !image.hasAttribute('srcset') &&
    !image.hasAttribute('sizes') &&
    !picture?.querySelector('source[srcset], source[sizes]')
  );
}

function createOpaqueNonce(): string {
  const values = new Uint32Array(3);
  try {
    globalThis.crypto.getRandomValues(values);
    return Array.from(values, (value) => value.toString(36)).join('-');
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }
}
