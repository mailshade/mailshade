/* global document, navigator, URLSearchParams, window */

(function () {
  var MAX_ATTEMPTS = 12;
  // Leave room for checkout and final validation within the 10/minute limit.
  var RETRY_MS = 7500;
  var EXTENSION_TIMEOUT_MS = 3500;
  // Activation and license validation each have a 15-second network deadline.
  var EXTENSION_OPERATION_TIMEOUT_MS = 35000;

  var statusEl = document.getElementById('activation-status');
  var statusPanel = document.getElementById('activation-panel');
  var manualEl = document.getElementById('manual-activation');
  var keyEl = document.getElementById('license-key-display');
  var copyBtn = document.getElementById('copy-license-key');

  var licenseKey = '';

  function setStatus(text, state) {
    if (statusEl) statusEl.textContent = text;
    if (statusPanel) statusPanel.setAttribute('data-state', state || 'idle');
  }

  function showManual(key) {
    licenseKey = key || licenseKey;
    if (keyEl && licenseKey) {
      keyEl.textContent = licenseKey;
      keyEl.hidden = false;
    }
    if (copyBtn) copyBtn.hidden = !licenseKey;
    if (manualEl) manualEl.hidden = false;
  }

  function sleep(ms) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, ms);
    });
  }

  function activateInExtension(checkoutId) {
    if (!checkoutId) return Promise.resolve({ ok: false, error: 'missing-checkout-id' });
    var requestId =
      window.crypto && typeof window.crypto.randomUUID === 'function'
        ? window.crypto.randomUUID()
        : String(Date.now()) + '-' + Math.random().toString(16).slice(2);

    return new Promise(function (resolve) {
      var done = false;
      var timer = window.setTimeout(function () {
        finish({ ok: false, error: 'extension-not-detected' });
      }, EXTENSION_TIMEOUT_MS);

      function finish(result) {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve(result);
      }

      function onMessage(event) {
        if (event.source !== window || event.origin !== window.location.origin) return;
        var data = event.data || {};
        if (
          data.source !== 'mailshade-extension' ||
          (data.type !== 'mailshade:auto-activate-result' &&
            data.type !== 'mailshade:auto-activate-started') ||
          data.requestId !== requestId
        ) {
          return;
        }
        if (data.type === 'mailshade:auto-activate-started') {
          window.clearTimeout(timer);
          timer = window.setTimeout(function () {
            finish({ ok: false, error: 'activation-pending' });
          }, EXTENSION_OPERATION_TIMEOUT_MS);
          return;
        }
        finish(data);
      }

      window.addEventListener('message', onMessage);
      window.postMessage(
        {
          source: 'mailshade-success',
          type: 'mailshade:auto-activate',
          requestId: requestId,
          checkoutId: checkoutId,
        },
        window.location.origin,
      );
    });
  }

  async function main() {
    var checkoutId = new URLSearchParams(window.location.search).get('checkout_id');
    if (!checkoutId) {
      setStatus(
        'Purchase complete. Check your inbox for your payment receipt and license key.',
        'manual',
      );
      showManual();
      return;
    }

    setStatus('Finishing checkout. Waiting for the license key...', 'waiting');
    try {
      for (var attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        setStatus('Payment is confirmed. Activating Mailshade Pro...', 'activating');
        var activation = await activateInExtension(checkoutId);
        if (activation && activation.ok) {
          setStatus('Mailshade Pro is active in your browser.', 'active');
          return;
        }
        if (activation && activation.error === 'extension-not-detected') {
          setStatus('Looking for the Mailshade extension...', 'waiting');
        } else {
          setStatus('Payment is confirmed. Waiting for the license key...', 'waiting');
        }
        await sleep(RETRY_MS);
      }
      throw new Error('activation-not-ready');
    } catch {
      setStatus(
        'We could not finish auto-activation yet. Check your inbox for your license key.',
        'manual',
      );
      showManual();
    }
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', async function () {
      if (!licenseKey || !navigator.clipboard) return;
      await navigator.clipboard.writeText(licenseKey);
      copyBtn.textContent = 'Copied';
      window.setTimeout(function () {
        copyBtn.textContent = 'Copy key';
      }, 1500);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', main, { once: true });
  } else {
    void main();
  }
})();
