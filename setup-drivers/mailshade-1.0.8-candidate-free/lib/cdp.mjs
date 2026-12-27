const DEFAULT_TIMEOUT_MS = 15_000;

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function remoteError(details) {
  const description = details?.exception?.description;
  const text = details?.text;
  return description || text || 'unknown Runtime.evaluate exception';
}

function validateWebSocketUrl(raw) {
  const value = new URL(raw);
  if (value.protocol !== 'ws:' || value.hostname !== '127.0.0.1' || !value.port) {
    throw new Error('CDP advertised a non-loopback WebSocket endpoint');
  }
  if (value.username || value.password || value.hash) {
    throw new Error('CDP WebSocket endpoint contains forbidden URL components');
  }
  return value.href;
}

export class CdpConnection {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    socket.addEventListener('message', (event) => this.#onMessage(event));
    socket.addEventListener('close', () => this.#onClose('CDP WebSocket closed'));
    socket.addEventListener('error', () => this.#onClose('CDP WebSocket failed'));
  }

  static async connect(endpoint) {
    if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint)) {
      throw new Error('CDP endpoint must be loopback-only');
    }
    const response = await fetch(`${endpoint}/json/version`, {
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`CDP version endpoint returned HTTP ${response.status}`);
    const version = await response.json();
    const socket = new WebSocket(validateWebSocketUrl(version.webSocketDebuggerUrl));
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('CDP WebSocket open timed out')), 5_000);
      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timeout);
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        'error',
        () => {
          clearTimeout(timeout);
          reject(new Error('CDP WebSocket open failed'));
        },
        { once: true },
      );
    });
    return new CdpConnection(socket);
  }

  async send(method, params = {}, sessionId = undefined, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (this.closed) throw new Error('CDP connection is closed');
    const id = this.nextId++;
    const message = { id, method, params };
    if (sessionId !== undefined) message.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { method, reject, resolve, timeout });
      this.socket.send(JSON.stringify(message));
    });
  }

  async evaluate(sessionId, expression, { userGesture = false } = {}) {
    const response = await this.send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture,
      },
      sessionId,
    );
    if (response.exceptionDetails) throw new Error(remoteError(response.exceptionDetails));
    if (!response.result || response.result.subtype === 'error') {
      throw new Error('Runtime.evaluate did not return a value');
    }
    return response.result.value;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.socket.close();
    this.#rejectPending('CDP connection closed by setup driver');
  }

  async #onMessage(event) {
    let text;
    if (typeof event.data === 'string') text = event.data;
    else if (event.data instanceof ArrayBuffer) text = Buffer.from(event.data).toString('utf8');
    else if (typeof event.data?.text === 'function') text = await event.data.text();
    else return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      this.#onClose('CDP returned invalid JSON');
      return;
    }
    if (!Number.isInteger(message.id)) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timeout);
    if (message.error) {
      pending.reject(new Error(`CDP ${pending.method} failed: ${message.error.message}`));
    } else {
      pending.resolve(message.result || {});
    }
  }

  #onClose(message) {
    if (this.closed) return;
    this.closed = true;
    this.#rejectPending(message);
  }

  #rejectPending(message) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(new Error(message));
    }
    this.pending.clear();
  }
}

export async function createPage(cdp, url) {
  const created = await cdp.send('Target.createTarget', { url });
  if (typeof created.targetId !== 'string') throw new Error('CDP did not create a page target');
  const attached = await cdp.send('Target.attachToTarget', {
    targetId: created.targetId,
    flatten: true,
  });
  if (typeof attached.sessionId !== 'string') throw new Error('CDP did not attach to page target');
  await cdp.send('Runtime.enable', {}, attached.sessionId);
  await cdp.send('Page.enable', {}, attached.sessionId);
  await pollValue(
    cdp,
    attached.sessionId,
    "document.readyState !== 'loading' ? document.readyState : null",
    { timeoutMs: 15_000 },
  );
  return { targetId: created.targetId, sessionId: attached.sessionId };
}

export async function closePage(cdp, page) {
  if (!page?.targetId) return;
  await cdp.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
}

export async function pollValue(
  cdp,
  sessionId,
  expression,
  { timeoutMs = 10_000, intervalMs = 100 } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await cdp.evaluate(sessionId, expression);
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  if (lastError) throw new Error(`page polling timed out: ${lastError.message}`);
  throw new Error('page polling timed out');
}

export async function discoverExtensionId(cdp, expectedVersion) {
  const page = await createPage(cdp, 'chrome://extensions/');
  try {
    const items = await pollValue(
      cdp,
      page.sessionId,
      `(() => {
        const found = [];
        const visit = (root) => {
          for (const element of root.querySelectorAll('*')) {
            if (element.localName === 'extensions-item') {
              const data = element.data || {};
              found.push({
                id: String(data.id || element.id || element.getAttribute('id') || ''),
                name: String(data.name || ''),
                version: String(data.version || ''),
                state: data.state
              });
            }
            if (element.shadowRoot) visit(element.shadowRoot);
          }
        };
        visit(document);
        return found.length ? found : null;
      })()`,
      { timeoutMs: 15_000 },
    );
    const byId = new Map();
    for (const item of items) {
      if (/^[a-p]{32}$/.test(item.id)) byId.set(item.id, item);
    }
    const matches = [...byId.values()].filter((item) => item.version === expectedVersion);
    if (matches.length !== 1) {
      throw new Error(
        `Expected one enabled extension at version ${expectedVersion}, observed ${matches.length}`,
      );
    }
    return matches[0].id;
  } finally {
    await closePage(cdp, page);
  }
}

export async function clickTestId(cdp, sessionId, testId) {
  const selector = `[data-testid=${JSON.stringify(testId)}]`;
  const point = await pollValue(
    cdp,
    sessionId,
    `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element || element.disabled) return null;
      element.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
    { timeoutMs: 15_000 },
  );
  await cdp.send(
    'Input.dispatchMouseEvent',
    { type: 'mouseMoved', x: point.x, y: point.y },
    sessionId,
  );
  await cdp.send(
    'Input.dispatchMouseEvent',
    { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 },
    sessionId,
  );
  await cdp.send(
    'Input.dispatchMouseEvent',
    { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 },
    sessionId,
  );
}

export async function ensureCheckboxChecked(cdp, sessionId, testId) {
  const selector = `[data-testid=${JSON.stringify(testId)}]`;
  const checked = await pollValue(
    cdp,
    sessionId,
    `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      return element ? { checked: element.checked === true } : null;
    })()`,
    { timeoutMs: 15_000 },
  );
  if (!checked.checked) await clickTestId(cdp, sessionId, testId);
  await pollValue(
    cdp,
    sessionId,
    `document.querySelector(${JSON.stringify(selector)})?.checked === true`,
    { timeoutMs: 5_000 },
  );
}

export async function observeBackgroundTarget(cdp, extensionId, pageSessionId, nonce) {
  const prefix = `chrome-extension://${extensionId}/`;
  const find = async () => {
    const { targetInfos = [] } = await cdp.send('Target.getTargets');
    return targetInfos
      .filter(
        (target) =>
          ['background_page', 'service_worker'].includes(target.type) &&
          typeof target.url === 'string' &&
          target.url.startsWith(prefix),
      )
      .sort((left, right) => left.url.localeCompare(right.url))[0];
  };
  let target = await find();
  if (target) return target.url;
  await cdp
    .evaluate(
      pageSessionId,
      `(async () => {
        try {
          await chrome.runtime.sendMessage({
            type: '__external_setup_readiness_probe_v1__',
            nonce: ${JSON.stringify(nonce)}
          });
        } catch {}
        return true;
      })()`,
    )
    .catch(() => {});
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    target = await find();
    if (target) return target.url;
    await delay(50);
  }
  throw new Error('Extension worker/background target was not observed');
}
