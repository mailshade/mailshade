/**
 * Shared content-script infrastructure: per-client adapter contract +
 * React-free in-page widgets (eye icon, opened-email banner).
 *
 * Each mail client (Gmail, Outlook, Superhuman, Yahoo, ProtonMail) supplies
 * its own ClientAdapter implementation (src/content/clients/<id>.adapter.ts)
 * and the entrypoint (src/entrypoints/<id>.content.ts) drives it through
 * MutationObserver-based reconciliation. All adapters import the same
 * widget builders from here — DO NOT duplicate per-client.
 *
 * Why this lives in src/content/ and not src/core/: the type is exclusive
 * to the content-script surface (it mentions HTMLElement), and the widget
 * builders must remain in a folder whose imports are scoped away from
 * the SW/popup bundles. Keeping ClientAdapter colocated with the widgets
 * keeps t4/t5 (Outlook/Superhuman) on a single import line: `import type
 * { ClientAdapter } from '../injector';`.
 */

import type { BlockedEvent, ClientId, MessageContext } from '../core/types';

export { createEyeIcon } from './widgets/eye';
export type { EyeIconOptions } from './widgets/eye';
export { createBanner } from './widgets/banner';
export type { BannerOptions } from './widgets/banner';

/**
 * Per-client adapter contract — see docs/04-technical-architecture.md §7.
 *
 * Mirrors `core/types.ts#ClientAdapter` (which predates this file) by
 * shape; the canonical import path for content-script code going forward
 * is this module (the core copy is unused by any importer in src/).
 */
export interface ClientAdapter {
  /** Stable client id used in BlockedEvent.client and settings.clients. */
  id: ClientId;
  /** Hostname pattern this adapter answers for. */
  match: RegExp;
  /** Enumerate the inbox-list email rows visible in the current view. */
  findEmailRows(): HTMLElement[];
  /** Extract sender { name, email } from a row, or null if not derivable. */
  extractSender(row: HTMLElement): { name: string; email: string } | null;
  /**
   * Extract the sender for the currently opened message when it is not
   * represented by a selected inbox row (for example Proton's message iframe).
   */
  extractOpenedSender?(opened: HTMLElement): { name: string; email: string } | null;
  /**
   * Extract opaque provider ids from an inbox row or opened-message root.
   * Implementations must never derive this context from subject/body text.
   */
  extractMessageContext(element: HTMLElement, surface: 'row' | 'opened'): MessageContext | null;
  /** Insert eye icon for a blocked-tracker event onto a row. Idempotent. */
  insertEyeIndicator(row: HTMLElement, event: BlockedEvent): void;
  /** Locate the currently-opened email DOM root, or null if none open. */
  findOpenedEmail(): HTMLElement | null;
  /**
   * Enumerate every simultaneously expanded message DOM root. The singular
   * method remains the backwards-compatible "primary message" view used by
   * older integrations and test hooks.
   */
  findOpenedEmails?(): HTMLElement[];
  /**
   * Additional same-origin documents that contain mail links. Providers that
   * render message bodies in iframes expose them here so the shared capture
   * interceptor can run before the provider's own click handler.
   */
  findLinkInterceptorDocuments?(): Document[];
  /** Insert the top banner inside an opened email. Idempotent. */
  insertOpenedBanner(emailEl: HTMLElement, events: BlockedEvent[]): void;
}

/**
 * Read the adapter's multi-message surface without making every third-party
 * or test adapter implement the newer optional method immediately.
 */
export function getOpenedEmailRoots(adapter: ClientAdapter): HTMLElement[] {
  let candidates: Array<HTMLElement | null | undefined>;
  try {
    candidates = adapter.findOpenedEmails?.() ?? [adapter.findOpenedEmail()];
  } catch {
    // Provider DOM can detach while a mutation reconciliation is running.
    candidates = [];
  }

  const roots: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate) || !isOpenedEmailRootVisible(candidate)) continue;
    seen.add(candidate);
    roots.push(candidate);
  }
  return roots;
}

/**
 * Reject message bodies that are not actually rendered by the DOM/CSS tree.
 * Provider-specific aria/data collapse markers are deliberately handled by
 * adapters: an unrelated ancestor can be an unexpanded controller while its
 * child remains visible, and CSS `visibility` can be overridden by a child.
 */
export function isOpenedEmailRootVisible(root: HTMLElement): boolean {
  const seenDocuments = new Set<Document>();
  let boundary: HTMLElement | null = root;

  while (boundary) {
    if (!boundary.isConnected || seenDocuments.has(boundary.ownerDocument)) return false;
    seenDocuments.add(boundary.ownerDocument);

    for (let current: HTMLElement | null = boundary; current; current = current.parentElement) {
      if (current.hidden || styleRemovesRenderedSubtree(current.style)) return false;

      try {
        const view = current.ownerDocument.defaultView;
        if (view) {
          const computed = view.getComputedStyle(current);
          if (styleRemovesRenderedSubtree(computed)) return false;
          // visibility can be overridden by a descendant. Apply it to the
          // message root and to each embedding frame, not every ancestor.
          if (current === boundary && styleHidesRoot(computed)) return false;
        }
      } catch {
        return false;
      }
    }

    const view = boundary.ownerDocument.defaultView;
    if (!view) return true;
    try {
      if (view === view.top) return true;
      const frame = view.frameElement;
      if (!frame || !('style' in frame)) return false;
      boundary = frame as HTMLElement;
    } catch {
      // A related frame that navigates or becomes cross-origin during the
      // check cannot be proven visible, so exclude it from reporting.
      return false;
    }
  }
  return false;
}

/** Adapter-owned collapse signal; intentionally checks only the supplied node. */
export function hasExplicitCollapsedState(element: HTMLElement | null | undefined): boolean {
  return Boolean(
    element &&
    (element.getAttribute('aria-hidden') === 'true' ||
      element.getAttribute('aria-expanded') === 'false' ||
      element.getAttribute('data-expanded') === 'false'),
  );
}

/** Real browsers expose boxes for CSS-visible bodies; DOM-only tests do not. */
export function hasRenderedLayoutBox(root: HTMLElement): boolean {
  try {
    return (
      Array.from(root.getClientRects()).some((rect) => rect.width > 0 && rect.height > 0) ||
      (root.offsetWidth > 0 && root.offsetHeight > 0)
    );
  } catch {
    return false;
  }
}

function styleRemovesRenderedSubtree(style: CSSStyleDeclaration): boolean {
  const opacity = Number.parseFloat(style.opacity);
  return (
    style.display === 'none' ||
    style.getPropertyValue('content-visibility') === 'hidden' ||
    (Number.isFinite(opacity) && opacity <= 0)
  );
}

function styleHidesRoot(style: CSSStyleDeclaration): boolean {
  return style.visibility === 'hidden' || style.visibility === 'collapse';
}
