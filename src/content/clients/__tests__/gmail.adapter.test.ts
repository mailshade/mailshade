/**
 * Vitest specs for the Gmail adapter — DOM selectors, sender extraction,
 * widget placement, and idempotency.
 *
 * chrome.i18n is stubbed so t() resolves to a deterministic key-echoing
 * string; the assertions check structural outcomes (eye/banner presence)
 * not localized text.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gmailAdapter } from '../gmail.adapter';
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

function mkRow(html: string): HTMLElement {
  const table = document.createElement('table');
  table.innerHTML = `<tbody>${html}</tbody>`;
  document.body.appendChild(table);
  return table.querySelector<HTMLElement>('tr.zA')!;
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
    client: 'gmail',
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

describe('gmailAdapter.findEmailRows', () => {
  it('returns an empty array when no inbox rows are present', () => {
    expect(gmailAdapter.findEmailRows()).toEqual([]);
  });

  it('returns one HTMLElement per tr.zA row', () => {
    document.body.innerHTML = `
      <table><tbody>
        <tr class="zA"><td>1</td></tr>
        <tr class="zA"><td>2</td></tr>
        <tr class="zA"><td>3</td></tr>
        <tr><td>nope</td></tr>
      </tbody></table>`;
    const rows = gmailAdapter.findEmailRows();
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r.classList.contains('zA')).toBe(true);
  });
});

describe('gmailAdapter.extractSender', () => {
  it('reads name + email off .yX.xY .zF (legacy layout)', () => {
    const row = mkRow(
      `<tr class="zA"><td class="yX xY"><span class="zF" name="Mailchimp Sender" email="news@list-manage.com">Mailchimp Sender</span></td></tr>`,
    );
    expect(gmailAdapter.extractSender(row)).toEqual({
      name: 'Mailchimp Sender',
      email: 'news@list-manage.com',
    });
  });

  it('falls back to any [email] descendant when .yX.xY .zF is absent (new design)', () => {
    const row = mkRow(
      `<tr class="zA"><td><div data-role="sender" email="hello@hubspot.com" name="HubSpot">HubSpot</div></td></tr>`,
    );
    expect(gmailAdapter.extractSender(row)).toEqual({
      name: 'HubSpot',
      email: 'hello@hubspot.com',
    });
  });

  it('returns null when neither selector yields an email', () => {
    const row = mkRow(`<tr class="zA"><td>no sender</td></tr>`);
    expect(gmailAdapter.extractSender(row)).toBeNull();
  });
});

describe('gmailAdapter.insertEyeIndicator', () => {
  it('prepends a .mailshade-eye host inside .yX when present', () => {
    const row = mkRow(
      `<tr class="zA"><td class="yX xY"><span class="zF" name="N" email="n@list-manage.com">N</span></td></tr>`,
    );
    gmailAdapter.insertEyeIndicator(row, mkEvent());
    const yX = row.querySelector('.yX')!;
    const eye = yX.firstElementChild as HTMLElement;
    expect(eye.classList.contains('mailshade-eye')).toBe(true);
    expect(eye.shadowRoot).not.toBeNull();
  });

  it('labels a heuristic pixel as a possible signal instead of a confirmed tracker', () => {
    const row = mkRow(
      `<tr class="zA"><td class="yX xY"><span class="zF" name="N" email="n@example.com">N</span></td></tr>`,
    );
    gmailAdapter.insertEyeIndicator(
      row,
      mkEvent({
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
        trackerVendor: undefined,
        domain: 'unknown.invalid',
      }),
    );

    expect(row.querySelector<HTMLElement>('.mailshade-eye')?.title).toBe(
      'in_page_eye_suspected:unknown.invalid',
    );
  });

  it('is idempotent — a second call on the same row does not duplicate the marker', () => {
    const row = mkRow(
      `<tr class="zA"><td class="yX xY"><span class="zF" name="N" email="n@list-manage.com">N</span></td></tr>`,
    );
    gmailAdapter.insertEyeIndicator(row, mkEvent());
    gmailAdapter.insertEyeIndicator(row, mkEvent({ id: 'evt-2' }));
    expect(row.querySelectorAll('.mailshade-eye')).toHaveLength(1);
  });

  it('falls back to prepending on the row when .yX is missing', () => {
    const row = mkRow(`<tr class="zA"><td>raw</td></tr>`);
    gmailAdapter.insertEyeIndicator(row, mkEvent());
    expect(row.querySelector('.mailshade-eye')).not.toBeNull();
  });
});

describe('gmailAdapter.findOpenedEmail', () => {
  it('returns the .ii.gt container when an email is open, null otherwise', () => {
    expect(gmailAdapter.findOpenedEmail()).toBeNull();
    document.body.innerHTML = `<div class="ii gt">opened</div>`;
    expect(gmailAdapter.findOpenedEmail()).not.toBeNull();
  });

  it('enumerates every expanded message body without returning collapsed roots', () => {
    document.body.innerHTML = `
      <section><span class="gD" name="Alpha" email="alpha@example.com"></span><div id="first" class="ii gt">first</div></section>
      <section><span class="gD" name="Beta" email="beta@example.net"></span><div id="second" class="ii gt">second</div></section>
      <section aria-expanded="false"><div id="collapsed" class="ii gt">collapsed</div></section>
      <section style="display:none"><div id="css-hidden" class="ii gt">stale</div></section>`;

    const opened = gmailAdapter.findOpenedEmails?.() ?? [];
    expect(opened.map((root) => root.id)).toEqual(['first', 'second']);
    expect(opened.map((root) => gmailAdapter.extractOpenedSender?.(root)?.email)).toEqual([
      'alpha@example.com',
      'beta@example.net',
    ]);
    expect(gmailAdapter.findOpenedEmail()?.id).toBe('first');
  });

  it('keeps a visible message beneath an unrelated collapsed/visibility-hidden ancestor', () => {
    document.body.innerHTML = `
      <main aria-expanded="false" style="visibility:hidden">
        <section>
          <div id="visible-override" class="ii gt" style="visibility:visible">visible</div>
        </section>
      </main>`;

    expect(gmailAdapter.findOpenedEmails?.().map((root) => root.id)).toEqual(['visible-override']);
  });
});

describe('gmailAdapter.insertOpenedBanner', () => {
  it('inserts a .mailshade-banner host with dataset counts derived from the event list', () => {
    document.body.innerHTML = `<div class="ii gt"><p>body</p></div>`;
    const emailEl = document.querySelector<HTMLElement>('.ii.gt')!;
    gmailAdapter.insertOpenedBanner(emailEl, [
      mkEvent({ type: 'pixel' }),
      mkEvent({ id: 'e2', type: 'pixel' }),
      mkEvent({ id: 'e3', type: 'link', evidenceKind: 'known-link-redirect' }),
    ]);
    const banner = emailEl.querySelector<HTMLElement>('.mailshade-banner')!;
    expect(banner).not.toBeNull();
    expect(banner.dataset.pixelCount).toBe('2');
    expect(banner.dataset.linkCount).toBe('1');
    const details = banner.shadowRoot!.querySelector<HTMLButtonElement>('button.details')!;
    const panel = banner.shadowRoot!.querySelector<HTMLUListElement>('.details-panel')!;
    expect(Array.from(panel.querySelectorAll('li'), (item) => item.textContent)).toEqual([
      'Mailchimp — list-manage.com',
    ]);
    details.click();
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
  });

  it('keeps an only-suspected 1×1 signal separate from confirmed banner counts', () => {
    document.body.innerHTML = `<div class="ii gt"><p>body</p></div>`;
    const emailEl = document.querySelector<HTMLElement>('.ii.gt')!;
    gmailAdapter.insertOpenedBanner(emailEl, [
      mkEvent({
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
        trackerVendor: undefined,
        domain: 'unknown.invalid',
      }),
    ]);

    const banner = emailEl.querySelector<HTMLElement>('.mailshade-banner')!;
    expect(banner.dataset.pixelCount).toBe('0');
    expect(banner.dataset.linkCount).toBe('0');
    expect(banner.dataset.suspectedCount).toBe('1');
    expect(banner.shadowRoot?.querySelector('.body')?.textContent).toBe(
      'in_page_banner_suspected_only:1',
    );
  });

  it('shows confirmed pixel/link counts and suspected signals separately in a mixed banner', () => {
    document.body.innerHTML = `<div class="ii gt"><p>body</p></div>`;
    const emailEl = document.querySelector<HTMLElement>('.ii.gt')!;
    gmailAdapter.insertOpenedBanner(emailEl, [
      mkEvent(),
      mkEvent({ id: 'confirmed-link', type: 'link', evidenceKind: 'known-link-redirect' }),
      mkEvent({
        id: 'suspected-pixel',
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
      }),
    ]);

    const banner = emailEl.querySelector<HTMLElement>('.mailshade-banner')!;
    expect(banner.dataset.pixelCount).toBe('1');
    expect(banner.dataset.linkCount).toBe('1');
    expect(banner.dataset.suspectedCount).toBe('1');
    expect(banner.shadowRoot?.querySelector('.body')?.textContent).toBe(
      'in_page_banner_mixed:1,1,1',
    );
  });

  it('is idempotent — calling twice does not stack banners', () => {
    document.body.innerHTML = `<div class="ii gt"></div>`;
    const emailEl = document.querySelector<HTMLElement>('.ii.gt')!;
    gmailAdapter.insertOpenedBanner(emailEl, [mkEvent()]);
    gmailAdapter.insertOpenedBanner(emailEl, [mkEvent({ id: 'e2' })]);
    expect(emailEl.querySelectorAll('.mailshade-banner')).toHaveLength(1);
  });
});

describe('gmailAdapter.resolveSenderFromPoint', () => {
  it('returns the lower-cased domain when the click target is inside a sender row', () => {
    const row = mkRow(
      `<tr class="zA"><td class="yX xY"><span class="zF" name="Mailchimp" email="news@List-Manage.COM">Mailchimp</span></td></tr>`,
    );
    const chip = row.querySelector<HTMLElement>('.zF')!;
    expect(gmailAdapter.resolveSenderFromPoint(chip)).toEqual({
      ok: true,
      emailDomain: 'list-manage.com',
    });
  });

  it('walks up via .closest("tr.zA") from a nested descendant', () => {
    const row = mkRow(
      `<tr class="zA"><td class="yX xY"><span class="zF" name="N" email="n@hubspot.com"><b>N</b></span></td></tr>`,
    );
    const deep = row.querySelector<HTMLElement>('b')!;
    expect(gmailAdapter.resolveSenderFromPoint(deep)).toEqual({
      ok: true,
      emailDomain: 'hubspot.com',
    });
  });

  it('returns {ok:false, reason:"no-row"} when the click target is outside any tr.zA', () => {
    document.body.innerHTML = `<div id="off"><p>not a row</p></div>`;
    const el = document.querySelector<HTMLElement>('#off p')!;
    expect(gmailAdapter.resolveSenderFromPoint(el)).toEqual({ ok: false, reason: 'no-row' });
  });

  it('returns {ok:false, reason:"no-sender"} when the row has no email chip', () => {
    const row = mkRow(`<tr class="zA"><td>no sender</td></tr>`);
    expect(gmailAdapter.resolveSenderFromPoint(row)).toEqual({
      ok: false,
      reason: 'no-sender',
    });
  });
});
