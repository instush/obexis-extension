// Small DOM helpers: element builder, icons, popup menus, dialogs.

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "style" && typeof value === "object") Object.assign(el.style, value);
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "html") el.innerHTML = value;
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

// Simple line icons (16×16, currentColor).
const ICONS = {
  tabs: '<rect x="2" y="3.5" width="12" height="9" rx="1.5"/><path d="M2 6.5h12M5 3.5v3"/>',
  group: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6 3v10M10 3v10"/>',
  window: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M2 6h12"/>',
  popup: '<rect x="2" y="4" width="9" height="9" rx="1.5"/><path d="M6 2h8v8"/>',
  gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  filter: '<path d="M2.5 4h11M4.5 8h7M6.5 12h3"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5"/>',
  more: '<circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none"/>',
  follow: '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>',
  inspector: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M10 3v10"/>',
  pin: '<path d="M6 2.5h4l-.6 4 2.1 2.2H4.5L6.6 6.5zM8 8.7v4.8"/>',
  addTabs: '<rect x="2" y="4.5" width="9" height="8.5" rx="1.5"/><path d="M5 2.5h7.5A1.5 1.5 0 0 1 14 4v7M6.5 6.5v4.5M4.25 8.75h4.5"/>',
  reload: '<path d="M12.5 8a4.5 4.5 0 1 1-1.3-3.2M12.5 2.8v2.6H9.9"/>',
  external: '<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5V13H3V4h3.5"/>',
  globe: '<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.8 2 1.8 9 0 11M8 2.5c-1.8 2-1.8 9 0 11"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  chevron: '<path d="M6 4l4 4-4 4"/>',
  warning: '<path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3M8 11.2v.3"/>',
};

export function icon(name, cls = "") {
  const span = document.createElement("span");
  span.className = `icon ${cls}`.trim();
  span.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ""}</svg>`;
  return span;
}

export function favicon(url, fallback = "globe") {
  if (url && /^(https?|data):/.test(url)) {
    const img = h("img", { class: "favicon", src: url, alt: "", referrerpolicy: "no-referrer" });
    img.addEventListener("error", () => img.replaceWith(icon(fallback, "favicon")));
    return img;
  }
  return icon(fallback, "favicon");
}

export function button(label, onClick, { kind = "", iconName, title, disabled } = {}) {
  return h("button", { class: `btn ${kind}`.trim(), onClick, title, disabled },
    iconName ? icon(iconName) : null, label ? h("span", null, label) : null);
}

export function iconButton(iconName, title, onClick, { active = false, cls = "" } = {}) {
  return h("button", { class: `icon-btn ${active ? "on" : ""} ${cls}`.trim(), title, "aria-label": title, onClick }, icon(iconName));
}

export function toggle(label, checked, onChange, title) {
  const input = h("input", { type: "checkbox", role: "switch", checked });
  input.addEventListener("change", () => onChange(input.checked));
  return h("label", { class: "switch", title }, input, h("span", null, label));
}

export function copyText(text) {
  navigator.clipboard.writeText(text).catch(() => {});
}

// --- Popup menus --------------------------------------------------------------

let openMenu = null;

export function closeMenu() {
  openMenu?.remove();
  openMenu = null;
}

/**
 * items: [{ label, onClick, danger, disabled, checked } | "-" ]
 * at: an element to anchor below, or { x, y } for a context menu.
 */
export function showMenu(items, at) {
  closeMenu();
  const doc = at instanceof Element ? at.ownerDocument : document;
  const menu = doc.createElement("div");
  menu.className = "menu";
  for (const item of items) {
    if (item === "-") {
      menu.append(h("div", { class: "menu-sep" }));
      continue;
    }
    const row = h("button", {
      class: `menu-item ${item.danger ? "danger" : ""}`.trim(),
      disabled: item.disabled,
      onClick: () => { closeMenu(); item.onClick?.(); },
    }, h("span", { class: "menu-check" }, item.checked ? "✓" : ""), item.label);
    menu.append(row);
  }
  doc.body.append(menu);
  const rect = at instanceof Element ? at.getBoundingClientRect() : { left: at.x, bottom: at.y, right: at.x };
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const view = doc.defaultView;
  let left = at instanceof Element ? rect.right - width : rect.left;
  left = Math.max(6, Math.min(left, view.innerWidth - width - 6));
  let top = rect.bottom + 4;
  if (top + height > view.innerHeight - 6) top = Math.max(6, view.innerHeight - height - 6);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  openMenu = menu;
  setTimeout(() => {
    const dismiss = (e) => {
      if (!menu.contains(e.target)) {
        closeMenu();
        doc.removeEventListener("mousedown", dismiss, true);
      }
    };
    doc.addEventListener("mousedown", dismiss, true);
  });
}

// --- Dialogs ----------------------------------------------------------------

/** Modal with a text field. Resolves to the text, or null when cancelled. */
export function prompt({ title, message, value = "", confirm = "OK" }) {
  return new Promise((resolve) => {
    const input = h("input", { class: "text-input", value, spellcheck: "false" });
    const finish = (result) => {
      overlay.remove();
      resolve(result);
    };
    const overlay = h("div", { class: "overlay", onMousedown: (e) => { if (e.target === overlay) finish(null); } },
      h("form", { class: "dialog", onSubmit: (e) => { e.preventDefault(); finish(input.value.trim()); } },
        h("h2", null, title),
        message ? h("p", { class: "muted" }, message) : null,
        input,
        h("div", { class: "dialog-actions" },
          h("button", { type: "button", class: "btn", onClick: () => finish(null) }, "Cancel"),
          h("button", { type: "submit", class: "btn primary" }, confirm))));
    overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") finish(null); });
    document.body.append(overlay);
    input.focus();
    input.select();
  });
}

/** Modal holding arbitrary content; returns a function that closes it. */
export function modal(content, { onClose, cls = "" } = {}) {
  const close = () => {
    overlay.remove();
    onClose?.();
  };
  const overlay = h("div", { class: "overlay", onMousedown: (e) => { if (e.target === overlay) close(); } },
    h("div", { class: `dialog large ${cls}`.trim() }, content));
  overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  document.body.append(overlay);
  return close;
}

export function formatCount(n) {
  return n.toLocaleString();
}
