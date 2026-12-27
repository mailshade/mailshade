import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLatestRunGuard,
  CONTENT_SCRIPT_RUNTIME_REGISTRY_KEY,
  runContentScriptOnce,
  runWhenDocumentReady,
  setupAdapter,
  teardownAdapter,
  type ContentScriptLifecycle,
} from '../base';
import { CONTENT_HEALTH_READY_TYPE } from '../../../core/tabHealthProtocol';

type RuntimeMessageListener = Parameters<typeof chrome.runtime.onMessage.addListener>[0];

let runtimeSequence = 0;
const lifecycles: ContentScriptLifecycle[] = [];

function runtimeId(label: string): string {
  runtimeSequence += 1;
  return `test-${label}-${runtimeSequence}`;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState');
  for (const lifecycle of lifecycles.splice(0)) lifecycle.teardown();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('setupAdapter', () => {
  it('creates an observer and interval and tears both down idempotently', () => {
    const onSchedule = vi.fn();
    const runtime = setupAdapter({
      onMutations: vi.fn(),
      scheduleEvery: 5_000,
      onSchedule,
    });

    expect(runtime.observer).toBeInstanceOf(MutationObserver);
    expect(runtime.intervalId).toBeDefined();
    expect(runtime.active).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(onSchedule).toHaveBeenCalledTimes(1);

    const disconnect = vi.spyOn(runtime.observer, 'disconnect');
    teardownAdapter(runtime);
    teardownAdapter(runtime);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(runtime.intervalId).toBeUndefined();
    expect(runtime.active).toBe(false);

    vi.advanceTimersByTime(10_000);
    expect(onSchedule).toHaveBeenCalledTimes(1);
  });

  it('supports no interval and a late-mounted observer target', () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const runtime = setupAdapter({ onMutations: vi.fn(), observeTarget: () => null });

    expect(observe).not.toHaveBeenCalled();
    expect(runtime.intervalId).toBeUndefined();
    teardownAdapter(runtime);
  });

  it('pauses observation and polling while hidden, then schedules exactly one resume scan', () => {
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    const onSchedule = vi.fn();
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const runtime = setupAdapter({
      onMutations: vi.fn(),
      scheduleEvery: 5_000,
      onSchedule,
    });
    const disconnect = vi.spyOn(runtime.observer, 'disconnect');

    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(runtime.intervalId).toBeUndefined();
    vi.advanceTimersByTime(15_000);
    expect(onSchedule).not.toHaveBeenCalled();

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(observe).toHaveBeenCalledTimes(2);
    expect(runtime.intervalId).toBeDefined();
    expect(onSchedule).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(5_000);
    expect(onSchedule).toHaveBeenCalledTimes(2);

    teardownAdapter(runtime);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(onSchedule).toHaveBeenCalledTimes(2);
  });

  it('automatically binds adapter teardown to the owning lifecycle', () => {
    const id = runtimeId('adapter-lifecycle');
    let adapter: ReturnType<typeof setupAdapter> | undefined;
    runContentScriptOnce(id, (lifecycle) => {
      lifecycles.push(lifecycle);
      adapter = setupAdapter({ onMutations: vi.fn() }, lifecycle);
    });

    const disconnect = vi.spyOn(adapter!.observer, 'disconnect');
    lifecycles[0]!.teardown();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(adapter!.active).toBe(false);
  });
});

describe('runWhenDocumentReady', () => {
  it('delays DOM bootstrap while loading and cancels it with the lifecycle', () => {
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
    const cleanups: Array<() => void> = [];
    let active = true;
    const initialize = vi.fn();
    const lifecycle = {
      get active() {
        return active;
      },
      addCleanup(cleanup: () => void) {
        cleanups.push(cleanup);
      },
    };

    runWhenDocumentReady(lifecycle, initialize);
    expect(initialize).not.toHaveBeenCalled();
    active = false;
    for (const cleanup of cleanups) cleanup();
    document.dispatchEvent(new Event('DOMContentLoaded'));

    expect(initialize).not.toHaveBeenCalled();
  });

  it('starts immediately once the document has a body and is ready', () => {
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete');
    const initialize = vi.fn();

    runWhenDocumentReady({ active: true, addCleanup: vi.fn() }, initialize);

    expect(initialize).toHaveBeenCalledOnce();
  });
});

describe('runContentScriptOnce', () => {
  it('runs exactly one initialization for the same id and document', () => {
    const id = runtimeId('once');
    const initialize = vi.fn((lifecycle: ContentScriptLifecycle) => {
      lifecycles.push(lifecycle);
    });

    expect(runContentScriptOnce(id, initialize)).toBe(true);
    expect(runContentScriptOnce(id, initialize)).toBe(false);
    expect(initialize).toHaveBeenCalledTimes(1);
  });

  it('allows a clean reinitialization after explicit teardown', () => {
    const id = runtimeId('restart');
    const initialize = vi.fn((lifecycle: ContentScriptLifecycle) => {
      lifecycles.push(lifecycle);
    });

    expect(runContentScriptOnce(id, initialize)).toBe(true);
    lifecycles[0]!.teardown();
    expect(runContentScriptOnce(id, initialize)).toBe(true);
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it('tears down the matching runtime and removes widgets on background control', () => {
    let listener: RuntimeMessageListener | undefined;
    const removeListener = vi.fn();
    vi.stubGlobal('chrome', {
      runtime: {
        onMessage: {
          addListener: vi.fn((next: RuntimeMessageListener) => {
            listener = next;
          }),
          removeListener,
        },
      },
    });
    const id = runtimeId('runtime-control');
    let lifecycle: ContentScriptLifecycle | undefined;
    document.body.innerHTML =
      '<div class="mailshade-eye"></div><div class="mailshade-banner"></div>';

    runContentScriptOnce(id, (next) => {
      lifecycle = next;
      lifecycles.push(next);
    });
    listener?.(
      { type: 'content:teardown', runtimeIds: ['another-runtime'] },
      {} as chrome.runtime.MessageSender,
      vi.fn(),
    );
    expect(lifecycle!.active).toBe(true);

    listener?.(
      { type: 'content:teardown', runtimeIds: [id] },
      {} as chrome.runtime.MessageSender,
      vi.fn(),
    );
    expect(lifecycle!.active).toBe(false);
    expect(document.querySelector('.mailshade-eye')).toBeNull();
    expect(document.querySelector('.mailshade-banner')).toBeNull();
    expect(removeListener).toHaveBeenCalledOnce();
  });

  it('acknowledges only the exact live runtime health probe', () => {
    let listener: RuntimeMessageListener | undefined;
    vi.stubGlobal('chrome', {
      runtime: {
        onMessage: {
          addListener: vi.fn((next: RuntimeMessageListener) => {
            listener = next;
          }),
          removeListener: vi.fn(),
        },
      },
    });
    const id = runtimeId('health');
    let lifecycle: ContentScriptLifecycle | undefined;
    runContentScriptOnce(id, (next) => {
      lifecycle = next;
      lifecycles.push(next);
    });

    const sendResponse = vi.fn();
    listener?.(
      { type: 'content:health-probe', runtimeId: 'another-runtime' },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    expect(sendResponse).not.toHaveBeenCalled();

    listener?.(
      { type: 'content:health-probe', runtimeId: id },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    expect(sendResponse).toHaveBeenCalledWith({
      type: CONTENT_HEALTH_READY_TYPE,
      runtimeId: id,
    });

    lifecycle!.teardown();
    sendResponse.mockClear();
    listener?.(
      { type: 'content:health-probe', runtimeId: id },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it('initializes the same bundle independently in separate frame worlds', () => {
    const id = runtimeId('frames');
    const initialize = vi.fn((lifecycle: ContentScriptLifecycle) => {
      lifecycles.push(lifecycle);
    });

    expect(runContentScriptOnce(id, initialize)).toBe(true);
    // Every Chrome frame gets a distinct isolated-world global. Swapping the
    // registry here models that boundary without launching a browser.
    Object.defineProperty(globalThis, CONTENT_SCRIPT_RUNTIME_REGISTRY_KEY, {
      configurable: true,
      value: Object.create(null),
    });
    expect(runContentScriptOnce(id, initialize)).toBe(true);
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it('replaces a stale lifecycle when the global receives a new document', () => {
    const id = runtimeId('documents');
    const initialize = vi.fn((lifecycle: ContentScriptLifecycle) => {
      lifecycles.push(lifecycle);
    });
    expect(runContentScriptOnce(id, initialize)).toBe(true);
    const previous = lifecycles[0]!;

    vi.stubGlobal('document', document.implementation.createHTMLDocument('replacement'));
    expect(runContentScriptOnce(id, initialize)).toBe(true);
    expect(previous.active).toBe(false);
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it('runs all registered cleanups once in reverse order', () => {
    const id = runtimeId('cleanup');
    const calls: string[] = [];
    runContentScriptOnce(id, (lifecycle) => {
      lifecycles.push(lifecycle);
      lifecycle.addCleanup(() => calls.push('first'));
      lifecycle.addCleanup(() => calls.push('second'));
      return () => calls.push('returned');
    });

    lifecycles[0]!.teardown();
    lifecycles[0]!.teardown();
    expect(calls).toEqual(['returned', 'second', 'first']);
  });

  it('tears down on pagehide except when the document enters BFCache', () => {
    const activeId = runtimeId('pagehide');
    let activeLifecycle: ContentScriptLifecycle | undefined;
    runContentScriptOnce(activeId, (lifecycle) => {
      activeLifecycle = lifecycle;
      lifecycles.push(lifecycle);
    });

    window.dispatchEvent(pageHideEvent(true));
    expect(activeLifecycle!.active).toBe(true);
    window.dispatchEvent(pageHideEvent(false));
    expect(activeLifecycle!.active).toBe(false);
  });

  it('rolls back registered resources when initialization throws', () => {
    const id = runtimeId('throw');
    const cleanup = vi.fn();
    expect(() =>
      runContentScriptOnce(id, (lifecycle) => {
        lifecycle.addCleanup(cleanup);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(cleanup).toHaveBeenCalledTimes(1);

    // The failed sentinel was removed, so a later injection may recover.
    expect(
      runContentScriptOnce(id, (lifecycle) => {
        lifecycles.push(lifecycle);
      }),
    ).toBe(true);
  });
});

describe('createLatestRunGuard', () => {
  it('invalidates an older async run and every run after lifecycle teardown', () => {
    const cleanups: Array<() => void> = [];
    let lifecycleActive = true;
    const next = createLatestRunGuard({
      get active() {
        return lifecycleActive;
      },
      addCleanup(cleanup) {
        cleanups.push(cleanup);
      },
    });

    const first = next();
    expect(first.active).toBe(true);
    const second = next();
    expect(first.active).toBe(false);
    expect(second.active).toBe(true);

    lifecycleActive = false;
    for (const cleanup of cleanups) cleanup();
    expect(second.active).toBe(false);
  });
});

function pageHideEvent(persisted: boolean): PageTransitionEvent {
  const event = new Event('pagehide') as PageTransitionEvent;
  Object.defineProperty(event, 'persisted', { value: persisted });
  return event;
}
