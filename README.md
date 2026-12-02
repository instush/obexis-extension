# Obexis

A Chrome extension for digging into network traffic, Wireshark style, scoped to the tabs you care about. Group tabs, popups and windows, and see each one's requests side by side, in a window of its own.

Just the extension: no app to install, and it works on macOS, Windows, Linux and ChromeOS.

## Install

Until Obexis is on the Chrome Web Store:

1. Download this repository (green **Code** button → **Download ZIP**) and unzip it, or download `obexis-x.y.z.zip` from the latest release and unzip that.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder (or the unzipped release folder).
4. Pin Obexis to the toolbar (puzzle-piece menu → pin) and click its icon, or press **Alt+Shift+O**.

## Using it

- **The Obexis window** opens from the toolbar icon. Capturing happens only while it's open; close it and the extension does nothing at all.
- **Tabs & Windows** lists every Chrome window, tab and popup. Filter by domain (type, or click a domain chip), tick tabs or a whole window, and click **New Group…**.
- **Groups** show one column per tab, popup or window, each listing its requests by name as Chrome DevTools does.
  - Click a request to see **Headers**, **Payload** and **Timing**.
  - Right-click a request to copy its URL or a cURL command.
  - Each group has its own filter field and resource-type filter (All, Fetch/XHR, JS…).
- **Auto-add** (off by default, per group, in the group's ⋯ menu): popups and new tabs opened from a group member, for example OAuth popups, join the group automatically from their first request.
- **Capture starts when a tab joins a group.** **Reload Tab** in an empty column captures the page from the start.
- **Sites with a service worker** (many web apps, such as App Store Connect) send most of their requests from it, and Chrome reports those with no tab, so the site's column stays mostly empty. To see them, add **Background requests** (under "Without a tab" in Tabs & Windows) to the group; it shows every tab-less request.
- **Pop out on top** (the pin button) moves a group's columns into a small window that stays above all other apps. It uses Chrome's Picture-in-Picture: one at a time, and it closes with the Obexis window.
- **Record** and **Full details** are switches at the bottom of the sidebar:
  - **Full details on:** URL, method, status, all request and response headers (including cookies), request body, remote IP, cache, timing, redirects and errors. Response bodies aren't available to extensions.
  - **Full details off:** Chrome isn't asked for headers or bodies at all. You get the General section and Timing.
- **Payloads are decoded when you open them:** Base64, gzip/zlib and JSON are recognized, and other binary data gets a hex preview.

## Keeping the browser light

- The extension asks Chrome for requests from exactly the open tabs and windows in your groups. Chrome never calls it for any other tab.
- With the Obexis window closed, the extension registers no listeners and its background script sleeps. It wakes only when you click its icon.
- Nothing leaves your computer. See [PRIVACY.md](PRIVACY.md).

## Development

There's no build step: `extension/` is the extension, plain JavaScript modules, HTML and CSS.

- Load it with **Load unpacked** → `extension/`. After editing, close and reopen the Obexis window. Changes to `background.js` or `manifest.json` need ↻ in `chrome://extensions`.
- `node scripts/dev/test-chrome.mjs <tmp profile> 47990` starts a throwaway Chrome with the extension and a control API for scripted tests and screenshots (see [CLAUDE.md](CLAUDE.md)).
- `scripts/package.sh` zips `extension/` into `dist/obexis-<version>.zip` for the Chrome Web Store.
- `swift scripts/make-icons.swift` (macOS) re-renders the icons.
