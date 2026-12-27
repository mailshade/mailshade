import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAILSHADE_CWS_ITEM_ID,
  MAILSHADE_CWS_REVIEW_URL,
  openMailshadeReviewPage,
} from '../reviewStore';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Mailshade Chrome Web Store review page', () => {
  it('uses the fixed production item and opens its direct reviews route', async () => {
    const create = vi.fn(async () => ({}));
    vi.stubGlobal('browser', { tabs: { create } });

    expect(MAILSHADE_CWS_ITEM_ID).toBe('opdjbaphkkfkngiaafcdaommanebfamn');
    expect(MAILSHADE_CWS_REVIEW_URL).toBe(
      'https://chromewebstore.google.com/detail/opdjbaphkkfkngiaafcdaommanebfamn/reviews',
    );
    await openMailshadeReviewPage();
    expect(create).toHaveBeenCalledWith({ url: MAILSHADE_CWS_REVIEW_URL });
  });
});
