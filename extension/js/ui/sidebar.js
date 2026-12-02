import { h, icon, iconButton, toggle, showMenu, prompt, formatCount } from "./dom.js";

export class Sidebar {
  constructor(store, capture) {
    this.store = store;
    this.capture = capture;
    this.el = h("aside", { class: "sidebar" });
    this.render();
  }

  update(kinds) {
    if (kinds.has("traffic")) {
      this.updateStatus();
      return;
    }
    this.render();
  }

  render() {
    const s = this.store;
    const nav = h("nav", { class: "sidebar-nav" },
      h("div", { class: "sidebar-section" }, "Chrome"),
      this.item("tabs", icon("tabs"), "Tabs & Windows", s.tabsById.size),
      h("div", { class: "sidebar-section with-action" }, "Groups",
        iconButton("plus", "New group", () => this.newGroup(), { cls: "small" })),
      s.groups.map((g) => {
        const filtered = (g.filterText ?? "").trim() || g.resourceFilter !== "All";
        const row = this.item(g.id, icon("group"), g.name, g.members.length, filtered ? icon("filter", "dim") : null);
        row.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          this.groupMenu(g, { x: e.clientX, y: e.clientY });
        });
        return row;
      }),
      s.groups.length ? null : h("p", { class: "sidebar-hint" }, "Select tabs in Tabs & Windows, then choose New Group."));

    this.status = h("div", { class: "status-line" });
    const footer = h("footer", { class: "sidebar-footer" },
      this.status,
      h("div", { class: "switches" },
        toggle("Record", s.recording, (on) => s.setRecording(on), "Off: nothing is captured, in any tab."),
        toggle("Full details", s.settings.full, (on) => s.setFullDetails(on), "Off: Chrome isn't asked for headers or request bodies. You still get names, status and timing.")));

    this.el.replaceChildren(
      h("div", { class: "brand" }, h("img", { src: "icons/icon32.png", alt: "" }), h("span", null, "Obexis")),
      nav,
      footer);
    this.updateStatus();
  }

  item(id, iconEl, label, count, extra) {
    const selected = this.store.ui.selection === id;
    return h("button", { class: `sidebar-item ${selected ? "selected" : ""}`, onClick: () => this.store.setUI({ selection: id }) },
      iconEl, h("span", { class: "label" }, label), extra, h("span", { class: "count" }, String(count)));
  }

  updateStatus() {
    if (!this.status) return;
    const s = this.store;
    const watching = this.capture.watchingCount;
    let dot = "idle";
    let text;
    if (!s.recording) {
      text = "Recording paused";
    } else if (watching) {
      dot = "rec";
      text = `Capturing ${watching} ${watching === 1 ? "tab" : "tabs"}${s.settings.full ? "" : " · basic"}`;
    } else {
      text = "Idle: no open tabs in groups";
    }
    this.status.replaceChildren(
      h("div", { class: "status-main" }, h("span", { class: `dot ${dot}` }), h("span", null, text)),
      h("div", { class: "muted small" }, `${formatCount(s.traffic.total)} ${s.traffic.total === 1 ? "request" : "requests"} captured`));
  }

  async newGroup() {
    const name = await prompt({ title: "New Group", message: "Add tabs to it from Tabs & Windows.", value: `Group ${this.store.groups.length + 1}`, confirm: "Create" });
    if (name != null) this.store.createGroup(name, []);
  }

  groupMenu(g, at) {
    showMenu([
      { label: "Rename…", onClick: async () => {
        const name = await prompt({ title: "Rename Group", value: g.name, confirm: "Rename" });
        if (name) this.store.updateGroup(g.id, { name });
      } },
      "-",
      { label: "Delete Group", danger: true, onClick: () => this.store.deleteGroup(g.id) },
    ], at);
  }
}
