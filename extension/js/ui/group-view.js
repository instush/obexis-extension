// A group: its own filter bar, then one column of requests per tab, popup or
// window. "Pop out on top" moves the filter bar and columns into a Document
// Picture-in-Picture window, which floats above all other apps.

import { h, icon, iconButton, favicon, showMenu, prompt, copyText, formatCount } from "./dom.js";
import { KINDS, matchesFilter, isError, curlCommand } from "../traffic.js";
import { refKey } from "../store.js";
import { TabsView } from "./tabs-view.js";
import { modal } from "./dom.js";

const ROW = 22;
const requests = (n) => `${formatCount(n)} ${n === 1 ? "request" : "requests"}`;

/** Draws only the rows in view, so long lists stay fast. */
class VirtualList {
  constructor({ onSelect, onContext, isSelected }) {
    this.isSelected = isSelected;
    this.items = [];
    this.pool = [];
    this.el = h("div", { class: "vlist" });
    this.inner = h("div", { class: "vlist-inner" });
    this.el.append(this.inner);
    this.el.addEventListener("scroll", () => this.draw());
    this.el.addEventListener("click", (e) => {
      const row = e.target.closest(".req");
      if (row) onSelect(this.items[row._index]);
    });
    this.el.addEventListener("contextmenu", (e) => {
      const row = e.target.closest(".req");
      if (!row) return;
      e.preventDefault();
      onContext(this.items[row._index], { x: e.clientX, y: e.clientY });
    });
  }

  setItems(items, follow) {
    this.items = items;
    this.inner.style.height = `${items.length * ROW}px`;
    if (follow) this.el.scrollTop = items.length * ROW;
    this.draw();
  }

  draw() {
    const top = this.el.scrollTop;
    const height = this.el.clientHeight || 800;
    const first = Math.max(0, Math.floor(top / ROW) - 4);
    const last = Math.min(this.items.length, Math.ceil((top + height) / ROW) + 4);
    let i = 0;
    for (let index = first; index < last; index++, i++) {
      let row = this.pool[i];
      if (!row) {
        row = this.el.ownerDocument.createElement("div");
        this.pool.push(row);
        this.inner.append(row);
      }
      const r = this.items[index];
      row._index = index;
      row.style.transform = `translateY(${index * ROW}px)`;
      row.style.display = "";
      if (row.textContent !== r.name) row.textContent = r.name;
      row.title = r.viaServiceWorker ? `${r.url}\nSent by the site's service worker (Chrome doesn't say which tab)` : r.url;
      row.className = `req${r.state === "pending" ? " pending" : ""}${isError(r) ? " error" : ""}${r.type === "main_frame" ? " doc" : ""}${r.viaServiceWorker ? " sw" : ""}${this.isSelected(r) ? " selected" : ""}`;
    }
    for (; i < this.pool.length; i++) this.pool[i].style.display = "none";
  }
}

/** Keeps a column's filtered requests, only looking at what arrived since last time. */
class ColumnFeed {
  constructor() {
    this.filtered = [];
    this.consumed = 0;
    this.resets = -1;
    this.key = null;
  }
  items(list, kind, text) {
    if (kind === "All" && !text) {
      this.key = null;
      return list.items;
    }
    const key = `${kind}\u0001${text}`;
    const dependsOnStatus = /^\d+$/.test(text); // "404" can only match once a request finishes
    if (key !== this.key || list.resets !== this.resets || dependsOnStatus || this.consumed > list.items.length) {
      this.filtered = list.items.filter((r) => matchesFilter(r, kind, text));
      this.key = key;
      this.resets = list.resets;
    } else if (this.consumed < list.items.length) {
      for (let i = this.consumed; i < list.items.length; i++) {
        if (matchesFilter(list.items[i], kind, text)) this.filtered.push(list.items[i]);
      }
    }
    this.consumed = list.items.length;
    return this.filtered;
  }
}

class Column {
  constructor(view, member) {
    this.view = view;
    this.store = view.store;
    this.ref = member.ref;
    this.key = refKey(member.ref);
    this.feed = new ColumnFeed();
    this.list = new VirtualList({
      onSelect: (r) => view.app.select(r),
      onContext: (r, at) => showMenu([
        { label: "Copy URL", onClick: () => copyText(r.url) },
        { label: "Copy as cURL", onClick: () => copyText(curlCommand(r)) },
      ], at),
      isSelected: (r) => view.app.selected === r,
    });
    this.header = h("div", { class: "column-header" });
    this.header.addEventListener("dblclick", () => this.focusInChrome());
    this.empty = h("div", { class: "column-empty" });
    this.el = h("div", { class: "column" }, this.header, h("div", { class: "column-body" }, this.list.el, this.empty));
    this.lastCount = -1;
  }

  member() {
    return this.view.group.members.find((m) => refKey(m.ref) === this.key);
  }

  focusInChrome() {
    if (this.ref.kind === "tab") {
      const t = this.store.tabsById.get(this.ref.id);
      if (t) {
        chrome.tabs.update(t.id, { active: true });
        chrome.windows.update(t.windowId, { focused: true });
      }
    } else if (this.ref.kind === "window" && this.store.isLive(this.ref)) {
      chrome.windows.update(this.ref.id, { focused: true });
    }
  }

  renderHeader(shown, total) {
    const member = this.member();
    if (!member) return;
    const info = this.store.memberInfo(member);
    const live = this.store.isLive(this.ref);
    const kind = this.ref.kind === "background" ? "Background"
      : this.ref.kind === "window" ? (info.windowType === "popup" ? "Popup Window" : "Window")
      : (info.windowType === "popup" ? "Popup" : "Tab");
    const tint = { tab: "blue", window: "purple", background: "gray" }[this.ref.kind];
    let detail = this.store.domainOf(info.url || "");
    if (this.ref.kind === "window") {
      const w = this.store.windowsById.get(this.ref.id);
      if (w) detail = `${w.tabs?.length ?? 0} tabs · ${detail}`;
    } else if (this.ref.kind === "background") {
      detail = "no tab";
    }
    const glyph = this.ref.kind === "tab" ? favicon(info.favIconUrl)
      : icon(this.ref.kind === "background" ? "gear" : info.windowType === "popup" ? "popup" : "window", "favicon");
    const more = iconButton("more", "Column options", () => this.menu(more), { cls: "small" });
    this.header.title = info.url || info.title;
    this.header.replaceChildren(
      glyph,
      h("div", { class: "column-text" },
        h("div", { class: `column-title ${live ? "" : "closed"}` }, info.title || info.url || "Untitled"),
        h("div", { class: "column-meta" },
          h("span", { class: `badge ${tint}` }, kind),
          live ? null : h("span", { class: "badge gray" }, "Closed"),
          h("span", { class: "ellipsis" }, detail)),
        h("div", { class: "column-count" }, shown === total ? requests(total) : `${formatCount(shown)} of ${requests(total)}`)),
      more);
  }

  menu(anchor) {
    const live = this.store.isLive(this.ref);
    const info = this.store.memberInfo(this.member());
    showMenu([
      { label: "Show in Chrome", disabled: !live || this.ref.kind === "background", onClick: () => this.focusInChrome() },
      this.ref.kind === "tab" ? { label: "Reload Tab in Chrome", disabled: !live, onClick: () => chrome.tabs.reload(this.ref.id) } : null,
      info.url ? { label: "Copy Page URL", onClick: () => copyText(info.url) } : null,
      "-",
      { label: "Move Left", onClick: () => this.store.moveMember(this.view.group.id, this.ref, -1) },
      { label: "Move Right", onClick: () => this.store.moveMember(this.view.group.id, this.ref, 1) },
      "-",
      { label: "Remove from Group", danger: true, onClick: () => this.store.removeMember(this.view.group.id, this.ref) },
    ].filter(Boolean), anchor);
  }

  refresh({ headerToo = false } = {}) {
    const g = this.view.group;
    const all = this.store.requestsFor(this.ref);
    const items = this.feed.items(all, g.resourceFilter, (g.filterText ?? "").trim());
    this.list.setItems(items, this.view.store.ui.follow);
    if (headerToo || this.lastCount !== all.items.length || this.lastShown !== items.length) {
      this.renderHeader(items.length, all.items.length);
      this.lastCount = all.items.length;
      this.lastShown = items.length;
    }
    this.renderEmpty(items.length, all.items.length);
  }

  renderEmpty(shown, total) {
    if (shown) {
      this.empty.hidden = true;
      return;
    }
    this.empty.hidden = false;
    if (total) {
      this.empty.replaceChildren(h("p", { class: "muted" }, "No matching requests"));
      return;
    }
    const canReload = this.store.recording && this.ref.kind === "tab" && this.store.isLive(this.ref);
    const live = this.store.isLive(this.ref);
    this.empty.replaceChildren(...[
      h("p", { class: "muted" }, !this.store.recording ? "Recording is paused" : live ? "No requests yet" : "Closed before anything was captured"),
      canReload ? h("p", { class: "faint small" }, "Capturing starts when a tab joins a group.") : null,
      canReload ? h("button", { class: "btn small", onClick: () => chrome.tabs.reload(this.ref.id) }, "Reload Tab") : null,
    ].filter(Boolean));
  }

  redrawSelection() {
    this.list.draw();
  }
}

export class GroupView {
  constructor(app, groupId) {
    this.app = app;
    this.store = app.store;
    this.groupId = groupId;
    this.columns = new Map();
    this.pip = null;
    this.el = h("section", { class: "group-view" });
    this.header = h("header", { class: "view-header" });
    this.filterBar = h("div", { class: "filter-row" });
    this.columnsEl = h("div", { class: "columns" });
    this.stage = h("div", { class: "stage" }, this.filterBar, this.columnsEl);
    this.placeholder = h("div", { class: "empty popped" },
      icon("pin"),
      h("h2", null, "Shown in the floating window"),
      h("p", null, "This group's columns are in the always-on-top window."),
      h("button", { class: "btn", onClick: () => this.pip?.close() }, "Bring Back"));
    this.el.append(this.header, this.stage);
    this.renderHeader();
    this.renderFilterBar();
    this.syncColumns();
  }

  get group() {
    return this.store.group(this.groupId);
  }

  /** Whether anyone can see this view right now (main window or floating window). */
  get visible() {
    return this.app.mainView === this || !!this.pip;
  }

  update(kinds) {
    if (!this.group) return;
    if (kinds.has("groups") || kinds.has("ui") || kinds.has("settings")) {
      this.renderHeader();
      this.renderFilterBar();
    }
    if (kinds.has("groups") || kinds.has("membership")) this.syncColumns();
    if (!this.visible) return;
    if (kinds.has("traffic") || kinds.has("groups") || kinds.has("settings") || kinds.has("ui")) {
      for (const c of this.columns.values()) c.refresh({ headerToo: kinds.has("groups") || kinds.has("settings") });
    }
    if (kinds.has("browser")) for (const c of this.columns.values()) c.refresh({ headerToo: true });
  }

  /** Called when the view becomes visible again. */
  activate() {
    for (const c of this.columns.values()) c.refresh({ headerToo: true });
  }

  renderHeader() {
    const g = this.group;
    if (!g) return;
    const s = this.store;
    const subtitle = [`${g.members.length} column${g.members.length === 1 ? "" : "s"}`];
    if (!s.recording) subtitle.push("paused");
    else if (!s.settings.full) subtitle.push("basic details");
    const options = iconButton("more", "Group options", () => this.optionsMenu(options));
    this.header.replaceChildren(
      h("div", { class: "title-block" },
        h("h1", { title: "Double-click to rename", onDblclick: () => this.rename() }, g.name),
        h("p", { class: "subtitle" }, subtitle.join(" · "))),
      h("div", { class: "toolbar" },
        iconButton("follow", "Follow new requests: keep each column scrolled to its newest request", () => s.setUI({ follow: !s.ui.follow }), { active: s.ui.follow }),
        iconButton("trash", "Clear captured requests for these columns", () => { s.clearTraffic(g.id); this.app.select(null); }),
        iconButton("addTabs", "Add tabs, popups or windows to this group", () => this.addTabs()),
        iconButton("pin", this.pip ? "Bring the columns back into this window" : "Pop out on top: show these columns in a window that stays above all apps", () => this.togglePip(), { active: !!this.pip }),
        options,
        iconButton("inspector", "Show request details", () => s.setUI({ inspector: !s.ui.inspector }), { active: s.ui.inspector })));
  }

  renderFilterBar() {
    const g = this.group;
    if (!g) return;
    if (!this.filterInput) {
      this.filterInput = h("input", { class: "search", placeholder: "Filter URL, method or status", spellcheck: "false" });
      this.filterInput.addEventListener("input", () => this.store.updateGroup(this.groupId, { filterText: this.filterInput.value }));
      this.kindButtons = h("div", { class: "segmented" });
      this.filterBar.append(h("div", { class: "search-wrap" }, icon("filter"), this.filterInput), this.kindButtons);
    }
    if (this.filterInput.value !== g.filterText && this.filterInput.ownerDocument.activeElement !== this.filterInput) {
      this.filterInput.value = g.filterText;
    }
    this.kindButtons.replaceChildren(...KINDS.map((k) => h("button", {
      class: g.resourceFilter === k ? "on" : "",
      onClick: () => this.store.updateGroup(this.groupId, { resourceFilter: k }),
    }, k)));
  }

  syncColumns() {
    const g = this.group;
    if (!g) return;
    const keys = g.members.map((m) => refKey(m.ref));
    for (const [key, col] of this.columns) {
      if (!keys.includes(key)) {
        col.el.remove();
        this.columns.delete(key);
      }
    }
    for (const m of g.members) {
      const key = refKey(m.ref);
      if (!this.columns.has(key)) this.columns.set(key, new Column(this, m));
    }
    const ordered = keys.map((k) => this.columns.get(k).el);
    for (const el of ordered) el.style.width = `${g.columnWidth}px`;
    if (!g.members.length) {
      this.columnsEl.replaceChildren(h("div", { class: "empty" },
        icon("group"),
        h("h2", null, "No tabs in this group"),
        h("p", null, "Each tab, popup or window you add becomes a column of its network traffic."),
        h("button", { class: "btn primary", onClick: () => this.addTabs() }, "Add Tabs…")));
      return;
    }
    const current = [...this.columnsEl.children];
    if (current.length !== ordered.length || current.some((el, i) => el !== ordered[i])) this.columnsEl.replaceChildren(...ordered);
    if (this.visible) for (const c of this.columns.values()) c.refresh({ headerToo: true });
  }

  redrawSelection() {
    for (const c of this.columns.values()) c.redrawSelection();
  }

  async rename() {
    const name = await prompt({ title: "Rename Group", value: this.group.name, confirm: "Rename" });
    if (name) this.store.updateGroup(this.groupId, { name });
  }

  addTabs() {
    const box = h("div", { class: "picker" });
    const view = new TabsView(this.store, { mode: "add", groupId: this.groupId, onDone: () => close() });
    box.append(view.el);
    const close = modal(box, { onClose: () => this.app.pickers.delete(view) });
    this.app.pickers.add(view);
  }

  optionsMenu(anchor) {
    const g = this.group;
    const width = (label, px) => ({ label, checked: g.columnWidth === px, onClick: () => this.store.updateGroup(g.id, { columnWidth: px }, "membership") });
    showMenu([
      width("Narrow Columns", 200),
      width("Medium Columns", 280),
      width("Wide Columns", 380),
      width("Extra Wide Columns", 520),
      "-",
      { label: "Auto-add tabs & popups opened from these", checked: g.followOpenedTabs, onClick: () => this.store.updateGroup(g.id, { followOpenedTabs: !g.followOpenedTabs }, "membership") },
      "-",
      { label: "Rename…", onClick: () => this.rename() },
      { label: "Delete Group", danger: true, onClick: () => this.store.deleteGroup(g.id) },
    ], anchor);
  }

  // --- Floating window (Document Picture-in-Picture) -------------------------------

  async togglePip() {
    if (this.pip) {
      this.pip.close();
      return;
    }
    if (!("documentPictureInPicture" in window)) {
      await prompt({ title: "Not available", message: "This version of Chrome can't open always-on-top windows." });
      return;
    }
    // Chrome allows one floating window at a time.
    this.app.closeOtherPip(this);
    const pip = await documentPictureInPicture.requestWindow({ width: 900, height: 560 });
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) pip.document.head.append(link.cloneNode());
    pip.document.title = `Obexis · ${this.group.name}`;
    pip.document.body.className = "pip-body";
    const bar = h("div", { class: "pip-bar" },
      h("img", { src: "icons/icon16.png", alt: "" }),
      h("strong", null, this.group.name),
      h("span", { class: "spacer" }),
      h("button", { class: "btn small", onClick: () => pip.close() }, "Bring Back"));
    pip.document.body.append(bar, this.stage);
    this.el.append(this.placeholder);
    this.pip = pip;
    this.app.pipChanged(pip);
    this.renderHeader();
    pip.addEventListener("pagehide", () => {
      this.placeholder.remove();
      this.el.append(this.stage);
      this.pip = null;
      this.app.pipChanged(null);
      this.renderHeader();
      if (this.visible) this.activate();
    }, { once: true });
    this.activate();
  }

  destroy() {
    this.pip?.close();
  }
}
