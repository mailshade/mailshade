import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../../core/settings';
import { __setTrackerDbForTests } from '../../core/trackerDb';
import type { ClientId, Settings } from '../../core/types';
import type { ContentScriptLifecycle } from '../clients/base';
import { __resetDetectionSessionsForTests, collectDetectedTrackerScan } from '../eventReporter';
import type { ClientAdapter } from '../injector';
import { installUnknownPixelNeutralizer } from '../pixelNeutralizer';
import { UNKNOWN_PIXEL_DOM_MARKER, getNeutralizedPixelRecord } from '../unknownPixelState';

const TRACKER_URL = 'https://img.example/open.gif?recipient=person-42';
const INERT_PIXEL_PREFIX = 'data:image/gif;base64,';

let lifecycle: ContentScriptLifecycle | undefined;
let currentSettings: Settings;

const adapter: ClientAdapter = {
  id: 'gmail',
  match: /mail\.google\.com/,
  findEmailRows: () => Array.from(document.querySelectorAll<HTMLElement>('[data-row]')),
  extractSender: (row) => senderFromAttribute(row, 'data-sender'),
  extractOpenedSender: (opened) => senderFromAttribute(opened, 'data-sender'),
  extractMessageContext: (element) => {
    const messageId = element.getAttribute('data-message-id');
    return messageId ? { messageId } : null;
  },
  insertEyeIndicator: () => {},
  findOpenedEmail: () => document.querySelector<HTMLElement>('[data-opened]'),
  findOpenedEmails: () => Array.from(document.querySelectorAll<HTMLElement>('[data-opened]')),
  insertOpenedBanner: () => {},
};

beforeEach(() => {
  currentSettings = settings({
    unknownPixelAction: 'neutralize-high-confidence',
    clients: { gmail: true } as Settings['clients'],
  });
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: vi.fn(async (message: { type?: string }) =>
        message.type === 'settings:get' ? currentSettings : { ok: true },
      ),
    },
    storage: {
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
  });
  __setTrackerDbForTests([]);
  __resetDetectionSessionsForTests();
});

afterEach(() => {
  lifecycle?.teardown();
  lifecycle = undefined;
  document.body.textContent = '';
  __setTrackerDbForTests([]);
  __resetDetectionSessionsForTests();
  delete (globalThis as Record<string, unknown>).__mailshadeUnknownPixelStateV1;
  vi.unstubAllGlobals();
});

describe('installUnknownPixelNeutralizer', () => {
  it('neutralizes src, srcset and picture sources only inside an opened message', async () => {
    const opened = openedMessage('sender@example.com');
    const row = document.createElement('div');
    row.setAttribute('data-row', '');
    row.setAttribute('data-sender', 'sender@example.com');
    document.body.append(row, opened);

    install();
    await settingsReady();

    const rowImage = trackerImage();
    row.append(rowImage);

    const picture = document.createElement('picture');
    const source = document.createElement('source');
    source.setAttribute('srcset', 'https://img.example/open.webp?recipient=person-42 1x');
    source.setAttribute('sizes', '1px');
    const image = trackerImage();
    image.setAttribute('srcset', `${TRACKER_URL} 1x`);
    image.setAttribute('sizes', '1px');
    picture.append(source, image);
    opened.append(picture);

    await expectNeutralized(image);

    expect(rowImage.getAttribute('src')).toBe(TRACKER_URL);
    expect(getNeutralizedPixelRecord(rowImage)).toBeUndefined();
    expect(image.getAttribute('src')).toMatch(INERT_PIXEL_PREFIX);
    expect(image.hasAttribute('srcset')).toBe(false);
    expect(image.hasAttribute('sizes')).toBe(false);
    expect(source.hasAttribute('srcset')).toBe(false);
    expect(source.hasAttribute('sizes')).toBe(false);
    expect(image.hasAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe(true);
    expect(image.getAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe('');
    expect(
      Array.from(image.attributes)
        .filter((attribute) => attribute.name.startsWith('data-mailshade-pixel-'))
        .map((attribute) => [attribute.name, attribute.value]),
    ).toEqual([[UNKNOWN_PIXEL_DOM_MARKER, '']]);
    expect(image.outerHTML).not.toContain('person-42');
    expect(image.outerHTML).not.toContain('/open.gif');
    expect(image.outerHTML).not.toContain('?recipient=');

    const record = getNeutralizedPixelRecord(image);
    expect(record).toMatchObject({
      originalUrl: TRACKER_URL,
      classificationUrl: TRACKER_URL,
      delivery: 'direct',
      originalSrc: TRACKER_URL,
      originalSrcset: `${TRACKER_URL} 1x`,
      originalSizes: '1px',
    });
    expect(record?.pictureSources).toEqual([
      expect.objectContaining({
        element: source,
        srcset: 'https://img.example/open.webp?recipient=person-42 1x',
        sizes: '1px',
      }),
    ]);

    const scan = collectDetectedTrackerScan(adapter, 100, 'gmail', currentSettings);
    expect(scan.openedEvents).toEqual([]);
    await vi.waitFor(() => expect(actionReports()).toHaveLength(1));
  });

  it('reports exactly one scoped origin-only event and honors a positive transport ack', async () => {
    const opened = openedMessage('Sender@Example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await expectNeutralized(image);

    await vi.waitFor(() => {
      expect(actionReports()).toHaveLength(1);
    });
    const event = actionReports()[0]?.event;
    expect(event).toMatchObject({
      type: 'pixel',
      evidenceKind: 'heuristic-pixel',
      confidence: 'suspected',
      outcome: 'dom-neutralized',
      delivery: 'direct',
      url: 'https://img.example/',
      domain: 'img.example',
      client: 'gmail',
      sender: {
        name: 'Sender',
        email: 'sender@example.com',
        emailDomain: 'example.com',
      },
      message: { messageId: 'message-1' },
    });
    expect(event?.id).toMatch(/^action-px-[a-z0-9-]+$/);
    expect(event?.occurrenceId).toMatch(/^view-px-[a-z0-9-]+$/);

    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain('/open.gif');
    expect(serialized).not.toContain('recipient');
    expect(serialized).not.toContain('person-42');
    expect(serialized).not.toContain(INERT_PIXEL_PREFIX);

    image.style.opacity = '0';
    image.setAttribute('width', '2');
    await mutationTurn();
    expect(actionReports()).toHaveLength(1);

    // Wait beyond the production retry interval. A false interpretation of
    // `{ok:true}` would make a second transport attempt with the same ID; the
    // background dedupe could hide that from persisted-row assertions.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(actionReports()).toHaveLength(1);
  });

  it.each([
    'https%253A%252F%252Fprivate.example%252Fsecret%253Ftoken%253Dx',
    'https%25253A%25252F%25252Fprivate.example%25252Fsecret%25253Ftoken%25253Dx',
    'Sender https%253A%252F%252Fprivate.example%252Fsecret%253Ftoken%253Dx suffix',
    'prefix-https%25253A%25252F%25252Fprivate.example%25252Fsecret%25253Ftoken%25253Dx-suffix',
  ])('removes a repeatedly encoded URL from action sender and message text', async (encodedUrl) => {
    const privacyAdapter: ClientAdapter = {
      ...adapter,
      extractOpenedSender: () => ({ name: encodedUrl, email: 'sender@example.com' }),
      extractMessageContext: () => ({ messageId: encodedUrl, threadId: encodedUrl }),
    };
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install('gmail', privacyAdapter);
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await expectNeutralized(image);
    await vi.waitFor(() => expect(actionReports()).toHaveLength(1));

    const action = actionReports()[0]?.event;
    expect(action?.sender).toMatchObject({
      name: '',
      email: 'sender@example.com',
      emailDomain: 'example.com',
    });
    expect(action).not.toHaveProperty('message');
    expect(JSON.stringify(action)).not.toContain('private.example');
  });

  it('retries a rejected report with the same opaque identity', async () => {
    let actionAttempts = 0;
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (message: unknown) => {
      if ((message as { type?: string }).type === 'settings:get') return currentSettings;
      if ((message as { type?: string }).type === 'event:report') {
        actionAttempts += 1;
        return { ok: actionAttempts >= 2 };
      }
      return { ok: true };
    });
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await expectNeutralized(image);
    await vi.waitFor(() => expect(actionReports()).toHaveLength(2), {
      timeout: 2_500,
      interval: 25,
    });

    expect(actionReports()[0]?.event.id).toBe(actionReports()[1]?.event.id);
    expect(actionReports()[0]?.event.occurrenceId).toBe(actionReports()[1]?.event.occurrenceId);
  });

  it('assigns separate scoped event identities to two acted-on images', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const first = trackerImage();
    const second = trackerImage('https://next.example/pixel.gif?campaign_id=campaign-2');
    opened.append(first, second);
    await expectNeutralized(first);
    await expectNeutralized(second);
    await vi.waitFor(() => expect(actionReports()).toHaveLength(2));

    expect(new Set(actionReports().map((report) => report.event.id)).size).toBe(2);
    expect(new Set(actionReports().map((report) => report.event.occurrenceId)).size).toBe(2);
  });

  it('does not report an action when the inert DOM mutation fails', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    const setAttribute = image.setAttribute.bind(image);
    vi.spyOn(image, 'setAttribute').mockImplementation((name, value) => {
      if (name === 'src' && value.startsWith(INERT_PIXEL_PREFIX)) {
        lifecycle?.teardown();
        throw new Error('fixture mutation failure');
      }
      setAttribute(name, value);
    });
    opened.append(image);
    await mutationTurn();

    expect(image.getAttribute('src')).toBe(TRACKER_URL);
    expect(image.hasAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe(false);
    expect(getNeutralizedPixelRecord(image)).toBeUndefined();
    expect(actionReports()).toEqual([]);
  });

  it.each([
    ['detect-only setting', { unknownPixelAction: 'detect-only' }],
    ['disabled client', { clients: { gmail: false } }],
  ])('does nothing with a %s', async (_label, override) => {
    currentSettings = settings(override as Partial<Settings>);
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await mutationTurn();

    expect(image.getAttribute('src')).toBe(TRACKER_URL);
    expect(image.hasAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe(false);
    expect(getNeutralizedPixelRecord(image)).toBeUndefined();
  });

  it.each([
    ['exact sender allowlist', { whitelistedSenders: ['sender@example.com'] }],
    ['sender-domain allowlist', { whitelistedSenders: ['example.com'] }],
    [
      'sender allowlist overlapping the blocked list',
      {
        whitelistedSenders: ['sender@example.com'],
        blockedSenders: ['sender@example.com'],
      },
    ],
    ['tracker-domain allowlist', { whitelistedDomains: ['img.example'] }],
    ['unresolved sender', {}],
  ])('fails closed for %s', async (label, override) => {
    currentSettings = settings(override);
    const sender = label === 'unresolved sender' ? undefined : 'sender@example.com';
    const opened = openedMessage(sender);
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await mutationTurn();

    expect(image.getAttribute('src')).toBe(TRACKER_URL);
    expect(getNeutralizedPixelRecord(image)).toBeUndefined();
  });

  it('acts for a parsed sender when neither the sender nor tracker domain is allowlisted', async () => {
    const opened = openedMessage('Sender@Example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);

    await expectNeutralized(image);
    expect(getNeutralizedPixelRecord(image)?.originalUrl).toBe(TRACKER_URL);
  });

  it('keeps ownership stable while a late sender header mounts', async () => {
    const opened = openedMessage();
    const image = trackerImage();
    opened.append(image);
    document.body.append(opened);
    install();
    await settingsReady();
    await mutationTurn();

    expect(collectDetectedTrackerScan(adapter, 100, 'gmail', currentSettings).openedEvents).toEqual(
      [],
    );
    expect(image.getAttribute('src')).toBe(TRACKER_URL);
    expect(actionReports()).toEqual([]);

    opened.setAttribute('data-sender', 'sender@example.com');
    opened.append(document.createElement('span'));
    await expectNeutralized(image);
    await vi.waitFor(() => expect(actionReports()).toHaveLength(1));

    expect(collectDetectedTrackerScan(adapter, 200, 'gmail', currentSettings).openedEvents).toEqual(
      [],
    );
  });

  it('keeps the base reporter out after a scoped action owns the image', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    const image = trackerImage();
    opened.append(image);

    const before = collectDetectedTrackerScan(
      adapter,
      100,
      'gmail',
      settings({
        unknownPixelAction: 'detect-only',
        clients: { gmail: true } as Settings['clients'],
      }),
    ).openedEvents;
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ outcome: 'detected', delivery: 'direct' });

    install();
    await settingsReady();
    await expectNeutralized(image);
    const after = collectDetectedTrackerScan(adapter, 100, 'gmail', currentSettings).openedEvents;

    expect(after).toEqual([]);
    await vi.waitFor(() => expect(actionReports()).toHaveLength(1));
    expect(actionReports()[0]?.event.id).not.toBe(before[0]?.id);
  });

  it('uses the browser-selected currentSrc instead of a benign src fallback', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage('https://img.example/assets/fallback.png');
    Object.defineProperty(image, 'currentSrc', { configurable: true, value: TRACKER_URL });
    opened.append(image);

    await expectNeutralized(image);
    expect(getNeutralizedPixelRecord(image)?.originalUrl).toBe(TRACKER_URL);
  });

  it('does not act on a tracker-like src when currentSrc selected a benign image', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const benign = 'https://img.example/assets/selected-hero.png';
    const image = trackerImage();
    Object.defineProperty(image, 'currentSrc', { configurable: true, value: benign });
    opened.append(image);
    await mutationTurn();

    expect(image.getAttribute('src')).toBe(TRACKER_URL);
    expect(getNeutralizedPixelRecord(image)).toBeUndefined();
  });

  it.each([
    [
      'tracker srcset over benign fallback',
      'https://img.example/assets/fallback.png',
      TRACKER_URL,
      true,
    ],
    [
      'benign srcset over tracker fallback',
      TRACKER_URL,
      'https://img.example/assets/selected.png',
      false,
    ],
  ])('uses one unambiguous responsive candidate: %s', async (_label, src, srcset, acts) => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage(src);
    image.setAttribute('srcset', `${srcset} 1x`);
    Object.defineProperty(image, 'currentSrc', { configurable: true, value: '' });
    opened.append(image);

    if (acts) {
      await expectNeutralized(image);
      expect(getNeutralizedPixelRecord(image)?.originalUrl).toBe(srcset);
    } else {
      await mutationTurn();
      expect(image.getAttribute('src')).toBe(src);
      expect(image.getAttribute('srcset')).toBe(`${srcset} 1x`);
      expect(getNeutralizedPixelRecord(image)).toBeUndefined();
    }
  });

  it('invalidates stale policy synchronously while a settings refresh is pending', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    let resolveRefresh: ((value: Settings) => void) | undefined;
    vi.mocked(chrome.runtime.sendMessage).mockImplementationOnce(
      () =>
        new Promise<Settings>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    currentSettings = settings({ whitelistedDomains: ['img.example'] });
    const onChanged = vi.mocked(chrome.storage.onChanged.addListener).mock.calls[0]?.[0];
    expect(onChanged).toBeTypeOf('function');
    onChanged?.({ 'mailshade.settings': { oldValue: {}, newValue: currentSettings } }, 'sync');

    const imageWhilePending = trackerImage();
    opened.append(imageWhilePending);
    await mutationTurn();
    expect(imageWhilePending.getAttribute('src')).toBe(TRACKER_URL);
    expect(getNeutralizedPixelRecord(imageWhilePending)).toBeUndefined();

    resolveRefresh?.(currentSettings);
    await settingsReady();
    const imageAfterAllowlist = trackerImage('https://img.example/open.gif?recipient=person-99');
    opened.append(imageAfterAllowlist);
    await mutationTurn();
    expect(imageAfterAllowlist.getAttribute('src')).toContain('person-99');
    expect(getNeutralizedPixelRecord(imageAfterAllowlist)).toBeUndefined();
  });

  it('stays disarmed when the reviewed tracker catalog is unavailable', async () => {
    __setTrackerDbForTests([], false);
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await mutationTurn();

    expect(image.getAttribute('src')).toBe(TRACKER_URL);
    expect(image.hasAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe(false);
    expect(getNeutralizedPixelRecord(image)).toBeUndefined();
  });

  it.each([
    ['large image', TRACKER_URL, { width: 320, height: 180 }],
    [
      'Gmail proxy',
      `https://ci3.googleusercontent.com/proxy/cache#${encodeURIComponent(TRACKER_URL)}`,
      { width: 1, height: 1 },
    ],
    ['benign spacer', 'https://img.example/assets/layout-spacer.gif', { width: 1, height: 1 }],
  ])('leaves a %s unchanged', async (_label, url, dimensions) => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage(url, dimensions.width, dimensions.height);
    opened.append(image);
    await mutationTurn();

    expect(image.getAttribute('src')).toBe(url);
    expect(getNeutralizedPixelRecord(image)).toBeUndefined();
  });

  it.each(['1em', '1%', '2rem'])('fails open for non-pixel inline dimensions: %s', async (unit) => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    image.removeAttribute('width');
    image.removeAttribute('height');
    image.style.width = unit;
    image.style.height = unit;
    opened.append(image);
    await mutationTurn();

    expect(image.getAttribute('src')).toBe(TRACKER_URL);
    expect(getNeutralizedPixelRecord(image)).toBeUndefined();
  });

  it.each(['2evil', '1.5', '+1'])('fails open for malformed HTML dimensions: %s', async (value) => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    image.setAttribute('width', value);
    image.setAttribute('height', value);
    opened.append(image);
    await mutationTurn();

    expect(image.getAttribute('src')).toBe(TRACKER_URL);
    expect(getNeutralizedPixelRecord(image)).toBeUndefined();
  });

  it('accepts explicit px inline dimensions', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    image.removeAttribute('width');
    image.removeAttribute('height');
    image.style.width = '1px';
    image.style.height = '2px';
    opened.append(image);

    await expectNeutralized(image);
  });

  it('leaves a reviewed known endpoint to the curated DNR path', async () => {
    __setTrackerDbForTests([
      {
        domain: 'img.example',
        pathPrefix: '/open.gif',
        pathBoundary: true,
        vendor: 'Reviewed Tracker',
        category: 'marketing',
      },
    ]);
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await mutationTurn();

    expect(image.getAttribute('src')).toBe(TRACKER_URL);
    expect(image.hasAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe(false);
    expect(getNeutralizedPixelRecord(image)).toBeUndefined();
    expect(collectDetectedTrackerScan(adapter, 150, 'gmail', currentSettings).openedEvents).toEqual(
      [
        expect.objectContaining({
          trackerVendor: 'Reviewed Tracker',
          evidenceKind: 'known-pixel-endpoint',
          confidence: 'confirmed',
          outcome: 'detected',
        }),
      ],
    );
  });

  it('does not let strict detection relax the high-confidence action gate', async () => {
    currentSettings = settings({ aggressiveness: 'strict' });
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const strictOnlyImage = trackerImage('https://img.example/pixel.gif');
    opened.append(strictOnlyImage);
    await mutationTurn();

    expect(strictOnlyImage.getAttribute('src')).toBe('https://img.example/pixel.gif');
    expect(getNeutralizedPixelRecord(strictOnlyImage)).toBeUndefined();
  });

  it('observes an opened message root owned by another document', async () => {
    const childDocument = document.implementation.createHTMLDocument('message-frame');
    const childRoot = childDocument.createElement('article');
    childRoot.setAttribute('data-opened', '');
    childRoot.setAttribute('data-sender', 'sender@example.com');
    childDocument.body.append(childRoot);
    const childAdapter: ClientAdapter = {
      ...adapter,
      findOpenedEmail: () => childRoot,
      findOpenedEmails: () => [childRoot],
    };
    currentSettings = settings({
      clients: { protonmail: true } as Settings['clients'],
      unknownPixelAction: 'neutralize-high-confidence',
    });
    lifecycle = createLifecycle();
    installUnknownPixelNeutralizer({
      adapter: childAdapter,
      client: 'protonmail',
      lifecycle,
    });
    await settingsReady();

    const childImage = childDocument.createElement('img');
    childImage.setAttribute('src', TRACKER_URL);
    childImage.setAttribute('width', '1');
    childImage.setAttribute('height', '1');
    childRoot.append(childImage);

    await expectNeutralized(childImage);
    expect(childImage.getAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe('');
    expect(getNeutralizedPixelRecord(childImage)?.originalUrl).toBe(TRACKER_URL);
  });

  it('teardown stops future action without restoring an already neutralized URL', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const protectedImage = trackerImage();
    opened.append(protectedImage);
    await expectNeutralized(protectedImage);
    const inertUrl = protectedImage.getAttribute('src');

    lifecycle?.teardown();
    expect(protectedImage.getAttribute('src')).toBe(inertUrl);
    expect(getNeutralizedPixelRecord(protectedImage)?.originalUrl).toBe(TRACKER_URL);

    const laterImage = trackerImage('https://img.example/track.gif?uid=after-teardown');
    opened.append(laterImage);
    await mutationTurn();
    expect(laterImage.getAttribute('src')).toBe('https://img.example/track.gif?uid=after-teardown');
    expect(getNeutralizedPixelRecord(laterImage)).toBeUndefined();
  });

  it('is idempotent when observer-visible attributes mutate after neutralization', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await expectNeutralized(image);
    const firstRecord = getNeutralizedPixelRecord(image);
    const firstInertUrl = image.getAttribute('src');

    image.setAttribute('width', '2');
    image.setAttribute('height', '2');
    image.style.opacity = '0';
    await mutationTurn();

    expect(getNeutralizedPixelRecord(image)).toBe(firstRecord);
    expect(image.getAttribute('src')).toBe(firstInertUrl);
    expect(image.getAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe('');
  });

  it('re-neutralizes a reused image with the new high-confidence source', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await expectNeutralized(image);
    const firstRecord = getNeutralizedPixelRecord(image);
    const nextTrackerUrl = 'https://next.example/track.gif?uid=person-99';

    // Providers frequently reuse a mounted image and replace only srcset.
    image.setAttribute('srcset', `${nextTrackerUrl} 1x`);

    await vi.waitFor(() => {
      expect(image.getAttribute('src')).toMatch(INERT_PIXEL_PREFIX);
      expect(image.hasAttribute('srcset')).toBe(false);
      expect(getNeutralizedPixelRecord(image)?.originalUrl).toBe(nextTrackerUrl);
    });
    const nextRecord = getNeutralizedPixelRecord(image);
    expect(nextRecord).not.toBe(firstRecord);
    expect(nextRecord?.classificationUrl).toBe(nextTrackerUrl);
    expect(nextRecord?.originalSrcset).toBe(`${nextTrackerUrl} 1x`);
    expect(nextRecord?.elementId).not.toBe(firstRecord?.elementId);
    expect(image.getAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe('');
  });

  it('clears the old claim when a reused image becomes a large benign image', async () => {
    const opened = openedMessage('sender@example.com');
    document.body.append(opened);
    install();
    await settingsReady();

    const image = trackerImage();
    opened.append(image);
    await expectNeutralized(image);
    const benignUrl = 'https://img.example/assets/newsletter-hero.png';

    image.setAttribute('width', '640');
    image.setAttribute('height', '320');
    image.setAttribute('src', benignUrl);
    await vi.waitFor(() => {
      expect(image.getAttribute('src')).toBe(benignUrl);
      expect(getNeutralizedPixelRecord(image)).toBeUndefined();
      expect(image.hasAttribute(UNKNOWN_PIXEL_DOM_MARKER)).toBe(false);
    });

    const scan = collectDetectedTrackerScan(adapter, 200, 'gmail', currentSettings);
    expect(scan.openedEvents).toEqual([]);
  });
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

function install(client: ClientId = 'gmail', selectedAdapter: ClientAdapter = adapter): void {
  lifecycle = createLifecycle();
  installUnknownPixelNeutralizer({ adapter: selectedAdapter, client, lifecycle });
}

function createLifecycle(): ContentScriptLifecycle {
  let active = true;
  const cleanups: Array<() => void> = [];
  return {
    addCleanup(cleanup) {
      if (active) cleanups.push(cleanup);
      else cleanup();
    },
    teardown() {
      if (!active) return;
      active = false;
      for (const cleanup of cleanups.reverse()) cleanup();
      cleanups.length = 0;
    },
    get active() {
      return active;
    },
  };
}

function openedMessage(sender?: string): HTMLElement {
  const opened = document.createElement('article');
  opened.setAttribute('data-opened', '');
  opened.setAttribute('data-message-id', 'message-1');
  if (sender) opened.setAttribute('data-sender', sender);
  return opened;
}

function trackerImage(url = TRACKER_URL, width = 1, height = 1): HTMLImageElement {
  const image = document.createElement('img');
  image.setAttribute('src', url);
  image.setAttribute('width', String(width));
  image.setAttribute('height', String(height));
  return image;
}

function senderFromAttribute(
  element: HTMLElement,
  attribute: string,
): { name: string; email: string } | null {
  const email = element.getAttribute(attribute)?.trim() ?? '';
  return email ? { name: 'Sender', email } : null;
}

async function settingsReady(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function mutationTurn(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

async function expectNeutralized(image: HTMLImageElement): Promise<void> {
  await vi.waitFor(() => {
    expect(image.getAttribute('src')).toMatch(INERT_PIXEL_PREFIX);
    expect(getNeutralizedPixelRecord(image)).toBeDefined();
  });
}

function actionReports(): Array<{ type: string; event: Record<string, unknown> }> {
  return vi
    .mocked(chrome.runtime.sendMessage)
    .mock.calls.map(
      ([message]) => message as unknown as { type: string; event: Record<string, unknown> },
    )
    .filter((message) => message.type === 'event:report');
}
