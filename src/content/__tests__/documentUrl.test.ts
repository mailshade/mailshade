import { describe, expect, it } from 'vitest';

import { resolveEffectiveDocumentUrl } from '../documentUrl';

describe('resolveEffectiveDocumentUrl', () => {
  it('keeps an ordinary mail document URL', () => {
    expect(
      resolveEffectiveDocumentUrl({
        currentUrl: 'https://outlook.live.com/mail/0/inbox',
        ancestorUrl: 'https://example.invalid',
      }),
    ).toBe('https://outlook.live.com/mail/0/inbox');
  });

  it.each(['about:blank', 'data:text/html,message', 'blob:https://outlook.live.com/frame'])(
    'uses the mail ancestor for an opaque %s frame',
    (currentUrl) => {
      expect(
        resolveEffectiveDocumentUrl({
          currentUrl,
          ancestorUrl: 'https://outlook.live.com',
          topUrl: 'https://outlook.live.com/mail/0/inbox',
        }),
      ).toBe('https://outlook.live.com');
    },
  );

  it('falls back to a readable top page when ancestorOrigins is unavailable', () => {
    expect(
      resolveEffectiveDocumentUrl({
        currentUrl: 'about:srcdoc',
        topUrl: 'https://mail.proton.me/u/0/inbox/message',
      }),
    ).toBe('https://mail.proton.me/u/0/inbox/message');
  });
});
