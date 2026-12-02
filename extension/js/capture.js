// Registers chrome.webRequest listeners for exactly the tabs and windows in
// groups. Chrome filters by tabId/windowId before calling us, so other tabs
// cost nothing. With Full details off, Chrome isn't asked for headers or
// bodies at all. Everything lives in the Obexis window: when it closes,
// Chrome drops these listeners with it.

const NEW_TAB_GRACE_MS = 3000;

export class Capture {
  constructor(store, schedule) {
    this.store = store;
    this.traffic = store.traffic;
    this.schedule = schedule;
    /** key -> { mode, listeners: [{ event, fn }] } */
    this.registrations = new Map();
    this.recentKeys = new Map();
    /** Document requests from tabs we haven't heard about yet (tabs.onCreated pending). */
    this.held = new Map();
  }

  /** Open tabs/windows being watched (plus the Background column). */
  get watchingCount() {
    let n = 0;
    for (const key of this.registrations.keys()) if (key.startsWith("t") || key.startsWith("w")) n++;
    return n + (this.config?.background ? 1 : 0);
  }

  /** Brings the registered listeners in line with the groups and switches. */
  sync() {
    const config = this.store.watchConfig();
    const desired = new Map();
    // Only tabs and windows that are open: a closed member keeps its column, but there's nothing to listen to.
    for (const windowId of config.windows) {
      if (this.store.windowsById.has(windowId)) desired.set(`w${windowId}`, { windowId });
    }
    for (const tabId of config.tabs) {
      if (this.store.tabWindow.has(tabId) && !config.windows.has(this.store.tabWindow.get(tabId))) desired.set(`t${tabId}`, { tabId });
    }
    this.config = config;
    this.serviceWorkerOrigins = this.siteOrigins(config);
    // Tab-less requests: the Background column, and sites whose service worker
    // makes the requests for their pages (Chrome reports those with tabId -1).
    if (config.background || this.serviceWorkerOrigins.size) desired.set("bg", { tabId: -1 });
    // Watch for new popups only while a grouped tab or window is actually open.
    if (config.following && [...desired.keys()].some((k) => k !== "bg")) desired.set("follow", null);

    const mode = config.full ? "full" : "basic";
    const previous = this.registrations;
    this.registrations = new Map();
    // Add new listeners before removing old ones so nothing slips through the
    // gap; duplicate deliveries are dropped by key in accept().
    for (const [key, filter] of desired) {
      const existing = previous.get(key);
      if (existing && existing.mode === mode) {
        this.registrations.set(key, existing);
        previous.delete(key);
      } else {
        this.registrations.set(key, { mode, listeners: key === "follow" ? this.registerFollow(mode) : this.register(filter, mode) });
      }
    }
    for (const entry of previous.values()) {
      for (const { event, fn } of entry.listeners) event.removeListener(fn);
    }
    for (const tabId of this.held.keys()) this.releaseHeld(tabId);
    this.updateBadge();
  }

  /** origin -> { tabs, windows } for the open grouped tabs, to file service-worker requests by site. */
  siteOrigins(config) {
    const origins = new Map();
    const add = (url, key, id) => {
      let origin;
      try { origin = new URL(url).origin; } catch { return; }
      if (!origin.startsWith("http")) return;
      if (!origins.has(origin)) origins.set(origin, { tabs: [], windows: [] });
      const entry = origins.get(origin)[key];
      if (!entry.includes(id)) entry.push(id);
    };
    for (const tabId of config.tabs) {
      const t = this.store.tabsById.get(tabId);
      if (t) add(t.url || t.pendingUrl || "", "tabs", tabId);
    }
    for (const windowId of config.windows) {
      for (const t of this.store.windowsById.get(windowId)?.tabs ?? []) add(t.url || t.pendingUrl || "", "windows", windowId);
    }
    return origins;
  }

  stopAll() {
    for (const entry of this.registrations.values()) {
      for (const { event, fn } of entry.listeners) event.removeListener(fn);
    }
    this.registrations.clear();
    chrome.action.setBadgeText({ text: "" }).catch(() => {});
  }

  updateBadge() {
    const capturing = this.watchingCount > 0;
    chrome.action.setBadgeText({ text: capturing ? "REC" : "" }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#d93025" }).catch(() => {});
  }

  // --- Registration ---------------------------------------------------------

  listen(listeners, event, fn, filter, extraInfoSpec) {
    if (extraInfoSpec?.length) event.addListener(fn, filter, extraInfoSpec);
    else event.addListener(fn, filter);
    listeners.push({ event, fn });
  }

  register(filter, mode) {
    const full = mode === "full";
    const f = { urls: ["<all_urls>"], ...filter };
    const wr = chrome.webRequest;
    const listeners = [];

    this.listen(listeners, wr.onBeforeRequest, (d) => this.begin(d, full), f, full ? ["requestBody"] : null);
    if (full) {
      this.listen(listeners, wr.onSendHeaders, (d) => {
        if (this.accept("sent", d)) this.update(d.requestId, (r) => { r.requestHeaders = d.requestHeaders ?? []; });
      }, f, ["requestHeaders", "extraHeaders"]);
      this.listen(listeners, wr.onHeadersReceived, (d) => {
        if (this.accept("headers", d)) this.update(d.requestId, (r) => {
          r.status = d.statusCode;
          r.statusLine = d.statusLine ?? null;
          r.responseHeaders = d.responseHeaders ?? [];
        });
      }, f, ["responseHeaders", "extraHeaders"]);
    }
    this.listen(listeners, wr.onResponseStarted, (d) => {
      if (this.accept("response", d)) this.update(d.requestId, (r) => {
        r.responseStart = d.timeStamp;
        r.status = d.statusCode ?? r.status;
        r.ip = d.ip ?? r.ip;
        r.fromCache = !!d.fromCache;
      });
    }, f);
    this.listen(listeners, wr.onBeforeRedirect, (d) => {
      if (this.accept("redirect", d)) this.update(d.requestId, (r) => {
        r.status = d.statusCode;
        r.statusLine = d.statusLine ?? r.statusLine;
        r.ip = d.ip ?? r.ip;
        r.fromCache = !!d.fromCache;
        r.redirectUrl = d.redirectUrl;
        if (full && d.responseHeaders?.length) r.responseHeaders = d.responseHeaders;
        r.end = d.timeStamp;
        r.state = "redirected";
      });
    }, f, full ? ["responseHeaders", "extraHeaders"] : null);
    this.listen(listeners, wr.onCompleted, (d) => {
      if (this.accept("done", d)) this.update(d.requestId, (r) => {
        r.status = d.statusCode ?? r.status;
        r.statusLine = d.statusLine ?? r.statusLine;
        r.ip = d.ip ?? r.ip;
        r.fromCache = !!d.fromCache;
        r.end = d.timeStamp;
        r.state = "finished";
      }, true);
    }, f);
    this.listen(listeners, wr.onErrorOccurred, (d) => {
      if (this.accept("error", d)) this.update(d.requestId, (r) => {
        r.error = d.error;
        r.end = d.timeStamp;
        r.state = "failed";
      }, true);
    }, f);
    return listeners;
  }

  /**
   * A popup's first document request can fire before its own listener is
   * registered, so while any group follows new tabs, watch top-level
   * navigations (one event per page load) to catch it.
   */
  registerFollow(mode) {
    const full = mode === "full";
    const listeners = [];
    this.listen(listeners, chrome.webRequest.onBeforeRequest, (d) => {
      if (d.tabId < 0) return;
      if (this.store.isTracked(d.tabId)) {
        this.begin(d, full);
      } else if (!this.store.tabWindow.has(d.tabId)) {
        this.hold(d, full);
      }
    }, { urls: ["<all_urls>"], types: ["main_frame"] }, full ? ["requestBody"] : null);
    return listeners;
  }

  hold(d, full) {
    let entry = this.held.get(d.tabId);
    if (!entry) {
      entry = { details: [], full, timer: setTimeout(() => this.held.delete(d.tabId), NEW_TAB_GRACE_MS) };
      this.held.set(d.tabId, entry);
    }
    entry.details.push(d);
  }

  releaseHeld(tabId) {
    const entry = this.held.get(tabId);
    if (!entry || !this.store.tabWindow.has(tabId)) return;
    clearTimeout(entry.timer);
    this.held.delete(tabId);
    if (this.store.isTracked(tabId)) for (const d of entry.details) this.begin(d, entry.full);
  }

  // --- Recording ----------------------------------------------------------------

  /** Drops the second delivery of an event that reached two listeners while registrations changed. */
  accept(kind, d) {
    const key = `${kind}|${d.requestId}|${d.timeStamp}|${kind === "req" ? d.url : ""}`;
    if (this.recentKeys.has(key)) return false;
    this.recentKeys.set(key, true);
    if (this.recentKeys.size > 4000) {
      let drop = 1000;
      for (const k of this.recentKeys.keys()) {
        this.recentKeys.delete(k);
        if (--drop === 0) break;
      }
    }
    return true;
  }

  begin(d, full) {
    if (d.tabId < 0) {
      // Not tied to a tab: usually a site's service worker. Chrome only says
      // which site sent it, so it goes to every grouped tab of that site.
      const site = d.initiator ? this.serviceWorkerOrigins?.get(d.initiator) : null;
      const background = !!this.config?.background;
      if (!site && !background) return;
      if (!this.accept("req", d)) return;
      this.traffic.begin(d, full, null, { tabs: site?.tabs, windows: site?.windows, background });
      this.store.trafficChanged(this.schedule);
      return;
    }
    if (!this.accept("req", d)) return;
    const windowId = this.store.tabWindow.get(d.tabId);
    this.traffic.begin(d, full, windowId);
    this.store.trafficChanged(this.schedule);
  }

  update(requestId, change, finished) {
    this.traffic.update(requestId, change, finished);
    this.store.trafficChanged(this.schedule);
  }
}
