/**
 * Vitest specs for the Yahoo Mail adapter.
 *
 * Coverage: empty/populated findEmailRows, sender extraction across the
 * `data-test-id` chip + sibling `[data-email]` shape and the aria-label
 * fallback path, eye/banner idempotency, opened-email locator.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { yahooAdapter } from '../yahoo.adapter';
import type { BlockedEvent } from '../../../core/types';

function stubChromeI18n(): void {
  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: string, subs?: string | string[]) => {
        const list = Array.isArray(subs) ? subs : subs ? [subs] : [];
        return list.length ? `${key}:${list.join(',')}` : key;
      },
      getUILanguage: () => 'en',
    },
  });
}

function mkInbox(rowsHtml: string): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = `<ul aria-label="Inbox">${rowsHtml}</ul>`;
  document.body.appendChild(wrapper);
  return wrapper;
}

function mkEvent(overrides: Partial<BlockedEvent> = {}): BlockedEvent {
  return {
    id: 'evt-1',
    timestamp: 1_700_000_000_000,
    type: 'pixel',
    evidenceKind: 'known-pixel-endpoint',
    confidence: 'confirmed',
    outcome: 'detected',
    url: 'https://list-manage.com/track/open',
    domain: 'list-manage.com',
    trackerVendor: 'Mailchimp',
    client: 'yahoo',
    tabId: 1,
    ...overrides,
  };
}

beforeEach(() => {
  stubChromeI18n();
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('yahooAdapter.findEmailRows', () => {
  it('returns an empty array when no list items are present', () => {
    expect(yahooAdapter.findEmailRows()).toEqual([]);
  });

  it('returns one HTMLElement per [data-test-id="message-list-item"]', () => {
    mkInbox(`
      <li data-test-id="message-list-item"><span data-test-id="message-list-item-from-name">A</span><span data-email="a@x.com"></span></li>
      <li data-test-id="message-list-item"><span data-test-id="message-list-item-from-name">B</span><span data-email="b@x.com"></span></li>
      <li data-test-id="message-list-item"><span data-test-id="message-list-item-from-name">C</span><span data-email="c@x.com"></span></li>
      <li>not a message</li>
    `);
    const rows = yahooAdapter.findEmailRows();
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r.getAttribute('data-test-id')).toBe('message-list-item');
  });

  it('finds only message-bearing rows in the Novation virtual list', () => {
    document.body.innerHTML = `
      <div data-test-id="virtual-list-container">
        <ul role="list">
          <li id="message-row">
            <a href="/n/folders/33/messages/127">
              <span id="email-sender-AP__message">Mailshade QA</span>
              <span id="email-subject-AP__message">Tracked message</span>
            </a>
          </li>
          <li id="banner-row"><span>Advertisement</span></li>
        </ul>
      </div>`;

    expect(yahooAdapter.findEmailRows().map((row) => row.id)).toEqual(['message-row']);
  });
});

describe('yahooAdapter.extractSender', () => {
  it('reads name from the chip + email from sibling [data-email]', () => {
    mkInbox(
      `<li data-test-id="message-list-item">
         <div><span data-test-id="message-list-item-from-name">Mailchimp News</span>
              <span data-email="news1@list-manage.com" hidden></span></div>
       </li>`,
    );
    const row = yahooAdapter.findEmailRows()[0]!;
    expect(yahooAdapter.extractSender(row)).toEqual({
      name: 'Mailchimp News',
      email: 'news1@list-manage.com',
    });
  });

  it('falls back to the chip [title] attribute when no [data-email] sibling', () => {
    mkInbox(
      `<li data-test-id="message-list-item">
         <div><span data-test-id="message-list-item-from-name" title="updates@hubspotemail.net">HubSpot Marketing</span></div>
       </li>`,
    );
    const row = yahooAdapter.findEmailRows()[0]!;
    expect(yahooAdapter.extractSender(row)).toEqual({
      name: 'HubSpot Marketing',
      email: 'updates@hubspotemail.net',
    });
  });

  it('falls back to parsing aria-label `Name <addr>` when both prior selectors fail', () => {
    mkInbox(
      `<li data-test-id="message-list-item"
           aria-label="Klaviyo Sender &lt;sales@klaviyomail.com&gt;, Cart reminder">
         <div><span data-test-id="message-list-item-from-name">Klaviyo Sender</span></div>
       </li>`,
    );
    const row = yahooAdapter.findEmailRows()[0]!;
    expect(yahooAdapter.extractSender(row)).toEqual({
      name: 'Klaviyo Sender',
      email: 'sales@klaviyomail.com',
    });
  });

  it('returns null when neither selector nor aria-label yields an email', () => {
    mkInbox(
      `<li data-test-id="message-list-item" aria-label="no address">
         <div><span data-test-id="message-list-item-from-name">Mystery</span></div>
       </li>`,
    );
    const row = yahooAdapter.findEmailRows()[0]!;
    expect(yahooAdapter.extractSender(row)).toBeNull();
  });
});

describe('yahooAdapter.insertEyeIndicator', () => {
  it('inserts a .mailshade-eye host near the sender chip', () => {
    mkInbox(
      `<li data-test-id="message-list-item">
         <div><span data-test-id="message-list-item-from-name">A</span><span data-email="a@x.com"></span></div>
       </li>`,
    );
    const row = yahooAdapter.findEmailRows()[0]!;
    yahooAdapter.insertEyeIndicator(row, mkEvent());
    const eye = row.querySelector<HTMLElement>('.mailshade-eye');
    expect(eye).not.toBeNull();
    expect(eye!.shadowRoot).not.toBeNull();
  });

  it('is idempotent — repeating the call does not stack icons', () => {
    mkInbox(
      `<li data-test-id="message-list-item">
         <div><span data-test-id="message-list-item-from-name">A</span><span data-email="a@x.com"></span></div>
       </li>`,
    );
    const row = yahooAdapter.findEmailRows()[0]!;
    yahooAdapter.insertEyeIndicator(row, mkEvent());
    yahooAdapter.insertEyeIndicator(row, mkEvent({ id: 'evt-2' }));
    expect(row.querySelectorAll('.mailshade-eye')).toHaveLength(1);
  });

  it('inserts the eye beside the sender in a Novation row', () => {
    document.body.innerHTML = `
      <div data-test-id="virtual-list-container">
        <ul>
          <li>
            <a href="/n/folders/33/messages/127">
              <span><span id="email-sender-AP__message">Mailshade QA</span></span>
              <span id="email-subject-AP__message">Tracked message</span>
            </a>
          </li>
        </ul>
      </div>`;

    const row = yahooAdapter.findEmailRows()[0]!;
    yahooAdapter.insertEyeIndicator(row, mkEvent());

    expect(row.querySelector('.mailshade-eye')).not.toBeNull();
    expect(
      row
        .querySelector('[id^="email-sender-"]')
        ?.parentElement?.firstElementChild?.classList.contains('mailshade-eye'),
    ).toBe(true);
  });
});

describe('yahooAdapter.extractMessageContext', () => {
  it('uses the Novation message link as the inbox-row identity', () => {
    document.body.innerHTML = `
      <div data-test-id="virtual-list-container">
        <ul>
          <li>
            <a href="/n/folders/33/messages/127">
              <span id="email-subject-AP__message">Tracked message</span>
            </a>
          </li>
        </ul>
      </div>`;

    const row = yahooAdapter.findEmailRows()[0]!;
    expect(yahooAdapter.extractMessageContext(row, 'row')).toEqual({ messageId: '127' });
  });

  it('uses the stable subject DOM id in a legacy/Novation hybrid row without a message link', () => {
    document.body.innerHTML = `
      <div data-test-id="virtual-list-container">
        <div
          data-test-id="message-list-item"
          aria-labelledby="email-sender-127 email-subject-snippet-127 email-date-127"
        >
          <span id="email-sender-127">Mailshade QA</span>
          <span id="email-subject-snippet-127">Text is not used as identity</span>
          <span id="email-date-127">11:38</span>
        </div>
      </div>`;

    const row = yahooAdapter.findEmailRows()[0]!;
    expect(yahooAdapter.extractMessageContext(row, 'row')).toEqual({ messageId: '127' });
  });

  it('keeps the message route identity ahead of the legacy subject DOM id', () => {
    document.body.innerHTML = `
      <div data-test-id="message-list-item">
        <a href="/n/folders/33/messages/route-message">
          <span id="email-subject-snippet-dom-message">Tracked message</span>
        </a>
      </div>`;

    const row = yahooAdapter.findEmailRows()[0]!;
    expect(yahooAdapter.extractMessageContext(row, 'row')).toEqual({
      messageId: 'route-message',
    });
  });

  it('uses the route id across surfaces while filling a missing thread from DOM metadata', () => {
    document.body.innerHTML = `
      <div data-test-id="virtual-list-container">
        <ul>
          <li data-message-id="internal-AP__message" data-thread-id="thread-1">
            <a href="/n/folders/33/messages/127">
              <span id="email-subject-AP__message">Tracked message</span>
            </a>
          </li>
        </ul>
      </div>`;

    const row = yahooAdapter.findEmailRows()[0]!;
    expect(yahooAdapter.extractMessageContext(row, 'row')).toEqual({
      messageId: '127',
      threadId: 'thread-1',
    });
  });
});

describe('yahooAdapter.findOpenedEmail', () => {
  it('returns null when no message-view-body present', () => {
    expect(yahooAdapter.findOpenedEmail()).toBeNull();
  });

  it('locates [data-test-id="message-view-body"]', () => {
    document.body.innerHTML = `<article data-test-id="message-view-body">opened</article>`;
    const el = yahooAdapter.findOpenedEmail();
    expect(el).not.toBeNull();
    expect(el!.getAttribute('data-test-id')).toBe('message-view-body');
  });

  it('enumerates two expanded message bodies and excludes collapsed ones', () => {
    document.body.innerHTML = `
      <section><span data-test-id="message-from" data-email="alpha@example.com">Alpha</span><article id="first" data-test-id="message-view-body">first</article></section>
      <section><span data-test-id="message-from" data-email="beta@example.net">Beta</span><article id="second" data-test-id="message-view-body">second</article></section>
      <section aria-expanded="false">
        <article id="collapsed" data-test-id="message-view-body">collapsed</article>
      </section>
      <section style="visibility:hidden">
        <article id="css-hidden" data-test-id="message-view-body">stale</article>
      </section>`;

    const opened = yahooAdapter.findOpenedEmails?.() ?? [];
    expect(opened.map((root) => root.id)).toEqual(['first', 'second']);
    expect(opened.map((root) => yahooAdapter.extractOpenedSender?.(root)?.email)).toEqual([
      'alpha@example.com',
      'beta@example.net',
    ]);
    expect(yahooAdapter.findOpenedEmail()?.id).toBe('first');
  });
});

describe('yahooAdapter.insertOpenedBanner', () => {
  it('inserts a .mailshade-banner with dataset counts derived from events', () => {
    document.body.innerHTML = `<article data-test-id="message-view-body"><p>body</p></article>`;
    const emailEl = yahooAdapter.findOpenedEmail()!;
    yahooAdapter.insertOpenedBanner(emailEl, [
      mkEvent({ type: 'pixel' }),
      mkEvent({ id: 'e2', type: 'pixel' }),
      mkEvent({ id: 'e3', type: 'link', evidenceKind: 'known-link-redirect' }),
    ]);
    const banner = emailEl.querySelector<HTMLElement>('.mailshade-banner')!;
    expect(banner.dataset.pixelCount).toBe('2');
    expect(banner.dataset.linkCount).toBe('1');
  });

  it('is idempotent — calling twice does not stack banners', () => {
    document.body.innerHTML = `<article data-test-id="message-view-body"></article>`;
    const emailEl = yahooAdapter.findOpenedEmail()!;
    yahooAdapter.insertOpenedBanner(emailEl, [mkEvent()]);
    yahooAdapter.insertOpenedBanner(emailEl, [mkEvent({ id: 'e2' })]);
    expect(emailEl.querySelectorAll('.mailshade-banner')).toHaveLength(1);
  });
});

describe('yahooAdapter.resolveSenderFromPoint', () => {
  it('resolves the domain when the click target is inside a message-list-item', () => {
    mkInbox(
      `<li data-test-id="message-list-item">
         <div><span data-test-id="message-list-item-from-name">A</span><span data-email="A@News.Example.COM"></span></div>
       </li>`,
    );
    const chip = document.querySelector<HTMLElement>('[data-email]')!;
    expect(yahooAdapter.resolveSenderFromPoint(chip)).toEqual({
      ok: true,
      emailDomain: 'news.example.com',
    });
  });

  it('returns {ok:false, reason:"no-row"} when the click is outside any row', () => {
    document.body.innerHTML = `<p id="x">outside</p>`;
    expect(yahooAdapter.resolveSenderFromPoint(document.querySelector<HTMLElement>('#x')!)).toEqual(
      { ok: false, reason: 'no-row' },
    );
  });

  it('returns {ok:false, reason:"no-sender"} when the row has no parseable sender', () => {
    mkInbox(`<li data-test-id="message-list-item"><div>nothing</div></li>`);
    const row = yahooAdapter.findEmailRows()[0]!;
    expect(yahooAdapter.resolveSenderFromPoint(row)).toEqual({
      ok: false,
      reason: 'no-sender',
    });
  });
});
