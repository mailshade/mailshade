import { describe, expect, it } from 'vitest';

import {
  classifyImageDelivery,
  classifyUnknownPixel,
  looksLikeHighConfidencePixelUrl,
} from '../pixelClassifier';

const PAGE_URL = 'https://mail.google.com/mail/u/0/#inbox/message';

function classify(
  renderedUrl: string,
  presentation: { width?: number; height?: number; hidden?: boolean } = {
    width: 1,
    height: 1,
  },
) {
  return classifyUnknownPixel({
    renderedUrl,
    pageUrl: PAGE_URL,
    presentation: {
      ...presentation,
      hidden: presentation.hidden ?? false,
    },
  });
}

describe('classifyUnknownPixel', () => {
  it.each([
    ['explicit 1x1', 'https://img.example/open.gif?recipient=person-42', { width: 1, height: 1 }],
    [
      'hidden 2x2',
      'https://img.example/pixel.png?campaign_id=campaign-7',
      { width: 2, height: 2, hidden: true },
    ],
  ])(
    'accepts a direct %s only with independent URL and presentation signals',
    (_label, url, presentation) => {
      expect(classify(url, presentation)).toMatchObject({
        classificationUrl: url,
        delivery: 'direct',
        highConfidenceUrl: true,
        tinyOrHidden: true,
        neutralizationEligible: true,
      });
    },
  );

  it('rejects the exact same tracker-shaped URL when the image is large', () => {
    const url = 'https://img.example/open.gif?recipient=person-42';
    expect(classify(url, { width: 320, height: 180 })).toMatchObject({
      highConfidenceUrl: true,
      tinyOrHidden: false,
      neutralizationEligible: false,
    });
  });

  it.each([
    ['layout spacer', 'https://cdn.example/assets/layout-spacer.gif'],
    ['opening-hours art', 'https://cdn.example/assets/opening-hours.png?id=person-42'],
    ['pixelart sprite', 'https://cdn.example/assets/pixelart.png?id=person-42'],
  ])('does not act on a tiny benign %s', (_label, url) => {
    expect(classify(url)).toMatchObject({
      highConfidenceUrl: false,
      tinyOrHidden: true,
      neutralizationEligible: false,
    });
  });

  it('keeps a large open-source logo even though its path resembles an open endpoint', () => {
    expect(
      classify('https://cdn.example/assets/open-source-logo.png?id=person-42', {
        width: 640,
        height: 320,
      }),
    ).toMatchObject({
      highConfidenceUrl: true,
      tinyOrHidden: false,
      neutralizationEligible: false,
    });
  });

  it.each([
    'https://img.example/open.gif?id=',
    'https://img.example/open.gif?uid=%20%20',
    'https://img.example/open.gif?utm_campaign=newsletter',
  ])('requires a non-empty recipient or campaign identifier: %s', (url) => {
    expect(looksLikeHighConfidencePixelUrl(url)).toBe(false);
    expect(classify(url).neutralizationEligible).toBe(false);
  });

  it.each([
    ['same-origin', 'https://mail.google.com/open.gif?id=person-42', 'provider-proxy'],
    ['data', 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'unknown'],
    ['blob', 'blob:https://mail.google.com/0a1b2c3d', 'unknown'],
    ['cid', 'cid:message-image@example.test', 'unknown'],
  ])('never neutralizes %s images', (_label, url, delivery) => {
    expect(classify(url)).toMatchObject({
      delivery,
      neutralizationEligible: false,
    });
  });

  it('classifies the embedded tracker URL from a real Gmail proxy but keeps it detection-only', () => {
    const renderedUrl =
      'https://ci3.googleusercontent.com/proxy/cache-key#https%3A%2F%2Fimg.example%2Fopen.gif%3Frecipient%3Dperson-42';
    expect(classify(renderedUrl)).toMatchObject({
      classificationUrl: 'https://img.example/open.gif?recipient=person-42',
      delivery: 'gmail-proxy',
      highConfidenceUrl: true,
      tinyOrHidden: true,
      neutralizationEligible: false,
    });
  });

  it.each([
    [
      'lookalike suffix',
      'https://googleusercontent.com.evil.example/proxy/cache#https://img.example/open.gif?id=person-42',
      'direct',
    ],
    [
      'userinfo authority',
      'https://googleusercontent.com@evil.example/proxy/cache#https://img.example/open.gif?id=person-42',
      'direct',
    ],
    [
      'embedded userinfo URL',
      'https://ci3.googleusercontent.com/proxy/cache#https://person@img.example/open.gif?id=person-42',
      'provider-proxy',
    ],
  ])('does not trust a Gmail proxy %s', (_label, url, delivery) => {
    const result = classify(url);
    expect(result.delivery).toBe(delivery);
    expect(result.neutralizationEligible).toBe(false);
  });

  it.each([
    'https://res.cdn.office.net/open.gif?id=person-42',
    'https://outlook.com/open.gif?id=person-42',
    'https://assets.microsoft.com/open.gif?id=person-42',
    'https://proxy.proton.me/open.gif?id=person-42',
    'https://mail.protonmail.ch/open.gif?id=person-42',
    'https://img.yahoo.com/open.gif?id=person-42',
    'https://img.yahoodns.net/open.gif?id=person-42',
  ])('keeps provider-delivered images detection-only: %s', (url) => {
    expect(classify(url)).toMatchObject({
      delivery: 'provider-proxy',
      highConfidenceUrl: true,
      tinyOrHidden: true,
      neutralizationEligible: false,
    });
  });
});

describe('classifyImageDelivery', () => {
  it('treats a normal external HTTPS origin as directly delivered', () => {
    expect(classifyImageDelivery('https://img.example/open.gif?id=42', PAGE_URL)).toBe('direct');
  });
});
