# Obexis (extension): notes for Claude

Obexis is a Chrome MV3 extension. Its toolbar button opens the **Obexis window** (`app.html` in a popup-type window). There the user groups tabs, popups and windows and sees one column of requests per member, like Chrome DevTools' Network panel. It's the extension-only successor of the macOS app in `instush/obexis` (local folder `../obexis`), which keeps working until this one replaces it.

## Map

| Area | Files |
|---|---|
| Manifest; service worker that only opens/focuses the window | `extension/manifest.json`, `extension/background.js` |
| State: windows/tabs, groups and settings (`chrome.storage.local`), follow-new-popups, `watchConfig()` | `extension/js/store.js` |
| `webRequest` registration per watched tab/window, dedupe, popup first-request catcher | `extension/js/capture.js` |
| Request model, request names, resource kinds, cURL | `extension/js/traffic.js` |
| Entry point, view switching, render scheduling | `extension/js/main.js` |
| Views: sidebar, Tabs & Windows (also the Add-tabs picker), group columns + virtual list + floating window, request details, payload decoding, DOM helpers | `extension/js/ui/` |
| Styles (light and dark, orange accent) | `extension/css/app.css` |
| Packaging, icons, test tool | `scripts/package.sh`, `scripts/make-icons.swift`, `scripts/dev/test-chrome.mjs` |

## Ground rules

- **Capture lives in the Obexis window, never in the service worker.** Listeners exist only while the window is open, and only for open tabs/windows in groups (Chrome filters by `tabId`/`windowId`). Full details off means no header/body listeners at all.
- **The user's real Chrome is off-limits for testing.** Use the throwaway Chrome below.
- **Commit, push and publish only when the user asks.** Before any push, scan the diff for emails, home-folder paths, tokens and passwords.
- **Saved groups must keep loading:** new group fields get defaults in `normalizeGroup()` (store.js).
- **No remote code (MV3):** no CDNs, no `eval`. Everything is in `extension/`.
- **DOM gotcha:** `replaceChildren()`/`append()` print `null` as the text "null". `h()` skips nulls; when calling those directly, filter first.

## Testing (throwaway Chrome)

```bash
node scripts/dev/test-chrome.mjs <tmp profile dir> 47990 &      # loads extension/, opens example.com, Wikipedia, HN
curl -s -X POST localhost:47990/app --data '<js>'               # runs in the Obexis window (opens it); `obexis` is the App
curl -s -X POST "localhost:47990/page?tab=A" --data '<js>'      # runs in tab A (B, C…)
curl -s "localhost:47990/shot?target=app&path=/tmp/shot.png"    # screenshot of the Obexis window
curl -s localhost:47990/errors                                  # uncaught exceptions seen
```

- JS runs with a user gesture, so clicking **Pop out on top** works (`documentPictureInPicture.window` is the floating window).
- Drive the real UI with DOM clicks (`.tab-row`, `New Group…`, `.dialog .btn.primary`, `.req`, `.inspector .segmented button`).
- Useful checks: `obexis.capture.registrations`, `chrome.webRequest.onSendHeaders.hasListeners()`, `obexis.store.traffic.total`.
- After closing the window, the service worker should be asleep ("service worker not running" from `/sw`).
- Syntax-check modules by copying them to `.mjs` and running `node --check`.
- Stop the test Chrome afterwards (`pkill -f "user-data-dir=<tmp profile dir>"`).

## Releasing

1. Raise `version` in `extension/manifest.json`.
2. Run `scripts/package.sh`, which creates `dist/obexis-<version>.zip`.
3. **Chrome Web Store** (once the listing exists): upload the zip in the developer dashboard. Chrome updates installed copies. The listing needs `PRIVACY.md`, and it justifies `webRequest`, `tabs`, `storage` and `<all_urls>`: to show the requests of the tabs the user picks.
4. **GitHub release** for Load-unpacked users: `gh release create v<version> dist/obexis-<version>.zip`.

## Known limits

- Requests a site's service worker makes arrive with `tabId -1` and only the site's `initiator`, so they don't show in tab columns, only in the Background column. Filing them under every same-site tab (commit ade36c3) was reverted because similar tabs got each other's requests. A verified alternative, deferred by the user: match the request's `Referer` header to each tab's current URL (it tracks pushState too), and put the rest in one per-site "Service worker" column.

- The floating window is Chrome's Document Picture-in-Picture: about half the screen at most, one at a time, closes with the Obexis window.
- Response bodies aren't available to extensions (`webRequest`).
- Capture starts when a tab joins a group; earlier traffic isn't recorded.
