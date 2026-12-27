/**
 * Vitest specs for src/content/widgets/linkWarningModal.ts.
 *
 * happy-dom provides attachShadow + KeyboardEvent + focus tracking; the
 * widget is exercised end-to-end through its public openLinkWarningModal
 * entrypoint.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as i18n from '../../../utils/i18n';
import { openLinkWarningModal, type LinkWarningCopy } from '../linkWarningModal';

const COPY: LinkWarningCopy = {
  title: 'This link is a tracker',
  body: 'Mailshade can open the destination directly without visiting the tracking redirect.',
  originalLabel: 'Original URL',
  realLabel: 'Real destination',
  openDirectly: 'Open directly',
  openOriginal: 'Open original',
  whitelist: 'Add domain to whitelist',
  whitelistError: 'Unable to save this domain. Please try again.',
  cancel: 'Cancel',
};

function baseOpts() {
  return {
    original: 'https://t.co/aBcDeFg',
    real: 'https://example.com/article',
    copy: COPY,
    onOpenDirectly: vi.fn(),
    onOpenOriginal: vi.fn(),
    onWhitelistDomain: vi.fn(),
    onClose: vi.fn(),
  };
}

describe('openLinkWarningModal', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('keeps dialog semantics and its accessible name inside one ShadowRoot', () => {
    vi.spyOn(i18n, 'getLocaleAttributes').mockReturnValue({ lang: 'ja', dir: 'ltr' });
    openLinkWarningModal(baseOpts());

    const host = document.body.querySelector<HTMLElement>('.mailshade-link-warning')!;
    expect(host).not.toBeNull();
    expect(host.lang).toBe('ja');
    expect(host.dir).toBe('ltr');
    expect(host.getAttribute('translate')).toBe('no');
    expect(host.classList.contains('notranslate')).toBe(true);
    const shadow = host.shadowRoot!;
    expect(shadow).not.toBeNull();
    const style = shadow.querySelector('style')!.textContent;
    expect(style).toContain('@media (prefers-color-scheme: dark)');
    expect(style).toContain('.panel { background: #171a1f; color: #f0f2f6;');
    expect(style).toContain('.url-value { background: #0f172a;');
    expect(style).toContain('max-height: calc(100dvh - 32px)');
    expect(style).toContain('overflow-y: auto');
    expect(style).toContain('overscroll-behavior: contain');
    const dialog = shadow.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const labelledby = dialog.getAttribute('aria-labelledby');
    expect(labelledby).toBeTruthy();
    expect(shadow.getElementById(labelledby!)).not.toBeNull();
  });

  it('renders and owns keyboard cleanup in an explicitly supplied document', () => {
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const ownerDocument = iframe.contentDocument!;
    const opts = { ...baseOpts(), ownerDocument };
    openLinkWarningModal(opts);

    expect(document.querySelector('.mailshade-link-warning')).toBeNull();
    expect(ownerDocument.querySelector('.mailshade-link-warning')).not.toBeNull();
    ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ownerDocument.querySelector('.mailshade-link-warning')).toBeNull();
    expect(opts.onClose).toHaveBeenCalledOnce();
  });

  it('reads current runtime language metadata each time a modal is opened', () => {
    let locale: i18n.LocaleAttributes = { lang: 'ja', dir: 'ltr' };
    vi.spyOn(i18n, 'getLocaleAttributes').mockImplementation(() => locale);

    const first = openLinkWarningModal(baseOpts());
    const japaneseHost = document.body.querySelector<HTMLElement>('.mailshade-link-warning')!;
    expect(japaneseHost.lang).toBe('ja');
    expect(japaneseHost.dir).toBe('ltr');
    first.close();

    locale = { lang: 'ar', dir: 'rtl' };
    openLinkWarningModal(baseOpts());
    const rebuiltHost = document.body.querySelector<HTMLElement>('.mailshade-link-warning')!;
    expect(rebuiltHost.lang).toBe('ar');
    expect(rebuiltHost.dir).toBe('rtl');
    expect(rebuiltHost.getAttribute('translate')).toBe('no');
    expect(rebuiltHost.classList.contains('notranslate')).toBe(true);
  });

  it('renders original + real URLs and the localised body verbatim inside the ShadowRoot', () => {
    openLinkWarningModal({
      ...baseOpts(),
      original: 'https://t.co/abc',
      real: 'https://news.example.com/x',
    });

    const shadow = document.body.querySelector('.mailshade-link-warning')!.shadowRoot!;
    expect(shadow.textContent).toContain(COPY.title);
    expect(shadow.textContent).toContain(COPY.body);
    expect(shadow.textContent).toContain('https://t.co/abc');
    expect(shadow.textContent).toContain('https://news.example.com/x');
    expect(shadow.textContent).toContain(COPY.originalLabel);
    expect(shadow.textContent).toContain(COPY.realLabel);
  });

  it.each(['opaque', 'heuristic'] as const)(
    '%s mode never presents the tracked URL as a real destination',
    (kind) => {
      const opts = {
        ...baseOpts(),
        kind,
        original: 'https://links.example.test/opaque-token',
        real: 'https://links.example.test/opaque-token',
      };
      openLinkWarningModal(opts);

      const shadow = document.body.querySelector('.mailshade-link-warning')!.shadowRoot!;
      expect(shadow.querySelector('.url-value.real')).toBeNull();
      expect(shadow.querySelector('[data-action="open-directly"]')).toBeNull();
      expect(shadow.querySelector('[data-action="open-original"]')?.textContent).toBe(
        COPY.openOriginal,
      );
      expect(shadow.querySelector('[data-action="cancel"]')).not.toBeNull();
      expect(shadow.querySelector('[data-action="whitelist"]')).not.toBeNull();
      expect(shadow.querySelector('.dont-show-checkbox')).toBeNull();
    },
  );

  it('opaque mode defaults focus to Cancel and only continues after an explicit choice', async () => {
    const opts = {
      ...baseOpts(),
      kind: 'opaque' as const,
      real: 'https://t.co/aBcDeFg',
      copy: { ...COPY, openOriginal: 'Continue through tracked link' },
    };
    openLinkWarningModal(opts);
    await Promise.resolve();

    const shadow = document.body.querySelector('.mailshade-link-warning')!.shadowRoot!;
    expect(shadow.activeElement).toBe(shadow.querySelector('[data-action="cancel"]'));

    shadow.querySelector<HTMLButtonElement>('[data-action="open-original"]')!.click();
    expect(opts.onOpenOriginal).toHaveBeenCalledTimes(1);
    expect(opts.onOpenDirectly).not.toHaveBeenCalled();
    expect(opts.onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the vendor pill only when opts.vendor is provided', () => {
    openLinkWarningModal({ ...baseOpts(), vendor: 'Mailchimp' });
    let shadow = document.body.querySelector('.mailshade-link-warning')!.shadowRoot!;
    expect(shadow.querySelector('.vendor')?.textContent).toBe('Mailchimp');

    document.body.innerHTML = '';
    openLinkWarningModal(baseOpts());
    shadow = document.body.querySelector('.mailshade-link-warning')!.shadowRoot!;
    expect(shadow.querySelector('.vendor')).toBeNull();
  });

  it('Escape key closes the modal and fires onClose exactly once', () => {
    const opts = baseOpts();
    openLinkWarningModal(opts);
    expect(document.querySelector('.mailshade-link-warning')).not.toBeNull();

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }),
    );
    expect(document.querySelector('.mailshade-link-warning')).toBeNull();
    expect(opts.onClose).toHaveBeenCalledTimes(1);
  });

  it('backdrop click closes the modal but a click inside the panel does NOT', () => {
    const opts = baseOpts();
    openLinkWarningModal(opts);
    const shadow = document.querySelector('.mailshade-link-warning')!.shadowRoot!;
    const backdrop = shadow.querySelector<HTMLElement>('.backdrop')!;
    const panel = shadow.querySelector<HTMLElement>('.panel')!;

    panel.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.querySelector('.mailshade-link-warning')).not.toBeNull();
    expect(opts.onClose).not.toHaveBeenCalled();

    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.querySelector('.mailshade-link-warning')).toBeNull();
    expect(opts.onClose).toHaveBeenCalledTimes(1);
  });

  it('Open directly button invokes onOpenDirectly then closes (and runs onClose)', () => {
    const opts = baseOpts();
    openLinkWarningModal(opts);
    const shadow = document.querySelector('.mailshade-link-warning')!.shadowRoot!;
    const openDirect = shadow.querySelector<HTMLButtonElement>(
      'button[data-action="open-directly"]',
    )!;

    openDirect.click();
    expect(opts.onOpenDirectly).toHaveBeenCalledTimes(1);
    expect(opts.onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.mailshade-link-warning')).toBeNull();
  });

  it('Open original + Whitelist + Cancel buttons each fire their callback and close', async () => {
    const opts1 = baseOpts();
    openLinkWarningModal(opts1);
    let shadow = document.querySelector('.mailshade-link-warning')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('button[data-action="open-original"]')!.click();
    expect(opts1.onOpenOriginal).toHaveBeenCalledTimes(1);
    expect(opts1.onClose).toHaveBeenCalledTimes(1);

    const opts2 = baseOpts();
    openLinkWarningModal(opts2);
    shadow = document.querySelector('.mailshade-link-warning')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('button[data-action="whitelist"]')!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(opts2.onWhitelistDomain).toHaveBeenCalledTimes(1);
    expect(opts2.onClose).toHaveBeenCalledTimes(1);

    const opts3 = baseOpts();
    openLinkWarningModal(opts3);
    shadow = document.querySelector('.mailshade-link-warning')!.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('button[data-action="cancel"]')!.click();
    expect(opts3.onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the modal open and exposes a retryable error when allow-list persistence fails', async () => {
    const opts = {
      ...baseOpts(),
      onWhitelistDomain: vi.fn(async () => {
        throw new Error('storage unavailable');
      }),
    };
    openLinkWarningModal(opts);
    const host = document.querySelector<HTMLElement>('.mailshade-link-warning')!;
    const shadow = host.shadowRoot!;
    const button = shadow.querySelector<HTMLButtonElement>('[data-action="whitelist"]')!;

    button.click();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    await Promise.resolve();
    await Promise.resolve();

    expect(document.querySelector('.mailshade-link-warning')).toBe(host);
    expect(opts.onClose).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(button.hasAttribute('aria-busy')).toBe(false);
    const error = shadow.querySelector<HTMLElement>('[role="alert"]')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe(COPY.whitelistError);
    expect(shadow.activeElement).toBe(button);
  });

  it('blocks host-page shortcuts while keeping modal keyboard controls operational', async () => {
    const hostKeydown = vi.fn();
    const hostKeyup = vi.fn();
    document.addEventListener('keydown', hostKeydown);
    document.addEventListener('keyup', hostKeyup);
    const opts = baseOpts();
    openLinkWarningModal(opts);
    await Promise.resolve();

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'j', bubbles: true }));
    expect(hostKeydown).not.toHaveBeenCalled();
    expect(hostKeyup).not.toHaveBeenCalled();

    const shadow = document.querySelector('.mailshade-link-warning')!.shadowRoot!;
    const cancel = shadow.querySelector<HTMLButtonElement>('[data-action="cancel"]')!;
    cancel.focus();
    cancel.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }),
    );
    expect(opts.onClose).toHaveBeenCalledOnce();

    document.removeEventListener('keydown', hostKeydown);
    document.removeEventListener('keyup', hostKeyup);
  });

  it('exposes a handle whose close() removes the host and runs onClose only once', () => {
    const opts = baseOpts();
    const handle = openLinkWarningModal(opts);
    expect(document.querySelector('.mailshade-link-warning')).not.toBeNull();
    handle.close();
    expect(document.querySelector('.mailshade-link-warning')).toBeNull();
    expect(opts.onClose).toHaveBeenCalledTimes(1);

    handle.close(); // idempotent — must not double-fire
    expect(opts.onClose).toHaveBeenCalledTimes(1);
  });
});
