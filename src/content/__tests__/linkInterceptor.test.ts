/**
 * Vitest specs for src/content/linkInterceptor.ts.
 *
 * happy-dom supplies document, MouseEvent, addEventListener — the
 * interceptor is exercised by dispatching real click events through the
 * captured-phase listener.
 *
 * The per-entrypoint smoke block stubs `defineContentScript` globally,
 * dynamically imports each content-*.ts entrypoint, runs its captured
 * main(), then asserts that window.addEventListener('click', …, true)
 * fired — i.e. installLinkInterceptor was reached from inside main().
 * That's the actual side-effect the DoD cares about (every entrypoint
 * arms the interceptor on load) without coupling the smoke test to the
 * exact internal API surface.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultOnTrackerLink, installLinkInterceptor } from '../linkInterceptor';
import { openLinkWarningModal, type LinkWarningOptions } from '../widgets/linkWarningModal';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from '../../core/settings';
import type { Settings, UnwrappedLink } from '../../core/types';
import type { ClientAdapter } from '../injector';

const i18nListeners = vi.hoisted(() => new Set<() => void>());

vi.mock('../widgets/linkWarningModal', () => ({
  openLinkWarningModal: vi.fn(() => ({ close: () => {} })),
}));
vi.mock('../../utils/i18n', () => ({
  t: (k: string) => k,
  initializeI18n: vi.fn(async () => 'en'),
  subscribeI18n: vi.fn((listener: () => void) => {
    i18nListeners.add(listener);
    return () => i18nListeners.delete(listener);
  }),
}));

const TRACKER_URL = 'https://example.us2.list-manage.com/track/click?u=abc&id=xyz&e=42';
const MAILERSEND_TRACKER_URL =
  'https://unique-subdomain.click.mailersend.net/unique-id-for-unique-link';
const PLAIN_URL = 'https://example.com/article';
const POSSIBLE_TRACKER_URL =
  'https://link.sportmaster.ru/e/c/tk1/Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx4Yz5_-Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv';

describe('installLinkInterceptor (unit)', () => {
  let teardown: (() => void) | null = null;

  beforeEach(() => {
    document.body.innerHTML = '';
    window.__mailshadeNextClickAllowed = false;
  });
  afterEach(() => {
    teardown?.();
    teardown = null;
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function stubSettings(patch: Partial<Settings>) {
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      ...patch,
      clients: { ...DEFAULT_SETTINGS.clients, ...(patch.clients ?? {}) },
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts, ...(patch.shortcuts ?? {}) },
      whitelistedDomains: patch.whitelistedDomains ?? [],
    };
    vi.stubGlobal('chrome', {
      storage: {
        sync: {
          get: vi.fn(async () => ({ [SETTINGS_STORAGE_KEY]: settings })),
          set: vi.fn(),
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
    });
  }

  async function flushSettingsLoad(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  function senderAdapter(row: HTMLElement): ClientAdapter {
    return {
      id: 'gmail',
      match: /mail\.google\.com/,
      findEmailRows: () => [row],
      extractSender: () => ({ name: 'News', email: 'news@example.com' }),
      extractMessageContext: () => ({ threadId: 'thread-1' }),
      insertEyeIndicator: () => {},
      findOpenedEmail: () => row,
      insertOpenedBanner: () => {},
    };
  }

  it('lets non-tracker links through unmodified (no preventDefault, no callback)', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = PLAIN_URL;
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(false);
    expect(onTrackerLink).not.toHaveBeenCalled();
  });

  it('intercepts a tracker link: preventDefault + immediate propagation stop + callback', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledTimes(1);
    const [calledAnchor, unwrapped] = onTrackerLink.mock.calls[0]!;
    expect(calledAnchor).toBe(anchor);
    expect(unwrapped.original).toBe(TRACKER_URL);
    expect(unwrapped.vendor).toBe('Mailchimp');
    // Mailchimp list-manage is mode='pass-through' (opaque IDs, no URL in
    // params) — so real === original here. Other vendors (Iterable,
    // Outreach, Mandrill) extract the embedded URL and real !== original.
    expect(unwrapped.real).toBe(TRACKER_URL);
    expect(unwrapped.mode).toBe('pass-through');
  });

  it('intercepts the documented MailerSend one-token link without widening to sibling paths', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const tracker = document.createElement('a');
    tracker.href = MAILERSEND_TRACKER_URL;
    const sibling = document.createElement('a');
    sibling.href = 'https://unique-subdomain.click.mailersend.net/holdout/benign-direct-article';
    document.body.append(tracker, sibling);

    const trackerClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    tracker.dispatchEvent(trackerClick);
    const siblingClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    sibling.dispatchEvent(siblingClick);

    expect(trackerClick.defaultPrevented).toBe(true);
    expect(siblingClick.defaultPrevented).toBe(false);
    expect(onTrackerLink).toHaveBeenCalledOnce();
    expect(onTrackerLink.mock.calls[0]?.[1]).toMatchObject({
      original: MAILERSEND_TRACKER_URL,
      real: MAILERSEND_TRACKER_URL,
      vendor: 'MailerSend',
      pattern: 'mailersend-click',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it('runs before a provider document-capture listener even when the provider registered first', () => {
    const providerCapture = vi.fn();
    document.addEventListener('click', providerCapture, true);
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);
    document.removeEventListener('click', providerCapture, true);

    expect(ev.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
    expect(providerCapture).not.toHaveBeenCalled();
  });

  it('blocks later capture listeners on the same Window target', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const laterWindowCapture = vi.fn();
    window.addEventListener('click', laterWindowCapture, true);
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);
    window.removeEventListener('click', laterWindowCapture, true);

    expect(ev.defaultPrevented).toBe(true);
    expect(laterWindowCapture).not.toHaveBeenCalled();
  });

  it('does not intercept tracker links when blockLinkTrackers is disabled', async () => {
    stubSettings({ blockLinkTrackers: false });
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    await flushSettingsLoad();
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(false);
    expect(onTrackerLink).not.toHaveBeenCalled();
  });

  it('keeps a production client listener inert when the background snapshot fails', async () => {
    vi.stubGlobal('chrome', {
      runtime: { sendMessage: vi.fn(async () => Promise.reject(new Error('worker unavailable'))) },
      storage: {
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({
      adapter: senderAdapter(document.body),
      client: 'gmail',
      onTrackerLink,
    });
    await flushSettingsLoad();
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(false);
    expect(onTrackerLink).not.toHaveBeenCalled();
  });

  it('keeps a newer client disable when an older settings read resolves late', async () => {
    let resolveInitial: ((value: Settings) => void) | undefined;
    const initial = new Promise<Settings>((resolve) => {
      resolveInitial = resolve;
    });
    let readCount = 0;
    let storageListener:
      | ((changes: Record<string, chrome.storage.StorageChange>, area: string) => void)
      | undefined;
    const disabled: Settings = {
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients, gmail: false },
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
    };
    const sendMessage = vi.fn(() => {
      readCount += 1;
      return readCount === 1 ? initial : Promise.resolve(disabled);
    });
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: {
        onChanged: {
          addListener: vi.fn((listener) => {
            storageListener = listener;
          }),
          removeListener: vi.fn(),
        },
      },
    });
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ client: 'gmail', onTrackerLink });
    storageListener?.({ [SETTINGS_STORAGE_KEY]: { newValue: disabled } }, 'sync');
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));

    resolveInitial?.({
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
    });
    await flushSettingsLoad();
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(false);
    expect(onTrackerLink).not.toHaveBeenCalled();
  });

  it('drops a cached Pro sender bypass when local license storage is cleared', async () => {
    let storageListener:
      | ((changes: Record<string, chrome.storage.StorageChange>, area: string) => void)
      | undefined;
    const removeStorageListener = vi.fn();
    const proSettings: Settings = {
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
      whitelistedSenders: ['example.com'],
    };
    const freeSettings: Settings = {
      ...proSettings,
      whitelistedSenders: [],
      blockedSenders: [],
    };
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce(proSettings)
      .mockResolvedValueOnce(freeSettings);
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage,
      },
      storage: {
        onChanged: {
          addListener: vi.fn((listener) => {
            storageListener = listener;
          }),
          removeListener: removeStorageListener,
        },
      },
    });

    const onTrackerLink = vi.fn();
    const row = document.createElement('article');
    row.setAttribute('aria-selected', 'true');
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    row.appendChild(anchor);
    document.body.appendChild(row);
    teardown = installLinkInterceptor({
      adapter: senderAdapter(row),
      client: 'gmail',
      onTrackerLink,
    });
    await flushSettingsLoad();

    const allowed = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(allowed);
    expect(allowed.defaultPrevented).toBe(false);

    storageListener?.({ 'mailshade.license': { oldValue: {}, newValue: undefined } }, 'local');
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    const blocked = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();

    const installedListener = storageListener;
    teardown();
    teardown = null;
    expect(removeStorageListener).toHaveBeenCalledWith(installedListener);
  });

  it('periodically drops a Pro sender bypass when a trial expires without a storage event', async () => {
    vi.useFakeTimers();
    const proSettings: Settings = {
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
      whitelistedSenders: ['example.com'],
    };
    const freeSettings: Settings = {
      ...proSettings,
      whitelistedSenders: [],
      blockedSenders: [],
    };
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce(proSettings)
      .mockResolvedValueOnce(freeSettings);
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: {
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });

    const onTrackerLink = vi.fn();
    const row = document.createElement('article');
    row.setAttribute('aria-selected', 'true');
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    row.appendChild(anchor);
    document.body.appendChild(row);
    teardown = installLinkInterceptor({
      adapter: senderAdapter(row),
      client: 'gmail',
      onTrackerLink,
    });
    await flushSettingsLoad();

    const allowed = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(allowed);
    expect(allowed.defaultPrevented).toBe(false);

    vi.advanceTimersByTime(60_000);
    await flushSettingsLoad();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    const blocked = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();

    teardown();
    teardown = null;
    vi.advanceTimersByTime(120_000);
    await flushSettingsLoad();
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('does not intercept tracker links whose domain is whitelisted', async () => {
    stubSettings({ whitelistedDomains: ['list-manage.com'] });
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    await flushSettingsLoad();
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(false);
    expect(onTrackerLink).not.toHaveBeenCalled();
  });

  it('lets an allow-listed sender follow tracker links without interception', async () => {
    stubSettings({ whitelistedSenders: ['example.com'] });
    const onTrackerLink = vi.fn();
    const row = document.createElement('article');
    row.setAttribute('aria-selected', 'true');
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    row.appendChild(anchor);
    document.body.appendChild(row);
    teardown = installLinkInterceptor({ adapter: senderAdapter(row), onTrackerLink });
    await flushSettingsLoad();

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(false);
    expect(onTrackerLink).not.toHaveBeenCalled();
  });

  it('resolves sender allow-list policy against the clicked expanded message root', async () => {
    stubSettings({ whitelistedSenders: ['example.com'] });
    const onTrackerLink = vi.fn();
    document.body.innerHTML = `
      <article data-opened data-message-id="message-a" data-sender="news@example.com">
        <a id="allowed" href="${TRACKER_URL}">Allowed sender</a>
      </article>
      <article data-opened data-message-id="message-b" data-sender="sales@example.net">
        <a id="blocked" href="${TRACKER_URL}">Other sender</a>
      </article>`;
    const roots = Array.from(document.querySelectorAll<HTMLElement>('[data-opened]'));
    const adapter: ClientAdapter = {
      id: 'gmail',
      match: /mail\.google\.com/,
      findEmailRows: () => [],
      extractSender: () => null,
      extractOpenedSender: (opened) => ({
        name: '',
        email: opened.getAttribute('data-sender') ?? '',
      }),
      extractMessageContext: (element) => ({
        messageId: element.getAttribute('data-message-id') ?? undefined,
      }),
      insertEyeIndicator: () => {},
      findOpenedEmail: () => roots[0] ?? null,
      findOpenedEmails: () => roots,
      insertOpenedBanner: () => {},
    };
    teardown = installLinkInterceptor({ adapter, onTrackerLink });
    await flushSettingsLoad();

    const allowed = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.querySelector<HTMLAnchorElement>('#allowed')!.dispatchEvent(allowed);
    expect(allowed.defaultPrevented).toBe(false);

    const blocked = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.querySelector<HTMLAnchorElement>('#blocked')!.dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
  });

  it('gives an explicit blocked-sender entry precedence over the allow list', async () => {
    stubSettings({
      whitelistedSenders: ['example.com'],
      blockedSenders: ['news@example.com'],
    });
    const onTrackerLink = vi.fn();
    const row = document.createElement('article');
    row.setAttribute('aria-selected', 'true');
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    row.appendChild(anchor);
    document.body.appendChild(row);
    teardown = installLinkInterceptor({ adapter: senderAdapter(row), onTrackerLink });
    await flushSettingsLoad();

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
  });

  it('opens a current-context decoded destination with the source privacy attributes', async () => {
    stubSettings({ showLinkWarning: false });
    const navigations: Array<{
      href: string;
      target: string;
      rel: string;
      download: string;
      referrerPolicy: string;
    }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      navigations.push({
        href: this.href,
        target: this.target,
        rel: this.rel,
        download: this.download,
        referrerPolicy: this.referrerPolicy,
      });
    });
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    await flushSettingsLoad();
    const anchor = document.createElement('a');
    anchor.href =
      'https://links.iterable.com/u/click?url=' + encodeURIComponent('https://example.com/article');
    anchor.rel = 'noreferrer';
    anchor.download = 'article.html';
    anchor.referrerPolicy = 'no-referrer';
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(true);
    expect(onTrackerLink).not.toHaveBeenCalled();
    expect(navigations).toEqual([
      {
        href: 'https://example.com/article',
        target: '_self',
        rel: 'noreferrer',
        download: 'article.html',
        referrerPolicy: 'no-referrer',
      },
    ]);
    click.mockRestore();
  });

  it('keeps an opaque tracker behind a mandatory decision when warnings are disabled', async () => {
    stubSettings({ showLinkWarning: false });
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    await flushSettingsLoad();
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
    expect(onTrackerLink.mock.calls[0]![1]).toMatchObject({
      real: TRACKER_URL,
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it.each([
    [
      'Postmark',
      'postmark-click-router',
      'https://click.pstmrk.it/2s/example.com/AQ/-----w/bTkM0XzMBY',
    ],
  ])(
    'keeps a known opaque %s click route behind a decision when warnings are disabled',
    async (vendor, pattern, tracker) => {
      stubSettings({ showLinkWarning: false });
      const onTrackerLink = vi.fn();
      teardown = installLinkInterceptor({ onTrackerLink });
      await flushSettingsLoad();
      const anchor = document.createElement('a');
      anchor.href = tracker;
      document.body.appendChild(anchor);

      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      anchor.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(onTrackerLink).toHaveBeenCalledOnce();
      expect(onTrackerLink.mock.calls[0]![1]).toMatchObject({
        original: tracker,
        real: tracker,
        vendor,
        pattern,
        mode: 'pass-through',
        recognition: 'known',
      });
    },
  );

  it('never auto-opens an ambiguous MailerLite suffix when warnings are disabled', async () => {
    stubSettings({ showLinkWarning: false });
    const intended = btoa('https://example.com/intended').replace(/=+$/, '');
    const decoy = btoa('https://evil.example/decoy').replace(/=+$/, '');
    const tracker = `https://click.mailerlite.com/link/c/${intended}/${decoy}`;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    await flushSettingsLoad();
    const anchor = document.createElement('a');
    anchor.href = tracker;
    document.body.appendChild(anchor);

    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(click).not.toHaveBeenCalled();
    expect(onTrackerLink).toHaveBeenCalledOnce();
    expect(onTrackerLink.mock.calls[0]![1]).toMatchObject({
      original: tracker,
      real: tracker,
      vendor: 'MailerLite',
      mode: 'pass-through',
      recognition: 'known',
    });
    click.mockRestore();
  });

  it('extracts the real destination for a param-style tracker (Iterable url=… plain encoding)', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    const iterable =
      'https://links.iterable.com/u/click?url=' + encodeURIComponent('https://example.com/article');
    anchor.href = iterable;
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);
    expect(onTrackerLink).toHaveBeenCalledTimes(1);
    const unwrapped = onTrackerLink.mock.calls[0]![1];
    expect(unwrapped.vendor).toBe('Iterable');
    expect(unwrapped.real).toBe('https://example.com/article');
    expect(unwrapped.real).not.toBe(iterable);
  });

  it('resolves clicks on nested children to the ancestor <a> (icon span inside anchor)', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    const child = document.createElement('span');
    child.textContent = '🔗 Sep newsletter';
    anchor.appendChild(child);
    document.body.appendChild(anchor);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    child.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledTimes(1);
    expect(onTrackerLink.mock.calls[0]![0]).toBe(anchor);
  });

  it('skips a single tracker click when window.__mailshadeNextClickAllowed is set, then re-arms', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    window.__mailshadeNextClickAllowed = true;
    const evBypassed = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(evBypassed);
    expect(onTrackerLink).not.toHaveBeenCalled();
    expect(evBypassed.defaultPrevented).toBe(false);
    expect(window.__mailshadeNextClickAllowed).toBe(false); // flag cleared

    const evNext = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(evNext);
    expect(onTrackerLink).toHaveBeenCalledTimes(1);
    expect(evNext.defaultPrevented).toBe(true);
  });

  it('intercepts Ctrl/Cmd/Shift clicks and retains only their new-context intent', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    for (const mods of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      const ev = new MouseEvent('click', { bubbles: true, cancelable: true, ...mods });
      anchor.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(onTrackerLink).toHaveBeenCalledTimes(3);
    for (const call of onTrackerLink.mock.calls) {
      expect(call[2]).toEqual({ disposition: 'new-context' });
    }
  });

  it('intercepts Alt/Option-click instead of leaking a tracker download request', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      altKey: true,
    });
    anchor.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
    expect(onTrackerLink.mock.calls[0]![2]).toEqual({
      disposition: 'current-context',
      downloadRequested: true,
    });
  });

  it('intercepts click+auxclick variants of a middle activation with one warning', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 });
    anchor.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);

    const auxclick = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    anchor.dispatchEvent(auxclick);
    expect(auxclick.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
    expect(onTrackerLink.mock.calls[0]![2]).toEqual({ disposition: 'new-context' });
  });

  it('cancels a click+auxclick duplicate across a real microtask checkpoint', async () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 1,
    });
    anchor.dispatchEvent(click);
    await Promise.resolve();
    const auxclick = new MouseEvent('auxclick', {
      bubbles: true,
      cancelable: true,
      button: 1,
    });
    anchor.dispatchEvent(auxclick);

    expect(click.defaultPrevented).toBe(true);
    expect(auxclick.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
  });

  it('deduplicates a host-synthesized primary click before middle auxclick and upgrades intent', async () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(click);
    await Promise.resolve();
    const auxclick = new MouseEvent('auxclick', {
      bubbles: true,
      cancelable: true,
      button: 1,
    });
    anchor.dispatchEvent(auxclick);

    expect(click.defaultPrevented).toBe(true);
    expect(auxclick.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
    expect(onTrackerLink.mock.calls[0]![2]).toEqual({ disposition: 'new-context' });
  });

  it('does not merge a Meta-click with a later independent middle activation', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    anchor.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }),
    );
    anchor.dispatchEvent(
      new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }),
    );

    expect(onTrackerLink).toHaveBeenCalledTimes(2);
  });

  it('expires the cross-event gesture guard and clears its timer on teardown', async () => {
    vi.useFakeTimers();
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 }));
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(251);
    const laterAuxclick = new MouseEvent('auxclick', {
      bubbles: true,
      cancelable: true,
      button: 1,
    });
    anchor.dispatchEvent(laterAuxclick);
    expect(laterAuxclick.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    teardown();
    teardown = null;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves right-click and context-menu behaviour untouched', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);

    const rightAux = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 });
    anchor.dispatchEvent(rightAux);
    const contextmenu = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    anchor.dispatchEvent(contextmenu);

    expect(rightAux.defaultPrevented).toBe(false);
    expect(contextmenu.defaultPrevented).toBe(false);
    expect(onTrackerLink).not.toHaveBeenCalled();
  });

  it('keeps keyboard activation accessible and protects possible tracker redirects', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    const anchor = document.createElement('a');
    anchor.href = POSSIBLE_TRACKER_URL;
    document.body.appendChild(anchor);

    const keyboardClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      detail: 0,
    });
    anchor.dispatchEvent(keyboardClick);

    expect(keyboardClick.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
    expect(onTrackerLink.mock.calls[0]![1].recognition).toBe('heuristic');
    expect(onTrackerLink.mock.calls[0]![2]).toEqual({ disposition: 'current-context' });
  });

  it('teardown function removes the listener — subsequent tracker clicks pass through', () => {
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });
    teardown();
    teardown = null;

    const anchor = document.createElement('a');
    anchor.href = TRACKER_URL;
    document.body.appendChild(anchor);
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(onTrackerLink).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });

  it('intercepts links in a provider-owned same-origin message document', () => {
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const nestedDocument = iframe.contentDocument!;
    nestedDocument.body.innerHTML = `<div id="proton-root"><a id="tracked" href="${TRACKER_URL}">tracked</a></div>`;
    const onTrackerLink = vi.fn();
    const adapter = senderAdapter(document.body);
    adapter.findLinkInterceptorDocuments = () => [nestedDocument];
    teardown = installLinkInterceptor({ adapter, onTrackerLink });

    const anchor = nestedDocument.querySelector<HTMLAnchorElement>('#tracked')!;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(true);
    expect(onTrackerLink).toHaveBeenCalledOnce();
    expect(onTrackerLink.mock.calls[0]![0]).toBe(anchor);

    teardown();
    teardown = null;
    const afterTeardown = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(afterTeardown);
    expect(afterTeardown.defaultPrevented).toBe(false);
    expect(onTrackerLink).toHaveBeenCalledOnce();
  });

  it('opens a warning-off decoded link from a message iframe in the top context without a referrer', async () => {
    stubSettings({ showLinkWarning: false });
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const nestedDocument = iframe.contentDocument!;
    const nestedWindow = iframe.contentWindow!;
    const anchor = nestedDocument.createElement('a');
    anchor.href =
      'https://links.iterable.com/u/click?url=' +
      encodeURIComponent('https://example.com/private-destination');
    anchor.rel = 'noreferrer';
    anchor.referrerPolicy = 'no-referrer';
    nestedDocument.body.appendChild(anchor);
    const adapter = senderAdapter(document.body);
    adapter.findLinkInterceptorDocuments = () => [nestedDocument];
    const navigations: Array<{
      ownerDocument: Document;
      href: string;
      target: string;
      rel: string;
      referrerPolicy: string;
      topBypass: boolean | undefined;
      childBypass: boolean | undefined;
    }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      navigations.push({
        ownerDocument: this.ownerDocument,
        href: this.href,
        target: this.target,
        rel: this.rel,
        referrerPolicy: this.referrerPolicy,
        topBypass: window.__mailshadeNextClickAllowed,
        childBypass: nestedWindow.__mailshadeNextClickAllowed,
      });
    });
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ adapter, onTrackerLink });
    await flushSettingsLoad();

    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onTrackerLink).not.toHaveBeenCalled();
    expect(navigations).toEqual([
      {
        ownerDocument: document,
        href: 'https://example.com/private-destination',
        target: '_self',
        rel: 'noreferrer',
        referrerPolicy: 'no-referrer',
        topBypass: true,
        childBypass: true,
      },
    ]);
    expect(window.__mailshadeNextClickAllowed).toBe(false);
    expect(nestedWindow.__mailshadeNextClickAllowed).toBe(false);
    expect(document.querySelector('a[href="https://example.com/private-destination"]')).toBeNull();
    click.mockRestore();
  });

  it('drives the link-modal-host.html fixture end-to-end: clicking the Mailchimp tracker anchor inside a real document opens the modal hook', () => {
    document.body.innerHTML = `
      <div class="email">
        <p>Newsletter — <a id="mc" href="${TRACKER_URL}"><span class="icon">🔗</span> Sep edition</a></p>
        <p>Plain — <a id="pl" href="${PLAIN_URL}">blog</a></p>
      </div>
    `;
    const onTrackerLink = vi.fn();
    teardown = installLinkInterceptor({ onTrackerLink });

    const mc = document.getElementById('mc') as HTMLAnchorElement;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    mc.dispatchEvent(ev);

    expect(onTrackerLink).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented).toBe(true);
    expect(onTrackerLink.mock.calls[0]![1].original).toBe(TRACKER_URL);
  });
});

/* ------------------------------------------------------------------ */
/* Per-entrypoint smoke — each content-*.ts main() must arm the       */
/* interceptor synchronously on the earliest capture target.          */
/* ------------------------------------------------------------------ */

interface CapturedSpec {
  main: () => void;
  runAt?: string;
}

const ENTRYPOINTS: ReadonlyArray<{ name: string; importer: () => Promise<unknown> }> = [
  { name: 'content-gmail', importer: () => import('../../entrypoints/content-gmail') },
  { name: 'content-outlook', importer: () => import('../../entrypoints/content-outlook') },
  {
    name: 'content-superhuman',
    importer: () => import('../../entrypoints/content-superhuman'),
  },
  { name: 'content-yahoo', importer: () => import('../../entrypoints/content-yahoo') },
  {
    name: 'content-protonmail',
    importer: () => import('../../entrypoints/content-protonmail'),
  },
];

describe('content-*.ts main() arms installLinkInterceptor', () => {
  let captured: CapturedSpec | null = null;
  let originalAddEventListener: typeof window.addEventListener;
  let captureClickSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    captured = null;
    vi.stubGlobal('defineContentScript', (spec: CapturedSpec) => {
      captured = spec;
      return spec;
    });
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({ recentActivity: [] }),
      },
      i18n: {
        getMessage: (k: string) => k,
        getUILanguage: () => 'en',
      },
    });

    originalAddEventListener = window.addEventListener.bind(window);
    captureClickSpy = vi.fn();
    window.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === 'click') {
        const isCapture =
          options === true || (typeof options === 'object' && options?.capture === true);
        if (isCapture) captureClickSpy(type, listener, options);
      }
      return originalAddEventListener(type, listener, options);
    }) as typeof window.addEventListener;
  });

  afterEach(() => {
    window.addEventListener = originalAddEventListener;
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  for (const { name, importer } of ENTRYPOINTS) {
    it(`${name}: document_start main() synchronously registers Window capture`, async () => {
      await importer();
      expect(captured, `${name} did not call defineContentScript`).not.toBeNull();
      expect(captured!.runAt).toBe('document_start');
      captured!.main();
      // No microtask flush: interception must be armed before initializeI18n
      // resolves or provider bootstrap can register document handlers.
      expect(
        captureClickSpy,
        `${name} did not arm the interceptor synchronously`,
      ).toHaveBeenCalled();
    });
  }
});

/* ------------------------------------------------------------------ */
/* defaultOnTrackerLink — producer wire for the link-opened-directly  */
/* toast (phase2-w1-fix-link-toast-bridge).                            */
/* ------------------------------------------------------------------ */

describe('defaultOnTrackerLink.onOpenDirectly emits toast:show', () => {
  const ITERABLE_ORIGINAL =
    'https://links.iterable.com/u/click?url=https%3A%2F%2Flanding.example.com%2Fwelcome';
  const REAL = 'https://landing.example.com/welcome';

  let sendMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    i18nListeners.clear();
    sendMessage = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      i18n: { getMessage: (k: string) => k, getUILanguage: () => 'en' },
    });
    vi.mocked(openLinkWarningModal).mockClear();
  });

  afterEach(() => {
    i18nListeners.clear();
    vi.unstubAllGlobals();
  });

  function lastCapturedOptions(): LinkWarningOptions {
    const calls = vi.mocked(openLinkWarningModal).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    return calls[calls.length - 1]![0]!;
  }

  it('routes a same-origin iframe warning to the unclipped top document', () => {
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const anchor = iframe.contentDocument!.createElement('a');
    anchor.href = ITERABLE_ORIGINAL;
    iframe.contentDocument!.body.appendChild(anchor);

    defaultOnTrackerLink(anchor, {
      original: ITERABLE_ORIGINAL,
      real: REAL,
      vendor: 'Iterable',
      pattern: 'iterable',
      mode: 'param',
      recognition: 'known',
    });

    expect(lastCapturedOptions().ownerDocument).toBe(document);
  });

  it('continues an original iframe link through top while arming both listener realms once', () => {
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const nestedWindow = iframe.contentWindow!;
    const anchor = iframe.contentDocument!.createElement('a');
    anchor.href = ITERABLE_ORIGINAL;
    anchor.target = '_self';
    anchor.rel = 'noreferrer';
    anchor.referrerPolicy = 'no-referrer';
    iframe.contentDocument!.body.appendChild(anchor);
    const stateDuringClick: Array<{
      target: string;
      rel: string;
      referrerPolicy: string;
      topBypass: boolean | undefined;
      childBypass: boolean | undefined;
    }> = [];
    const click = vi.spyOn(anchor, 'click').mockImplementation(() => {
      stateDuringClick.push({
        target: anchor.target,
        rel: anchor.rel,
        referrerPolicy: anchor.referrerPolicy,
        topBypass: window.__mailshadeNextClickAllowed,
        childBypass: nestedWindow.__mailshadeNextClickAllowed,
      });
    });

    defaultOnTrackerLink(anchor, {
      original: ITERABLE_ORIGINAL,
      real: REAL,
      vendor: 'Iterable',
      pattern: 'iterable',
      mode: 'param',
      recognition: 'known',
    });
    lastCapturedOptions().onOpenOriginal();

    expect(stateDuringClick).toEqual([
      {
        target: '_top',
        rel: 'noreferrer',
        referrerPolicy: 'no-referrer',
        topBypass: true,
        childBypass: true,
      },
    ]);
    expect(anchor.target).toBe('_self');
    expect(anchor.rel).toBe('noreferrer');
    expect(anchor.referrerPolicy).toBe('no-referrer');
    expect(window.__mailshadeNextClickAllowed).toBe(false);
    expect(nestedWindow.__mailshadeNextClickAllowed).toBe(false);
    click.mockRestore();
  });

  it('navigates to unwrapped.real AND emits toast:show with link-opened-directly variant', () => {
    const navigations: Array<{ href: string; target: string }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      navigations.push({ href: this.href, target: this.target });
    });
    const anchor = document.createElement('a');
    anchor.href = ITERABLE_ORIGINAL;
    const unwrapped: UnwrappedLink = {
      original: ITERABLE_ORIGINAL,
      real: REAL,
      vendor: 'Iterable',
      pattern: 'iterable',
      mode: 'param',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped);
    const opts = lastCapturedOptions();
    expect(opts.kind).toBe('decoded');
    expect(opts.copy).toMatchObject({
      title: 'link_warning_title',
      body: 'link_warning_body',
      openOriginal: 'link_warning_open_original',
    });
    opts.onOpenDirectly();

    expect(navigations).toEqual([{ href: REAL, target: '_self' }]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [msg] = sendMessage.mock.calls[0]!;
    expect(msg).toMatchObject({
      type: 'toast:show',
      variant: 'link-opened-directly',
      payload: {
        originalHost: 'links.iterable.com',
        unwrappedHost: 'landing.example.com',
      },
    });
    click.mockRestore();
  });

  it('uses honest opaque copy and keeps continuation on the original tracked URL', () => {
    const navigations: Array<{ href: string; target: string }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      navigations.push({ href: this.href, target: this.target });
    });
    const original = 'https://click.example.test/opaque-token';
    const anchor = document.createElement('a');
    anchor.href = original;
    const unwrapped: UnwrappedLink = {
      original,
      real: original,
      vendor: 'Example Sender',
      pattern: 'example-sender',
      mode: 'pass-through',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped);
    const opts = lastCapturedOptions();
    expect(opts.kind).toBe('opaque');
    expect(opts.copy).toMatchObject({
      title: 'link_warning_opaque_title',
      body: 'link_warning_opaque_body',
      openOriginal: 'link_warning_continue_tracked',
      whitelist: 'link_warning_whitelist',
      whitelistError: 'link_warning_whitelist_error',
    });

    opts.onOpenOriginal();
    expect(window.__mailshadeNextClickAllowed).toBe(false);
    expect(navigations).toEqual([{ href: original, target: '_self' }]);
    click.mockRestore();
  });

  it('re-clicks a live original anchor and preserves its navigation attributes', () => {
    const original = 'https://click.example.test/opaque-token';
    const anchor = document.createElement('a');
    anchor.href = original;
    anchor.target = '_blank';
    anchor.download = 'receipt.html';
    anchor.referrerPolicy = 'no-referrer';
    document.body.appendChild(anchor);
    const click = vi.spyOn(anchor, 'click').mockImplementation(() => undefined);
    const unwrapped: UnwrappedLink = {
      original,
      real: original,
      vendor: 'Example Sender',
      pattern: 'example-sender',
      mode: 'pass-through',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped);
    lastCapturedOptions().onOpenOriginal();

    expect(click).toHaveBeenCalledTimes(1);
    expect(anchor.href).toBe(original);
    expect(anchor.target).toBe('_blank');
    expect(anchor.download).toBe('receipt.html');
    expect(anchor.referrerPolicy).toBe('no-referrer');
    expect(window.__mailshadeNextClickAllowed).toBe(false);
  });

  it('preserves a modified activation as a temporary noopener new-context continuation', () => {
    const original = 'https://click.example.test/opaque-token';
    const anchor = document.createElement('a');
    anchor.href = original;
    anchor.target = '_self';
    anchor.rel = 'noreferrer';
    document.body.appendChild(anchor);
    const stateDuringClick: Array<{ target: string; rel: string }> = [];
    const click = vi.spyOn(anchor, 'click').mockImplementation(() => {
      stateDuringClick.push({ target: anchor.target, rel: anchor.rel });
    });
    const unwrapped: UnwrappedLink = {
      original,
      real: original,
      vendor: 'Example Sender',
      pattern: 'example-sender',
      mode: 'pass-through',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped, { disposition: 'new-context' });
    lastCapturedOptions().onOpenOriginal();

    expect(stateDuringClick).toEqual([{ target: '_blank', rel: 'noreferrer noopener' }]);
    expect(anchor.target).toBe('_self');
    expect(anchor.rel).toBe('noreferrer');
    expect(window.__mailshadeNextClickAllowed).toBe(false);
    click.mockRestore();
  });

  it('replays an approved Alt/Option original as a temporary download and restores the DOM', () => {
    const original = 'https://click.example.test/opaque-token';
    const anchor = document.createElement('a');
    anchor.href = original;
    document.body.appendChild(anchor);
    const downloadDuringClick: boolean[] = [];
    const click = vi.spyOn(anchor, 'click').mockImplementation(() => {
      downloadDuringClick.push(anchor.hasAttribute('download'));
    });
    const unwrapped: UnwrappedLink = {
      original,
      real: original,
      vendor: 'Example Sender',
      pattern: 'example-sender',
      mode: 'pass-through',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped, {
      disposition: 'current-context',
      downloadRequested: true,
    });
    lastCapturedOptions().onOpenOriginal();

    expect(downloadDuringClick).toEqual([true]);
    expect(anchor.hasAttribute('download')).toBe(false);
    click.mockRestore();
  });

  it('opens a decoded destination in a plain noopener anchor for a modified activation', () => {
    const anchor = document.createElement('a');
    anchor.href = ITERABLE_ORIGINAL;
    anchor.referrerPolicy = 'no-referrer';
    document.body.appendChild(anchor);
    const navigations: Array<{
      href: string;
      target: string;
      rel: string;
      referrerPolicy: string;
    }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      navigations.push({
        href: this.href,
        target: this.target,
        rel: this.rel,
        referrerPolicy: this.referrerPolicy,
      });
    });
    const unwrapped: UnwrappedLink = {
      original: ITERABLE_ORIGINAL,
      real: REAL,
      vendor: 'Iterable',
      pattern: 'iterable',
      mode: 'param',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped, { disposition: 'new-context' });
    lastCapturedOptions().onOpenDirectly();

    expect(navigations).toEqual([
      {
        href: REAL,
        target: '_blank',
        rel: 'noopener',
        referrerPolicy: 'no-referrer',
      },
    ]);
    expect(anchor.isConnected).toBe(true);
    expect(document.querySelector(`a[href="${REAL}"]`)).toBeNull();
    click.mockRestore();
  });

  it('replays an approved Alt/Option direct destination with a temporary download anchor', () => {
    const anchor = document.createElement('a');
    anchor.href = ITERABLE_ORIGINAL;
    document.body.appendChild(anchor);
    const navigations: Array<{ href: string; download: boolean }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      navigations.push({ href: this.href, download: this.hasAttribute('download') });
    });
    const unwrapped: UnwrappedLink = {
      original: ITERABLE_ORIGINAL,
      real: REAL,
      vendor: 'Iterable',
      pattern: 'iterable',
      mode: 'param',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped, {
      disposition: 'current-context',
      downloadRequested: true,
    });
    lastCapturedOptions().onOpenDirectly();

    expect(navigations).toEqual([{ href: REAL, download: true }]);
    expect(document.querySelector(`a[href="${REAL}"]`)).toBeNull();
    click.mockRestore();
  });

  it('labels generic detections as possible redirects without claiming a known tracker', () => {
    const original = 'https://links.example.test/click/opaque-token';
    const anchor = document.createElement('a');
    anchor.href = original;
    const unwrapped: UnwrappedLink = {
      original,
      real: original,
      vendor: undefined,
      pattern: undefined,
      mode: 'pass-through',
      recognition: 'heuristic',
    };

    defaultOnTrackerLink(anchor, unwrapped);
    const opts = lastCapturedOptions();
    expect(opts.kind).toBe('heuristic');
    expect(opts.vendor).toBeUndefined();
    expect(opts.copy).toMatchObject({
      title: 'link_warning_possible_title',
      body: 'link_warning_possible_body',
      openOriginal: 'link_warning_continue_possible',
      whitelist: 'link_warning_allow_domain',
    });
  });

  it('allow-lists the warned URL origin even if the host page mutates the anchor later', async () => {
    const original = 'https://link.example.test/e/c/tk1/opaque-token';
    const anchor = document.createElement('a');
    anchor.href = original;
    const unwrapped: UnwrappedLink = {
      original,
      real: original,
      vendor: undefined,
      pattern: undefined,
      mode: 'pass-through',
      recognition: 'heuristic',
    };

    defaultOnTrackerLink(anchor, unwrapped);
    const opts = lastCapturedOptions();
    anchor.href = 'https://mutated.example/after-modal-open';
    sendMessage.mockResolvedValueOnce({
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients },
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
      whitelistedDomains: ['link.example.test'],
    });
    await opts.onWhitelistDomain();

    expect(sendMessage).toHaveBeenCalledWith(
      { type: 'domain:whitelist', domain: 'link.example.test' },
      expect.any(Function),
    );
  });

  it('propagates allow-list persistence failure so the modal can keep the decision open', async () => {
    const original = 'https://failure.example.test/e/c/tk1/opaque-token';
    const anchor = document.createElement('a');
    anchor.href = original;
    sendMessage.mockRejectedValueOnce(new Error('service worker unavailable'));

    defaultOnTrackerLink(anchor, {
      original,
      real: original,
      vendor: undefined,
      pattern: undefined,
      mode: 'pass-through',
      recognition: 'heuristic',
    });

    await expect(lastCapturedOptions().onWhitelistDomain()).rejects.toThrow(
      'service worker unavailable',
    );
  });

  it('swallows a rejected sendMessage promise (SW cold-start race must not throw)', () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    sendMessage.mockRejectedValueOnce(new Error('Receiving end does not exist'));
    const anchor = document.createElement('a');
    anchor.href = ITERABLE_ORIGINAL;
    const unwrapped: UnwrappedLink = {
      original: ITERABLE_ORIGINAL,
      real: REAL,
      vendor: 'Iterable',
      pattern: 'iterable',
      mode: 'param',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped);
    const opts = lastCapturedOptions();
    expect(() => opts.onOpenDirectly()).not.toThrow();
    expect(click).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('no-ops cleanly when chrome.runtime.sendMessage is unavailable', () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.stubGlobal('chrome', { i18n: { getMessage: (k: string) => k, getUILanguage: () => 'en' } });
    const anchor = document.createElement('a');
    anchor.href = ITERABLE_ORIGINAL;
    const unwrapped: UnwrappedLink = {
      original: ITERABLE_ORIGINAL,
      real: REAL,
      vendor: 'Iterable',
      pattern: 'iterable',
      mode: 'param',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped);
    const opts = lastCapturedOptions();
    expect(() => opts.onOpenDirectly()).not.toThrow();
    expect(click).toHaveBeenCalledOnce(); // navigation still happens
    expect(sendMessage).not.toHaveBeenCalled(); // original stub from the outer suite NOT invoked
    click.mockRestore();
  });

  it('closes an already-open warning and releases its listener when the locale changes', () => {
    const close = vi.fn();
    vi.mocked(openLinkWarningModal).mockImplementationOnce((opts) => ({
      close: () => {
        close();
        opts.onClose();
      },
    }));
    const anchor = document.createElement('a');
    anchor.href = ITERABLE_ORIGINAL;
    const unwrapped: UnwrappedLink = {
      original: ITERABLE_ORIGINAL,
      real: REAL,
      vendor: 'Iterable',
      pattern: 'iterable',
      mode: 'param',
      recognition: 'known',
    };

    defaultOnTrackerLink(anchor, unwrapped);
    expect(i18nListeners.size).toBe(1);

    for (const listener of [...i18nListeners]) listener();

    expect(close).toHaveBeenCalledTimes(1);
    expect(i18nListeners.size).toBe(0);
  });
});
