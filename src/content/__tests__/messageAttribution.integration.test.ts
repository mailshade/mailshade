import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS } from '../../core/settings';
import { __setTrackerDbForTests } from '../../core/trackerDb';
import type { BlockedEvent, ClientId, RuntimeMessage } from '../../core/types';
import { gmailAdapter } from '../clients/gmail.adapter';
import { outlookAdapter } from '../clients/outlook.adapter';
import { protonmailAdapter } from '../clients/protonmail.adapter';
import { superhumanAdapter } from '../clients/superhuman.adapter';
import { yahooAdapter } from '../clients/yahoo.adapter';
import { __resetDetectionSessionsForTests, reconcileDetectedTrackers } from '../eventReporter';
import type { ClientAdapter } from '../injector';

interface ClientFixture {
  client: ClientId;
  adapter: ClientAdapter;
  html: string;
}

const sameSender = {
  name: 'Same Sender',
  email: 'news@example.com',
  emailDomain: 'example.com',
};

function unrelatedHistory(client: ClientId): BlockedEvent {
  return {
    id: `unrelated-${client}`,
    timestamp: Date.now(),
    type: 'link',
    url: 'https://example.invalid/click',
    domain: 'example.invalid',
    client,
    tabId: 1,
    sender: sameSender,
    message: { threadId: 'thread-unrelated' },
  };
}

const outlookHtml = `
  <div role="listbox">
    <div id="target" role="option" aria-label="Same Sender &lt;news@example.com&gt;"
         aria-selected="true" data-conversation-id="thread-current"></div>
    <div id="other" role="option" aria-label="Same Sender &lt;news@example.com&gt;"
         aria-selected="false" data-conversation-id="thread-other"></div>
  </div>
  <div role="main">
    <article data-testid="messageBody" data-message-id="message-current"
             data-conversation-id="thread-current">
      <img src="https://list-manage.com/track/open.php?id=1">
    </article>
  </div>`;

const fixtures: ClientFixture[] = [
  {
    client: 'gmail',
    adapter: gmailAdapter,
    html: `
      <table><tbody>
        <tr id="target" class="zA" aria-selected="true" data-legacy-thread-id="thread-current">
          <td class="yX xY"><span class="zF" name="Same Sender" email="news@example.com"></span></td>
        </tr>
        <tr id="other" class="zA" aria-selected="false" data-legacy-thread-id="thread-other">
          <td class="yX xY"><span class="zF" name="Same Sender" email="news@example.com"></span></td>
        </tr>
      </tbody></table>
      <article class="ii gt" data-legacy-message-id="message-current"
               data-legacy-thread-id="thread-current">
        <img src="https://list-manage.com/track/open.php?id=1">
      </article>`,
  },
  { client: 'outlook', adapter: outlookAdapter, html: outlookHtml },
  { client: 'office365', adapter: outlookAdapter, html: outlookHtml },
  {
    client: 'superhuman',
    adapter: superhumanAdapter,
    html: `
      <div role="grid">
        <div id="target" role="row" data-testid="thread-row" aria-selected="true"
             data-thread-id="thread-current">
          <span data-testid="thread-row__sender" title="news@example.com">Same Sender</span>
        </div>
        <div id="other" role="row" data-testid="thread-row" aria-selected="false"
             data-thread-id="thread-other">
          <span data-testid="thread-row__sender" title="news@example.com">Same Sender</span>
        </div>
      </div>
      <article data-testid="conversation" data-message-id="message-current"
               data-thread-id="thread-current">
        <img src="https://list-manage.com/track/open.php?id=1">
      </article>`,
  },
  {
    client: 'yahoo',
    adapter: yahooAdapter,
    html: `
      <ul>
        <li id="target" data-test-id="message-list-item" aria-selected="true"
            data-thread-id="thread-current">
          <span data-test-id="message-list-item-from-name">Same Sender</span>
          <span data-email="news@example.com"></span>
        </li>
        <li id="other" data-test-id="message-list-item" aria-selected="false"
            data-thread-id="thread-other">
          <span data-test-id="message-list-item-from-name">Same Sender</span>
          <span data-email="news@example.com"></span>
        </li>
      </ul>
      <article data-test-id="message-view-body" data-message-id="message-current"
               data-thread-id="thread-current">
        <img src="https://list-manage.com/track/open.php?id=1">
      </article>`,
  },
  {
    client: 'protonmail',
    adapter: protonmailAdapter,
    html: `
      <div id="target" data-shortcut-target="item-container" aria-selected="true"
           data-thread-id="thread-current">
        <span data-testid="message-row:sender">Same Sender</span>
        <span data-testid="message-row:sender-address" title="news@example.com"></span>
      </div>
      <div id="other" data-shortcut-target="item-container" aria-selected="false"
           data-thread-id="thread-other">
        <span data-testid="message-row:sender">Same Sender</span>
        <span data-testid="message-row:sender-address" title="news@example.com"></span>
      </div>
      <article data-testid="message-view" data-message-id="message-current"
               data-thread-id="thread-current">
        <img src="https://list-manage.com/track/open.php?id=1">
      </article>`,
  },
];

const originalChrome = globalThis.chrome;

beforeEach(() => {
  __setTrackerDbForTests([
    { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
  ]);
  __resetDetectionSessionsForTests();
});

afterEach(() => {
  document.body.textContent = '';
  window.history.replaceState(null, '', '/');
  __setTrackerDbForTests([]);
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: originalChrome,
  });
});

describe('cross-client message attribution', () => {
  for (const fixture of fixtures) {
    it(`${fixture.client}: unrelated same-sender history reaches neither eye nor banner`, async () => {
      document.body.innerHTML = fixture.html;
      const history = unrelatedHistory(fixture.client);
      Object.defineProperty(globalThis, 'chrome', {
        configurable: true,
        writable: true,
        value: {
          i18n: {
            getMessage: (key: string) => key,
          },
          runtime: {
            sendMessage: async (message: RuntimeMessage) => {
              if (message.type === 'settings:get') {
                return {
                  ...DEFAULT_SETTINGS,
                  clients: { ...DEFAULT_SETTINGS.clients, [fixture.client]: true },
                  showInPageIndicator: true,
                };
              }
              if (message.type === 'event:list') return [history];
              return { ok: true };
            },
          },
        },
      });

      await reconcileDetectedTrackers(fixture.adapter, fixture.client);

      const target = document.querySelector<HTMLElement>('#target')!;
      const other = document.querySelector<HTMLElement>('#other')!;
      expect(target.querySelector('.mailshade-eye')).not.toBeNull();
      expect(other.querySelector('.mailshade-eye')).toBeNull();

      const opened = fixture.adapter.findOpenedEmail()!;
      const banner = opened.querySelector<HTMLElement>('.mailshade-banner');
      expect(banner?.dataset.pixelCount).toBe('1');
      expect(banner?.dataset.linkCount).toBe('0');
    });
  }

  it('Yahoo: carries an opened-message event back to a legacy/Novation hybrid row', async () => {
    window.history.replaceState(null, '', '/n/folders/33/messages/127');
    document.body.innerHTML = `
      <article data-test-id="message-view-body" data-message-id="internal-AP__message">
        <a href="https://links.iterable.com/u/click?url=https%3A%2F%2Fexample.com%2Farticle">
          Read the article
        </a>
      </article>`;

    const history: BlockedEvent[] = [];
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: {
        i18n: {
          getMessage: (key: string) => key,
        },
        runtime: {
          sendMessage: async (message: RuntimeMessage) => {
            if (message.type === 'settings:get') {
              return {
                ...DEFAULT_SETTINGS,
                clients: { ...DEFAULT_SETTINGS.clients, yahoo: true },
                showInPageIndicator: true,
              };
            }
            if (message.type === 'event:report') {
              history.push(message.event);
              return { ok: true };
            }
            if (message.type === 'event:list') return [...history];
            return { ok: true };
          },
        },
      },
    });

    await reconcileDetectedTrackers(yahooAdapter, 'yahoo');

    expect(history).toHaveLength(1);
    expect(history[0]?.trackerVendor).toBe('Iterable');
    expect(history[0]?.message).toEqual({ messageId: '127' });
    expect(document.querySelector('.mailshade-banner')).not.toBeNull();

    window.history.replaceState(null, '', '/n/folders/33');
    document.body.innerHTML = `
      <div data-test-id="virtual-list-container">
        <div id="tracked-row" data-test-id="message-list-item"
             aria-labelledby="email-sender-127 email-subject-snippet-127 email-date-127">
          <span id="email-sender-127">Mailshade QA</span>
          <span id="email-subject-snippet-127">Tracked message</span>
          <span id="email-date-127">11:38</span>
        </div>
        <div id="unrelated-row" data-test-id="message-list-item"
             aria-labelledby="email-sender-128 email-subject-snippet-128 email-date-128">
          <span id="email-sender-128">Mailshade QA</span>
          <span id="email-subject-snippet-128">Unrelated message</span>
          <span id="email-date-128">11:37</span>
        </div>
      </div>`;

    await reconcileDetectedTrackers(yahooAdapter, 'yahoo');

    expect(document.querySelector('#tracked-row .mailshade-eye')).not.toBeNull();
    expect(document.querySelector('#unrelated-row .mailshade-eye')).toBeNull();
  });
});
