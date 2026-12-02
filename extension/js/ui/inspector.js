// Details for the selected request: Headers, Payload and Timing, as in Chrome.

import { h, iconButton, copyText } from "./dom.js";
import { isError, curlCommand } from "../traffic.js";
import { decodePayload } from "./decode.js";

const PANES = ["Headers", "Payload", "Timing"];

export class Inspector {
  constructor(app) {
    this.app = app;
    this.pane = "Headers";
    this.request = null;
    this.renderedVersion = -1;
    this.decoded = new Map();
    this.collapsed = new Set();
    this.el = h("aside", { class: "inspector" });
    this.render();
  }

  show(request) {
    this.request = request;
    this.render();
  }

  update(kinds) {
    if (kinds.has("traffic") && this.request && this.request.v !== this.renderedVersion) this.render();
  }

  render() {
    const r = this.request;
    const close = iconButton("close", "Hide details", () => this.app.store.setUI({ inspector: false }), { cls: "small" });
    if (!r) {
      this.el.replaceChildren(h("div", { class: "inspector-top" }, h("span", { class: "spacer" }), close),
        h("div", { class: "empty" }, h("h2", null, "No request selected"), h("p", null, "Click a request in any column to see its details.")));
      return;
    }
    this.renderedVersion = r.v;
    const scrollTop = this.body?.scrollTop ?? 0;
    this.body = h("div", { class: "inspector-body" });
    const statusTint = isError(r) ? "red" : r.status == null ? "gray" : r.status < 300 ? "green" : r.status < 400 ? "orange" : "gray";
    const statusText = r.state === "failed" ? "Failed" : r.status != null ? `${r.status}${r.fromCache ? " cache" : ""}` : "Pending";
    this.el.replaceChildren(
      h("div", { class: "inspector-top" },
        h("span", { class: `badge ${statusTint}` }, statusText),
        h("span", { class: "mono small muted" }, r.method),
        h("span", { class: "small muted" }, r.kind),
        h("span", { class: "spacer" }),
        h("button", { class: "link small", onClick: () => copyText(r.url) }, "Copy URL"),
        h("button", { class: "link small", onClick: () => copyText(curlCommand(r)) }, "Copy as cURL"),
        close),
      h("div", { class: "inspector-name", title: r.url }, r.name),
      h("div", { class: "segmented full" }, PANES.map((p) => h("button", { class: p === this.pane ? "on" : "", onClick: () => { this.pane = p; this.render(); } }, p))),
      this.body);
    if (this.pane === "Headers") this.renderHeaders(r);
    else if (this.pane === "Payload") this.renderPayload(r);
    else this.renderTiming(r);
    this.body.scrollTop = scrollTop;
  }

  section(title, { count, note } = {}, ...content) {
    const open = !this.collapsed.has(title);
    const summary = h("summary", null, h("span", null, title), count != null ? h("span", { class: "muted" }, ` (${count})`) : null, note ? h("span", { class: "muted small" }, ` ${note}`) : null);
    const details = h("details", { class: "section", open }, summary, h("div", { class: "section-body" }, ...content));
    details.addEventListener("toggle", () => {
      if (details.open) this.collapsed.delete(title);
      else this.collapsed.add(title);
    });
    this.body.append(details);
  }

  grid(rows) {
    return h("div", { class: "kv" }, rows.map(([k, v]) => [h("div", { class: "k" }, k), h("div", { class: "v" }, v)]));
  }

  renderHeaders(r) {
    const general = [["Request URL", r.url], ["Request Method", r.method]];
    if (r.status != null) general.push(["Status Code", r.statusLine ? `${r.status} · ${r.statusLine}` : String(r.status)]);
    else general.push(["Status", r.state === "failed" ? "(failed)" : "(pending)"]);
    if (r.error) general.push(["Error", r.error]);
    if (r.redirectUrl) general.push(["Redirected To", r.redirectUrl]);
    if (r.ip) general.push(["Remote Address", r.ip]);
    if (r.fromCache) general.push(["Served From", "cache"]);
    if (r.viaServiceWorker) general.push(["Sent By", `the service worker of ${r.initiator} (Chrome doesn't say which tab)`]);
    general.push(["Type", r.type]);
    if (r.initiator) general.push(["Initiator", r.initiator]);
    if (!r.viaServiceWorker) general.push(["Frame", r.frameId === 0 ? "main frame" : `frame ${r.frameId}`]);
    const policy = r.responseHeaders.find((x) => x.name.toLowerCase() === "referrer-policy")?.value;
    if (policy) general.push(["Referrer Policy", policy]);
    this.section("General", {}, this.grid(general));
    if (!r.hasDetails) {
      this.body.append(h("p", { class: "muted small" }, "Captured with Full details off: request and response headers weren't collected."));
      return;
    }
    this.section("Response Headers", { count: r.responseHeaders.length },
      r.responseHeaders.length ? this.grid(r.responseHeaders.map((x) => [x.name, x.value ?? ""])) : h("p", { class: "muted" }, r.state === "pending" ? "Waiting for response…" : "None"));
    this.section("Request Headers", { count: r.requestHeaders.length },
      r.requestHeaders.length ? this.grid(r.requestHeaders.map((x) => [x.name, x.value ?? ""])) : h("p", { class: "muted" }, "None captured"));
  }

  renderPayload(r) {
    if (!r.hasDetails) {
      this.section("Payload", { note: "not captured (Full details off)" });
      return;
    }
    let query = [];
    try { query = [...new URL(r.url).searchParams]; } catch {}
    if (query.length) this.section("Query String Parameters", { count: query.length }, this.grid(query));
    const body = r.body;
    if (body?.form) {
      this.section("Form Data", {}, this.grid(Object.entries(body.form).flatMap(([k, values]) => values.map((v) => [k, v]))));
    }
    if (body?.bytes) {
      const size = `${body.size.toLocaleString()} bytes${body.truncated ? ", truncated" : ""}`;
      const holder = h("div", null, h("p", { class: "muted" }, "Decoding…"));
      this.section("Request Payload", { note: size }, holder);
      this.fillPayload(r, holder);
    }
    if (body?.error) this.section("Request Payload", {}, h("p", { class: "muted" }, body.error));
    if (!query.length && !body) this.body.append(h("p", { class: "muted" }, "This request has no query string or body."));
    this.body.append(h("p", { class: "muted small" }, "Response bodies aren't available to Chrome extensions."));
  }

  async fillPayload(r, holder) {
    let result = this.decoded.get(r.id);
    if (!result) {
      result = await decodePayload(r.body);
      this.decoded.set(r.id, result);
      if (this.decoded.size > 50) this.decoded.delete(this.decoded.keys().next().value);
    }
    const code = h("pre", { class: "code" });
    const show = (decoded) => { code.textContent = (decoded ? result.decoded : result.raw).slice(0, 50000); };
    if (result.decoded) {
      let decodedOn = true;
      const seg = h("div", { class: "segmented small" });
      const draw = () => {
        seg.replaceChildren(
          h("button", { class: decodedOn ? "on" : "", onClick: () => { decodedOn = true; draw(); } }, "Decoded"),
          h("button", { class: decodedOn ? "" : "on", onClick: () => { decodedOn = false; draw(); } }, result.rawLabel));
        show(decodedOn);
      };
      draw();
      holder.replaceChildren(h("div", { class: "decode-bar" }, seg, h("span", { class: "muted small" }, result.note)), code);
    } else {
      show(false);
      holder.replaceChildren(code);
    }
  }

  renderTiming(r) {
    const ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(1)} ms`);
    const started = new Date(r.start);
    const rows = [["Started", `${started.toLocaleTimeString()}.${String(started.getMilliseconds()).padStart(3, "0")}`]];
    if (r.responseStart != null) {
      rows.push(["Waiting for Server", ms(r.responseStart - r.start)]);
      if (r.end != null) rows.push(["Content Download", ms(r.end - r.responseStart)]);
    }
    rows.push(["Total", r.end != null ? ms(r.end - r.start) : "(pending)"]);
    const content = [this.grid(rows)];
    if (r.end != null) {
      const total = Math.max(r.end - r.start, 0.001);
      const wait = ((r.responseStart ?? r.end) - r.start) / total;
      content.push(h("div", { class: "timing-bar", title: "Green: waiting for server · Blue: content download" },
        h("span", { class: "wait", style: { width: `${Math.max(0, Math.min(1, wait)) * 100}%` } }),
        h("span", { class: "download" })));
    }
    this.section("Timing", {}, ...content);
  }
}
