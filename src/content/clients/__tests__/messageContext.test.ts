import { afterEach, describe, expect, it } from 'vitest';

import type { ClientId } from '../../../core/types';
import type { ClientAdapter } from '../../injector';
import { contextFromElement, messageContextsMatch } from '../../messageContext';
import { gmailAdapter } from '../gmail.adapter';
import { outlookAdapter } from '../outlook.adapter';
import { protonmailAdapter } from '../protonmail.adapter';
import { superhumanAdapter } from '../superhuman.adapter';
import { yahooAdapter } from '../yahoo.adapter';

afterEach(() => {
  document.body.textContent = '';
});

describe('provider message context', () => {
  const cases: Array<{
    client: ClientId;
    adapter: ClientAdapter;
    attributes: string;
    expected: { messageId: string; threadId: string };
  }> = [
    {
      client: 'gmail',
      adapter: gmailAdapter,
      attributes: 'data-legacy-message-id="gm" data-legacy-thread-id="gt"',
      expected: { messageId: 'gm', threadId: 'gt' },
    },
    {
      client: 'outlook',
      adapter: outlookAdapter,
      attributes: 'data-item-id="om" data-conversation-id="ot"',
      expected: { messageId: 'om', threadId: 'ot' },
    },
    {
      client: 'office365',
      adapter: outlookAdapter,
      attributes: 'data-itemid="o365m" data-convid="o365t"',
      expected: { messageId: 'o365m', threadId: 'o365t' },
    },
    {
      client: 'superhuman',
      adapter: superhumanAdapter,
      attributes: 'data-message-id="sm" data-thread-id="st"',
      expected: { messageId: 'sm', threadId: 'st' },
    },
    {
      client: 'yahoo',
      adapter: yahooAdapter,
      attributes: 'data-mid="ym" data-thread-id="yt"',
      expected: { messageId: 'ym', threadId: 'yt' },
    },
    {
      client: 'protonmail',
      adapter: protonmailAdapter,
      attributes: 'data-element-id="pm" data-conversation-id="pt"',
      expected: { messageId: 'pm', threadId: 'pt' },
    },
  ];

  for (const testCase of cases) {
    it(`extracts opaque ids for ${testCase.client}`, () => {
      document.body.innerHTML = `<article ${testCase.attributes}><div id="root"></div></article>`;
      const root = document.querySelector<HTMLElement>('#root')!;
      expect(testCase.adapter.extractMessageContext(root, 'row')).toEqual(testCase.expected);
    });
  }

  it('does not derive identifiers from subject, aria-label or body text', () => {
    document.body.innerHTML = `
      <article aria-label="Subject containing secret-thread-id">
        <p id="root">Body containing secret-message-id</p>
      </article>`;
    const root = document.querySelector<HTMLElement>('#root')!;
    expect(
      contextFromElement(root, {
        message: ['data-message-id'],
        thread: ['data-thread-id'],
      }),
    ).toBeNull();
  });

  it('matches like-for-like message or thread ids only', () => {
    expect(messageContextsMatch({ messageId: 'm1' }, { messageId: 'm1' })).toBe(true);
    expect(messageContextsMatch({ threadId: 't1' }, { threadId: 't1' })).toBe(true);
    expect(
      messageContextsMatch(
        { messageId: 'm1', threadId: 'shared-thread' },
        { messageId: 'm2', threadId: 'shared-thread' },
      ),
    ).toBe(false);
    expect(messageContextsMatch({ messageId: 'same' }, { threadId: 'same' })).toBe(false);
    expect(messageContextsMatch(null, { threadId: 't1' })).toBe(false);
  });
});
