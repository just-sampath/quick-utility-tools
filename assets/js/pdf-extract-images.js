const GENERAL = new Set(["/ASCIIHexDecode", "/ASCII85Decode", "/LZWDecode", "/FlateDecode", "/RunLengthDecode"]);
const SKIP = { "/CCITTFaxDecode": "ccitt", "/JBIG2Decode": "jbig2", "/JPXDecode": "jpx" };
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const HIDDEN = 2 | 32;
const NEWLINE = Uint8Array.of(10);
const PNG_SIG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

function pdfOk(code) {
  return code === 0 || code === 3;
}

function pdfReadJson(q, path) {
  const json = JSON.parse(new TextDecoder().decode(q.FS.readFile(path)));
  q.FS.unlink(path);
  return json;
}

function refOf(value) {
  return typeof value === "string" && /^\d+ \d+ R$/.test(value) ? value : null;
}

function pdfResolve(objects, value) {
  const ref = refOf(value);
  if (!ref) return value;
  const o = objects["obj:" + ref];
  return o?.value ?? o?.stream?.dict ?? value;
}

function dictOf(objects, value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  const resolved = pdfResolve(objects, value);
  return resolved && typeof resolved === "object" && !Array.isArray(resolved) ? resolved : null;
}

function copyBytes(bytes) {
  const out = new Uint8Array(bytes.length);
  out.set(bytes);
  return out;
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function latin1(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

function wideForms(text) {
  const units = Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
  return [
    Uint8Array.from([0xfe, 0xff, ...units.flatMap((n) => [n >> 8, n & 255])]),
    Uint8Array.from([0xff, 0xfe, ...units.flatMap((n) => [n & 255, n >> 8])]),
    Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)]),
  ];
}

function writtenForms(bytes) {
  const escapes = { 8: "\\b", 9: "\\t", 10: "\\n", 12: "\\f", 13: "\\r", 40: "\\(", 41: "\\)", 92: "\\\\" };
  const literal = [...bytes].map((c) => escapes[c] || ((c >= 32 && c < 127) || c >= 160 ? String.fromCharCode(c) : `\\${c.toString(8).padStart(3, "0")}`)).join("");
  return [latin1(`<${[...bytes].map((c) => c.toString(16).padStart(2, "0")).join("")}>`), latin1(`(${literal})`)];
}

function includesBytes(bytes, find) {
  for (let at = bytes.indexOf(find[0]); at >= 0; at = bytes.indexOf(find[0], at + 1)) {
    if (find.every((c, i) => bytes[at + i] === c)) return true;
  }
  return false;
}

function hexBytes(hex) {
  if (!hex || hex.length % 2) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const n = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(n)) return null;
    out[i] = n;
  }
  return out;
}

function isSpace(c) {
  return c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
}

function isDelim(c) {
  return isSpace(c) || c === 37 || c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47;
}

function decodeName(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 35 && i + 2 < bytes.length) {
      const n = Number.parseInt(String.fromCharCode(bytes[i + 1], bytes[i + 2]), 16);
      if (!Number.isNaN(n)) {
        text += String.fromCharCode(n);
        i += 2;
        continue;
      }
    }
    text += String.fromCharCode(bytes[i]);
  }
  return text;
}

function nextToken(bytes, start) {
  const n = bytes.length;
  let i = start;
  while (i < n) {
    while (i < n && isSpace(bytes[i])) i++;
    if (i >= n) return null;
    const c = bytes[i];
    if (c === 37) {
      while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++;
      continue;
    }
    if (c === 40) {
      i++;
      let depth = 1;
      while (i < n && depth) {
        if (bytes[i] === 92) {
          i += i + 1 < n ? 2 : 1;
          continue;
        }
        if (bytes[i] === 40) depth++;
        else if (bytes[i] === 41) depth--;
        i++;
      }
      return { kind: "other", end: i };
    }
    if (c === 60) {
      if (bytes[i + 1] === 60) return { kind: "other", end: i + 2 };
      i++;
      while (i < n && bytes[i] !== 62) i++;
      return { kind: "other", end: Math.min(n, i + 1) };
    }
    if (c === 62) return { kind: "other", end: i + (bytes[i + 1] === 62 ? 2 : 1) };
    if (c === 91 || c === 93) return { kind: "other", end: i + 1 };
    if (c === 47) {
      i++;
      const from = i;
      while (i < n && !isDelim(bytes[i])) i++;
      return { kind: "name", value: "/" + decodeName(bytes.subarray(from, i)), end: i };
    }
    const from = i;
    while (i < n && !isDelim(bytes[i])) i++;
    if (i === from) return { kind: "other", end: i + 1 };
    let word = "";
    for (let k = from; k < i; k++) word += String.fromCharCode(bytes[k]);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) return { kind: "other", end: i };
    return { kind: "word", value: word, end: i };
  }
  return null;
}

function findKeyword(bytes, start, word) {
  let i = start;
  while (i < bytes.length) {
    const tok = nextToken(bytes, i);
    if (!tok) return null;
    if (tok.kind === "word" && tok.value === word) return tok;
    i = tok.end;
  }
  return null;
}

function findRawEI(bytes, from) {
  for (let i = from; i + 1 < bytes.length; i++) {
    if (bytes[i] !== 69 || bytes[i + 1] !== 73) continue;
    const before = i === from || isSpace(bytes[i - 1]);
    const after = i + 2 >= bytes.length || isDelim(bytes[i + 2]);
    if (before && after) return i + 2;
  }
  return -1;
}

function scanContent(bytes) {
  const draws = [];
  let inline = 0;
  let i = 0;
  let prevName = "";
  while (i < bytes.length) {
    const tok = nextToken(bytes, i);
    if (!tok) break;
    i = tok.end;
    if (tok.kind === "name") {
      prevName = tok.value;
      continue;
    }
    if (tok.kind === "word" && (tok.value === "Do" || tok.value === "scn" || tok.value === "SCN") && prevName) {
      draws.push({ name: prevName, table: tok.value === "Do" ? "/XObject" : "/Pattern" });
      prevName = "";
      continue;
    }
    if (tok.kind === "word" && tok.value === "BI") {
      inline++;
      prevName = "";
      const id = findKeyword(bytes, i, "ID");
      if (!id) return { draws, inline };
      let data = id.end;
      if (data < bytes.length && isSpace(bytes[data])) data++;
      const ei = findRawEI(bytes, data);
      if (ei < 0) return { draws, inline };
      i = ei;
      continue;
    }
    prevName = "";
  }
  return { draws, inline };
}

function filtersOf(filter) {
  if (!filter) return [];
  return Array.isArray(filter) ? filter : [filter];
}

function classifyFilters(filters) {
  let special = null;
  for (const filter of filters) {
    if (typeof filter !== "string" || GENERAL.has(filter)) continue;
    if (special) return { skip: SKIP[filter] || SKIP[special] || "other" };
    special = filter;
  }
  if (!special) return { kind: "samples" };
  if (special === "/DCTDecode" && filters[filters.length - 1] === "/DCTDecode") return { kind: "jpeg" };
  return { skip: SKIP[special] || "other" };
}

function lookupColorSpace(objects, resources, cs, depth = 0) {
  if (depth > 6 || cs == null) return null;
  const ref = refOf(cs);
  if (ref) {
    const o = objects["obj:" + ref];
    if (!o) return null;
    if (Array.isArray(o.value) || typeof o.value === "string") return lookupColorSpace(objects, resources, o.value, depth + 1);
    if (o.stream) return cs;
    return o.value ?? null;
  }
  if (typeof cs === "string" && cs.startsWith("/") && cs !== "/DeviceGray" && cs !== "/DeviceRGB" && cs !== "/DeviceCMYK") {
    const table = dictOf(objects, resources?.["/ColorSpace"]);
    if (table && table[cs] != null) return lookupColorSpace(objects, resources, table[cs], depth + 1);
  }
  return cs;
}

function colorInfo(objects, cs) {
  if (cs === "/DeviceRGB") return { channels: 3, indexed: null };
  if (cs === "/DeviceGray") return { channels: 1, indexed: null };
  if (!Array.isArray(cs)) return null;
  if (cs[0] === "/ICCBased") {
    const n = pdfResolve(objects, cs[1])?.["/N"];
    if (n === 1 || n === 3) return { channels: n, indexed: null };
    return null;
  }
  if (cs[0] === "/Indexed") {
    const base = colorInfo(objects, lookupColorSpace(objects, null, cs[1]));
    if (!base || base.indexed) return null;
    const hival = pdfResolve(objects, cs[2]);
    if (!Number.isInteger(hival) || hival < 0 || hival > 255) return null;
    return { channels: base.channels, indexed: { hival, lookup: cs[3] } };
  }
  return null;
}

function decodeOk(dict, info) {
  const decode = dict["/Decode"];
  if (decode == null) return true;
  if (!Array.isArray(decode)) return false;
  if (info.indexed) return decode.length === 2 && decode[0] === 0 && decode[1] === info.indexed.hival;
  if (decode.length !== info.channels * 2) return false;
  for (let i = 0; i < info.channels; i++) if (decode[i * 2] !== 0 || decode[i * 2 + 1] !== 1) return false;
  return true;
}

function maskInfo(objects, dict, width, height) {
  if (!("/SMask" in dict)) return { ok: true, ref: null };
  const ref = refOf(dict["/SMask"]);
  const mask = ref && objects["obj:" + ref]?.stream?.dict;
  if (!mask || mask["/ImageMask"] || "/SMask" in mask) return { ok: false };
  if (mask["/BitsPerComponent"] !== 8 || mask["/Width"] !== width || mask["/Height"] !== height) return { ok: false };
  if (classifyFilters(filtersOf(mask["/Filter"])).kind !== "samples") return { ok: false };
  const space = colorInfo(objects, lookupColorSpace(objects, null, mask["/ColorSpace"]));
  if (!space || space.channels !== 1 || space.indexed || !decodeOk(mask, space)) return { ok: false };
  return { ok: true, ref };
}

function describeImage(objects, dict, resources) {
  if (!dict || dict["/Subtype"] !== "/Image" || dict["/ImageMask"]) return { skip: "other" };
  const filters = classifyFilters(filtersOf(dict["/Filter"]));
  if (filters.skip) return filters;
  if (filters.kind === "jpeg") return { kind: "jpeg", note: "/SMask" in dict ? "transparent" : "" };
  const width = dict["/Width"];
  const height = dict["/Height"];
  if (dict["/BitsPerComponent"] !== 8 || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return { skip: "other" };
  const space = colorInfo(objects, lookupColorSpace(objects, resources, dict["/ColorSpace"]));
  if (!space || !decodeOk(dict, space)) return { skip: "other" };
  const mask = maskInfo(objects, dict, width, height);
  if (!mask.ok) return { skip: "other" };
  let palette = null;
  if (space.indexed) {
    const lookup = pdfResolve(objects, space.indexed.lookup);
    if (typeof lookup === "string") space.indexed.lookup = lookup;
    else palette = refOf(space.indexed.lookup);
    if (!palette && typeof lookup !== "string") return { skip: "other" };
  }
  return { kind: "samples", width, height, channels: space.channels, indexed: space.indexed, mask: mask.ref, palette };
}

function pageDicts(objects) {
  const root = dictOf(objects, objects.trailer?.value?.["/Root"]);
  const out = [];
  const seen = new Set();
  function walk(node) {
    const dict = dictOf(objects, node);
    if (!dict || seen.has(dict)) return;
    seen.add(dict);
    if (Array.isArray(dict["/Kids"]) && dict["/Type"] !== "/Page") {
      for (const kid of dict["/Kids"]) walk(kid);
      return;
    }
    if (dict["/Type"] === "/Page" || dict["/Contents"]) out.push(dict);
  }
  if (root) walk(root["/Pages"]);
  return out;
}

function resourcesOf(objects, page) {
  let dict = page;
  const seen = new Set();
  while (dict && !seen.has(dict)) {
    seen.add(dict);
    if (dict["/Resources"]) return dictOf(objects, dict["/Resources"]) || {};
    dict = dict["/Parent"] ? dictOf(objects, dict["/Parent"]) : null;
  }
  return {};
}

function streamRefs(objects, value) {
  const ref = refOf(value);
  if (ref) {
    const o = objects["obj:" + ref];
    if (Array.isArray(o?.value)) return o.value.flatMap((item) => streamRefs(objects, item));
    return o?.stream ? [ref] : [];
  }
  if (Array.isArray(value)) return value.flatMap((item) => streamRefs(objects, item));
  return [];
}

const drawsMore = (dict) => dict?.["/Subtype"] === "/Form" || dict?.["/PatternType"] === 1;

function formRefs(objects, resources, into, found = []) {
  const tables = ["/XObject", "/Pattern"].map((key) => dictOf(objects, resources?.[key]));
  for (const value of [...found, ...tables.flatMap((table) => Object.values(table || {}))]) {
    const ref = refOf(value);
    if (!ref || into.has(ref)) continue;
    const dict = objects["obj:" + ref]?.stream?.dict;
    if (!drawsMore(dict)) continue;
    into.add(ref);
    formRefs(objects, dict["/Resources"] ? dictOf(objects, dict["/Resources"]) || {} : resources, into);
  }
}

function annotationLooks(objects, page) {
  const annots = pdfResolve(objects, page["/Annots"]);
  if (!Array.isArray(annots)) return [];
  return annots.flatMap((item) => {
    const annot = dictOf(objects, item);
    if (!annot || (Number(annot["/F"]) || 0) & HIDDEN) return [];
    const look = dictOf(objects, annot["/AP"])?.["/N"];
    const ref = refOf(look);
    if (ref && objects["obj:" + ref]?.stream) return [ref];
    const state = refOf(dictOf(objects, look)?.[annot["/AS"]]);
    return state ? [state] : [];
  });
}

function walkForm(ref, resources, pageNum, walked, state) {
  const dict = state.objects["obj:" + ref]?.stream?.dict;
  const bytes = state.streams.get(ref);
  if (!bytes || !drawsMore(dict)) return;
  const own = dict["/Resources"] ? dictOf(state.objects, dict["/Resources"]) || {} : resources;
  if (!walked.has(ref)) walked.set(ref, new Set());
  if (walked.get(ref).has(own)) return;
  walked.get(ref).add(own);
  walkContent(bytes, own, pageNum, walked, state);
}

function walkContent(bytes, resources, pageNum, walked, state) {
  const scanned = scanContent(bytes);
  state.inline += scanned.inline;
  for (const { name, table } of scanned.draws) {
    const ref = refOf(dictOf(state.objects, resources?.[table])?.[name]);
    if (!ref) continue;
    const dict = state.objects["obj:" + ref]?.stream?.dict;
    if (dict?.["/Subtype"] !== "/Image") {
      walkForm(ref, resources, pageNum, walked, state);
      continue;
    }
    let item = state.images.get(ref);
    if (!item) {
      item = { ref, dict, resources, pages: [], order: state.order++ };
      state.images.set(ref, item);
    }
    if (!item.pages.includes(pageNum)) item.pages.push(pageNum);
  }
}

function readStructure(q, pw, src) {
  if (!pdfOk(qpdfExec(q, [...pw, "--json=2", "--json-key=qpdf", "--json-stream-data=none", src, "/job/dicts.json"]))) {
    return { passwordProblem: qpdfPasswordProblem() };
  }
  return { objects: pdfReadJson(q, "/job/dicts.json").qpdf[1] };
}

function streamBytes(q, stream) {
  if (!stream?.datafile) return null;
  try {
    const bytes = copyBytes(q.FS.readFile(stream.datafile));
    try {
      q.FS.unlink(stream.datafile);
    } catch {}
    return bytes;
  } catch {
    return null;
  }
}

function exportStreams(q, pw, src, refs, level) {
  const unique = [...new Set(refs)];
  const out = new Map();
  if (!unique.length) return out;
  for (let i = 0; i < unique.length; i += 40) {
    const batch = unique.slice(i, i + 40);
    const args = [...pw, "--json=2", "--json-key=qpdf", "--json-stream-data=file", "--json-stream-prefix=/job/s", "--decode-level=" + level];
    for (const ref of batch) args.push("--json-object=" + ref.split(" ").slice(0, 2).join(","));
    args.push(src, "/job/data.json");
    if (!pdfOk(qpdfExec(q, args))) return null;
    let objects;
    try {
      objects = pdfReadJson(q, "/job/data.json").qpdf[1];
    } catch {
      return null;
    }
    for (const ref of batch) {
      const bytes = streamBytes(q, objects["obj:" + ref]?.stream);
      if (bytes) out.set(ref, bytes);
    }
  }
  return out;
}

function isJpeg(bytes) {
  return Boolean(bytes && bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8);
}

async function decodeFlate(bytes) {
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

function decodeAsciiHex(bytes) {
  let hex = "";
  for (const c of bytes) {
    if (isSpace(c)) continue;
    if (c === 62) break;
    const ch = String.fromCharCode(c);
    if (!/^[0-9A-Fa-f]$/.test(ch)) return null;
    hex += ch;
  }
  if (hex.length % 2) hex += "0";
  return hexBytes(hex);
}

function write85(out, group, keep) {
  let value = 0;
  for (const n of group) value = value * 85 + n;
  const bytes = [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  for (let i = 0; i < keep; i++) out.push(bytes[i]);
}

function decodeAscii85(bytes) {
  const out = [];
  let group = [];
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (isSpace(c)) continue;
    if (c === 126) {
      if (bytes[i + 1] !== 62) return null;
      break;
    }
    if (c === 122) {
      if (group.length) return null;
      out.push(0, 0, 0, 0);
      continue;
    }
    if (c < 33 || c > 117) return null;
    group.push(c - 33);
    if (group.length === 5) {
      write85(out, group, 4);
      group = [];
    }
  }
  if (group.length === 1) return null;
  if (group.length > 1) {
    const keep = group.length - 1;
    while (group.length < 5) group.push(84);
    write85(out, group, keep);
  }
  return Uint8Array.from(out);
}

function decodeRunLength(bytes) {
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    const n = bytes[i++];
    if (n === 128) break;
    if (n < 128) {
      if (i + n >= bytes.length) return null;
      for (let k = 0; k <= n; k++) out.push(bytes[i++]);
    } else {
      if (i >= bytes.length) return null;
      const value = bytes[i++];
      for (let k = 0; k < 257 - n; k++) out.push(value);
    }
  }
  return Uint8Array.from(out);
}

async function peelJpeg(bytes, filters) {
  if (isJpeg(bytes)) return bytes;
  let data = bytes;
  for (const filter of filters) {
    if (filter === "/DCTDecode") return isJpeg(data) ? data : null;
    if (filter === "/FlateDecode") data = await decodeFlate(data);
    else if (filter === "/ASCIIHexDecode") data = decodeAsciiHex(data);
    else if (filter === "/ASCII85Decode") data = decodeAscii85(data);
    else if (filter === "/RunLengthDecode") data = decodeRunLength(data);
    else return null;
    if (!data) return null;
  }
  return isJpeg(data) ? data : null;
}

function paeth(left, up, upLeft) {
  const p = left + up - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - up);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  if (pb <= pc) return up;
  return upLeft;
}

function unfilterPng(data, width, height, channels) {
  const stride = width * channels;
  if (data.length !== height * (stride + 1)) return null;
  const out = new Uint8Array(stride * height);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = data[src++];
    const row = out.subarray(y * stride, (y + 1) * stride);
    const prev = y ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const raw = data[src++];
      const left = x >= channels ? row[x - channels] : 0;
      const up = prev ? prev[x] : 0;
      const upLeft = prev && x >= channels ? prev[x - channels] : 0;
      if (filter === 0) row[x] = raw;
      else if (filter === 1) row[x] = (raw + left) & 255;
      else if (filter === 2) row[x] = (raw + up) & 255;
      else if (filter === 3) row[x] = (raw + ((left + up) >> 1)) & 255;
      else if (filter === 4) row[x] = (raw + paeth(left, up, upLeft)) & 255;
      else return null;
    }
  }
  return out;
}

function samplesOf(data, width, height, channels) {
  if (!data) return null;
  const stride = width * channels;
  const need = stride * height;
  if (!Number.isSafeInteger(need) || need < 1) return null;
  if (data.length === need) return data;
  if (data.length === height * (stride + 1)) return unfilterPng(data, width, height, channels);
  return null;
}

function chunk(type, data) {
  const body = new Uint8Array(4 + data.length);
  body.set(latin1(type), 0);
  body.set(data, 4);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(body, 4);
  view.setUint32(8 + data.length, crc32(body));
  return out;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function pngBytes(width, height, channels, samples) {
  const stride = width * channels;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    raw[at] = 0;
    raw.set(samples.subarray(y * stride, (y + 1) * stride), at + 1);
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  return concat([PNG_SIG, chunk("IHDR", ihdr), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array())]);
}

function jpegImage(item, bytes) {
  if (!isJpeg(bytes)) return null;
  const width = item.dict["/Width"];
  const height = item.dict["/Height"];
  return {
    bytes,
    ext: "jpg",
    mime: "image/jpeg",
    width: Number.isInteger(width) ? width : 0,
    height: Number.isInteger(height) ? height : 0,
    pages: item.pages,
    note: item.info.note || "",
  };
}

function paletteOf(q, pw, src, text, size) {
  const plain = pdfStringBytes(text);
  if (plain && plain.length >= size) return plain;
  if (!text.startsWith("u:")) return null;
  const forms = wideForms(text.slice(2)).filter((bytes) => bytes.length >= size);
  if (!forms.length || !pdfOk(qpdfExec(q, [...pw, "--decrypt", "--object-streams=disable", "--stream-data=preserve", src, "/job/plain.pdf"]))) return null;
  const file = q.FS.readFile("/job/plain.pdf");
  q.FS.unlink("/job/plain.pdf");
  return forms.find((bytes) => writtenForms(bytes).some((form) => includesBytes(file, form))) || null;
}

async function pngImage(item, data, readPalette) {
  const { width, height, channels, indexed, mask, palette } = item.info;
  const stored = samplesOf(data.get(item.ref), width, height, indexed ? 1 : channels);
  if (!stored) return null;
  let samples = stored;
  if (indexed) {
    const pal = palette ? data.get(palette) : readPalette(indexed.lookup, (indexed.hival + 1) * channels);
    if (!pal || pal.length < (indexed.hival + 1) * channels) return null;
    const expanded = new Uint8Array(stored.length * channels);
    for (let i = 0; i < stored.length; i++) {
      const index = stored[i];
      if (index > indexed.hival) return null;
      expanded.set(pal.subarray(index * channels, (index + 1) * channels), i * channels);
    }
    samples = expanded;
  }
  let outChannels = channels;
  if (mask) {
    const alpha = samplesOf(data.get(mask), width, height, 1);
    if (!alpha) return null;
    const merged = new Uint8Array(alpha.length * (channels + 1));
    const step = channels + 1;
    for (let i = 0; i < alpha.length; i++) {
      merged.set(samples.subarray(i * channels, (i + 1) * channels), i * step);
      merged[i * step + channels] = alpha[i];
    }
    samples = merged;
    outChannels = step;
  }
  return {
    bytes: await pngBytes(width, height, outChannels, samples),
    ext: "png",
    mime: "image/png",
    width,
    height,
    pages: item.pages,
    note: "",
  };
}

async function pdfExtractImages(q, pw, src, progress) {
  const structure = readStructure(q, pw, src);
  if (!structure.objects) return { ok: false, passwordProblem: Boolean(structure.passwordProblem) };
  const objects = structure.objects;
  const pages = pageDicts(objects);
  const contentRefs = [];
  const forms = new Set();
  for (const page of pages) {
    contentRefs.push(...streamRefs(objects, page["/Contents"]));
    formRefs(objects, resourcesOf(objects, page), forms, annotationLooks(objects, page));
  }
  const streams = exportStreams(q, pw, src, [...contentRefs, ...forms], "generalized");
  if (!streams) return { ok: false, passwordProblem: qpdfPasswordProblem() };
  const state = { objects, streams, images: new Map(), inline: 0, order: 0 };
  pages.forEach((page, index) => {
    const resources = resourcesOf(objects, page);
    const contents = streamRefs(objects, page["/Contents"]).map((ref) => streams.get(ref)).filter(Boolean);
    const walked = new Map();
    walkContent(concat(contents.flatMap((bytes) => [bytes, NEWLINE])), resources, index + 1, walked, state);
    for (const ref of annotationLooks(objects, page)) walkForm(ref, {}, index + 1, walked, state);
  });
  const skipped = { ccitt: 0, jbig2: 0, jpx: 0, inline: state.inline, other: 0 };
  const prepared = [];
  for (const item of [...state.images.values()].sort((a, b) => a.order - b.order)) {
    const info = describeImage(objects, item.dict, item.resources);
    if (info.skip) skipped[info.skip]++;
    else prepared.push({ ...item, info });
  }
  if (prepared.length) progress?.("Reading pictures…");
  const jpegRefs = [];
  const sampleRefs = [];
  for (const item of prepared) {
    if (item.info.kind === "jpeg") jpegRefs.push(item.ref);
    else {
      sampleRefs.push(item.ref);
      if (item.info.mask) sampleRefs.push(item.info.mask);
      if (item.info.palette) sampleRefs.push(item.info.palette);
    }
  }
  const jpegData = exportStreams(q, pw, src, jpegRefs, "generalized");
  if (!jpegData) return { ok: false, passwordProblem: qpdfPasswordProblem() };
  const retry = jpegRefs.filter((ref) => !isJpeg(jpegData.get(ref)));
  if (retry.length) {
    const again = exportStreams(q, pw, src, retry, "none");
    if (!again) return { ok: false, passwordProblem: qpdfPasswordProblem() };
    for (const ref of retry) if (again.has(ref)) jpegData.set(ref, again.get(ref));
  }
  const sampleData = exportStreams(q, pw, src, sampleRefs, "generalized");
  if (!sampleData) return { ok: false, passwordProblem: qpdfPasswordProblem() };
  const images = [];
  for (let i = 0; i < prepared.length; i++) {
    progress?.(`Reading pictures… ${i + 1} of ${prepared.length}`);
    const item = prepared[i];
    const built = item.info.kind === "jpeg" ? jpegImage(item, await peelJpeg(jpegData.get(item.ref), filtersOf(item.dict["/Filter"]))) : await pngImage(item, sampleData, (text, size) => paletteOf(q, pw, src, text, size));
    if (!built) skipped.other++;
    else images.push(built);
  }
  return { ok: true, pages: pages.length, images, skipped };
}
