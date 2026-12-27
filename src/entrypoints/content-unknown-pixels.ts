/**
 * Opt-in high-confidence unknown-pixel DOM neutralizer.
 *
 * Background registers this unlisted document_start bundle separately for
 * each enabled/granted client only while the user selects the action mode.
 */

import { unknownPixelContentScriptRuntimeId } from '../core/contentScripts';
import type { ClientId } from '../core/types';
import { runContentScriptOnce } from '../content/clients/base';
import { gmailAdapter } from '../content/clients/gmail.adapter';
import { outlookAdapter } from '../content/clients/outlook.adapter';
import { protonmailAdapter } from '../content/clients/protonmail.adapter';
import { superhumanAdapter } from '../content/clients/superhuman.adapter';
import { yahooAdapter } from '../content/clients/yahoo.adapter';
import type { ClientAdapter } from '../content/injector';
import { installUnknownPixelNeutralizer } from '../content/pixelNeutralizer';

export default defineContentScript({
  matches: [
    'https://mail.google.com/*',
    'https://outlook.live.com/*',
    'https://outlook.office.com/*',
    'https://outlook.office365.com/*',
    'https://mail.superhuman.com/*',
    'https://mail.yahoo.com/*',
    'https://mail.proton.me/*',
  ],
  runAt: 'document_start',
  allFrames: true,
  matchOriginAsFallback: true,
  main() {
    if (typeof document === 'undefined') return;
    const target = currentTarget();
    if (!target) return;
    runContentScriptOnce(unknownPixelContentScriptRuntimeId(target.client), (lifecycle) => {
      installUnknownPixelNeutralizer({ ...target, lifecycle });
    });
  },
});

function currentTarget(): { client: ClientId; adapter: ClientAdapter } | undefined {
  const hostname = effectiveMailHostname();
  if (hostname === 'mail.google.com') return { client: 'gmail', adapter: gmailAdapter };
  if (hostname === 'outlook.live.com') return { client: 'outlook', adapter: outlookAdapter };
  if (hostname === 'outlook.office.com' || hostname === 'outlook.office365.com') {
    return { client: 'office365', adapter: outlookAdapter };
  }
  if (hostname === 'mail.superhuman.com') {
    return { client: 'superhuman', adapter: superhumanAdapter };
  }
  if (hostname === 'mail.yahoo.com') return { client: 'yahoo', adapter: yahooAdapter };
  if (hostname === 'mail.proton.me') {
    // The top-frame adapter owns Proton's same-origin message iframe and
    // attaches an observer to its document. Keeping one owner preserves the
    // isolated-world WeakMap observation consumed by top-frame reporting.
    if (!isTopFrame()) return undefined;
    return { client: 'protonmail', adapter: protonmailAdapter };
  }
  return undefined;
}

function isTopFrame(): boolean {
  try {
    return window.top === window;
  } catch {
    return false;
  }
}

function effectiveMailHostname(): string {
  if (location.hostname) return location.hostname.toLowerCase();
  try {
    const ancestor = location.ancestorOrigins?.[0];
    if (ancestor) return new URL(ancestor).hostname.toLowerCase();
    return window.top?.location.hostname.toLowerCase() ?? '';
  } catch {
    return '';
  }
}
