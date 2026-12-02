// Captured requests, indexed by tab and by window, so a group column shows its
// member's history. A redirect chain shares a Chrome requestId but becomes one
// entry per hop, like the DevTools Network panel.

export const KINDS = ["All", "Fetch/XHR", "Doc", "CSS", "JS", "Font", "Img", "Media", "WS", "Other"];

export function kindOf(type) {
  switch (type) {
    case "xmlhttprequest": return "Fetch/XHR";
    case "main_frame":
    case "sub_frame": return "Doc";
    case "stylesheet": return "CSS";
    case "script": return "JS";
    case "font": return "Font";
    case "image":
    case "imageset": return "Img";
    case "media": return "Media";
    case "websocket": return "WS";
    default: return "Other";
  }
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** What DevTools shows in its Name column: last path segment plus query, or the host for "/". */
export function requestName(url) {
  if (url.startsWith("data:")) return url.length > 64 ? url.slice(0, 64) + "…" : url;
  if (url.startsWith("blob:") || url.startsWith("about:")) return url;
  let u;
  try { u = new URL(url); } catch { return url; }
  const path = u.pathname;
  const trailing = path.length > 1 && path.endsWith("/");
  const trimmed = trailing ? path.slice(0, -1) : path;
  const last = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  let name = last ? safeDecode(last) + (trailing ? "/" : "") : (u.host || url);
  if (u.search.length > 1) name += u.search;
  return name;
}

export function pageDomain(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return u.protocol.replace(":", "");
    return u.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function isError(r) {
  return r.state === "failed" || (r.status ?? 0) >= 400;
}

export function matchesFilter(r, kind, text) {
  if (kind !== "All" && r.kind !== kind) return false;
  if (!text) return true;
  const q = text.toLowerCase();
  return r.url.toLowerCase().includes(q)
    || r.method.toLowerCase().includes(q)
    || (r.status != null && String(r.status).startsWith(q));
}

const LIST_CAP = 20000;
const MAX_BODY_BYTES = 256 * 1024;

export class RequestList {
  constructor() {
    this.items = [];
    /** Bumped when items are removed, so incremental readers start over. */
    this.resets = 0;
  }
  append(request) {
    this.items.push(request);
    if (this.items.length > LIST_CAP + 2000) {
      this.items.splice(0, this.items.length - LIST_CAP);
      this.resets++;
    }
  }
  clear() {
    this.items = [];
    this.resets++;
  }
}

/** Copies a webRequest body, capped. Decoding happens only when the request is opened. */
function captureBody(rb) {
  if (!rb) return null;
  if (rb.error) return { error: rb.error };
  if (rb.formData) return { form: rb.formData };
  if (!rb.raw) return null;
  let size = 0;
  const parts = [];
  for (const part of rb.raw) {
    if (part.bytes) {
      const u8 = new Uint8Array(part.bytes);
      size += u8.length;
      parts.push(u8);
    }
  }
  const bytes = new Uint8Array(Math.min(size, MAX_BODY_BYTES));
  let offset = 0;
  for (const p of parts) {
    if (offset >= bytes.length) break;
    const slice = p.subarray(0, bytes.length - offset);
    bytes.set(slice, offset);
    offset += slice.length;
  }
  return { bytes, size, truncated: size > MAX_BODY_BYTES };
}

export class TrafficStore {
  constructor() {
    this.byTab = new Map();
    this.byWindow = new Map();
    this.inFlight = new Map();
    this.hops = new Map();
    this.total = 0;
    /** Bumped on every change; views compare it to know when to redraw. */
    this.version = 0;
  }

  listForTab(tabId) {
    let list = this.byTab.get(tabId);
    if (!list) this.byTab.set(tabId, (list = new RequestList()));
    return list;
  }

  listForWindow(windowId) {
    let list = this.byWindow.get(windowId);
    if (!list) this.byWindow.set(windowId, (list = new RequestList()));
    return list;
  }

  /**
   * Records a new request. `targets` files a tab-less request (from a site's
   * service worker) under the grouped tabs/windows of that site and/or the
   * Background column: { tabs: [ids], windows: [ids], background: bool }.
   */
  begin(d, full, windowId, targets = null) {
    const hop = (this.hops.get(d.requestId) ?? 0) + 1;
    this.hops.set(d.requestId, hop);
    const r = {
      id: `${d.requestId}#${hop}`,
      requestId: d.requestId,
      tabId: d.tabId,
      windowId: windowId ?? null,
      frameId: d.frameId,
      type: d.type,
      kind: kindOf(d.type),
      method: d.method,
      url: d.url,
      name: requestName(d.url),
      initiator: d.initiator ?? null,
      start: d.timeStamp,
      body: full ? captureBody(d.requestBody) : null,
      hasDetails: full,
      state: "pending",
      status: null,
      statusLine: null,
      ip: null,
      fromCache: false,
      requestHeaders: [],
      responseHeaders: [],
      responseStart: null,
      end: null,
      redirectUrl: null,
      error: null,
      viaServiceWorker: !!(targets && (targets.tabs?.length || targets.windows?.length)),
      v: 0,
    };
    this.inFlight.set(d.requestId, r);
    if (targets) {
      if (targets.background) this.listForTab(-1).append(r);
      for (const id of targets.tabs ?? []) this.listForTab(id).append(r);
      for (const id of targets.windows ?? []) this.listForWindow(id).append(r);
    } else {
      this.listForTab(d.tabId).append(r);
      if (windowId != null) this.listForWindow(windowId).append(r);
    }
    this.total++;
    this.version++;
  }

  update(requestId, change, finished = false) {
    const r = this.inFlight.get(requestId);
    if (!r) return;
    change(r);
    r.v++;
    if (finished) {
      this.inFlight.delete(requestId);
      this.hops.delete(requestId);
    }
    this.version++;
  }

  clear(tabs, windows) {
    for (const id of tabs) this.byTab.get(id)?.clear();
    for (const id of windows) this.byWindow.get(id)?.clear();
    this.version++;
  }

  discard(tabs, windows) {
    for (const id of tabs) this.byTab.delete(id);
    for (const id of windows) this.byWindow.delete(id);
  }
}

export function curlCommand(r) {
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const parts = ["curl", q(r.url)];
  if (r.method !== "GET") parts.push(`-X ${r.method}`);
  for (const h of r.requestHeaders) parts.push(`-H ${q(`${h.name}: ${h.value ?? ""}`)}`);
  if (r.body?.form) {
    for (const [k, values] of Object.entries(r.body.form)) for (const v of values) parts.push(`--data-urlencode ${q(`${k}=${v}`)}`);
  } else if (r.body?.bytes) {
    try {
      parts.push(`--data-raw ${q(new TextDecoder("utf-8", { fatal: true }).decode(r.body.bytes))}`);
    } catch { /* binary body: leave it out */ }
  }
  return parts.join(" \\\n  ");
}
