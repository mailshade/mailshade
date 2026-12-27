import type { RuntimeMessage } from '../core/types';

export async function sendToBackground<T = unknown>(msg: RuntimeMessage): Promise<T> {
  return browser.runtime.sendMessage(msg);
}
