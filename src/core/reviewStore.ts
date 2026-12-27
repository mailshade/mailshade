/** Fixed production identity and direct Chrome Web Store review URL. */

export const MAILSHADE_CWS_ITEM_ID = 'opdjbaphkkfkngiaafcdaommanebfamn';
export const MAILSHADE_CWS_REVIEW_URL = `https://chromewebstore.google.com/detail/${MAILSHADE_CWS_ITEM_ID}/reviews`;

/** Open the review page from the persistent background context. */
export async function openMailshadeReviewPage(): Promise<void> {
  await browser.tabs.create({ url: MAILSHADE_CWS_REVIEW_URL });
}
