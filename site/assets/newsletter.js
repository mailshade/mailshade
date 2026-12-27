/* global document, IntersectionObserver, MutationObserver, window */
// Mailshade landing — newsletter signup.
//
// EmailOctopus owns the embedded form submit flow, including reCAPTCHA.
// This tiny script mirrors the provider-rendered success/error messages
// into our existing ARIA live region so screen-reader users get state
// changes without us taking over the provider contract. The heavy
// provider bundle is loaded lazily when the section approaches the
// viewport so it does not penalize first-load Lighthouse scores.
//
// Contract:
//   - The embed host has id="newsletter-form"
//   - The host carries data-emailoctopus-src and data-emailoctopus-form-id
//   - EmailOctopus injects .emailoctopus-success-message / -error-message
//   - #newsletter-status is role=status, aria-live=polite

(function () {
  'use strict';

  var host = document.getElementById('newsletter-form');
  var status = document.getElementById('newsletter-status');
  if (!host || !status) return;

  var lastMessage = '';
  var embedLoaded = false;

  function loadEmbed() {
    var src = host.getAttribute('data-emailoctopus-src');
    var formId = host.getAttribute('data-emailoctopus-form-id');
    if (embedLoaded || !src || !formId) return;
    embedLoaded = true;

    var script = document.createElement('script');
    script.async = true;
    script.src = src;
    script.setAttribute('data-form', formId);
    host.appendChild(script);
  }

  function text(selector) {
    var node = host.querySelector(selector);
    return node && node.textContent ? node.textContent.trim() : '';
  }

  function syncStatus() {
    var message = text('.emailoctopus-success-message') || text('.emailoctopus-error-message');
    if (!message || message === lastMessage) return;
    lastMessage = message;
    status.textContent = message;
  }

  document.addEventListener('emailoctopus:form.success', syncStatus);
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(syncStatus).observe(host, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  if (typeof IntersectionObserver !== 'undefined') {
    var observer = new IntersectionObserver(function (entries) {
      if (!entries.some(function (entry) { return entry.isIntersecting; })) return;
      observer.disconnect();
      loadEmbed();
    }, { rootMargin: '600px 0px' });
    observer.observe(host);
  } else {
    window.addEventListener('scroll', loadEmbed, { once: true, passive: true });
    window.addEventListener('focusin', loadEmbed, { once: true });
    window.addEventListener('pointerdown', loadEmbed, { once: true });
  }
})();
