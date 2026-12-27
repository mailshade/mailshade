import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../../core/settings';
import { __setTrackerDbForTests } from '../../core/trackerDb';
import type { BlockedEvent, Settings } from '../../core/types';
import type { ClientAdapter } from '../injector';
import { createLatestRunGuard } from '../clients/base';
import { BANNER_DISMISS_EVENT } from '../widgets/banner';
import { UNKNOWN_PIXEL_DOM_MARKER, UNKNOWN_PIXEL_INERT_SRC } from '../unknownPixelState';
import {
  __resetDetectionSessionsForTests,
  collectDetectedTrackerScan,
  collectDetectedTrackers,
  findEventForMessage,
  reconcileDetectedTrackers,
} from '../eventReporter';

const adapter: ClientAdapter = {
  id: 'gmail',
  match: /mail\.google\.com/,
  findEmailRows: () => Array.from(document.querySelectorAll<HTMLElement>('[data-row]')),
  extractSender: (row) => {
    const el = row.querySelector<HTMLElement>('[email]');
    const email = el?.getAttribute('email') ?? '';
    if (!email) return null;
    return { name: el?.getAttribute('name') ?? '', email };
  },
  extractOpenedSender: (opened) => {
    const email = opened.getAttribute('data-opened-sender') ?? '';
    return email ? { name: opened.getAttribute('data-opened-name') ?? '', email } : null;
  },
  extractMessageContext: (element) => {
    const messageId = element.getAttribute('data-message-id') ?? undefined;
    const threadId = element.getAttribute('data-thread-id') ?? undefined;
    return messageId || threadId ? { messageId, threadId } : null;
  },
  insertEyeIndicator: () => {},
  findOpenedEmail: () => document.querySelector<HTMLElement>('[data-opened]'),
  findOpenedEmails: () => Array.from(document.querySelectorAll<HTMLElement>('[data-opened]')),
  insertOpenedBanner: () => {},
};

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState');
  document.body.textContent = '';
  __setTrackerDbForTests([]);
  __resetDetectionSessionsForTests();
  vi.unstubAllGlobals();
});

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...overrides,
    clients: { ...DEFAULT_SETTINGS.clients, ...(overrides.clients ?? {}) },
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts, ...(overrides.shortcuts ?? {}) },
    whitelistedSenders: [...(overrides.whitelistedSenders ?? [])],
    blockedSenders: [...(overrides.blockedSenders ?? [])],
    whitelistedDomains: [...(overrides.whitelistedDomains ?? [])],
  };
}

function recentActionEvent(overrides: Partial<BlockedEvent> = {}): BlockedEvent {
  return {
    id: 'action-px-test-1',
    timestamp: Date.now(),
    type: 'pixel',
    evidenceKind: 'heuristic-pixel',
    confidence: 'suspected',
    outcome: 'dom-neutralized',
    delivery: 'direct',
    url: 'https://unknown.invalid/',
    domain: 'unknown.invalid',
    client: 'gmail',
    tabId: 1,
    sender: {
      name: 'Alpha',
      email: 'alpha@example.com',
      emailDomain: 'example.com',
    },
    message: { messageId: 'message-action' },
    occurrenceId: 'view-px-test-1',
    ...overrides,
  };
}

describe('per-message tracker collection', () => {
  it('reports visible tracker pixels and links with sender and opaque message context', () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
    ]);
    document.body.innerHTML = `
      <div data-row data-message-id="message-1" data-thread-id="thread-1">
        <span email="news@example.com" name="Example News"></span>
        <span>Private subject and body text must not be persisted</span>
        <img src="https://list-manage.com/track/open.php?id=1" alt="">
        <a href="https://us15.list-manage.com/track/click?u=abc&id=1">Read</a>
      </div>
    `;

    const events = collectDetectedTrackers(adapter, 1_700_000_000_000, 'gmail');
    expect(events.map((event) => event.type).sort()).toEqual(['link', 'pixel']);
    expect(events.find((event) => event.type === 'pixel')).toMatchObject({
      evidenceKind: 'known-pixel-endpoint',
      confidence: 'confirmed',
      outcome: 'detected',
    });
    expect(events.find((event) => event.type === 'link')).toMatchObject({
      evidenceKind: 'known-link-redirect',
      confidence: 'confirmed',
      outcome: 'detected',
    });
    expect(events.every((event) => event.sender?.emailDomain === 'example.com')).toBe(true);
    expect(events.every((event) => event.message?.messageId === 'message-1')).toBe(true);
    expect(events.map((event) => event.url).sort()).toEqual([
      'https://list-manage.com/',
      'https://us15.list-manage.com/',
    ]);
    const persisted = JSON.stringify(events);
    expect(persisted).not.toContain('Private subject');
    expect(persisted).not.toContain('?id=1');
    expect(persisted).not.toContain('u=abc');
    expect(persisted).not.toContain('tabUrl');
    expect(persisted).not.toContain('linkOriginal');
    expect(persisted).not.toContain('linkResolved');
  });

  it('falls back to img.src when currentSrc is present but empty', () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
    ]);
    document.body.innerHTML = `
      <article data-opened data-message-id="message-empty-current-src">
        <img id="empty-current-src" src="https://list-manage.com/track/open.php?id=1" width="1" height="1">
      </article>
    `;
    const image = document.querySelector<HTMLImageElement>('#empty-current-src')!;
    Object.defineProperty(image, 'currentSrc', { configurable: true, value: '' });

    expect(collectDetectedTrackerScan(adapter, 100, 'gmail').openedEvents).toEqual([
      expect.objectContaining({
        domain: 'list-manage.com',
        trackerVendor: 'Mailchimp',
        evidenceKind: 'known-pixel-endpoint',
      }),
    ]);
  });

  it('attributes a known Gmail-proxied pixel to its original tracker without claiming direct delivery', () => {
    __setTrackerDbForTests([
      {
        domain: 'list-manage.com',
        pathPrefix: '/track/open.php',
        pathBoundary: true,
        vendor: 'Mailchimp',
        category: 'marketing',
      },
    ]);
    const original = 'https://us15.list-manage.com/track/open.php?id=recipient-1';
    document.body.innerHTML = `
      <article data-opened data-message-id="message-gmail-proxy">
        <img src="https://ci3.googleusercontent.com/proxy/cache-key#${encodeURIComponent(original)}"
             width="1" height="1">
      </article>
    `;

    expect(collectDetectedTrackerScan(adapter, 100, 'gmail').openedEvents).toEqual([
      expect.objectContaining({
        domain: 'us15.list-manage.com',
        trackerVendor: 'Mailchimp',
        evidenceKind: 'known-pixel-endpoint',
        confidence: 'confirmed',
        outcome: 'detected',
        delivery: 'gmail-proxy',
      }),
    ]);
  });

  it.each([
    [
      'ordinary proxied image',
      'https://ci3.googleusercontent.com/proxy/cache-key#https%3A%2F%2Fcdn.example%2Flogo.png',
    ],
    [
      'same-vendor benign sibling',
      'https://ci3.googleusercontent.com/proxy/cache-key#https%3A%2F%2Fus15.list-manage.com%2Fassets%2Flogo.png',
    ],
    [
      'proxy-host lookalike',
      'https://googleusercontent.com.evil.example/proxy/cache#https%3A%2F%2Fus15.list-manage.com%2Ftrack%2Fopen.php%3Fid%3Drecipient-1',
    ],
    [
      'proxy authority userinfo',
      'https://googleusercontent.com@evil.example/proxy/cache#https%3A%2F%2Fus15.list-manage.com%2Ftrack%2Fopen.php%3Fid%3Drecipient-1',
    ],
    [
      'embedded authority userinfo',
      'https://ci3.googleusercontent.com/proxy/cache#https%3A%2F%2Fus15.list-manage.com%40evil.example%2Ftrack%2Fopen.php%3Fid%3Drecipient-1',
    ],
  ])('does not attribute a tracker to a Gmail proxy %s', (_label, url) => {
    __setTrackerDbForTests([
      {
        domain: 'list-manage.com',
        pathPrefix: '/track/open.php',
        pathBoundary: true,
        vendor: 'Mailchimp',
        category: 'marketing',
      },
    ]);
    document.body.innerHTML = `
      <article data-opened data-message-id="message-gmail-proxy-negative">
        <img src="${url}" width="600" height="300">
      </article>
    `;

    expect(collectDetectedTrackerScan(adapter, 100, 'gmail').openedEvents).toEqual([]);
  });

  it.each([
    ['non-pixel CSS units', 'style="width:1em;height:1em"'],
    ['malformed HTML dimensions', 'width="2evil" height="2evil"'],
  ])('does not mark an unknown URL from %s as a tiny image', (_label, dimensions) => {
    document.body.innerHTML = `
      <article data-opened data-message-id="message-invalid-dimensions">
        <img src="https://unknown.example/open.gif?id=recipient-1" ${dimensions}>
      </article>
    `;

    expect(collectDetectedTrackerScan(adapter, 100, 'gmail').openedEvents).toEqual([]);
  });

  it('uses the selected row thread id as opened-message fallback context', () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
    ]);
    document.body.innerHTML = `
      <div data-row data-thread-id="thread-selected" aria-selected="true">
        <span email="news@example.com" name="Example News"></span>
      </div>
      <article data-opened data-message-id="message-opened">
        <img src="https://list-manage.com/track/open.php?id=1" alt="">
      </article>
    `;

    const scan = collectDetectedTrackerScan(adapter, 100, 'gmail');
    expect(scan.openedEvents).toHaveLength(1);
    expect(scan.openedEvents[0]?.message).toEqual({
      messageId: 'message-opened',
      threadId: 'thread-selected',
    });
  });

  it('keeps two expanded messages in separate sender, context and occurrence snapshots', () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
      { domain: 't.sidekickopen.com', vendor: 'HubSpot', category: 'sales' },
    ]);
    document.body.innerHTML = `
      <article data-opened data-message-id="message-a" data-opened-sender="alpha@example.com">
        <img src="https://list-manage.com/track/open.php?id=1">
      </article>
      <article data-opened data-message-id="message-b" data-opened-sender="beta@example.net">
        <img src="https://t.sidekickopen.com/s1t/o.gif?id=2">
      </article>`;

    const scan = collectDetectedTrackerScan(adapter, 100, 'gmail');

    expect(scan.openedMessages).toHaveLength(2);
    expect(
      scan.openedMessages.map(({ events }) => ({
        messageId: events[0]?.message?.messageId,
        sender: events[0]?.sender?.email,
        vendor: events[0]?.trackerVendor,
      })),
    ).toEqual([
      { messageId: 'message-a', sender: 'alpha@example.com', vendor: 'Mailchimp' },
      { messageId: 'message-b', sender: 'beta@example.net', vendor: 'HubSpot' },
    ]);
    expect(new Set(scan.openedEvents.map((event) => event.occurrenceId)).size).toBe(2);
  });

  it('does not copy one thread-row sender onto two expanded messages when headers are unavailable', () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
    ]);
    document.body.innerHTML = `
      <div data-row data-thread-id="shared-thread">
        <span email="conversation-row@example.com"></span>
      </div>
      <article data-opened data-message-id="message-a" data-thread-id="shared-thread">
        <img src="https://list-manage.com/track/open.php?id=1">
      </article>
      <article data-opened data-message-id="message-b" data-thread-id="shared-thread">
        <img src="https://list-manage.com/track/open.php?id=2">
      </article>`;

    const scan = collectDetectedTrackerScan(adapter, 100, 'gmail');

    expect(scan.openedEvents).toHaveLength(2);
    expect(scan.openedEvents.every((event) => event.sender === undefined)).toBe(true);
    expect(scan.openedEvents.map((event) => event.message?.messageId)).toEqual([
      'message-a',
      'message-b',
    ]);
  });

  it('matches inbox history only by message or thread id, never sender domain', () => {
    const events: BlockedEvent[] = [
      {
        id: '1',
        timestamp: 1,
        type: 'pixel',
        url: 'https://list-manage.com/track/open',
        domain: 'list-manage.com',
        client: 'gmail',
        tabId: -1,
        sender: { name: 'News', email: 'news@example.com', emailDomain: 'example.com' },
        message: { threadId: 'thread-a' },
      },
    ];

    expect(findEventForMessage(events, { threadId: 'thread-a' })?.id).toBe('1');
    expect(findEventForMessage(events, { threadId: 'thread-b' })).toBeUndefined();
    expect(findEventForMessage(events, null)).toBeUndefined();
  });

  it('prefers a confirmed match over an earlier suspected match for the inbox eye', () => {
    const base: BlockedEvent = {
      id: 'suspected',
      timestamp: 1,
      type: 'pixel',
      evidenceKind: 'heuristic-pixel',
      confidence: 'suspected',
      outcome: 'detected',
      url: 'https://unknown.invalid/',
      domain: 'unknown.invalid',
      client: 'gmail',
      tabId: -1,
      message: { messageId: 'message-1' },
    };
    const confirmed: BlockedEvent = {
      ...base,
      id: 'confirmed',
      evidenceKind: 'known-pixel-endpoint',
      confidence: 'confirmed',
      domain: 'list-manage.com',
    };

    expect(findEventForMessage([base, confirmed], { messageId: 'message-1' })?.id).toBe(
      'confirmed',
    );
  });

  it('dedupes repeated polls of one mounted view but records a later mount', () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
    ]);
    const markup = `
      <div data-row data-message-id="message-1">
        <span email="news@example.com"></span>
        <img src="https://list-manage.com/track/open.php?id=1">
      </div>`;
    document.body.innerHTML = markup;

    const first = collectDetectedTrackers(adapter, 100, 'gmail');
    const repeatedPoll = collectDetectedTrackers(adapter, 200, 'gmail');
    expect(repeatedPoll[0]?.id).toBe(first[0]?.id);
    expect(repeatedPoll[0]?.occurrenceId).toBe(first[0]?.occurrenceId);

    document.body.innerHTML = markup;
    const laterMount = collectDetectedTrackers(adapter, 300, 'gmail');
    expect(laterMount[0]?.id).not.toBe(first[0]?.id);
    expect(laterMount[0]?.occurrenceId).not.toBe(first[0]?.occurrenceId);
  });

  it('records a new occurrence when a provider reuses the same opened DOM node', () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
    ]);
    document.body.innerHTML = `
      <article id="reused" data-opened data-message-id="message-1">
        <img src="https://list-manage.com/track/open.php?id=1">
      </article>`;
    const root = document.querySelector<HTMLElement>('#reused')!;

    const first = collectDetectedTrackerScan(adapter, 100, 'gmail').openedEvents[0]!;
    root.removeAttribute('data-opened');
    expect(collectDetectedTrackerScan(adapter, 200, 'gmail').openedEvents).toEqual([]);
    root.setAttribute('data-opened', '');
    const reopened = collectDetectedTrackerScan(adapter, 300, 'gmail').openedEvents[0]!;

    expect(reopened.occurrenceId).not.toBe(first.occurrenceId);
    expect(reopened.id).not.toBe(first.id);
  });
});

describe('content detection policy', () => {
  it('gives only an action-eligible opened image to the dedicated opt-in runtime', () => {
    document.body.innerHTML = `
      <article data-opened data-message-id="message-action"
               data-opened-sender="news@example.com">
        <img src="https://unknown.invalid/open.gif?recipient=person-1" width="1" height="1">
      </article>`;

    const detectOnly = collectDetectedTrackerScan(
      adapter,
      100,
      'gmail',
      settings({
        unknownPixelAction: 'detect-only',
        clients: { gmail: true } as Settings['clients'],
      }),
    );
    expect(detectOnly.openedEvents).toEqual([
      expect.objectContaining({
        domain: 'unknown.invalid',
        outcome: 'detected',
        delivery: 'direct',
      }),
    ]);

    const optIn = collectDetectedTrackerScan(
      adapter,
      100,
      'gmail',
      settings({
        unknownPixelAction: 'neutralize-high-confidence',
        clients: { gmail: true } as Settings['clients'],
      }),
    );
    expect(optIn.openedEvents).toEqual([]);
  });

  it('keeps rows base-owned but reserves an action-shaped opened image while sender mounts', () => {
    document.body.innerHTML = `
      <div data-row data-message-id="row-message">
        <span email="news@example.com"></span>
        <img src="https://unknown.invalid/open.gif?recipient=person-1" width="1" height="1">
      </div>
      <article data-opened data-message-id="opened-message">
        <img src="https://unknown.invalid/open.gif?recipient=person-2" width="1" height="1">
      </article>`;

    const events = collectDetectedTrackerScan(
      adapter,
      100,
      'gmail',
      settings({
        unknownPixelAction: 'neutralize-high-confidence',
        clients: { gmail: true } as Settings['clients'],
      }),
    );
    expect(events.events).toHaveLength(1);
    expect(events.events.map((event) => event.message?.messageId)).toEqual(['row-message']);
    expect(events.events.every((event) => event.outcome === 'detected')).toBe(true);
  });

  it('uses the shared responsive-image selection before partition, vendor and allowlist checks', () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
    ]);
    const optIn = settings({
      unknownPixelAction: 'neutralize-high-confidence',
      clients: { gmail: true } as Settings['clients'],
    });
    document.body.innerHTML = `
      <article data-opened data-message-id="message-responsive"
               data-opened-sender="news@example.com">
        <img id="responsive" src="https://list-manage.com/track/open.php?id=fallback"
             srcset="https://unknown.invalid/open.gif?recipient=selected 1x"
             width="1" height="1">
      </article>`;
    const responsive = document.querySelector<HTMLImageElement>('#responsive')!;
    Object.defineProperty(responsive, 'currentSrc', { configurable: true, value: '' });

    expect(collectDetectedTrackerScan(adapter, 100, 'gmail', optIn).openedEvents).toEqual([]);

    responsive.setAttribute('srcset', 'https://allowed.invalid/open.gif?recipient=allowlisted 1x');
    expect(
      collectDetectedTrackerScan(
        adapter,
        200,
        'gmail',
        settings({
          ...optIn,
          whitelistedDomains: ['allowed.invalid'],
        }),
      ).openedEvents,
    ).toEqual([]);
  });

  it('does not count warning-only heuristic redirects as confirmed events', () => {
    const opaqueToken = 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx4Yz5_-Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv';
    document.body.innerHTML = `
      <div data-row data-message-id="message-1">
        <span email="news@example.com"></span>
        <a href="https://link.sportmaster.ru/e/c/tk1/${opaqueToken}==">Open offer</a>
        <a href="https://us15.list-manage.com/track/click?u=abc&id=1">Known tracker</a>
      </div>`;

    const events = collectDetectedTrackers(adapter, 100, 'gmail');
    expect(events).toHaveLength(1);
    expect(events[0]?.domain).toBe('us15.list-manage.com');
    expect(events[0]?.trackerVendor).toBe('Mailchimp');
  });

  it('suppresses reporting for allow-listed senders', () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
    ]);
    document.body.innerHTML = `
      <div data-row data-message-id="message-1">
        <span email="news@sub.example.com"></span>
        <img src="https://list-manage.com/track/open.php?id=1">
      </div>`;

    const events = collectDetectedTrackers(
      adapter,
      100,
      'gmail',
      settings({ whitelistedSenders: ['example.com'] }),
    );
    expect(events).toEqual([]);
  });

  it('makes aggressiveness meaningful and lets a blocked sender force strict detection', () => {
    document.body.innerHTML = `
      <div data-row data-message-id="message-1">
        <span email="news@example.com"></span>
        <img src="https://unknown.invalid/promo.png" width="1" height="1">
      </div>`;

    expect(
      collectDetectedTrackers(adapter, 100, 'gmail', settings({ aggressiveness: 'permissive' })),
    ).toEqual([]);
    expect(
      collectDetectedTrackers(
        adapter,
        100,
        'gmail',
        settings({ aggressiveness: 'permissive', blockedSenders: ['news@example.com'] }),
      ),
    ).toHaveLength(1);
  });

  it('records an exact unknown 1×1 balanced-mode match only as suspected', () => {
    document.body.innerHTML = `
      <div data-row data-message-id="message-1">
        <span email="news@example.com"></span>
        <img src="https://unknown.invalid/open.gif?id=abc" width="1" height="1">
      </div>`;

    expect(
      collectDetectedTrackers(adapter, 100, 'gmail', settings({ aggressiveness: 'permissive' })),
    ).toEqual([]);
    const balanced = collectDetectedTrackers(
      adapter,
      100,
      'gmail',
      settings({ aggressiveness: 'balanced' }),
    );
    expect(balanced).toEqual([
      expect.objectContaining({
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
        outcome: 'detected',
        domain: 'unknown.invalid',
        trackerVendor: undefined,
      }),
    ]);
  });

  it.each([
    'https://cdn.example/open-source-logo.png',
    'https://cdn.example/tracking-status.png',
    'https://cdn.example/beacon-icon.webp',
  ])('does not flag a regular benign image from a tracker-like filename: %s', (src) => {
    document.body.innerHTML = `
      <div data-row data-message-id="message-1">
        <span email="news@example.com"></span>
        <img src="${src}" width="320" height="180">
      </div>`;

    expect(
      collectDetectedTrackers(adapter, 100, 'gmail', settings({ aggressiveness: 'balanced' })),
    ).toEqual([]);
  });

  it('does not flag an ordinary tiny image without an independent tracker URL signal', () => {
    document.body.innerHTML = `
      <div data-row data-message-id="message-1">
        <span email="news@example.com"></span>
        <img src="https://cdn.example/layout-spacer.gif" width="1" height="1">
      </div>`;

    expect(
      collectDetectedTrackers(adapter, 100, 'gmail', settings({ aggressiveness: 'balanced' })),
    ).toEqual([]);
  });
});

describe('content runtime fail-closed reconciliation', () => {
  it('performs no settings, history, or reporting RPC while the document is hidden', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    await reconcileDetectedTrackers(adapter, 'gmail', { active: true });

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('bridges one recent scoped action into the exact marked opened message', async () => {
    const actionTime = 1_800_000_000_000;
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(actionTime);
    const enabled = settings({ clients: { ...DEFAULT_SETTINGS.clients, gmail: true } });
    const recent = recentActionEvent({ timestamp: actionTime });
    const sendMessage = vi.fn(async (message: { type?: string }) => {
      if (message.type === 'settings:get') return enabled;
      if (message.type === 'event:list') return [recent];
      return { ok: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const inserted: BlockedEvent[][] = [];
    const withBanner: ClientAdapter = {
      ...adapter,
      insertOpenedBanner: (opened, events) => {
        inserted.push(events);
        const banner = document.createElement('div');
        banner.className = 'mailshade-banner';
        banner.dataset.pixelCount = '0';
        banner.dataset.linkCount = '0';
        banner.dataset.suspectedCount = String(events.length);
        opened.prepend(banner);
      },
    };
    document.body.innerHTML = `
      <article data-opened data-message-id="message-action"
               data-opened-sender="alpha@example.com">
        <img src="${UNKNOWN_PIXEL_INERT_SRC}" ${UNKNOWN_PIXEL_DOM_MARKER}>
      </article>`;

    await reconcileDetectedTrackers(withBanner, 'gmail', { active: true });

    expect(inserted).toEqual([[recent]]);
    expect(document.querySelector('.mailshade-banner')?.getAttribute('data-suspected-count')).toBe(
      '1',
    );
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'event:report' }));

    dateNow.mockReturnValue(actionTime + 31_000);
    await reconcileDetectedTrackers(withBanner, 'gmail', { active: true });
    expect(document.querySelector('.mailshade-banner')?.getAttribute('data-suspected-count')).toBe(
      '1',
    );
    expect(inserted).toHaveLength(1);

    document.body.innerHTML = `
      <article data-opened data-message-id="message-action"
               data-opened-sender="alpha@example.com">
        <img src="${UNKNOWN_PIXEL_INERT_SRC}" ${UNKNOWN_PIXEL_DOM_MARKER}>
      </article>`;
    await reconcileDetectedTrackers(withBanner, 'gmail', { active: true });
    expect(document.querySelector('.mailshade-banner')).toBeNull();
    expect(inserted).toHaveLength(1);
    dateNow.mockRestore();
  });

  it('rejects stale, ambiguous or inexact recent action/banner correlations', async () => {
    const scenarios: Array<{
      label: string;
      rootAttributes?: string;
      imageSrc?: string;
      marker?: boolean;
      settingsPatch?: Partial<Settings>;
      events?: BlockedEvent[];
    }> = [
      { label: 'missing marker', marker: false },
      { label: 'marker on non-inert image', imageSrc: 'https://unknown.invalid/open.gif?id=1' },
      {
        label: 'different message id',
        events: [recentActionEvent({ message: { messageId: 'message-other' } })],
      },
      {
        label: 'thread-only root',
        rootAttributes: 'data-thread-id="thread-only"',
      },
      {
        label: 'different exact sender',
        events: [
          recentActionEvent({
            sender: {
              name: 'Beta',
              email: 'beta@example.com',
              emailDomain: 'example.com',
            },
          }),
        ],
      },
      {
        label: 'stale action',
        events: [recentActionEvent({ timestamp: Date.now() - 31_000 })],
      },
      {
        label: 'future action',
        events: [recentActionEvent({ timestamp: Date.now() + 1_000 })],
      },
      {
        label: 'proxy action claim',
        events: [recentActionEvent({ delivery: 'gmail-proxy' })],
      },
      {
        label: 'domain now allowlisted',
        settingsPatch: { whitelistedDomains: ['unknown.invalid'] },
      },
      {
        label: 'sender now allowlisted',
        settingsPatch: { whitelistedSenders: ['alpha@example.com'] },
      },
      {
        label: 'sender whitelist wins over overlapping blocked list',
        settingsPatch: {
          whitelistedSenders: ['alpha@example.com'],
          blockedSenders: ['alpha@example.com'],
        },
      },
      {
        label: 'two recent actions for one marker',
        events: [recentActionEvent(), recentActionEvent({ id: 'action-px-test-2' })],
      },
    ];

    for (const scenario of scenarios) {
      document.body.textContent = '';
      __resetDetectionSessionsForTests();
      const enabled = settings({
        clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
        ...(scenario.settingsPatch ?? {}),
      });
      const sendMessage = vi.fn(async (message: { type?: string }) => {
        if (message.type === 'settings:get') return enabled;
        if (message.type === 'event:list') return scenario.events ?? [recentActionEvent()];
        return { ok: true };
      });
      vi.stubGlobal('chrome', { runtime: { sendMessage } });
      const insertOpenedBanner = vi.fn();
      const rootAttributes =
        scenario.rootAttributes ??
        'data-message-id="message-action" data-opened-sender="alpha@example.com"';
      const marker = scenario.marker === false ? '' : UNKNOWN_PIXEL_DOM_MARKER;
      document.body.innerHTML = `
        <article data-opened ${rootAttributes}>
          <img src="${scenario.imageSrc ?? UNKNOWN_PIXEL_INERT_SRC}" ${marker}>
        </article>`;

      await reconcileDetectedTrackers({ ...adapter, insertOpenedBanner }, 'gmail', {
        active: true,
      });
      expect(insertOpenedBanner, scenario.label).not.toHaveBeenCalled();
    }
  });

  it('reconciles and dismisses banners independently for two expanded messages', async () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
      { domain: 't.sidekickopen.com', vendor: 'HubSpot', category: 'sales' },
    ]);
    const enabled = settings({ clients: { ...DEFAULT_SETTINGS.clients, gmail: true } });
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async (message: { type?: string }) => {
          if (message.type === 'settings:get') return enabled;
          if (message.type === 'event:list') return [];
          return { ok: true };
        }),
      },
    });
    const withBanner: ClientAdapter = {
      ...adapter,
      insertOpenedBanner: (opened, events) => {
        const banner = document.createElement('div');
        banner.className = 'mailshade-banner';
        banner.dataset.sender = events[0]?.sender?.email ?? '';
        banner.dataset.pixelCount = String(events.filter((event) => event.type === 'pixel').length);
        banner.dataset.linkCount = String(events.filter((event) => event.type === 'link').length);
        banner.dataset.suspectedCount = '0';
        opened.prepend(banner);
      },
    };
    document.body.innerHTML = `
      <article id="opened-a" data-opened data-message-id="message-a"
               data-opened-sender="alpha@example.com">
        <img src="https://list-manage.com/track/open.php?id=1">
      </article>
      <article id="opened-b" data-opened data-message-id="message-b"
               data-opened-sender="beta@example.net">
        <img src="https://t.sidekickopen.com/s1t/o.gif?id=2">
      </article>`;

    await reconcileDetectedTrackers(withBanner, 'gmail', { active: true });
    const first = document.querySelector<HTMLElement>('#opened-a .mailshade-banner')!;
    const second = document.querySelector<HTMLElement>('#opened-b .mailshade-banner')!;
    expect(first.dataset.sender).toBe('alpha@example.com');
    expect(second.dataset.sender).toBe('beta@example.net');

    first.dispatchEvent(new CustomEvent(BANNER_DISMISS_EVENT, { bubbles: true }));
    first.remove();
    await reconcileDetectedTrackers(withBanner, 'gmail', { active: true });

    expect(document.querySelector('#opened-a .mailshade-banner')).toBeNull();
    expect(document.querySelector('#opened-b .mailshade-banner')).toBe(second);
  });

  it('keeps a dismissed banner hidden for the same occurrence and restores it for a new view', async () => {
    __setTrackerDbForTests([
      { domain: 'list-manage.com', vendor: 'Mailchimp', category: 'marketing' },
    ]);
    const enabled = settings({ clients: { ...DEFAULT_SETTINGS.clients, gmail: true } });
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async (message: { type?: string }) => {
          if (message.type === 'settings:get') return enabled;
          if (message.type === 'event:list') return [];
          return { ok: true };
        }),
      },
    });
    const withBanner: ClientAdapter = {
      ...adapter,
      insertOpenedBanner: (opened) => {
        const banner = document.createElement('div');
        banner.className = 'mailshade-banner';
        opened.prepend(banner);
      },
    };
    const renderOpened = () => {
      document.body.innerHTML = `
        <article data-opened data-message-id="message-opened">
          <img src="https://list-manage.com/track/open.php?id=1">
        </article>`;
    };

    renderOpened();
    await reconcileDetectedTrackers(withBanner, 'gmail', { active: true });
    const opened = document.querySelector<HTMLElement>('[data-opened]')!;
    const firstBanner = opened.querySelector<HTMLElement>('.mailshade-banner')!;
    firstBanner.dispatchEvent(new CustomEvent(BANNER_DISMISS_EVENT, { bubbles: true }));
    firstBanner.remove();

    await reconcileDetectedTrackers(withBanner, 'gmail', { active: true });
    expect(opened.querySelector('.mailshade-banner')).toBeNull();

    renderOpened();
    await reconcileDetectedTrackers(withBanner, 'gmail', { active: true });
    expect(document.querySelector('[data-opened] .mailshade-banner')).not.toBeNull();
  });

  it('does not insert stale UI when teardown wins during an async history read', async () => {
    document.body.innerHTML = `
      <div data-row data-message-id="message-1">
        <span email="news@example.com"></span>
      </div>`;
    let resolveRecent: ((events: BlockedEvent[]) => void) | undefined;
    const recent = new Promise<BlockedEvent[]>((resolve) => {
      resolveRecent = resolve;
    });
    const enabled = settings({ clients: { ...DEFAULT_SETTINGS.clients, gmail: true } });
    const sendMessage = vi.fn((message: { type?: string }) => {
      if (message.type === 'settings:get') return Promise.resolve(enabled);
      if (message.type === 'event:list') return recent;
      return Promise.resolve({ ok: true });
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const guardedAdapter: ClientAdapter = {
      ...adapter,
      insertEyeIndicator: (row) => {
        const eye = document.createElement('span');
        eye.className = 'mailshade-eye';
        row.appendChild(eye);
      },
    };
    const lifecycle = { active: true };
    const reconciliation = reconcileDetectedTrackers(guardedAdapter, 'gmail', lifecycle);
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'event:list' }));
    });

    lifecycle.active = false;
    resolveRecent?.([
      {
        id: 'recent-1',
        timestamp: Date.now(),
        type: 'pixel',
        url: 'https://list-manage.com/',
        domain: 'list-manage.com',
        client: 'gmail',
        tabId: 1,
        message: { messageId: 'message-1' },
      },
    ]);
    await reconciliation;

    expect(document.querySelector('.mailshade-eye')).toBeNull();
  });

  it('does not scan or report a client disabled by the effective settings snapshot', async () => {
    const sendMessage = vi.fn(async (message: { type?: string }) => {
      if (message.type === 'settings:get') {
        return settings({ clients: { ...DEFAULT_SETTINGS.clients, gmail: false } });
      }
      return { ok: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    document.body.innerHTML = `
      <div data-row data-message-id="message-1">
        <img src="https://list-manage.com/track/open.php?id=1">
      </div>`;

    await reconcileDetectedTrackers(adapter, 'gmail', { active: true });

    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'event:report' }));
  });

  it('prevents a slower old settings snapshot from repainting after a newer disable', async () => {
    document.body.innerHTML = `
      <div data-row data-message-id="message-1">
        <span email="news@example.com"></span>
      </div>`;
    let resolveOldHistory: ((events: BlockedEvent[]) => void) | undefined;
    const oldHistory = new Promise<BlockedEvent[]>((resolve) => {
      resolveOldHistory = resolve;
    });
    let settingsReads = 0;
    const sendMessage = vi.fn((message: { type?: string }) => {
      if (message.type === 'settings:get') {
        settingsReads += 1;
        return Promise.resolve(
          settingsReads === 1
            ? settings({ clients: { ...DEFAULT_SETTINGS.clients, gmail: true } })
            : settings({ clients: { ...DEFAULT_SETTINGS.clients, gmail: false } }),
        );
      }
      if (message.type === 'event:list') return oldHistory;
      return Promise.resolve({ ok: true });
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const guardedAdapter: ClientAdapter = {
      ...adapter,
      insertEyeIndicator: (row) => {
        const eye = document.createElement('span');
        eye.className = 'mailshade-eye';
        row.appendChild(eye);
      },
    };
    const lifecycle = {
      active: true,
      addCleanup: vi.fn(),
    };
    const nextRun = createLatestRunGuard(lifecycle);
    const oldRun = reconcileDetectedTrackers(guardedAdapter, 'gmail', nextRun());
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'event:list' }));
    });

    await reconcileDetectedTrackers(guardedAdapter, 'gmail', nextRun());
    resolveOldHistory?.([
      {
        id: 'old-history',
        timestamp: Date.now(),
        type: 'pixel',
        url: 'https://list-manage.com/',
        domain: 'list-manage.com',
        client: 'gmail',
        tabId: 1,
        message: { messageId: 'message-1' },
      },
    ]);
    await oldRun;

    expect(document.querySelector('.mailshade-eye')).toBeNull();
  });
});
