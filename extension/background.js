// Obexis service worker. Its only job is opening (or focusing) the Obexis
// window. All capturing happens inside that window and stops when it closes,
// so nothing of Obexis runs on any site while the window is closed.

const APP_URL = chrome.runtime.getURL("app.html");

async function openObexis() {
  const [existing] = await chrome.tabs.query({ url: APP_URL });
  if (existing) {
    await chrome.windows.update(existing.windowId, { focused: true });
    await chrome.tabs.update(existing.id, { active: true });
    return;
  }
  const { windowBounds } = await chrome.storage.local.get("windowBounds");
  const bounds = windowBounds ?? { width: 1280, height: 800 };
  await chrome.windows.create({ url: APP_URL, type: "popup", ...bounds });
}

chrome.action.onClicked.addListener(() => { openObexis(); });

chrome.runtime.onInstalled.addListener((details) => {
  chrome.action.setBadgeText({ text: "" });
  if (details.reason === "install") openObexis();
});

// A stale "REC" badge can survive if Chrome quit while the window was open.
chrome.runtime.onStartup.addListener(() => {
  chrome.action.setBadgeText({ text: "" });
});
