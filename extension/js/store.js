// App state: Chrome's windows and tabs, the user's groups and settings (saved in
// chrome.storage.local), and captured traffic. Views subscribe with `on()`.
//
// A group member ref is { kind: "tab", id } | { kind: "window", id } | { kind: "background" }.

import { TrafficStore, pageDomain } from "./traffic.js";

export const refKey = (ref) => (ref.kind === "background" ? "bg" : `${ref.kind === "tab" ? "t" : "w"}${ref.id}`);
export const sameRef = (a, b) => refKey(a) === refKey(b);

const WINDOW_TYPES = ["normal", "popup", "panel", "app", "devtools"];

function newId() {
  return crypto.randomUUID();
}

function normalizeGroup(g) {
  return {
    id: g.id ?? newId(),
    name: g.name ?? "Group",
    members: Array.isArray(g.members) ? g.members : [],
    followOpenedTabs: g.followOpenedTabs ?? false,
    dismissedTabs: Array.isArray(g.dismissedTabs) ? g.dismissedTabs : [],
    columnWidth: g.columnWidth ?? 280,
    filterText: g.filterText ?? "",
    resourceFilter: g.resourceFilter ?? "All",
  };
}

export class Store {
  constructor() {
    this.appUrl = chrome.runtime.getURL("app.html");
    this.ownWindowId = null;

    // Browser
    this.windows = [];
    this.tabsById = new Map();
    this.windowsById = new Map();
    /** tabId -> windowId, kept current from tab events (snapshots lag behind). */
    this.tabWindow = new Map();

    // Groups & settings
    this.groups = [];
    /** `version` marks one-time changes already applied to saved data. */
    this.settings = { full: true, version: 2 };
    this.recording = true;
    this.ui = { selection: "tabs", inspector: false, follow: true };

    this.traffic = new TrafficStore();

    this.listeners = new Set();
    this.lastKnown = new Map();
    this.seenTabs = new Set();
    this.seenWindows = new Set();
    this.hasBaseline = false;
    this.refreshTimer = null;
    this.saveTimer = null;
    this.trafficPending = false;
  }

  // --- Events -------------------------------------------------------------

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(...kinds) {
    const set = new Set(kinds);
    for (const fn of this.listeners) fn(set);
  }

  /** Coalesces traffic notifications; `schedule` runs a callback on the next frame. */
  trafficChanged(schedule) {
    if (this.trafficPending) return;
    this.trafficPending = true;
    schedule(() => {
      this.trafficPending = false;
      this.emit("traffic");
    });
  }

  // --- Loading & saving ---------------------------------------------------

  async load() {
    const stored = await chrome.storage.local.get(["groups", "settings", "ui"]);
    this.groups = (stored.groups ?? []).map(normalizeGroup);
    Object.assign(this.settings, stored.settings ?? {});
    // Version 2: auto-adding opened tabs became opt-in. Groups saved before
    // had it on only because it was the default, so switch it off once.
    if ((stored.settings?.version ?? 1) < 2) {
      for (const g of this.groups) g.followOpenedTabs = false;
      this.settings.version = 2;
      if (stored.groups?.length) this.save();
    }
    Object.assign(this.ui, stored.ui ?? {});
    if (this.ui.selection !== "tabs" && !this.group(this.ui.selection)) {
      this.ui.selection = this.groups[0]?.id ?? "tabs";
    }
    this.ownWindowId = (await chrome.windows.getCurrent()).id;
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 300);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    const groups = this.groups.map((g) => ({
      ...g,
      members: g.members.map((m) => this.lastKnown.get(refKey(m.ref)) ?? m),
    }));
    return chrome.storage.local.set({ groups, settings: this.settings, ui: this.ui });
  }

  setUI(patch) {
    Object.assign(this.ui, patch);
    this.save();
    this.emit("ui");
  }

  setFullDetails(on) {
    this.settings.full = on;
    this.save();
    this.emit("settings");
  }

  setRecording(on) {
    this.recording = on;
    this.emit("settings");
  }

  // --- Browser state ------------------------------------------------------

  startTracking() {
    const refresh = () => this.scheduleRefresh();
    chrome.tabs.onCreated.addListener((tab) => this.onTabCreated(tab));
    chrome.tabs.onUpdated.addListener((_id, info) => {
      if ("title" in info || "url" in info || "favIconUrl" in info || "audible" in info) refresh();
    });
    chrome.tabs.onRemoved.addListener((tabId) => {
      this.tabWindow.delete(tabId);
      refresh();
    });
    chrome.tabs.onAttached.addListener((tabId, info) => {
      this.tabWindow.set(tabId, info.newWindowId);
      this.emit("membership");
      refresh();
    });
    for (const event of [chrome.tabs.onMoved, chrome.tabs.onActivated, chrome.tabs.onDetached, chrome.tabs.onReplaced,
      chrome.windows.onCreated, chrome.windows.onRemoved, chrome.windows.onFocusChanged]) {
      event.addListener(refresh);
    }
    return this.refreshBrowser();
  }

  scheduleRefresh() {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.refreshBrowser();
    }, 200);
  }

  async refreshBrowser() {
    let all;
    try {
      all = await chrome.windows.getAll({ populate: true, windowTypes: WINDOW_TYPES });
    } catch {
      return;
    }
    // Leave out Obexis's own window.
    this.windows = all.filter((w) => w.id !== this.ownWindowId && !(w.tabs ?? []).some((t) => (t.url || t.pendingUrl || "").startsWith(this.appUrl)));
    this.tabsById = new Map();
    this.windowsById = new Map();
    for (const w of this.windows) {
      this.windowsById.set(w.id, w);
      for (const t of w.tabs ?? []) {
        this.tabsById.set(t.id, t);
        this.tabWindow.set(t.id, t.windowId);
      }
    }
    this.rememberMemberTitles();
    this.discardUnreachableTraffic();
    this.hasBaseline = true;
    this.emit("browser");
  }

  /** Keeps live titles in memory; writes them into a group only when the member closes. */
  rememberMemberTitles() {
    let changed = false;
    for (const g of this.groups) {
      for (let i = 0; i < g.members.length; i++) {
        const ref = g.members[i].ref;
        if (ref.kind === "background") continue;
        const key = refKey(ref);
        if (this.isLive(ref)) {
          this.lastKnown.set(key, this.makeMember(ref));
        } else if (this.lastKnown.has(key)) {
          g.members[i] = this.lastKnown.get(key);
          changed = true;
        }
      }
    }
    for (const key of [...this.lastKnown.keys()]) {
      const ref = key.startsWith("t") ? { kind: "tab", id: Number(key.slice(1)) } : { kind: "window", id: Number(key.slice(1)) };
      if (!this.isLive(ref)) this.lastKnown.delete(key);
    }
    if (changed) this.save();
  }

  discardUnreachableTraffic() {
    const liveTabs = new Set(this.tabsById.keys());
    const liveWindows = new Set(this.windowsById.keys());
    for (const id of liveTabs) this.seenTabs.add(id);
    for (const id of liveWindows) this.seenWindows.add(id);
    const memberTabs = new Set();
    const memberWindows = new Set();
    for (const g of this.groups) for (const m of g.members) {
      if (m.ref.kind === "tab") memberTabs.add(m.ref.id);
      if (m.ref.kind === "window") memberWindows.add(m.ref.id);
    }
    const goneTabs = [...this.seenTabs].filter((id) => !liveTabs.has(id) && !memberTabs.has(id));
    const goneWindows = [...this.seenWindows].filter((id) => !liveWindows.has(id) && !memberWindows.has(id));
    this.traffic.discard(goneTabs, goneWindows);
    for (const id of goneTabs) this.seenTabs.delete(id);
    for (const id of goneWindows) this.seenWindows.delete(id);
  }

  /** New tabs and popups opened from a member of a following group join it immediately. */
  onTabCreated(tab) {
    this.tabWindow.set(tab.id, tab.windowId);
    if (this.hasBaseline && tab.openerTabId != null) {
      let added = false;
      for (const g of this.groups) {
        if (!g.followOpenedTabs || g.dismissedTabs.includes(tab.id)) continue;
        if (!this.groupCovers(g, tab.openerTabId) || this.groupCovers(g, tab.id)) continue;
        g.members.push({ ref: { kind: "tab", id: tab.id }, title: tab.title || "New tab", url: tab.pendingUrl || tab.url || "", favIconUrl: null, windowType: null });
        added = true;
      }
      if (added) {
        this.save();
        this.emit("groups", "membership");
      }
    }
    this.scheduleRefresh();
  }

  groupCovers(group, tabId) {
    const windowId = this.tabWindow.get(tabId);
    return group.members.some((m) => (m.ref.kind === "tab" && m.ref.id === tabId) || (m.ref.kind === "window" && m.ref.id === windowId));
  }

  // --- Members --------------------------------------------------------------

  isLive(ref) {
    if (ref.kind === "tab") return this.tabsById.has(ref.id);
    if (ref.kind === "window") return this.windowsById.has(ref.id);
    return true;
  }

  makeMember(ref) {
    if (ref.kind === "tab") {
      const t = this.tabsById.get(ref.id);
      return { ref, title: t?.title || `Tab ${ref.id}`, url: t?.url || t?.pendingUrl || "", favIconUrl: t?.favIconUrl ?? null, windowType: t ? this.windowsById.get(t.windowId)?.type ?? null : null };
    }
    if (ref.kind === "window") {
      const w = this.windowsById.get(ref.id);
      const active = w?.tabs?.find((t) => t.active) ?? w?.tabs?.[0];
      return { ref, title: active?.title || `Window ${ref.id}`, url: active?.url || "", favIconUrl: active?.favIconUrl ?? null, windowType: w?.type ?? null };
    }
    return { ref, title: "Background", url: "", favIconUrl: null, windowType: null };
  }

  /** Live details when the tab/window is open, otherwise what was saved. */
  memberInfo(member) {
    return this.isLive(member.ref) ? this.makeMember(member.ref) : member;
  }

  requestsFor(ref) {
    if (ref.kind === "tab") return this.traffic.listForTab(ref.id);
    if (ref.kind === "window") return this.traffic.listForWindow(ref.id);
    return this.traffic.listForTab(-1);
  }

  // --- Groups ---------------------------------------------------------------

  group(id) {
    return this.groups.find((g) => g.id === id);
  }

  createGroup(name, refs) {
    const g = normalizeGroup({ name: name || `Group ${this.groups.length + 1}`, members: refs.map((r) => this.makeMember(r)) });
    this.groups.push(g);
    this.ui.selection = g.id;
    this.save();
    this.emit("groups", "membership", "ui");
    return g;
  }

  addMembers(groupId, refs) {
    const g = this.group(groupId);
    if (!g) return;
    for (const ref of refs) {
      if (g.members.some((m) => sameRef(m.ref, ref))) continue;
      g.members.push(this.makeMember(ref));
      if (ref.kind === "tab") g.dismissedTabs = g.dismissedTabs.filter((id) => id !== ref.id);
    }
    this.save();
    this.emit("groups", "membership");
  }

  removeMember(groupId, ref) {
    const g = this.group(groupId);
    if (!g) return;
    g.members = g.members.filter((m) => !sameRef(m.ref, ref));
    if (ref.kind === "tab" && !g.dismissedTabs.includes(ref.id)) g.dismissedTabs.push(ref.id);
    this.save();
    this.emit("groups", "membership");
  }

  moveMember(groupId, ref, offset) {
    const g = this.group(groupId);
    if (!g) return;
    const from = g.members.findIndex((m) => sameRef(m.ref, ref));
    const to = from + offset;
    if (from < 0 || to < 0 || to >= g.members.length) return;
    [g.members[from], g.members[to]] = [g.members[to], g.members[from]];
    this.save();
    this.emit("groups");
  }

  updateGroup(groupId, patch, ...kinds) {
    const g = this.group(groupId);
    if (!g) return;
    Object.assign(g, patch);
    this.save();
    this.emit("groups", ...kinds);
  }

  deleteGroup(groupId) {
    this.groups = this.groups.filter((g) => g.id !== groupId);
    if (this.ui.selection === groupId) this.ui.selection = this.groups[0]?.id ?? "tabs";
    this.save();
    this.emit("groups", "membership", "ui");
  }

  clearTraffic(groupId) {
    const g = this.group(groupId);
    if (!g) return;
    const tabs = [];
    const windows = [];
    for (const m of g.members) {
      if (m.ref.kind === "tab") tabs.push(m.ref.id);
      else if (m.ref.kind === "window") windows.push(m.ref.id);
      else tabs.push(-1);
    }
    this.traffic.clear(tabs, windows);
    this.emit("traffic");
  }

  // --- What gets captured -----------------------------------------------------

  watchConfig() {
    const config = { tabs: new Set(), windows: new Set(), background: false, following: false, full: this.settings.full };
    if (!this.recording) return config;
    for (const g of this.groups) {
      for (const m of g.members) {
        if (m.ref.kind === "tab") config.tabs.add(m.ref.id);
        else if (m.ref.kind === "window") config.windows.add(m.ref.id);
        else config.background = true;
      }
      if (g.followOpenedTabs && g.members.length) config.following = true;
    }
    return config;
  }

  isTracked(tabId) {
    const c = this.watchConfig();
    return c.tabs.has(tabId) || c.windows.has(this.tabWindow.get(tabId));
  }

  domainOf(url) {
    return pageDomain(url);
  }
}
