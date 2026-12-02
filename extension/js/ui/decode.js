// Turns a captured request body into something readable. Runs only when the
// user opens a request's Payload tab, never while capturing.

const utf8 = (bytes) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};

function printable(text) {
  if (!text) return null;
  let control = 0;
  const sample = text.slice(0, 4096);
  for (let i = 0; i < sample.length; i++) {
    const c = sample.charCodeAt(i);
    if (c === 0) return null;
    if (c < 0x20 && c !== 9 && c !== 10 && c !== 13) control++;
  }
  return control / sample.length < 0.02 ? text : null;
}

export function prettyJSON(text) {
  const t = text.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return null;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return null;
  }
}

export function looksLikeBase64(text) {
  const t = text.trim();
  if (t.length < 16 || t.length > 2_000_000 || !/^[A-Za-z0-9+/=_-]+$/.test(t)) return false;
  // Plain words and numbers are valid Base64 too; require a mix.
  return [/[A-Z]/, /[a-z]/, /[0-9]/].filter((re) => re.test(t)).length >= 2;
}

function fromBase64(text) {
  let s = text.trim().replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function inflate(bytes, format) {
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** Text, or text after gzip/zlib/raw-deflate inflation, with the steps taken. */
async function readable(bytes) {
  const text = printable(utf8(bytes));
  if (text) return withJSON(text, []);
  const formats = [];
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) formats.push("gzip");
  if ((bytes[0] & 0x0f) === 8 && ((bytes[0] << 8) | bytes[1]) % 31 === 0) formats.push("deflate");
  formats.push("deflate-raw");
  for (const format of formats) {
    const out = await inflate(bytes, format);
    const t = out && printable(utf8(out));
    if (t) return withJSON(t, [format === "deflate" ? "zlib" : format]);
  }
  return null;
}

function withJSON(text, steps) {
  const pretty = prettyJSON(text);
  return pretty ? { text: pretty, steps: [...steps, "JSON"] } : { text, steps: [...steps, "text"] };
}

function hexDump(bytes, limit = 4096) {
  const lines = [];
  const n = Math.min(bytes.length, limit);
  for (let off = 0; off < n; off += 16) {
    const row = bytes.subarray(off, Math.min(off + 16, n));
    const hex = [...row].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = [...row].map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${off.toString(16).padStart(6, "0")}  ${hex.padEnd(48)}  ${ascii}`);
  }
  if (bytes.length > limit) lines.push(`… ${bytes.length - limit} more bytes`);
  return lines.join("\n");
}

/**
 * body: { bytes, size, truncated } as captured.
 * Returns { raw, rawLabel, decoded?, note? }.
 */
export async function decodePayload(body) {
  const text = utf8(body.bytes);
  if (text != null) {
    const raw = prettyJSON(text) ?? text;
    if (looksLikeBase64(text)) {
      const bytes = fromBase64(text);
      const result = bytes && (await readable(bytes));
      if (result) return { raw, rawLabel: "Raw", decoded: result.text, note: ["Base64", ...result.steps].join(" → ") };
    }
    return { raw, rawLabel: "Raw" };
  }
  const raw = toBase64(body.bytes);
  const result = await readable(body.bytes);
  if (result) return { raw, rawLabel: "Base64", decoded: result.text, note: ["Binary", ...result.steps].join(" → ") };
  return { raw, rawLabel: "Base64", decoded: hexDump(body.bytes), note: `Binary · ${body.size.toLocaleString()} bytes, hex preview` };
}
