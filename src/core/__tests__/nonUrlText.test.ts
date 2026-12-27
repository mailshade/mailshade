import { describe, expect, it } from 'vitest';

import { canonicalNonUrlText } from '../nonUrlText';

describe('canonicalNonUrlText', () => {
  it('keeps an ordinary bounded label without rewriting it', () => {
    expect(canonicalNonUrlText('  Campaign 100%25 ready  ', 64)).toBe('Campaign 100%25 ready');
  });

  it.each([
    'https://private.example/secret?token=x',
    'https%3A%2F%2Fprivate.example%2Fsecret%3Ftoken%3Dx',
    'https%253A%252F%252Fprivate.example%252Fsecret%253Ftoken%253Dx',
    'https%25253A%25252F%25252Fprivate.example%25252Fsecret%25253Ftoken%25253Dx',
    'Sender https%253A%252F%252Fprivate.example%252Fsecret%253Ftoken%253Dx suffix',
    'prefix-https%25253A%25252F%25252Fprivate.example%25252Fsecret%25253Ftoken%25253Dx-suffix',
  ])('rejects a URL exposed after bounded repeated decoding: %s', (value) => {
    expect(canonicalNonUrlText(value, 512)).toBeUndefined();
  });

  it.each(['Campaign%20name%', 'Campaign%20name%2', 'Campaign%00name'])(
    'fails closed for undecodable or unsafe mixed percent encoding: %s',
    (value) => {
      expect(canonicalNonUrlText(value, 64)).toBeUndefined();
    },
  );

  it('rejects encoding deeper than the fixed inspection budget', () => {
    expect(canonicalNonUrlText('safe%25252525label', 64)).toBeUndefined();
  });

  it('supports an explicit empty display-name contract only', () => {
    expect(canonicalNonUrlText('   ', 64)).toBeUndefined();
    expect(canonicalNonUrlText('   ', 64, true)).toBe('');
  });
});
