/* global structuredClone */

import { sha256, stableJson } from './common.mjs';

export const FIXTURE_PROTOCOL_VERSION = 'webmail-dom-v1';
export const LOCKED_SETTLE_MS = 1_500;

export async function detectionAfterLockedSettle({
  baseline,
  readFingerprint,
  wait,
  settleMs = LOCKED_SETTLE_MS,
}) {
  if (settleMs !== LOCKED_SETTLE_MS) {
    throw new Error(`Detection settle time must equal locked ${LOCKED_SETTLE_MS} ms`);
  }
  await wait(settleMs);
  return (await readFingerprint()) !== baseline;
}

const CLIENT_FIXTURES = {
  gmail: {
    probeContainerSelector: '[data-benchmark-probe-root]',
    html: '<!doctype html><main role="main"><article class="h7" data-message-id="benchmark-message"><h3 class="iw"><span class="gD" email="sender@example.invalid">Benchmark sender</span></h3><div class="ii gt" data-benchmark-probe-root>Controlled Gmail message fixture</div></article></main>',
  },
  outlook: outlookFixture('Controlled Outlook message fixture'),
  microsoft365: outlookFixture('Controlled Microsoft 365 message fixture'),
  superhuman: {
    probeContainerSelector: '[data-benchmark-probe-root]',
    html: '<!doctype html><main role="main"><div role="grid"><article role="article" data-testid="conversation" data-message-id="benchmark-message" data-benchmark-probe-root>Controlled Superhuman message fixture</article></div></main>',
  },
  yahoo: {
    probeContainerSelector: '[data-benchmark-probe-root]',
    html: '<!doctype html><main role="main"><article data-test-id="message-view" data-test-expanded="true" data-message-id="benchmark-message"><div data-test-id="message-header">Benchmark sender</div><div data-test-id="message-view-body"><div data-test-id="message-view-body-content" data-benchmark-probe-root>Controlled Yahoo message fixture</div></div></article></main>',
  },
  protonmail: {
    probeContainerSelector: '[data-benchmark-probe-root]',
    html: '<!doctype html><main role="main"><article data-shortcut-target="message-container" data-expanded="true" data-message-id="benchmark-message"><a data-testid="recipients:sender" href="mailto:sender@example.invalid">Benchmark sender</a><div data-testid="message-view" data-benchmark-probe-root>Controlled Proton Mail message fixture</div></article></main>',
  },
};

export function fixtureForClient(clientId) {
  const fixture = CLIENT_FIXTURES[clientId];
  if (!fixture) throw new Error(`No ${FIXTURE_PROTOCOL_VERSION} fixture for ${clientId}`);
  return structuredClone(fixture);
}

export function fixtureSha256ForClient(clientId) {
  return sha256(stableJson(fixtureForClient(clientId)));
}

function outlookFixture(label) {
  return {
    probeContainerSelector: '[data-benchmark-probe-root]',
    html: `<!doctype html><main role="main"><div id="ConversationReadingPaneContainer"><div id="focused"><article class="SlLx9" data-message-id="benchmark-message"><div class="t9ThB">Benchmark sender</div><div class="GNqVo" id="UniqueMessageBody-benchmark" aria-label="Message body" data-benchmark-probe-root>${label}</div></article></div></div></main>`,
  };
}
