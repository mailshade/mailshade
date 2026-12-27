/* global structuredClone */

import assert from 'node:assert/strict';
import test from 'node:test';
import { assertMailshadeRuntimeRuleShape } from '../drivers/mailshade-1.0.8-candidate-free.mjs';
import { detectionAfterLockedSettle, LOCKED_SETTLE_MS } from '../lib/webmail-fixtures.mjs';

function productionRuleFixture() {
  const template = {
    id: 1,
    priority: 1,
    action: { type: 'block' },
    condition: {
      urlFilter: '||list-manage.com/track/open.php^',
      isUrlFilterCaseSensitive: true,
      resourceTypes: ['image', 'ping'],
    },
  };
  return {
    template,
    direct: {
      id: 10_001,
      priority: 1,
      action: { type: 'block' },
      condition: {
        urlFilter: template.condition.urlFilter,
        isUrlFilterCaseSensitive: true,
        resourceTypes: ['image', 'ping'],
        initiatorDomains: ['mail.google.com', 'outlook.live.com'],
      },
    },
    proxy: {
      id: 15_001,
      priority: 1,
      action: { type: 'block' },
      condition: {
        regexFilter: '^https?://[^#]+#https?://[^/]*list-manage\\.com/track/open\\.php(?:[/?#]|$)',
        isUrlFilterCaseSensitive: true,
        requestDomains: ['googleusercontent.com'],
        resourceTypes: ['image'],
        initiatorDomains: ['mail.google.com'],
      },
    },
    expectedInitiators: ['mail.google.com', 'outlook.live.com'],
    expectsProxy: true,
  };
}

test('Mailshade setup accepts the production proxy shape with host scope in requestDomains', () => {
  const fixture = productionRuleFixture();
  assert.doesNotThrow(() => assertMailshadeRuntimeRuleShape(fixture));
  assert.equal(fixture.proxy.condition.regexFilter.includes('googleusercontent'), false);
});

test('Mailshade setup rejects a proxy without exact host/resource/case/initiator scope', () => {
  for (const mutate of [
    (rule) => {
      rule.condition.requestDomains = ['example.test'];
    },
    (rule) => {
      rule.condition.resourceTypes = ['image', 'ping'];
    },
    (rule) => {
      rule.condition.isUrlFilterCaseSensitive = false;
    },
    (rule) => {
      rule.condition.initiatorDomains = ['mail.google.com', 'outlook.live.com'];
    },
  ]) {
    const fixture = structuredClone(productionRuleFixture());
    mutate(fixture.proxy);
    assert.throws(
      () => assertMailshadeRuntimeRuleShape(fixture),
      /Runtime Gmail proxy rule does not match packaged template 1/,
    );
  }
});

test('locked settle timing observes a delayed detector that a 250 ms sample misses', async () => {
  const detectorDelayMs = 500;
  let elapsedMs = 0;
  const baseline = 'before';
  const readFingerprint = async () => (elapsedMs >= detectorDelayMs ? 'after' : baseline);
  const wait = async (milliseconds) => {
    elapsedMs += milliseconds;
  };

  await wait(250);
  assert.equal((await readFingerprint()) !== baseline, false);

  elapsedMs = 0;
  assert.equal(await detectionAfterLockedSettle({ baseline, readFingerprint, wait }), true);
  assert.equal(elapsedMs, LOCKED_SETTLE_MS);
  await assert.rejects(
    detectionAfterLockedSettle({ baseline, readFingerprint, wait, settleMs: 250 }),
    /must equal locked 1500 ms/,
  );
});
