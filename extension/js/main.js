// The Obexis window. Capturing lives here: when this window closes, Chrome
// removes every listener with it and the extension goes quiet.

import { Store } from "./store.js";
import { Capture } from "./capture.js";
import { Sidebar } from "./ui/sidebar.js";
import { TabsView } from "./ui/tabs-view.js";
import { GroupView } from "./ui/group-view.js";
import { Inspector } from "./ui/inspector.js";
import { h, closeMenu } from "./ui/dom.js";

class App {
  constructor() {
    this.store = new Store();
    this.pipWindow = null;
    /** Rendering follows whichever window is visible: the floating one keeps updating while this one is hidden. */
    this.schedule = (fn) => (this.pipWindow && !this.pipWindow.closed ? this.pipWindow : window).requestAnimationFrame(fn);
    this.capture = new Capture(this.store, this.schedule);
    this.groupViews = new Map();
    this.pickers = new Set();
    this.selected = null;
    this.mainView = null;
  }

  async start() {
    await this.store.load();
    await this.store.startTracking();
    this.capture.sync();

    this.sidebar = new Sidebar(this.store, this.capture);
    this.inspector = new Inspector(this);
    this.tabsView = new TabsView(this.store);
    this.main = h("main", { class: "main" });
    this.root = h("div", { class: "app" }, this.sidebar.el, this.main, this.inspector.el);
    document.getElementById("app").replaceWith(this.root);
    this.showMain();
    this.applyInspector();

    this.store.on((kinds) => this.changed(kinds));
    window.addEventListener("pagehide", () => {
      this.store.saveNow();
      this.capture.stopAll();
      this.pipWindow?.close();
    });
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
    this.rememberWindowBounds();
  }

  changed(kinds) {
    if (kinds.has("groups") || kinds.has("membership") || kinds.has("settings") || kinds.has("browser")) this.capture.sync();
    if (kinds.has("groups")) {
      for (const [id, view] of this.groupViews) {
        if (!this.store.group(id)) {
          view.destroy();
          this.groupViews.delete(id);
        }
      }
    }
    this.sidebar.update(kinds);
    if (kinds.has("ui")) {
      this.showMain();
      this.applyInspector();
    }
    for (const view of this.visibleViews()) view.update(kinds);
    for (const picker of this.pickers) picker.update(kinds);
    if (kinds.has("traffic") && this.selected && !this.selectedStillListed()) this.select(null);
    this.inspector.update(kinds);
    this.updateTitle();
  }

  visibleViews() {
    const views = new Set();
    if (this.mainView) views.add(this.mainView);
    for (const v of this.groupViews.values()) if (v.pip) views.add(v);
    return views;
  }

  showMain() {
    const sel = this.store.ui.selection;
    let view;
    if (sel !== "tabs" && this.store.group(sel)) {
      view = this.groupViews.get(sel);
      if (!view) {
        view = new GroupView(this, sel);
        this.groupViews.set(sel, view);
      }
    } else {
      view = this.tabsView;
    }
    if (this.mainView === view) return;
    this.mainView = view;
    this.main.replaceChildren(view.el);
    view.update(new Set(["browser", "groups", "settings"]));
    if (view.activate) view.activate();
  }

  applyInspector() {
    this.root.classList.toggle("with-inspector", !!this.store.ui.inspector);
  }

  select(request) {
    this.selected = request;
    this.inspector.show(request);
    if (request && !this.store.ui.inspector) this.store.setUI({ inspector: true });
    for (const view of this.visibleViews()) view.redrawSelection?.();
  }

  selectedStillListed() {
    const r = this.selected;
    return this.store.traffic.byTab.get(r.tabId)?.items.includes(r) ?? false;
  }

  pipChanged(pip) {
    this.pipWindow = pip;
  }

  closeOtherPip(except) {
    for (const v of this.groupViews.values()) if (v !== except && v.pip) v.pip.close();
  }

  updateTitle() {
    const sel = this.store.ui.selection;
    const name = sel === "tabs" ? "Tabs & Windows" : this.store.group(sel)?.name;
    document.title = name ? `Obexis · ${name}` : "Obexis";
  }

  /** Reopens the window where the user left it. */
  rememberWindowBounds() {
    let last = "";
    setInterval(() => {
      const bounds = { left: window.screenX, top: window.screenY, width: window.outerWidth, height: window.outerHeight };
      const key = JSON.stringify(bounds);
      if (key !== last && bounds.width > 300 && bounds.height > 200) {
        last = key;
        chrome.storage.local.set({ windowBounds: bounds });
      }
    }, 2000);
  }
}

const app = new App();
app.start();
// For testing and debugging from DevTools.
globalThis.obexis = app;
