// Every Chrome window, tab and popup, filterable by domain, for building groups.
// mode "browse" is the main view; mode "add" picks members for one group.

import { h, icon, favicon, button, showMenu, prompt, formatCount } from "./dom.js";
import { refKey } from "../store.js";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export class TabsView {
  constructor(store, { mode = "browse", groupId = null, onDone = null } = {}) {
    this.store = store;
    this.mode = mode;
    this.groupId = groupId;
    this.onDone = onDone;
    this.query = "";
    /** refKey -> ref, in click order */
    this.selection = new Map();
    this.countEls = new Map();
    this.el = h("section", { class: `tabs-view ${mode}` });
    this.render();
  }

  update(kinds) {
    if (kinds.has("traffic")) this.updateCounts();
    if (kinds.has("browser") || kinds.has("groups") || kinds.has("settings") || kinds.has("membership")) this.renderBody();
  }

  get targetGroup() {
    return this.groupId ? this.store.group(this.groupId) : null;
  }

  render() {
    const title = this.mode === "add" ? `Add to ${this.targetGroup?.name ?? "group"}` : "Tabs & Windows";
    this.input = h("input", { class: "search", placeholder: "Filter by domain, title or URL", spellcheck: "false", value: this.query });
    this.input.addEventListener("input", () => {
      this.query = this.input.value.trim();
      this.renderBody();
    });
    this.chips = h("div", { class: "chips" });
    this.list = h("div", { class: "tab-list" });
    this.actions = h("div", { class: "action-bar" });
    this.el.replaceChildren(
      h("header", { class: "view-header" }, h("div", null, h("h1", null, title),
        h("p", { class: "subtitle" }, this.mode === "add" ? "Each tab, popup or window becomes a column." : "Tick tabs or whole windows, then make a group."))),
      h("div", { class: "filter-row" }, h("div", { class: "search-wrap" }, icon("filter"), this.input), this.chips),
      this.list,
      this.actions);
    this.renderBody();
    if (this.mode === "add") setTimeout(() => this.input.focus());
  }

  // --- Data -------------------------------------------------------------------

  matches(tab) {
    if (!this.query) return true;
    const q = this.query.toLowerCase();
    return this.store.domainOf(tab.url ?? "").includes(q) || (tab.title ?? "").toLowerCase().includes(q) || (tab.url ?? "").toLowerCase().includes(q);
  }

  visibleWindows() {
    return this.store.windows
      .map((w) => ({ window: w, tabs: (w.tabs ?? []).filter((t) => this.matches(t)) }))
      .filter((e) => e.tabs.length);
  }

  isLocked(ref) {
    return !!this.targetGroup?.members.some((m) => refKey(m.ref) === refKey(ref));
  }

  isChecked(ref) {
    return this.selection.has(refKey(ref)) || this.isLocked(ref);
  }

  toggle(ref) {
    if (this.isLocked(ref)) return;
    const key = refKey(ref);
    if (this.selection.has(key)) this.selection.delete(key);
    else this.selection.set(key, ref);
    this.renderBody();
  }

  groupNames(ref) {
    if (this.mode !== "browse") return [];
    return this.store.groups.filter((g) => g.members.some((m) => refKey(m.ref) === refKey(ref))).map((g) => g.name);
  }

  /** Selection in on-screen order so columns match Chrome's tab order. */
  orderedSelection() {
    const out = [];
    for (const w of this.store.windows) {
      if (this.selection.has(`w${w.id}`)) out.push({ kind: "window", id: w.id });
      for (const t of w.tabs ?? []) if (this.selection.has(`t${t.id}`)) out.push({ kind: "tab", id: t.id });
    }
    if (this.selection.has("bg")) out.push({ kind: "background" });
    return out;
  }

  windowLabel(w) {
    const same = this.store.windows.filter((x) => x.type === w.type);
    const kind = { popup: "Popup", app: "App Window", devtools: "DevTools", panel: "Panel" }[w.type] ?? "Window";
    return same.length > 1 ? `${kind} ${same.findIndex((x) => x.id === w.id) + 1}` : kind;
  }

  // --- Rendering ----------------------------------------------------------------

  renderBody() {
    this.renderChips();
    this.renderList();
    this.renderActions();
  }

  renderChips() {
    const counts = new Map();
    for (const w of this.store.windows) for (const t of w.tabs ?? []) {
      const d = this.store.domainOf(t.url ?? "");
      if (d) counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 30);
    this.chips.replaceChildren(...sorted.map(([domain, n]) => h("button", {
      class: `chip ${this.query === domain ? "on" : ""}`,
      onClick: () => {
        this.query = this.query === domain ? "" : domain;
        this.input.value = this.query;
        this.renderBody();
      },
    }, domain, h("span", { class: "chip-count" }, String(n)))));
  }

  renderList() {
    this.countEls.clear();
    const entries = this.visibleWindows();
    if (!this.store.windows.length) {
      this.list.replaceChildren(h("div", { class: "empty" }, h("h2", null, "No tabs"), h("p", null, "Open a page in Chrome and it appears here.")));
      return;
    }
    const sections = entries.map(({ window: w, tabs }) => {
      const ref = { kind: "window", id: w.id };
      const header = h("div", { class: "window-header" },
        h("label", { class: "check", title: "Add the whole window as one column. It includes tabs opened in it later." },
          h("input", { type: "checkbox", checked: this.isChecked(ref), disabled: this.isLocked(ref), onChange: () => this.toggle(ref) }),
          icon(w.type === "popup" ? "popup" : "window"),
          h("strong", null, this.windowLabel(w))),
        w.incognito ? h("span", { class: "badge purple" }, "Incognito") : null,
        w.focused ? h("span", { class: "muted small" }, "focused") : null,
        h("span", { class: "muted small" }, tabs.length === (w.tabs ?? []).length ? plural(tabs.length, "tab") : `${tabs.length} of ${plural((w.tabs ?? []).length, "tab")}`),
        h("span", { class: "spacer" }),
        this.groupNames(ref).map((n) => h("span", { class: "group-tag" }, n)),
        h("button", { class: "link small", onClick: () => {
          for (const t of tabs) if (!this.isLocked({ kind: "tab", id: t.id })) this.selection.set(`t${t.id}`, { kind: "tab", id: t.id });
          this.renderBody();
        } }, "Select tabs"),
        h("button", { class: "icon-btn small", title: "Bring this window to the front", onClick: () => chrome.windows.update(w.id, { focused: true }) }, icon("external")));
      return h("div", { class: "window-section" }, header, tabs.map((t) => this.tabRow(t)));
    });
    if (!entries.length) sections.push(h("div", { class: "empty" }, h("p", null, `No tabs match “${this.query}”.`)));
    if (!this.query) sections.push(this.backgroundRow());
    this.list.replaceChildren(...sections);
  }

  tabRow(t) {
    const ref = { kind: "tab", id: t.id };
    const tracked = this.store.isTracked(t.id);
    const count = h("span", { class: "count-badge", title: "Requests captured" }, tracked ? formatCount(this.store.traffic.listForTab(t.id).items.length) : "");
    if (tracked) this.countEls.set(t.id, count);
    const row = h("div", { class: `tab-row ${this.isLocked(ref) ? "locked" : ""}`, onClick: (e) => { if (e.target.tagName !== "INPUT") this.toggle(ref); } },
      h("input", { type: "checkbox", checked: this.isChecked(ref), disabled: this.isLocked(ref), onChange: () => this.toggle(ref) }),
      favicon(t.favIconUrl),
      h("div", { class: "tab-text" },
        h("div", { class: "tab-title" }, t.title || t.url || "Untitled", t.active ? h("span", { class: "muted small" }, " active") : null),
        h("div", { class: "tab-url" }, t.url || t.pendingUrl || "")),
      this.groupNames(ref).map((n) => h("span", { class: "group-tag" }, n)),
      count);
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showMenu([
        { label: "Show in Chrome", onClick: () => { chrome.tabs.update(t.id, { active: true }); chrome.windows.update(t.windowId, { focused: true }); } },
        { label: "Copy URL", onClick: () => navigator.clipboard.writeText(t.url ?? "") },
      ], { x: e.clientX, y: e.clientY });
    });
    return row;
  }

  backgroundRow() {
    const ref = { kind: "background" };
    const tracked = this.store.watchConfig().background;
    const count = h("span", { class: "count-badge" }, tracked ? formatCount(this.store.traffic.listForTab(-1).items.length) : "");
    if (tracked) this.countEls.set(-1, count);
    return h("div", { class: "window-section" },
      h("div", { class: "window-header" }, h("strong", null, "Without a tab")),
      h("div", { class: `tab-row ${this.isLocked(ref) ? "locked" : ""}`, onClick: (e) => { if (e.target.tagName !== "INPUT") this.toggle(ref); } },
        h("input", { type: "checkbox", checked: this.isChecked(ref), disabled: this.isLocked(ref), onChange: () => this.toggle(ref) }),
        icon("gear", "favicon"),
        h("div", { class: "tab-text" },
          h("div", { class: "tab-title" }, "Background requests"),
          h("div", { class: "tab-url" }, "Service workers, extensions and other requests not tied to a tab")),
        this.groupNames(ref).map((n) => h("span", { class: "group-tag" }, n)),
        count));
  }

  updateCounts() {
    for (const [tabId, el] of this.countEls) el.textContent = formatCount(this.store.traffic.listForTab(tabId).items.length);
  }

  renderActions() {
    const n = this.selection.size;
    const left = h("div", { class: "action-left" },
      h("span", { class: "muted" }, n ? `${n} selected` : "Select tabs or whole windows to group them."),
      n ? h("button", { class: "link", onClick: () => { this.selection.clear(); this.renderBody(); } }, "Clear") : null);
    const selectAll = button("Select All Matching", () => {
      for (const { tabs } of this.visibleWindows()) for (const t of tabs) {
        if (!this.isLocked({ kind: "tab", id: t.id })) this.selection.set(`t${t.id}`, { kind: "tab", id: t.id });
      }
      this.renderBody();
    }, { disabled: !this.visibleWindows().length });

    let right;
    if (this.mode === "add") {
      right = [
        button("Cancel", () => this.onDone?.()),
        button(`Add ${n || ""}`.trim(), () => {
          this.store.addMembers(this.groupId, this.orderedSelection());
          this.onDone?.();
        }, { kind: "primary", disabled: !n }),
      ];
    } else {
      const addTo = button("Add to Group", null, { disabled: !n || !this.store.groups.length });
      addTo.addEventListener("click", () => showMenu(this.store.groups.map((g) => ({
        label: g.name,
        onClick: () => {
          this.store.addMembers(g.id, this.orderedSelection());
          this.selection.clear();
          this.store.setUI({ selection: g.id });
        },
      })), addTo));
      right = [addTo, button("New Group…", () => this.newGroup(), { kind: "primary", disabled: !n })];
    }
    this.actions.replaceChildren(left, h("div", { class: "action-right" }, selectAll, right));
  }

  suggestedName() {
    const counts = new Map();
    for (const ref of this.selection.values()) {
      const tabs = ref.kind === "tab" ? [this.store.tabsById.get(ref.id)] : ref.kind === "window" ? this.store.windowsById.get(ref.id)?.tabs ?? [] : [];
      for (const t of tabs) {
        const d = t && this.store.domainOf(t.url ?? "");
        if (d) counts.set(d, (counts.get(d) ?? 0) + 1);
      }
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? `Group ${this.store.groups.length + 1}`;
  }

  async newGroup() {
    const refs = this.orderedSelection();
    const name = await prompt({ title: "New Group", message: `${refs.length} column${refs.length === 1 ? "" : "s"}, one per tab or window.`, value: this.suggestedName(), confirm: "Create" });
    if (name == null) return;
    this.selection.clear();
    this.store.createGroup(name, refs);
  }
}
