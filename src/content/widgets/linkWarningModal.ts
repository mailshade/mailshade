/**
 * Link-warning modal — rendered when a tracker-redirect link is clicked
 * inside any of the 6 supported mail hosts (per docs/02-screens-ui.md §4).
 *
 * Plain-DOM ShadowRoot widget (same pattern as eye.ts / banner.ts) so the
 * mail host's CSS cannot bleed into the dialog. React-free per the
 * per-content-script 80KB budget (docs/04-technical-architecture.md §6).
 *
 * The externally-queryable host carries `.mailshade-link-warning`; dialog
 * semantics live on the panel inside the same ShadowRoot as its labelled
 * title so the accessible-name IDREF remains valid.
 *
 * Focus management:
 *  - On open: stash document.activeElement, move focus to the first
 *    tabbable inside the panel (the safest primary action for the mode).
 *  - On Escape / backdrop click / Close button: restore focus to the
 *    previously-focused element if still in the DOM.
 *  - Tab/Shift-Tab cycle is trapped inside the panel.
 */

import { applyWidgetLocale } from './locale';

export interface LinkWarningOptions {
  /**
   * Document that owns the full-viewport decision surface. Frame interceptors
   * use the same-origin top document so the dialog is not clipped by a small
   * message iframe. Omit for ordinary top-frame callers.
   */
  ownerDocument?: Document;
  /** What Mailshade actually knows about the clicked redirect. */
  kind?: 'decoded' | 'opaque' | 'heuristic';
  /** Tracker URL the user clicked (visible verbatim in the dialog). */
  original: string;
  /** Real destination after unwrap. Rendered only for decoded links. */
  real: string;
  /** Optional vendor tag (e.g. 'Mailchimp') — rendered as a pill. */
  vendor?: string;
  /** Localized copy bundle — caller resolves via getMessage / t. */
  copy: LinkWarningCopy;
  /** Open the real (unwrapped) URL. */
  onOpenDirectly: () => void;
  /** Follow the original tracking URL. */
  onOpenOriginal: () => void;
  /** Persist the link's domain. The modal closes only after this succeeds. */
  onWhitelistDomain: () => Promise<void> | void;
  /** Called when modal closes for any reason (backdrop / Escape / Close). */
  onClose: () => void;
}

export interface LinkWarningCopy {
  title: string;
  body: string;
  originalLabel: string;
  realLabel: string;
  openDirectly: string;
  openOriginal: string;
  whitelist: string;
  whitelistError: string;
  cancel: string;
}

export interface LinkWarningHandle {
  /** Programmatic close — equivalent to backdrop click. */
  close: () => void;
}

const STYLE = `
:host { all: initial; }
.backdrop {
  position: fixed; inset: 0; z-index: 2147483647;
  background: rgba(15, 23, 42, 0.55);
  display: flex; align-items: center; justify-content: center;
  box-sizing: border-box; padding: 16px;
  font: 14px / 1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto,
    'Helvetica Neue', Arial, sans-serif;
}
.panel {
  background: #ffffff; color: #0f172a;
  border-radius: 10px;
  box-shadow: 0 18px 50px rgba(15, 23, 42, 0.35);
  width: min(440px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  max-height: calc(100dvh - 32px);
  overflow-y: auto; overscroll-behavior: contain; box-sizing: border-box;
  padding: 20px 22px;
  outline: none;
}
.header { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; }
.icon { font-size: 20px; line-height: 1; }
.title { margin: 0; font-size: 16px; font-weight: 600; }
.vendor {
  margin-inline-start: auto; padding: 2px 8px; border-radius: 999px;
  background: #fee2e2; color: #991b1b; font-size: 12px; font-weight: 600;
}
.body { margin: 0 0 14px; color: #334155; }
.url-block { margin: 0 0 12px; }
.url-label { margin: 0 0 2px; font-size: 12px; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
.url-value {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px; word-break: break-all; background: #f1f5f9;
  border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 8px;
  color: #0f172a;
}
.url-value.real { background: #ecfdf5; border-color: #a7f3d0; color: #065f46; }
.actions { display: flex; gap: 8px; margin: 16px 0 10px; flex-wrap: wrap; }
button {
  font: inherit; padding: 8px 14px; border-radius: 6px; cursor: pointer;
  border: 1px solid transparent;
}
button:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
.btn-primary { background: #2563eb; color: #ffffff; border-color: #2563eb; }
.btn-primary:hover { background: #1d4ed8; }
.btn-secondary { background: #f8fafc; color: #0f172a; border-color: #cbd5e1; }
.btn-secondary:hover { background: #e2e8f0; }
.btn-link {
  background: transparent; color: #2563eb; border-color: transparent;
  padding-inline: 6px; text-decoration: underline;
}
.controls { display: flex; align-items: flex-start; justify-content: flex-end; gap: 16px; }
.cancel {
  flex: 0 0 auto; margin-inline-start: auto;
  background: transparent; color: #64748b; border-color: transparent;
}
.cancel:hover { color: #0f172a; text-decoration: underline; }
.error { margin: 8px 0 0; color: #b91c1c; font-size: 12px; }
button:disabled { cursor: wait; opacity: 0.65; }
/* Shadow DOM cannot read a webmail product's private theme switch. This
   intentionally follows only the browser/OS colour-scheme preference. */
@media (prefers-color-scheme: dark) {
  :host { color-scheme: dark; }
  .backdrop { background: rgba(2, 6, 23, 0.72); }
  .panel { background: #171a1f; color: #f0f2f6; box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55); }
  .vendor { background: #450a0a; color: #fecaca; }
  .body { color: #cbd5e1; }
  .url-label { color: #94a3b8; }
  .url-value { background: #0f172a; border-color: #334155; color: #e2e8f0; }
  .url-value.real { background: #052e16; border-color: #166534; color: #bbf7d0; }
  button:focus-visible { outline-color: #60a5fa; }
  .btn-secondary { background: #1e293b; color: #e2e8f0; border-color: #475569; }
  .btn-secondary:hover { background: #334155; }
  .btn-link { color: #93c5fd; }
  .cancel { color: #94a3b8; }
  .cancel:hover { color: #e2e8f0; }
  .error { color: #fca5a5; }
}
`;

const TITLE_ID = 'mailshade-link-warning-title';

export function openLinkWarningModal(opts: LinkWarningOptions): LinkWarningHandle {
  const ownerDocument = opts.ownerDocument ?? document;
  const host = ownerDocument.createElement('div');
  host.className = 'mailshade-link-warning';
  applyWidgetLocale(host);

  const shadow = host.attachShadow({ mode: 'open' });
  const style = ownerDocument.createElement('style');
  style.textContent = STYLE;
  shadow.appendChild(style);

  const backdrop = ownerDocument.createElement('div');
  backdrop.className = 'backdrop';

  const panel = ownerDocument.createElement('div');
  panel.className = 'panel';
  panel.setAttribute('tabindex', '-1');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', TITLE_ID);

  // Header
  const header = ownerDocument.createElement('div');
  header.className = 'header';
  const icon = ownerDocument.createElement('span');
  icon.className = 'icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = '⚠';
  const title = ownerDocument.createElement('h2');
  title.className = 'title';
  title.id = TITLE_ID;
  title.textContent = opts.copy.title;
  header.appendChild(icon);
  header.appendChild(title);
  if (opts.vendor) {
    const pill = ownerDocument.createElement('span');
    pill.className = 'vendor';
    pill.textContent = opts.vendor;
    header.appendChild(pill);
  }
  panel.appendChild(header);

  // Body
  const body = ownerDocument.createElement('p');
  body.className = 'body';
  body.textContent = opts.copy.body;
  panel.appendChild(body);

  const kind = opts.kind ?? 'decoded';

  // Original URL block
  panel.appendChild(buildUrlBlock(ownerDocument, opts.copy.originalLabel, opts.original, false));
  // Never present the original redirect as a "real destination". For an
  // opaque or heuristic match Mailshade cannot recover a safe direct URL.
  if (kind === 'decoded') {
    panel.appendChild(buildUrlBlock(ownerDocument, opts.copy.realLabel, opts.real, true));
  }

  // Actions
  const actions = ownerDocument.createElement('div');
  actions.className = 'actions';
  const openDirect = makeButton(
    ownerDocument,
    'btn-primary',
    'open-directly',
    opts.copy.openDirectly,
  );
  const openOriginal = makeButton(
    ownerDocument,
    'btn-secondary',
    'open-original',
    opts.copy.openOriginal,
  );
  const whitelistBtn = makeButton(ownerDocument, 'btn-link', 'whitelist', opts.copy.whitelist);
  const cancel = makeButton(
    ownerDocument,
    kind === 'decoded' ? 'cancel' : 'btn-primary',
    'cancel',
    opts.copy.cancel,
  );
  if (kind === 'decoded') {
    actions.appendChild(openDirect);
    actions.appendChild(openOriginal);
  } else {
    // Default focus lands on Cancel for links whose destination cannot be
    // verified. Continuing through the redirect remains an explicit choice.
    actions.appendChild(cancel);
    actions.appendChild(openOriginal);
  }
  actions.appendChild(whitelistBtn);
  panel.appendChild(actions);

  const whitelistError = ownerDocument.createElement('p');
  whitelistError.className = 'error';
  whitelistError.setAttribute('role', 'alert');
  whitelistError.hidden = true;
  whitelistError.textContent = opts.copy.whitelistError;
  panel.appendChild(whitelistError);

  // Bottom row: decoded mode keeps the secondary Cancel action here.
  const controls = ownerDocument.createElement('div');
  controls.className = 'controls';
  if (kind === 'decoded') controls.appendChild(cancel);
  if (controls.childElementCount > 0) panel.appendChild(controls);

  backdrop.appendChild(panel);
  shadow.appendChild(backdrop);

  // Focus / lifecycle
  const previouslyFocused = ownerDocument.activeElement as HTMLElement | null;
  const keyboardTargets: EventTarget[] = ownerDocument.defaultView
    ? [ownerDocument.defaultView, ownerDocument]
    : [ownerDocument];
  let closed = false;

  const close = (): void => {
    if (closed) return;
    closed = true;
    for (const target of keyboardTargets) {
      target.removeEventListener('keydown', onKeyDown as EventListener, true);
      target.removeEventListener('keyup', onKeyUp as EventListener, true);
    }
    host.remove();
    if (previouslyFocused && ownerDocument.contains(previouslyFocused)) {
      try {
        previouslyFocused.focus();
      } catch {
        /* ignore */
      }
    }
    opts.onClose();
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (!host.isConnected) {
      close();
      return;
    }
    // The full-screen decision surface owns keyboard input while open. Handle
    // its small native-control set explicitly, then stop webmail shortcuts at
    // the Window capture boundary before Gmail/Outlook can observe them.
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.key === 'Escape') {
      close();
      return;
    }
    if (ev.key === 'Tab') {
      trapTab(ev, panel, ownerDocument);
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      const ownerWindow = ownerDocument.defaultView;
      const active = ownerWindow
        ? ev
            .composedPath()
            .find(
              (candidate): candidate is HTMLButtonElement =>
                candidate instanceof ownerWindow.HTMLButtonElement,
            )
        : undefined;
      if (active && !active.disabled) {
        active.click();
      }
    }
  };

  const onKeyUp = (ev: KeyboardEvent): void => {
    if (!host.isConnected) {
      close();
      return;
    }
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };

  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) close();
  });
  if (kind === 'decoded') {
    openDirect.addEventListener('click', () => {
      opts.onOpenDirectly();
      close();
    });
  }
  openOriginal.addEventListener('click', () => {
    opts.onOpenOriginal();
    close();
  });
  whitelistBtn.addEventListener('click', () => {
    if (whitelistBtn.disabled) return;
    whitelistBtn.disabled = true;
    whitelistBtn.setAttribute('aria-busy', 'true');
    whitelistError.hidden = true;
    void Promise.resolve()
      .then(() => opts.onWhitelistDomain())
      .then(
        () => close(),
        () => {
          if (closed) return;
          whitelistBtn.disabled = false;
          whitelistBtn.removeAttribute('aria-busy');
          whitelistError.hidden = false;
          whitelistBtn.focus();
        },
      );
  });
  cancel.addEventListener('click', () => {
    close();
  });
  for (const target of keyboardTargets) {
    target.addEventListener('keydown', onKeyDown as EventListener, true);
    target.addEventListener('keyup', onKeyUp as EventListener, true);
  }

  ownerDocument.body.appendChild(host);

  // Move focus into the panel (first focusable element).
  queueMicrotask(() => {
    if (closed) return;
    (kind === 'decoded' ? openDirect : cancel).focus();
  });

  return { close };
}

function buildUrlBlock(
  ownerDocument: Document,
  label: string,
  value: string,
  real: boolean,
): HTMLElement {
  const wrap = ownerDocument.createElement('div');
  wrap.className = 'url-block';
  const lbl = ownerDocument.createElement('p');
  lbl.className = 'url-label';
  lbl.textContent = label;
  const val = ownerDocument.createElement('div');
  val.className = real ? 'url-value real' : 'url-value';
  val.textContent = value;
  wrap.appendChild(lbl);
  wrap.appendChild(val);
  return wrap;
}

function makeButton(
  ownerDocument: Document,
  variant: string,
  action: string,
  text: string,
): HTMLButtonElement {
  const btn = ownerDocument.createElement('button');
  btn.type = 'button';
  btn.className = variant;
  btn.dataset.action = action;
  btn.textContent = text;
  return btn;
}

function trapTab(ev: KeyboardEvent, panel: HTMLElement, ownerDocument: Document): void {
  const focusables = Array.from(
    panel.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => !el.hasAttribute('disabled'));
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (!first || !last) return;
  const active =
    panel.getRootNode() instanceof ShadowRoot
      ? (panel.getRootNode() as ShadowRoot).activeElement
      : ownerDocument.activeElement;
  if (ev.shiftKey && active === first) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && active === last) {
    ev.preventDefault();
    first.focus();
  }
}
