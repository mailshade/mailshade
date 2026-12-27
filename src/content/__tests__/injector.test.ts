/**
 * Vitest specs for src/content/injector.ts (and its widget re-exports).
 *
 * happy-dom environment supplies a real DOM + attachShadow, so the
 * widgets can be exercised verbatim.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as i18n from '../../utils/i18n';
import {
  createBanner,
  createEyeIcon,
  getOpenedEmailRoots,
  isOpenedEmailRootVisible,
  type ClientAdapter,
} from '../injector';
import { BANNER_DISMISS_EVENT } from '../widgets/banner';

function expectProtectedLocalizedHost(
  host: HTMLElement,
  expected: { lang: string; dir: 'ltr' | 'rtl' },
): void {
  expect(host.lang).toBe(expected.lang);
  expect(host.dir).toBe(expected.dir);
  expect(host.getAttribute('translate')).toBe('no');
  expect(host.classList.contains('notranslate')).toBe(true);
}

describe('createEyeIcon', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('returns a host element with the .mailshade-eye marker class and a ShadowRoot containing an aria-hidden SVG', () => {
    vi.spyOn(i18n, 'getLocaleAttributes').mockReturnValue({ lang: 'ja', dir: 'ltr' });
    const host = createEyeIcon({ tooltip: 'Tracker detected from Mailchimp' });
    expect(host.classList.contains('mailshade-eye')).toBe(true);
    expectProtectedLocalizedHost(host, { lang: 'ja', dir: 'ltr' });
    expect(host.getAttribute('aria-label')).toBe('Tracker detected from Mailchimp');
    expect(host.getAttribute('title')).toBe('Tracker detected from Mailchimp');
    expect(host.getAttribute('role')).toBe('img');

    const shadow = host.shadowRoot;
    expect(shadow).not.toBeNull();
    const style = shadow!.querySelector('style')!.textContent;
    expect(style).toContain('@media (prefers-color-scheme: dark)');
    expect(style).toContain(':host { color: #f87171; color-scheme: dark; }');
    const svg = shadow!.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute('aria-hidden')).toBe('true');
  });

  it('renders the SVG inside the ShadowRoot, not into light DOM — confirming style isolation boundary', () => {
    const host = createEyeIcon({ tooltip: 'x' });
    document.body.appendChild(host);

    // Light-DOM querySelector cannot pierce the shadow boundary —
    // document.querySelector('svg') must NOT find the eye's SVG.
    expect(document.querySelector('svg')).toBeNull();

    // The SVG IS reachable via the shadowRoot (proves the node lives in
    // the shadow tree, where light-DOM CSS cannot select it).
    expect(host.shadowRoot!.querySelector('svg')).not.toBeNull();

    // The widget ships its own <style> tag inside the shadow — that's
    // the mechanism by which it stays visually correct regardless of
    // Gmail's stylesheets in the surrounding light DOM.
    expect(host.shadowRoot!.querySelector('style')).not.toBeNull();
  });

  it('reads fresh runtime language metadata when a locale-triggered rebuild creates a new eye', () => {
    let locale: i18n.LocaleAttributes = { lang: 'ja', dir: 'ltr' };
    vi.spyOn(i18n, 'getLocaleAttributes').mockImplementation(() => locale);

    const japaneseHost = createEyeIcon({ tooltip: '日本語' });
    locale = { lang: 'ar', dir: 'rtl' };
    const rebuiltHost = createEyeIcon({ tooltip: 'العربية' });

    expectProtectedLocalizedHost(japaneseHost, { lang: 'ja', dir: 'ltr' });
    expectProtectedLocalizedHost(rebuiltHost, { lang: 'ar', dir: 'rtl' });
  });
});

describe('isOpenedEmailRootVisible', () => {
  afterEach(() => {
    document.head.querySelector('[data-test-visibility-style]')?.remove();
    document.body.innerHTML = '';
  });

  it('rejects structurally and CSS-hidden rendered subtrees', () => {
    for (const attributes of ['hidden', 'style="display:none"', 'style="opacity:0"']) {
      document.body.innerHTML = `<section ${attributes}><article id="root"></article></section>`;
      expect(isOpenedEmailRootVisible(document.querySelector<HTMLElement>('#root')!)).toBe(false);
    }

    document.body.innerHTML = '<article id="root" style="visibility:hidden"></article>';
    expect(isOpenedEmailRootVisible(document.querySelector<HTMLElement>('#root')!)).toBe(false);
  });

  it('does not treat an unrelated collapsed ancestor as proof that a visible child is hidden', () => {
    document.body.innerHTML = `
      <section aria-expanded="false" aria-hidden="true" data-expanded="false">
        <div><article id="root"></article></div>
      </section>`;

    expect(isOpenedEmailRootVisible(document.querySelector<HTMLElement>('#root')!)).toBe(true);
  });

  it('honours a child visibility override beneath a visibility-hidden ancestor', () => {
    document.body.innerHTML = `
      <section style="visibility:hidden">
        <article id="root" style="visibility:visible"></article>
      </section>`;

    expect(isOpenedEmailRootVisible(document.querySelector<HTMLElement>('#root')!)).toBe(true);
  });

  it('uses computed CSS to reject provider-retained stale bodies', () => {
    const style = document.createElement('style');
    style.dataset.testVisibilityStyle = '';
    style.textContent = '.provider-collapsed { display: none; }';
    document.head.appendChild(style);
    document.body.innerHTML = `
      <section class="provider-collapsed"><article id="stale"></article></section>
      <article id="visible"></article>`;

    expect(isOpenedEmailRootVisible(document.querySelector<HTMLElement>('#stale')!)).toBe(false);
    expect(isOpenedEmailRootVisible(document.querySelector<HTMLElement>('#visible')!)).toBe(true);
  });

  it('filters hidden and duplicate roots at the shared adapter boundary', () => {
    document.body.innerHTML = `
      <article id="visible"></article>
      <article id="stale" style="display:none"></article>`;
    const visible = document.querySelector<HTMLElement>('#visible')!;
    const stale = document.querySelector<HTMLElement>('#stale')!;
    const adapter = {
      findOpenedEmail: () => stale,
      findOpenedEmails: () => [visible, stale, visible],
    } as ClientAdapter;

    expect(getOpenedEmailRoots(adapter)).toEqual([visible]);
  });

  it('rejects a detached message root during a provider DOM replacement race', () => {
    const detached = document.createElement('article');
    expect(detached.isConnected).toBe(false);
    expect(isOpenedEmailRootVisible(detached)).toBe(false);
  });

  it('crosses same-origin frame boundaries and rejects a hidden embedding iframe', () => {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const childDocument = frame.contentDocument!;
    childDocument.body.innerHTML = '<article id="message" role="document"></article>';
    const message = childDocument.querySelector<HTMLElement>('#message')!;
    // happy-dom models the child Window/top relationship but leaves
    // frameElement undefined; real same-origin browser frames expose it.
    Object.defineProperty(childDocument.defaultView, 'frameElement', {
      configurable: true,
      value: frame,
    });

    expect(isOpenedEmailRootVisible(message)).toBe(true);
    frame.style.display = 'none';
    expect(isOpenedEmailRootVisible(message)).toBe(false);
  });
});

describe('createBanner', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a host div with role="status", the .mailshade-banner marker class, shield + body + dismiss button rendered inside its ShadowRoot', () => {
    vi.spyOn(i18n, 'getLocaleAttributes').mockReturnValue({ lang: 'ru', dir: 'ltr' });
    const host = createBanner({
      pixelCount: 3,
      linkCount: 1,
      bodyText: 'Mailshade found 3 tracking pixels and 1 link tracker in this email.',
      senderLabel: 'Sender:',
      senderText: 'news@list-manage.com',
      detailsLabel: 'Details',
      dismissLabel: 'Dismiss',
      trackers: [{ trackerVendor: 'Mailchimp', domain: 'list-manage.com' }],
    });
    expect(host.tagName).toBe('DIV');
    expect(host.classList.contains('mailshade-banner')).toBe(true);
    expectProtectedLocalizedHost(host, { lang: 'ru', dir: 'ltr' });
    expect(host.getAttribute('role')).toBe('status');
    expect(host.dataset.pixelCount).toBe('3');
    expect(host.dataset.linkCount).toBe('1');

    const shadow = host.shadowRoot!;
    const style = shadow.querySelector('style')!.textContent;
    expect(style).toContain('@media (prefers-color-scheme: dark)');
    expect(style).toContain('background: #3a2f0b');
    expect(style).toContain('color: #fef3c7');
    expect(shadow.textContent).toContain('Mailshade found 3 tracking pixels and 1 link tracker');
    expect(shadow.textContent).toContain('Sender: news@list-manage.com');
    expect(shadow.querySelector('button.dismiss')!.textContent).toBe('Dismiss');
    expect(shadow.querySelector('button.details')!.textContent).toContain('Details');
    expect(shadow.querySelector('.shield')!.textContent).toBe('🛡');
  });

  it('expands and collapses a unique inline vendor/domain list accessibly', () => {
    const host = createBanner({
      pixelCount: 3,
      linkCount: 1,
      bodyText: 'body',
      senderLabel: 'Sender:',
      detailsLabel: 'Details',
      dismissLabel: 'Dismiss',
      trackers: [
        { trackerVendor: 'Mailchimp', domain: 'list-manage.com' },
        { trackerVendor: 'Mailchimp', domain: 'list-manage.com' },
        { domain: 'click.example.com' },
      ],
    });
    const shadow = host.shadowRoot!;
    const details = shadow.querySelector<HTMLButtonElement>('button.details')!;
    const panel = shadow.querySelector<HTMLUListElement>('.details-panel')!;

    expect(details.getAttribute('aria-expanded')).toBe('false');
    expect(details.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.hidden).toBe(true);
    expect(Array.from(panel.querySelectorAll('li'), (item) => item.textContent)).toEqual([
      'Mailchimp — list-manage.com',
      'click.example.com',
    ]);

    details.click();
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);

    details.click();
    expect(details.getAttribute('aria-expanded')).toBe('false');
    expect(panel.hidden).toBe(true);
  });

  it('reads fresh runtime language metadata when a locale-triggered rebuild creates a new banner', () => {
    let locale: i18n.LocaleAttributes = { lang: 'ja', dir: 'ltr' };
    vi.spyOn(i18n, 'getLocaleAttributes').mockImplementation(() => locale);
    const options = {
      pixelCount: 1,
      linkCount: 0,
      bodyText: 'body',
      senderLabel: 'sender',
      detailsLabel: 'details',
      dismissLabel: 'dismiss',
      trackers: [{ domain: 'list-manage.com' }],
    };

    const japaneseHost = createBanner(options);
    locale = { lang: 'ar', dir: 'rtl' };
    const rebuiltHost = createBanner(options);

    expectProtectedLocalizedHost(japaneseHost, { lang: 'ja', dir: 'ltr' });
    expectProtectedLocalizedHost(rebuiltHost, { lang: 'ar', dir: 'rtl' });
  });

  it('dismiss button removes the banner host from the DOM', () => {
    const host = createBanner({
      pixelCount: 0,
      linkCount: 0,
      bodyText: 'b',
      senderLabel: 's',
      detailsLabel: 'd',
      dismissLabel: 'x',
      trackers: [{ domain: 'list-manage.com' }],
    });
    document.body.appendChild(host);
    expect(document.body.contains(host)).toBe(true);
    const dismissed = vi.fn();
    document.body.addEventListener(BANNER_DISMISS_EVENT, dismissed, { once: true });

    const dismiss = host.shadowRoot!.querySelector<HTMLButtonElement>('button.dismiss')!;
    dismiss.click();
    expect(document.body.contains(host)).toBe(false);
    expect(dismissed).toHaveBeenCalledOnce();
  });

  it('omits the sender line when senderText is not provided', () => {
    const host = createBanner({
      pixelCount: 1,
      linkCount: 0,
      bodyText: 'body',
      senderLabel: 'Sender:',
      detailsLabel: 'd',
      dismissLabel: 'x',
      trackers: [{ domain: 'list-manage.com' }],
    });
    expect(host.shadowRoot!.querySelector('.sender')).toBeNull();
  });

  it('does not render a dead Details control when tracker metadata is empty', () => {
    const host = createBanner({
      pixelCount: 1,
      linkCount: 0,
      bodyText: 'body',
      senderLabel: 'Sender:',
      detailsLabel: 'Details',
      dismissLabel: 'Dismiss',
      trackers: [{ domain: '   ' }],
    });
    expect(host.shadowRoot!.querySelector('button.details')).toBeNull();
    expect(host.shadowRoot!.querySelector('.details-panel')).toBeNull();
  });
});
