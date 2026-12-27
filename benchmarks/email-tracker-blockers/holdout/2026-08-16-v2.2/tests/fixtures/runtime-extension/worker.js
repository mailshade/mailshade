globalThis.HOLDOUT_RUNTIME_SELFTEST = 'runtime-ready-v2';
chrome.runtime.onInstalled.addListener(() => {});
chrome.runtime.onStartup.addListener(() => {});
chrome.runtime.onMessage.addListener((_message, _sender, sendResponse) => {
  sendResponse({ ready: globalThis.HOLDOUT_RUNTIME_SELFTEST });
  return false;
});
setInterval(() => { globalThis.HOLDOUT_RUNTIME_SELFTEST = 'runtime-ready-v2'; }, 1000);
