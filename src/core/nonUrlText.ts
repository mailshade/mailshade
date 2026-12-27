const URL_SCHEME_AT_BOUNDARY = /(?:^|[\s([\]{}<>"'=])[a-z][a-z0-9+.-]*:/i;
const EMBEDDED_SENSITIVE_SCHEME =
  /(?:[a-z][a-z0-9+.-]*:\/\/|(?:https?|ftp|file|data|blob|cid|mailto|javascript|chrome-extension):)/i;
const ENCODED_BYTE = /%[0-9a-f]{2}/i;
const MAX_DECODE_PASSES = 3;

/**
 * Keep the original bounded label/token only when repeated URL decoding can
 * never reveal a scheme or control character. Decode errors and encoding
 * deeper than the fixed inspection budget fail closed.
 */
export function canonicalNonUrlText(
  value: unknown,
  maxLength: number,
  allowEmpty = false,
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return allowEmpty ? '' : undefined;
  if (text.length > maxLength) return undefined;

  let inspected = text;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass += 1) {
    if (
      inspected.length > maxLength ||
      hasControlCharacter(inspected) ||
      URL_SCHEME_AT_BOUNDARY.test(inspected.trim()) ||
      EMBEDDED_SENSITIVE_SCHEME.test(inspected)
    ) {
      return undefined;
    }
    // A literal percent sign is valid display text. Decode only when a
    // complete encoded byte is present; if decoding that mixed string throws,
    // reject it instead of guessing which part was intended as data.
    if (!ENCODED_BYTE.test(inspected)) return text;
    if (pass === MAX_DECODE_PASSES) return undefined;
    try {
      const decoded = decodeURIComponent(inspected);
      if (decoded === inspected) return text;
      inspected = decoded;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
