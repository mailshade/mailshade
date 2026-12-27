/**
 * Vitest specs for the ProtonMail adapter.
 *
 * Coverage: empty/populated findEmailRows, sender extraction across the
 * sender-address textContent and the `Name <addr>` parsed shape,
 * eye/banner idempotency, opened-email locator.
 *
 * Recall: pixel-blocking value is constrained on Proton because of the
 * built-in image proxy, but the adapter still has to surface sender
 * attribution for the UX cue. Tests assert structural outcomes only.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { protonmailAdapter } from '../protonmail.adapter';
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
  wrapper.innerHTML = `<div role="list" aria-label="Inbox">${rowsHtml}</div>`;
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
    client: 'protonmail',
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

describe('protonmailAdapter.findEmailRows', () => {
  it('returns an empty array when no item-container nodes are present', () => {
    expect(protonmailAdapter.findEmailRows()).toEqual([]);
  });

  it('returns one HTMLElement per [data-shortcut-target="item-container"]', () => {
    mkInbox(`
      <div data-shortcut-target="item-container"><span data-testid="message-row:sender">A</span><span data-testid="message-row:sender-address">a@x.com</span></div>
      <div data-shortcut-target="item-container"><span data-testid="message-row:sender">B</span><span data-testid="message-row:sender-address">b@x.com</span></div>
      <div data-shortcut-target="item-container"><span data-testid="message-row:sender">C</span><span data-testid="message-row:sender-address">c@x.com</span></div>
      <div>not a row</div>
    `);
    const rows = protonmailAdapter.findEmailRows();
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r.getAttribute('data-shortcut-target')).toBe('item-container');
  });
});

describe('protonmailAdapter.extractSender', () => {
  it('reads name from message-row:sender + bare-address textContent from message-row:sender-address', () => {
    mkInbox(
      `<div data-shortcut-target="item-container">
         <div><span data-testid="message-row:sender">Mailchimp News</span>
              <span data-testid="message-row:sender-address">news1@list-manage.com</span></div>
       </div>`,
    );
    const row = protonmailAdapter.findEmailRows()[0]!;
    expect(protonmailAdapter.extractSender(row)).toEqual({
      name: 'Mailchimp News',
      email: 'news1@list-manage.com',
    });
  });

  it('parses `Name <addr>` shape when sender-address textContent uses angle brackets', () => {
    mkInbox(
      `<div data-shortcut-target="item-container">
         <div><span data-testid="message-row:sender">HubSpot Marketing</span>
              <span data-testid="message-row:sender-address">HubSpot &lt;updates@hubspotemail.net&gt;</span></div>
       </div>`,
    );
    const row = protonmailAdapter.findEmailRows()[0]!;
    expect(protonmailAdapter.extractSender(row)).toEqual({
      name: 'HubSpot Marketing',
      email: 'updates@hubspotemail.net',
    });
  });

  it('falls back to sender [title] when no sender-address element exists', () => {
    mkInbox(
      `<div data-shortcut-target="item-container">
         <div><span data-testid="message-row:sender" title="sales@klaviyomail.com">Klaviyo Sender</span></div>
       </div>`,
    );
    const row = protonmailAdapter.findEmailRows()[0]!;
    expect(protonmailAdapter.extractSender(row)).toEqual({
      name: 'Klaviyo Sender',
      email: 'sales@klaviyomail.com',
    });
  });

  it('returns null when no selector yields an email', () => {
    mkInbox(
      `<div data-shortcut-target="item-container">
         <div><span data-testid="message-row:sender">Mystery</span></div>
       </div>`,
    );
    const row = protonmailAdapter.findEmailRows()[0]!;
    expect(protonmailAdapter.extractSender(row)).toBeNull();
  });
});

describe('protonmailAdapter.insertEyeIndicator', () => {
  it('inserts a .mailshade-eye host near the sender column', () => {
    mkInbox(
      `<div data-shortcut-target="item-container">
         <div><span data-testid="message-row:sender">A</span><span data-testid="message-row:sender-address">a@x.com</span></div>
       </div>`,
    );
    const row = protonmailAdapter.findEmailRows()[0]!;
    protonmailAdapter.insertEyeIndicator(row, mkEvent());
    const eye = row.querySelector<HTMLElement>('.mailshade-eye');
    expect(eye).not.toBeNull();
    expect(eye!.shadowRoot).not.toBeNull();
  });

  it('is idempotent — repeating the call does not stack icons', () => {
    mkInbox(
      `<div data-shortcut-target="item-container">
         <div><span data-testid="message-row:sender">A</span><span data-testid="message-row:sender-address">a@x.com</span></div>
       </div>`,
    );
    const row = protonmailAdapter.findEmailRows()[0]!;
    protonmailAdapter.insertEyeIndicator(row, mkEvent());
    protonmailAdapter.insertEyeIndicator(row, mkEvent({ id: 'evt-2' }));
    expect(row.querySelectorAll('.mailshade-eye')).toHaveLength(1);
  });
});

describe('protonmailAdapter.findOpenedEmail', () => {
  it('returns null when no message-view container is present', () => {
    expect(protonmailAdapter.findOpenedEmail()).toBeNull();
  });

  it('locates [data-testid="message-view"]', () => {
    document.body.innerHTML = `<section data-testid="message-view">opened</section>`;
    expect(protonmailAdapter.findOpenedEmail()).not.toBeNull();
  });

  it('falls back to [data-shortcut-target="message-container"]', () => {
    document.body.innerHTML = `<section data-shortcut-target="message-container">opened</section>`;
    const el = protonmailAdapter.findOpenedEmail();
    expect(el).not.toBeNull();
    expect(el!.getAttribute('data-shortcut-target')).toBe('message-container');
  });

  it('locates the modern #proton-root inside the focused message iframe', () => {
    document.body.innerHTML = `
      <article data-shortcut-target="message-container" data-message-id="message-iframe"
               data-expanded="true" data-hasfocus="true">
        <a data-testid="recipients:sender" href="mailto:news@example.com" title="News &lt;news@example.com&gt;">
          <bdi data-testid="recipient-label">News</bdi>
        </a>
        <iframe data-testid="content-iframe" title="Email content"></iframe>
      </article>`;
    const iframe = document.querySelector<HTMLIFrameElement>('iframe')!;
    iframe.contentDocument!.body.innerHTML =
      '<div id="proton-root"><a href="https://example.com">message body</a></div>';

    const opened = protonmailAdapter.findOpenedEmail();
    expect(opened?.id).toBe('proton-root');
    expect(opened?.ownerDocument).toBe(iframe.contentDocument);
    expect(protonmailAdapter.extractMessageContext(opened!, 'opened')).toEqual({
      messageId: 'message-iframe',
    });
    expect(protonmailAdapter.extractOpenedSender?.(opened!)).toEqual({
      name: 'News',
      email: 'news@example.com',
    });
    expect(protonmailAdapter.findLinkInterceptorDocuments?.()).toEqual([iframe.contentDocument]);
  });

  it('enumerates the iframe root for each simultaneously expanded message', () => {
    document.body.innerHTML = `
      <article data-shortcut-target="message-container" data-message-id="message-first"
               data-expanded="true" data-hasfocus="true">
        <a data-testid="recipients:sender" href="mailto:alpha@example.com"><span data-testid="recipient-label">Alpha</span></a>
        <iframe id="frame-first" data-testid="content-iframe"></iframe>
      </article>
      <article data-shortcut-target="message-container" data-message-id="message-second"
               data-expanded="true">
        <a data-testid="recipients:sender" href="mailto:beta@example.net"><span data-testid="recipient-label">Beta</span></a>
        <iframe id="frame-second" data-testid="content-iframe"></iframe>
      </article>
      <article data-shortcut-target="message-container" aria-expanded="false">
        <iframe id="frame-collapsed" data-testid="content-iframe"></iframe>
      </article>
      <article data-shortcut-target="message-container" style="display:none">
        <iframe id="frame-css-hidden" data-testid="content-iframe"></iframe>
      </article>`;
    for (const id of ['frame-first', 'frame-second', 'frame-collapsed', 'frame-css-hidden']) {
      document.querySelector<HTMLIFrameElement>(`#${id}`)!.contentDocument!.body.innerHTML =
        `<div id="proton-root" data-frame="${id}"></div>`;
    }

    const opened = protonmailAdapter.findOpenedEmails?.() ?? [];
    expect(opened.map((root) => root.getAttribute('data-frame'))).toEqual([
      'frame-first',
      'frame-second',
    ]);
    expect(opened.map((root) => protonmailAdapter.extractOpenedSender?.(root)?.email)).toEqual([
      'alpha@example.com',
      'beta@example.net',
    ]);
    expect(protonmailAdapter.findOpenedEmail()?.getAttribute('data-frame')).toBe('frame-first');
  });
});

describe('protonmailAdapter.insertOpenedBanner', () => {
  it('inserts a .mailshade-banner with dataset counts from events', () => {
    document.body.innerHTML = `<section data-testid="message-view"><p>body</p></section>`;
    const emailEl = protonmailAdapter.findOpenedEmail()!;
    protonmailAdapter.insertOpenedBanner(emailEl, [
      mkEvent({ type: 'pixel' }),
      mkEvent({ id: 'e2', type: 'link', evidenceKind: 'known-link-redirect' }),
      mkEvent({ id: 'e3', type: 'link', evidenceKind: 'known-link-redirect' }),
    ]);
    const banner = emailEl.querySelector<HTMLElement>('.mailshade-banner')!;
    expect(banner.dataset.pixelCount).toBe('1');
    expect(banner.dataset.linkCount).toBe('2');
  });

  it('is idempotent — calling twice does not stack banners', () => {
    document.body.innerHTML = `<section data-testid="message-view"></section>`;
    const emailEl = protonmailAdapter.findOpenedEmail()!;
    protonmailAdapter.insertOpenedBanner(emailEl, [mkEvent()]);
    protonmailAdapter.insertOpenedBanner(emailEl, [mkEvent({ id: 'e2' })]);
    expect(emailEl.querySelectorAll('.mailshade-banner')).toHaveLength(1);
  });
});

describe('protonmailAdapter.resolveSenderFromPoint', () => {
  it('resolves the domain when the click target is inside an item-container', () => {
    mkInbox(
      `<div data-shortcut-target="item-container">
         <div>
           <span data-testid="message-row:sender">News</span>
           <span data-testid="message-row:sender-address" title="news@List-Manage.COM">addr</span>
         </div>
       </div>`,
    );
    const chip = document.querySelector<HTMLElement>('[data-testid="message-row:sender-address"]')!;
    expect(protonmailAdapter.resolveSenderFromPoint(chip)).toEqual({
      ok: true,
      emailDomain: 'list-manage.com',
    });
  });

  it('returns {ok:false, reason:"no-row"} when the click is outside any item-container', () => {
    document.body.innerHTML = `<p id="x">outside</p>`;
    expect(
      protonmailAdapter.resolveSenderFromPoint(document.querySelector<HTMLElement>('#x')!),
    ).toEqual({ ok: false, reason: 'no-row' });
  });

  it('returns {ok:false, reason:"no-sender"} when the row has no parseable sender', () => {
    mkInbox(
      `<div data-shortcut-target="item-container">
         <div><span data-testid="message-row:sender">Mystery</span></div>
       </div>`,
    );
    const row = protonmailAdapter.findEmailRows()[0]!;
    expect(protonmailAdapter.resolveSenderFromPoint(row)).toEqual({
      ok: false,
      reason: 'no-sender',
    });
  });
});
