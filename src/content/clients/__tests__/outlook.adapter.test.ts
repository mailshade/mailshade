/**
 * Vitest specs for the Outlook adapter — DOM selectors across the
 * outlook.live.com vs outlook.office365.com shapes, sender extraction
 * with fallback chains, eye/banner placement & idempotency, opened-email
 * locator.
 *
 * Fixture mirrors tests/fixtures/outlook-inbox.html (which carries the
 * same two shapes side-by-side for the Playwright path). chrome.i18n is
 * stubbed so t() returns a deterministic key-echoing string; assertions
 * check structural outcomes (eye/banner presence + dataset counts) not
 * localized text.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outlookAdapter } from '../outlook.adapter';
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
  wrapper.innerHTML = `<div role="listbox" aria-label="Message list">${rowsHtml}</div>`;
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
    client: 'outlook',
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

describe('outlookAdapter.findEmailRows', () => {
  it('returns an empty array when no listbox/options are present', () => {
    expect(outlookAdapter.findEmailRows()).toEqual([]);
  });

  it('returns one HTMLElement per [role=listbox] [role=option][aria-label]', () => {
    mkInbox(`
      <div role="option" aria-label="A, subject A"><div><span data-testid="sender-name" data-email="a@x.com">A</span></div></div>
      <div role="option" aria-label="B, subject B"><div><span data-testid="sender-name" data-email="b@x.com">B</span></div></div>
      <div role="option" aria-label="C, subject C"><div><span data-testid="sender-name" data-email="c@x.com">C</span></div></div>
      <div role="option"><div>no aria-label, should be skipped</div></div>
    `);
    const rows = outlookAdapter.findEmailRows();
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.getAttribute('role')).toBe('option');
      expect(r.getAttribute('aria-label')).not.toBeNull();
    }
  });

  it('prefers modern OWA data-focusable rows and excludes other listbox options', () => {
    document.body.innerHTML = `
      <div role="listbox" aria-label="Message list">
        <div data-focusable-row="true" data-convid="conversation-a">
          <span title="a@example.com">A</span>
        </div>
        <div role="option" aria-label="Legacy-looking suggestion">
          <span title="suggestion@example.com">Suggestion</span>
        </div>
      </div>`;

    const rows = outlookAdapter.findEmailRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.getAttribute('data-convid')).toBe('conversation-a');
  });
});

describe('outlookAdapter.extractSender', () => {
  it('reads name + email from [data-testid=sender-name] (outlook.live.com shape)', () => {
    mkInbox(
      `<div role="option" aria-label="Mailchimp News, Black Friday">
         <div><span data-testid="sender-name" data-email="news1@list-manage.com">Mailchimp News</span></div>
       </div>`,
    );
    const row = outlookAdapter.findEmailRows()[0]!;
    expect(outlookAdapter.extractSender(row)).toEqual({
      name: 'Mailchimp News',
      email: 'news1@list-manage.com',
    });
  });

  it('falls back to span[title] when data-testid is absent (office365 OWA shape)', () => {
    mkInbox(
      `<div role="option" aria-label="HubSpot Marketing &lt;updates@hubspotemail.net&gt;, subj">
         <div><span title="updates@hubspotemail.net">HubSpot Marketing</span></div>
       </div>`,
    );
    const row = outlookAdapter.findEmailRows()[0]!;
    expect(outlookAdapter.extractSender(row)).toEqual({
      name: 'HubSpot Marketing',
      email: 'updates@hubspotemail.net',
    });
  });

  it('falls back to parsing aria-label when no inner sender element exposes email', () => {
    mkInbox(
      `<div role="option" aria-label="Klaviyo Sender &lt;sales@klaviyomail.com&gt;, subject"><div>row body without sender markup</div></div>`,
    );
    const row = outlookAdapter.findEmailRows()[0]!;
    expect(outlookAdapter.extractSender(row)).toEqual({
      name: 'Klaviyo Sender',
      email: 'sales@klaviyomail.com',
    });
  });

  it('finds an explicit email attribute after unrelated titled elements', () => {
    mkInbox(
      `<div role="option" aria-label="Microsoft account, sign-in notice">
         <div>
           <span title="Yesterday">Yesterday</span>
           <button title="Microsoft account &lt;account-security-noreply@accountprotection.microsoft.com&gt;">Microsoft account</button>
         </div>
       </div>`,
    );
    const row = outlookAdapter.findEmailRows()[0]!;
    expect(outlookAdapter.extractSender(row)).toEqual({
      name: 'Microsoft account',
      email: 'account-security-noreply@accountprotection.microsoft.com',
    });
  });

  it('does not retain punctuation or subject text after a plain email in aria-label', () => {
    mkInbox(
      `<div role="option" aria-label="Unread, account-security-noreply@accountprotection.microsoft.com, Sign-in notice"><div></div></div>`,
    );
    const row = outlookAdapter.findEmailRows()[0]!;
    expect(outlookAdapter.extractSender(row)).toEqual({
      name: '',
      email: 'account-security-noreply@accountprotection.microsoft.com',
    });
  });

  it('returns null when neither selector nor aria-label yields an email', () => {
    mkInbox(`<div role="option" aria-label="No sender here"><div>nothing parseable</div></div>`);
    const row = outlookAdapter.findEmailRows()[0]!;
    expect(outlookAdapter.extractSender(row)).toBeNull();
  });
});

describe('outlookAdapter.insertEyeIndicator', () => {
  it('inserts a .mailshade-eye host near the sender column', () => {
    mkInbox(
      `<div role="option" aria-label="Sender, subj">
         <div><span data-testid="sender-name" data-email="a@x.com">A</span></div>
       </div>`,
    );
    const row = outlookAdapter.findEmailRows()[0]!;
    outlookAdapter.insertEyeIndicator(row, mkEvent());
    const eye = row.querySelector<HTMLElement>('.mailshade-eye');
    expect(eye).not.toBeNull();
    expect(eye!.shadowRoot).not.toBeNull();
  });

  it('is idempotent — a second call on the same row does not duplicate the marker', () => {
    mkInbox(
      `<div role="option" aria-label="Sender, subj">
         <div><span data-testid="sender-name" data-email="a@x.com">A</span></div>
       </div>`,
    );
    const row = outlookAdapter.findEmailRows()[0]!;
    outlookAdapter.insertEyeIndicator(row, mkEvent());
    outlookAdapter.insertEyeIndicator(row, mkEvent({ id: 'evt-2' }));
    expect(row.querySelectorAll('.mailshade-eye')).toHaveLength(1);
  });
});

describe('outlookAdapter.findOpenedEmail', () => {
  it('returns null when no opened email container is present', () => {
    expect(outlookAdapter.findOpenedEmail()).toBeNull();
  });

  it('locates the outlook.live.com shape — div[role=main] [aria-label*="Message body"]', () => {
    document.body.innerHTML = `<div role="main"><div aria-label="Message body of Mailchimp digest">opened</div></div>`;
    const el = outlookAdapter.findOpenedEmail();
    expect(el).not.toBeNull();
    expect(el!.getAttribute('aria-label')).toContain('Message body');
  });

  it('locates the office365 OWA shape via the role=document fallback', () => {
    document.body.innerHTML = `<div role="main"><div role="document">opened OWA</div></div>`;
    const el = outlookAdapter.findOpenedEmail();
    expect(el).not.toBeNull();
    expect(el!.getAttribute('role')).toBe('document');
  });

  it('locates the focused modern conversation body through Outlook reading-pane ids', () => {
    document.body.innerHTML = `
      <div id="ConversationReadingPaneContainer">
        <section><div id="UniqueMessageBody-stale">older collapsed message</div></section>
        <section id="focused">
          <div id="UniqueMessageBody-current">currently opened message</div>
        </section>
      </div>`;
    const el = outlookAdapter.findOpenedEmail();
    expect(el?.id).toBe('UniqueMessageBody-current');
    expect(outlookAdapter.findOpenedEmails?.().map((root) => root.id)).toEqual([
      'UniqueMessageBody-current',
    ]);
  });

  it('does not treat a zero-height retained conversation body as expanded', () => {
    document.body.innerHTML = `
      <div id="ConversationReadingPaneContainer">
        <section><div id="UniqueMessageBody-stale">older collapsed message</div></section>
        <section id="focused"><div id="UniqueMessageBody-current">current message</div></section>
      </div>`;
    const stale = document.querySelector<HTMLElement>('#UniqueMessageBody-stale')!;
    vi.spyOn(stale, 'getClientRects').mockReturnValue([
      { width: 300, height: 0 } as DOMRect,
    ] as unknown as DOMRectList);

    expect(outlookAdapter.findOpenedEmails?.().map((root) => root.id)).toEqual([
      'UniqueMessageBody-current',
    ]);
  });

  it('does not reintroduce a collapsed canonical body through a nested role=document fallback', () => {
    document.body.innerHTML = `
      <div role="main">
        <div id="ConversationReadingPaneContainer">
          <section aria-expanded="false">
            <div id="UniqueMessageBody-stale"><div id="stale-inner" role="document">stale</div></div>
          </section>
          <section id="focused">
            <div id="UniqueMessageBody-current"><div role="document">current</div></div>
          </section>
        </div>
      </div>`;

    expect(outlookAdapter.findOpenedEmails?.().map((root) => root.id)).toEqual([
      'UniqueMessageBody-current',
    ]);
  });

  it('locates a localized modern item body without relying on English aria text', () => {
    document.body.innerHTML = `
      <div id="ItemReadingPaneContainer">
        <div id="UniqueMessageBody-AAQkAG">Тело сообщения</div>
      </div>`;
    const el = outlookAdapter.findOpenedEmail();
    expect(el?.id).toBe('UniqueMessageBody-AAQkAG');
  });

  it('enumerates two expanded conversation bodies and keeps the focused body primary', () => {
    document.body.innerHTML = `
      <div id="ConversationReadingPaneContainer">
        <section data-expanded="true"><header data-testid="message-header"><span data-email="alpha@example.com">Alpha</span></header><div id="UniqueMessageBody-first">first</div></section>
        <section id="focused"><header data-testid="message-header"><span data-email="beta@example.net">Beta</span></header><div id="UniqueMessageBody-second">second</div></section>
        <section aria-expanded="false"><div id="UniqueMessageBody-collapsed">collapsed</div></section>
        <section style="display:none"><div id="UniqueMessageBody-css-hidden">stale</div></section>
      </div>`;

    const opened = outlookAdapter.findOpenedEmails?.() ?? [];
    expect(opened.map((root) => root.id)).toEqual([
      'UniqueMessageBody-second',
      'UniqueMessageBody-first',
    ]);
    expect(opened.map((root) => outlookAdapter.extractOpenedSender?.(root)?.email)).toEqual([
      'beta@example.net',
      'alpha@example.com',
    ]);
    expect(outlookAdapter.findOpenedEmail()?.id).toBe('UniqueMessageBody-second');
  });
});

describe('outlookAdapter.insertOpenedBanner', () => {
  it('inserts a .mailshade-banner host with dataset counts derived from the event list', () => {
    document.body.innerHTML = `<div role="main"><div aria-label="Message body of x"><p>body</p></div></div>`;
    const emailEl = outlookAdapter.findOpenedEmail()!;
    outlookAdapter.insertOpenedBanner(emailEl, [
      mkEvent({ type: 'pixel' }),
      mkEvent({ id: 'e2', type: 'pixel' }),
      mkEvent({ id: 'e3', type: 'link', evidenceKind: 'known-link-redirect' }),
    ]);
    const banner = emailEl.querySelector<HTMLElement>('.mailshade-banner')!;
    expect(banner).not.toBeNull();
    expect(banner.dataset.pixelCount).toBe('2');
    expect(banner.dataset.linkCount).toBe('1');
  });

  it('is idempotent — calling twice does not stack banners', () => {
    document.body.innerHTML = `<div role="main"><div aria-label="Message body of x"></div></div>`;
    const emailEl = outlookAdapter.findOpenedEmail()!;
    outlookAdapter.insertOpenedBanner(emailEl, [mkEvent()]);
    outlookAdapter.insertOpenedBanner(emailEl, [mkEvent({ id: 'e2' })]);
    expect(emailEl.querySelectorAll('.mailshade-banner')).toHaveLength(1);
  });
});

describe('outlookAdapter.resolveSenderFromPoint', () => {
  it('resolves the domain when the click target is inside a row', () => {
    mkInbox(
      `<div role="option" aria-label="Mailchimp News, subj">
         <div><span data-testid="sender-name" data-email="news@LIST-manage.com">News</span></div>
       </div>`,
    );
    const chip = document.querySelector<HTMLElement>('[data-testid="sender-name"]')!;
    expect(outlookAdapter.resolveSenderFromPoint(chip)).toEqual({
      ok: true,
      emailDomain: 'list-manage.com',
    });
  });

  it('returns {ok:false, reason:"no-row"} when the target is outside the listbox', () => {
    document.body.innerHTML = `<p id="outside">nope</p>`;
    expect(
      outlookAdapter.resolveSenderFromPoint(document.querySelector<HTMLElement>('#outside')!),
    ).toEqual({ ok: false, reason: 'no-row' });
  });

  it('returns {ok:false, reason:"no-sender"} when the row has no parseable sender', () => {
    mkInbox(`<div role="option" aria-label="No sender here">nothing</div>`);
    const row = outlookAdapter.findEmailRows()[0]!;
    expect(outlookAdapter.resolveSenderFromPoint(row)).toEqual({
      ok: false,
      reason: 'no-sender',
    });
  });

  it('does not treat a suggestion option as mail when modern OWA rows are present', () => {
    document.body.innerHTML = `
      <div role="listbox" aria-label="Message list">
        <div data-focusable-row="true" data-convid="conversation-a">
          <span title="sender@example.com">Sender</span>
        </div>
      </div>
      <div role="listbox" aria-label="Search suggestions">
        <div role="option" aria-label="Suggested Person">
          <span id="suggestion" title="suggestion@example.com">Suggested Person</span>
        </div>
      </div>`;
    expect(
      outlookAdapter.resolveSenderFromPoint(document.querySelector<HTMLElement>('#suggestion')!),
    ).toEqual({ ok: false, reason: 'no-row' });
  });
});
