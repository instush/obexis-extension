// Launches a throwaway Chrome (its own temporary profile, never your real one)
// with the Obexis extension loaded, opens a few pages, and serves a small local
// control API for driving it and taking screenshots from the shell.
//
// Usage:
//   node scripts/dev/test-chrome.mjs <profileDir> <controlPort> [extensionDir]
//   OPEN_URLS="https://example.com/,https://news.ycombinator.com/" node ...   (optional)
//
// Control API (127.0.0.1:<controlPort>):
//   POST /sw                    body = JS evaluated in the service worker
//   POST /app                   body = JS evaluated in the Obexis window (opens it if needed)
//   POST /page?tab=A            body = JS evaluated in tab A (A, B, C are opened at start)
//   POST /open?label=X          body = URL to open as a new tab labelled X
//   GET  /shot?target=app&path=/tmp/x.png   screenshot of the Obexis window (or tab A…)
//   GET  /targets               list of Chrome targets
//
// JS runs with a user gesture, so clicks can open the floating window.
// Chrome 137+ ignores --load-extension, so the extension is loaded over the
// DevTools pipe (Extensions.loadUnpacked).
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [profile, controlPort, extArg] = process.argv.slice(2);
if (!profile || !controlPort) {
  console.error("usage: node test-chrome.mjs <profileDir> <controlPort> [extensionDir]");
  process.exit(1);
}
const extDir = extArg ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../extension");

const proc = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-search-engine-choice-screen", "about:blank",
], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
proc.on("exit", () => process.exit(0));

const toChrome = proc.stdio[3];
const fromChrome = proc.stdio[4];
let nextId = 0;
let buffer = "";
const waiting = new Map();
const exceptions = [];
fromChrome.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\0")) >= 0) {
    const msg = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    if (msg.id && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    } else if (msg.method === "Runtime.exceptionThrown") {
      exceptions.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    }
  }
});
const cdp = (method, params = {}, sessionId) => new Promise((resolve) => {
  const msg = { id: ++nextId, method, params };
  if (sessionId) msg.sessionId = sessionId;
  waiting.set(msg.id, resolve);
  toChrome.write(JSON.stringify(msg) + "\0");
});

const loaded = await cdp("Extensions.loadUnpacked", { path: extDir });
const extId = loaded.result?.id;
console.log("extension", extId ?? JSON.stringify(loaded.error));

const labels = {};
async function open(label, url, newWindow = false) {
  const r = await cdp("Target.createTarget", { url, newWindow });
  labels[label] = r.result?.targetId;
}
const urls = (process.env.OPEN_URLS ?? "https://example.com/,https://en.wikipedia.org/wiki/Packet_analyzer,https://news.ycombinator.com/").split(",");
for (const [i, url] of urls.entries()) await open(String.fromCharCode(65 + i), url, i === 2);

async function targets() {
  return (await cdp("Target.getTargets")).result.targetInfos;
}

const sessions = new Map();
async function session(targetId) {
  if (sessions.has(targetId)) return sessions.get(targetId);
  const { result } = await cdp("Target.attachToTarget", { targetId, flatten: true });
  sessions.set(targetId, result.sessionId);
  await cdp("Runtime.enable", {}, result.sessionId);
  return result.sessionId;
}

async function evalIn(targetId, expression) {
  const sid = await session(targetId);
  const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sid);
  return r.result?.exceptionDetails ? { error: r.result.exceptionDetails.exception?.description } : r.result?.result?.value;
}

async function workerTarget() {
  return (await targets()).find((t) => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${extId}/`));
}

async function appTarget() {
  const find = async () => (await targets()).find((t) => t.type === "page" && t.url.startsWith(`chrome-extension://${extId}/app.html`));
  let t = await find();
  if (!t) {
    // The service worker sleeps while Obexis is closed; then open the page directly.
    const sw = await workerTarget();
    if (sw) await evalIn(sw.targetId, "openObexis()");
    else await cdp("Target.createTarget", { url: `chrome-extension://${extId}/app.html`, newWindow: true });
    for (let i = 0; i < 20 && !t; i++) {
      await new Promise((r) => setTimeout(r, 250));
      t = await find();
    }
  }
  return t;
}

async function targetFor(name) {
  if (name === "app") return (await appTarget())?.targetId;
  return labels[name];
}

http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    const url = new URL(req.url, "http://localhost");
    let out;
    try {
      if (url.pathname === "/sw") {
        const t = await workerTarget();
        out = t ? await evalIn(t.targetId, body) : { error: "service worker not running" };
      } else if (url.pathname === "/app") {
        const t = await appTarget();
        out = t ? await evalIn(t.targetId, body) : { error: "Obexis window not found" };
      } else if (url.pathname === "/page") {
        out = await evalIn(labels[url.searchParams.get("tab")], body);
      } else if (url.pathname === "/open") {
        await open(url.searchParams.get("label"), body);
        out = "ok";
      } else if (url.pathname === "/shot") {
        const targetId = await targetFor(url.searchParams.get("target") ?? "app");
        const sid = await session(targetId);
        const shot = await cdp("Page.captureScreenshot", { format: "png" }, sid);
        fs.writeFileSync(url.searchParams.get("path"), Buffer.from(shot.result.data, "base64"));
        out = "saved";
      } else if (url.pathname === "/targets") {
        out = (await targets()).map((t) => `${t.type} ${t.url}`);
      } else if (url.pathname === "/errors") {
        out = exceptions;
      } else {
        out = { error: "unknown endpoint" };
      }
    } catch (e) {
      out = { error: String(e) };
    }
    res.end(JSON.stringify(out) + "\n");
  });
}).listen(Number(controlPort), "127.0.0.1");
console.log("control on", controlPort);
