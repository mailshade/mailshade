/**
 * Logger с маскированием sensitive данных в outputs.
 */

const PREFIX = '[Mailshade]';
const POLAR_KEY = /(polar_[A-Za-z0-9]{6})[A-Za-z0-9]+([A-Za-z0-9]{4})/g;
const EMAIL = /[\w._%+-]+@[\w.-]+\.[\w]{2,}/g;
const URL = /https?:\/\/[^\s]+/g;

function mask(input: unknown): unknown {
  if (typeof input === 'string') {
    return input.replace(POLAR_KEY, '$1***$2').replace(EMAIL, '<email>').replace(URL, '<url>');
  }
  if (Array.isArray(input)) return input.map(mask);
  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, mask(v)]));
  }
  return input;
}

export const log = {
  info: (...args: unknown[]) => console.info(PREFIX, ...args.map(mask)),
  warn: (...args: unknown[]) => console.warn(PREFIX, ...args.map(mask)),
  error: (...args: unknown[]) => console.error(PREFIX, ...args.map(mask)),
};
