/**
 * Shared content-script lifecycle helpers.
 *
 * Mailshade uses persistent dynamic document_start registration. A recovery
 * reload can overlap another registration/navigation transition, so the
 * document sentinel still protects against duplicate initialization.
 *
 * `runContentScriptOnce` stores its sentinel on the isolated-world global,
 * which is shared by this extension's scripts in one frame but is distinct for
 * every frame and document. The lifecycle owns every observer, timer, and
 * listener created by an entrypoint and tears them down as one unit.
 */

import { CONTENT_HEALTH_READY_TYPE, isContentHealthProbe } from '../../core/tabHealthProtocol';

export type Cleanup = () => void;

export interface ContentScriptLifecycle {
  /** Register a cleanup. Cleanups run once, in reverse registration order. */
  addCleanup(cleanup: Cleanup): void;
  /** Tear down this frame/document runtime. Idempotent. */
  teardown(): void;
  /** False after teardown has started. */
  readonly active: boolean;
}

export interface ContentScriptActivity {
  /** True only while this run is both live and the newest reconciliation. */
  readonly active: boolean;
}

/**
 * Create per-run guards with latest-run-wins semantics. A second reconciliation
 * invalidates the first immediately, closing stale async settings/history races.
 */
export function createLatestRunGuard(
  lifecycle: Pick<ContentScriptLifecycle, 'active' | 'addCleanup'>,
): () => ContentScriptActivity {
  let generation = 0;
  lifecycle.addCleanup(() => {
    generation += 1;
  });
  return () => {
    generation += 1;
    const runGeneration = generation;
    return {
      get active() {
        return lifecycle.active && generation === runGeneration;
      },
    };
  };
}

/**
 * Defer DOM-dependent reconciliation until document_start has produced a
 * stable body. Security-sensitive capture listeners should be installed
 * synchronously before calling this helper.
 */
export function runWhenDocumentReady(
  lifecycle: Pick<ContentScriptLifecycle, 'active' | 'addCleanup'>,
  initialize: () => void,
): void {
  let started = false;
  const start = (): void => {
    if (started || !lifecycle.active) return;
    started = true;
    document.removeEventListener('DOMContentLoaded', start);
    initialize();
  };

  if (document.readyState === 'loading' || !document.body) {
    document.addEventListener('DOMContentLoaded', start, { once: true });
    lifecycle.addCleanup(() => document.removeEventListener('DOMContentLoaded', start));
    return;
  }
  start();
}

interface StoredContentScriptRuntime {
  document: Document;
  lifecycle: ContentScriptLifecycle;
}

type RuntimeRegistry = Record<string, StoredContentScriptRuntime | undefined>;

// This exact string is deliberately shared by every independently bundled
// content entrypoint. Do not replace it with module-local state.
export const CONTENT_SCRIPT_RUNTIME_REGISTRY_KEY = '__mailshadeContentScriptRuntimesV1';

function runtimeRegistry(): RuntimeRegistry {
  const holder = globalThis as typeof globalThis & {
    [CONTENT_SCRIPT_RUNTIME_REGISTRY_KEY]?: RuntimeRegistry;
  };
  if (!holder[CONTENT_SCRIPT_RUNTIME_REGISTRY_KEY]) {
    Object.defineProperty(holder, CONTENT_SCRIPT_RUNTIME_REGISTRY_KEY, {
      configurable: true,
      value: Object.create(null) as RuntimeRegistry,
    });
  }
  return holder[CONTENT_SCRIPT_RUNTIME_REGISTRY_KEY] as RuntimeRegistry;
}

/**
 * Initialize a bundle at most once in the current frame/document.
 *
 * Returns true when `initialize` ran and false when an active runtime already
 * owned this id. If a test harness swaps `document` without replacing the
 * global object, the stale runtime is torn down before the new one starts.
 */
export function runContentScriptOnce(
  id: string,
  initialize: (lifecycle: ContentScriptLifecycle) => void | Cleanup,
): boolean {
  if (typeof document === 'undefined') return false;

  const registry = runtimeRegistry();
  const existing = registry[id];
  if (existing?.document === document && existing.lifecycle.active) return false;
  existing?.lifecycle.teardown();

  const cleanups: Cleanup[] = [];
  let active = true;
  let stored: StoredContentScriptRuntime;

  const lifecycle: ContentScriptLifecycle = {
    addCleanup(cleanup) {
      if (!active) {
        runCleanup(cleanup);
        return;
      }
      cleanups.push(cleanup);
    },
    teardown() {
      if (!active) return;
      active = false;
      for (let i = cleanups.length - 1; i >= 0; i -= 1) {
        const cleanup = cleanups[i];
        if (cleanup) runCleanup(cleanup);
      }
      cleanups.length = 0;
      if (registry[id] === stored) delete registry[id];
    },
    get active() {
      return active;
    },
  };
  stored = { document, lifecycle };
  registry[id] = stored;

  // Unregistering a dynamic content script only affects future documents.
  // The background broadcasts this control message to every open tab when a
  // client is disabled or its host grant is revoked, so existing observers,
  // timers, listeners, and visible widgets stop immediately in every frame.
  const runtimeMessages = (globalThis as { chrome?: typeof chrome }).chrome?.runtime?.onMessage;
  if (runtimeMessages?.addListener && runtimeMessages?.removeListener) {
    const onRuntimeMessage: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (
      message,
      _sender,
      sendResponse,
    ): void => {
      if (isContentHealthProbe(message) && message.runtimeId === id && lifecycle.active) {
        sendResponse({ type: CONTENT_HEALTH_READY_TYPE, runtimeId: id });
        return;
      }

      const runtimeIds =
        message && typeof message === 'object'
          ? (message as { type?: unknown; runtimeIds?: unknown }).runtimeIds
          : undefined;
      if (
        (message as { type?: unknown } | null)?.type !== 'content:teardown' ||
        !Array.isArray(runtimeIds) ||
        !runtimeIds.includes(id)
      ) {
        return;
      }
      clearMailshadeUi();
      lifecycle.teardown();
    };
    runtimeMessages.addListener(onRuntimeMessage);
    lifecycle.addCleanup(() => runtimeMessages.removeListener(onRuntimeMessage));
  }

  // `pagehide` also covers normal navigations where beforeunload is skipped.
  // Keep the runtime alive for BFCache entries: Chrome restores that same
  // document without reinjecting registered content scripts.
  if (typeof window !== 'undefined') {
    const onPageHide = (event: PageTransitionEvent): void => {
      if (!event.persisted) lifecycle.teardown();
    };
    window.addEventListener('pagehide', onPageHide);
    lifecycle.addCleanup(() => window.removeEventListener('pagehide', onPageHide));
  }

  try {
    const cleanup = initialize(lifecycle);
    if (cleanup) lifecycle.addCleanup(cleanup);
    return true;
  } catch (error) {
    lifecycle.teardown();
    throw error;
  }
}

function clearMailshadeUi(): void {
  for (const element of document.querySelectorAll<HTMLElement>(
    '.mailshade-eye, .mailshade-banner, .mailshade-link-warning',
  )) {
    element.remove();
  }
}

function runCleanup(cleanup: Cleanup): void {
  try {
    cleanup();
  } catch (error) {
    console.warn('[mailshade/content] teardown failed', error);
  }
}

export interface AdapterRuntime {
  observer: MutationObserver;
  intervalId: number | undefined;
  visibilityDocument: Document | undefined;
  onVisibilityChange: (() => void) | undefined;
  active: boolean;
}

export interface SetupAdapterOptions {
  /** Called on every MutationObserver batch. */
  onMutations: MutationCallback;
  /** Polling interval in ms. Pass undefined to skip interval creation. */
  scheduleEvery?: number;
  /** Called on every polling tick. Required when scheduleEvery is set. */
  onSchedule?: () => void;
  /**
   * Returns the node to observe. Defaults to document.body. A null result
   * leaves the observer unattached so a late-mounted target can attach it.
   */
  observeTarget?: () => Node | null | undefined;
  /** Passed to observer.observe(). */
  observerOptions?: MutationObserverInit;
}

/** Create the adapter observer/interval and optionally bind it to a lifecycle. */
export function setupAdapter(
  opts: SetupAdapterOptions,
  lifecycle?: ContentScriptLifecycle,
): AdapterRuntime {
  const {
    onMutations,
    scheduleEvery,
    onSchedule,
    observeTarget = () => (typeof document !== 'undefined' ? document.body : null),
    observerOptions = { childList: true, subtree: true },
  } = opts;

  const observer = new MutationObserver(onMutations);
  const visibilityDocument = typeof document !== 'undefined' ? document : undefined;
  const runtime: AdapterRuntime = {
    observer,
    intervalId: undefined,
    visibilityDocument,
    onVisibilityChange: undefined,
    active: true,
  };
  const isVisible = (): boolean => visibilityDocument?.visibilityState !== 'hidden';
  const attachObserver = (): void => {
    if (!runtime.active || !isVisible()) return;
    const target = observeTarget();
    if (target) observer.observe(target, observerOptions);
  };
  const startInterval = (): void => {
    if (
      !runtime.active ||
      !isVisible() ||
      runtime.intervalId !== undefined ||
      scheduleEvery === undefined ||
      onSchedule === undefined
    ) {
      return;
    }
    runtime.intervalId = setInterval(() => {
      if (runtime.active && isVisible()) onSchedule();
    }, scheduleEvery) as unknown as number;
  };
  const pause = (): void => {
    observer.disconnect();
    if (runtime.intervalId !== undefined) {
      clearInterval(runtime.intervalId);
      runtime.intervalId = undefined;
    }
  };

  attachObserver();
  startInterval();
  if (visibilityDocument) {
    runtime.onVisibilityChange = () => {
      if (!runtime.active) return;
      if (!isVisible()) {
        pause();
        return;
      }
      attachObserver();
      startInterval();
      onSchedule?.();
    };
    visibilityDocument.addEventListener('visibilitychange', runtime.onVisibilityChange);
  }
  lifecycle?.addCleanup(() => teardownAdapter(runtime));
  return runtime;
}

/** Disconnect the observer and cancel the interval immediately. Idempotent. */
export function teardownAdapter(runtime: AdapterRuntime): void {
  if (!runtime.active) return;
  runtime.active = false;
  runtime.observer.disconnect();
  if (runtime.visibilityDocument && runtime.onVisibilityChange) {
    runtime.visibilityDocument.removeEventListener('visibilitychange', runtime.onVisibilityChange);
    runtime.onVisibilityChange = undefined;
  }
  if (runtime.intervalId !== undefined) {
    clearInterval(runtime.intervalId);
    runtime.intervalId = undefined;
  }
}
