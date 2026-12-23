importScripts("../../assets/js/qpdf.js");

const REF = /^\d+ \d+ R$/;
const MAX_SCRIPT_CHARS = 4000;
const MAX_SCRIPT_STREAMS = 40;
const AUTO = new Set(["open", "docscript", "close", "save", "saved", "print", "printed", "pageopen", "pageclose"]);
const DOC_EVENTS = { "/WC": "close", "/WS": "save", "/DS": "saved", "/WP": "print", "/DP": "printed" };
const PAGE_EVENTS = { "/O": "pageopen", "/C": "pageclose" };
const ANNOT_PAGE_EVENTS = { "/PO": "pageopen", "/PV": "pageopen", "/PC": "pageclose", "/PI": "pageclose" };
const FILE_ACTIONS = new Set(["/GoToR", "/GoToE", "/ImportData"]);
const RISKY_ACTIONS = new Set(["/JavaScript", "/Launch", "/URI", "/SubmitForm", ...FILE_ACTIONS]);
const SAFE_ACTIONS = new Set(["/GoTo", "/Named", "/Hide", "/ResetForm", "/SetOCGState", "/Thread", "/Trans", "/GoTo3DView", "/Rendition", "/Sound", "/Movie", "/RichMediaExecute", "/GoToDp"]);
const MEDIA = new Set(["/RichMedia", "/3D", "/Movie", "/Sound", "/Screen"]);

function decodeText(raw) {
  if (typeof raw !== "string") return "";
  if (raw.startsWith("u:")) return raw.slice(2);
  if (raw.startsWith("b:")) {
    const hex = raw.slice(2);
    let s = "";
    for (let i = 0; i + 1 < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    return s;
  }
  return "";
}

function decodeBytes(bytes) {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
}

function readable(text) {
  if (!text) return true;
  let odd = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 0xfffd) odd++;
  }
  return odd / text.length < 0.05;
}

function withPassword(password, args) {
  return password ? ["--password=" + password, ...args] : args;
}

function isDict(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function scan(json) {
  const objects = (json.qpdf && json.qpdf[1]) || {};
  const deref = (v) => {
    for (let i = 0; i < 20 && typeof v === "string" && REF.test(v); i++) {
      const o = objects["obj:" + v];
      if (!o) return null;
      v = o.stream ? o.stream.dict : o.value;
    }
    return v;
  };
  const textOf = (v) => decodeText(deref(v));
  const nameOf = (v) => {
    const name = deref(v);
    return typeof name === "string" && name.startsWith("/") ? name : "";
  };
  const actions = new Map();
  const visited = new Set();

  function fileTarget(f) {
    const d = deref(f);
    if (typeof d === "string") return decodeText(d);
    if (isDict(d)) return textOf(d["/UF"]) || textOf(d["/F"]) || textOf(d["/DOS"]) || textOf(d["/Unix"]);
    return "";
  }

  function action(v, trigger, depth = 0) {
    if (depth > 64) return;
    const ref = typeof v === "string" && REF.test(v) ? v : null;
    const d = deref(v);
    if (Array.isArray(d)) {
      for (const item of d) action(item, trigger, depth + 1);
      return;
    }
    if (!isDict(d) || !("/S" in d || "/JS" in d)) return;
    let rec = actions.get(d);
    if (!rec) {
      const s = nameOf(d["/S"]);
      rec = { s, kind: "other", target: "", triggers: [] };
      if (s === "/JavaScript" || "/JS" in d) {
        rec.kind = "script";
        const js = d["/JS"];
        const stream = typeof js === "string" && REF.test(js) && objects["obj:" + js] && objects["obj:" + js].stream;
        if (stream) rec.stream = js;
        else rec.code = textOf(js);
      } else if (s === "/Launch") {
        rec.kind = "launch";
        rec.target = fileTarget(d["/F"]) || (isDict(deref(d["/Win"])) ? textOf(deref(d["/Win"])["/F"]) : "");
      } else if (FILE_ACTIONS.has(s)) {
        rec.kind = "file";
        rec.target = fileTarget(d["/F"]);
      } else if (s === "/URI") {
        rec.kind = "uri";
        rec.target = textOf(d["/URI"]);
      } else if (s === "/SubmitForm") {
        rec.kind = "submit";
        rec.target = fileTarget(d["/F"]);
      } else if (s === "/Named") {
        rec.target = nameOf(d["/N"]).slice(1);
      } else if (!SAFE_ACTIONS.has(s)) {
        rec.kind = "unknown";
      }
      if (ref) rec.ref = ref;
      actions.set(d, rec);
    }
    if (trigger && !rec.triggers.some((t) => t.on === trigger.on && t.page === trigger.page)) rec.triggers.push(trigger);
    if (visited.has(d)) return;
    visited.add(d);
    if ("/Next" in d) action(d["/Next"], trigger, depth + 1);
  }

  function events(aa, map, fallback, page) {
    const d = deref(aa);
    if (!isDict(d)) return;
    for (const [key, value] of Object.entries(d)) {
      action(value, { on: map[key] || fallback, page });
    }
  }

  function nameTree(node, fn, seen = new Set()) {
    const d = deref(node);
    if (!isDict(d) || seen.has(d)) return;
    seen.add(d);
    const names = deref(d["/Names"]);
    if (Array.isArray(names)) for (let i = 1; i < names.length; i += 2) fn(names[i]);
    const kids = deref(d["/Kids"]);
    if (Array.isArray(kids)) for (const kid of kids) nameTree(kid, fn, seen);
  }

  const trailer = (objects.trailer && objects.trailer.value) || {};
  const catalog = isDict(deref(trailer["/Root"])) ? deref(trailer["/Root"]) : {};

  if ("/OpenAction" in catalog) action(catalog["/OpenAction"], { on: "open" });
  events(catalog["/AA"], DOC_EVENTS, "open");
  const names = deref(catalog["/Names"]);
  if (isDict(names)) nameTree(names["/JavaScript"], (v) => action(v, { on: "docscript" }));

  const seenAnnots = new Set();
  (json.pages || []).forEach((p, i) => {
    const page = deref(p.object);
    if (!isDict(page)) return;
    const n = i + 1;
    events(page["/AA"], PAGE_EVENTS, "pageopen", n);
    const annots = deref(page["/Annots"]);
    if (!Array.isArray(annots)) return;
    for (const a of annots) {
      const annot = deref(a);
      if (!isDict(annot) || seenAnnots.has(annot)) continue;
      seenAnnots.add(annot);
      const sub = nameOf(annot["/Subtype"]);
      const on = sub === "/Link" ? "link" : sub === "/Widget" ? "field" : "annot";
      if ("/A" in annot) action(annot["/A"], { on, page: n });
      const aa = deref(annot["/AA"]);
      if (isDict(aa)) {
        for (const [key, value] of Object.entries(aa)) action(value, { on: ANNOT_PAGE_EVENTS[key] || on, page: n });
      }
    }
  });

  const form = deref(catalog["/AcroForm"]);
  const fieldsSeen = new Set();
  function field(v, depth = 0) {
    const f = deref(v);
    if (!isDict(f) || fieldsSeen.has(f) || depth > 64) return;
    fieldsSeen.add(f);
    if (!seenAnnots.has(f)) {
      if ("/A" in f) action(f["/A"], { on: "field" });
      events(f["/AA"], {}, "field");
    }
    const kids = deref(f["/Kids"]);
    if (Array.isArray(kids)) for (const k of kids) field(k, depth + 1);
  }
  if (isDict(form)) {
    const fields = deref(form["/Fields"]);
    if (Array.isArray(fields)) for (const f of fields) field(f);
  }

  const outlineSeen = new Set();
  function outline(v) {
    let item = deref(v);
    while (isDict(item) && !outlineSeen.has(item) && outlineSeen.size < 100000) {
      outlineSeen.add(item);
      if ("/A" in item) action(item["/A"], { on: "bookmark" });
      outline(item["/First"]);
      item = deref(item["/Next"]);
    }
  }
  const outlines = deref(catalog["/Outlines"]);
  if (isDict(outlines)) outline(outlines["/First"]);

  const attachments = new Map();
  let media = 0;
  const swept = new Set();
  function sweep(v, depth = 0) {
    if (depth > 64 || !v || typeof v !== "object" || swept.has(v)) return;
    swept.add(v);
    if (Array.isArray(v)) {
      for (const item of v) sweep(item, depth + 1);
      return;
    }
    if ("/JS" in v || RISKY_ACTIONS.has(nameOf(v["/S"]))) {
      if (!actions.has(v)) action(v, { on: "none" });
    }
    if ("/EF" in v && !attachments.has(v)) {
      const ef = deref(v["/EF"]);
      const stream = isDict(ef) ? deref(ef["/UF"] || ef["/F"]) : null;
      const params = isDict(stream) ? deref(stream["/Params"]) : null;
      const bytes = isDict(params) ? deref(params["/Size"]) : null;
      const size = typeof bytes === "number" ? bytes : null;
      attachments.set(v, { name: textOf(v["/UF"]) || textOf(v["/F"]) || textOf(v["/DOS"]), size });
    }
    if (MEDIA.has(nameOf(v["/Subtype"]))) media++;
    for (const value of Object.values(v)) if (value && typeof value === "object") sweep(value, depth + 1);
  }
  for (const [key, o] of Object.entries(objects)) {
    if (key === "trailer" || !o) continue;
    sweep(o.stream ? o.stream.dict : o.value);
  }

  return {
    actions: [...actions.values()],
    attachments: [...attachments.values()],
    xfa: isDict(form) && "/XFA" in form,
    media,
    pages: (json.pages || []).length,
  };
}

function encryption(enc, password) {
  if (!enc || !enc.encrypted) return { encrypted: false };
  const p = enc.parameters || {};
  const r = p.R || 0;
  const bits = (p.P || 0) >>> 0;
  const allows = (bit) => Boolean(bits & (1 << (bit - 1)));
  const blocks = [];
  if (!allows(3)) blocks.push("print");
  else if (r >= 3 && !allows(12)) blocks.push("printhigh");
  if (!allows(4)) blocks.push("edit");
  if (!allows(5)) blocks.push("copy");
  if (!allows(6)) blocks.push("comment");
  if (r >= 3 && allows(6) && !allows(9)) blocks.push("forms");
  if (r >= 3 && !allows(11)) blocks.push("assemble");
  return {
    encrypted: true,
    needsPassword: Boolean(password),
    method: p.method || "",
    bits: p.bits || 0,
    blocks,
  };
}

function readScripts(q, password, recs) {
  const wanted = recs.filter((r) => r.stream).slice(0, MAX_SCRIPT_STREAMS);
  if (!wanted.length) return;
  const args = ["--json=2", "--json-key=qpdf", "--json-stream-data=file", "--json-stream-prefix=/job/s"];
  for (const r of wanted) args.push("--json-object=" + r.stream.split(" ").slice(0, 2).join(","));
  args.push("/job/in.pdf", "/job/js.json");
  const code = qpdfExec(q, withPassword(password, args));
  if (code !== 0 && code !== 3) return;
  for (const r of wanted) {
    const file = "/job/s-" + r.stream.split(" ")[0];
    try {
      r.code = decodeBytes(q.FS.readFile(file));
    } catch {
      r.unreadable = true;
    }
  }
}

self.onmessage = async (e) => {
  const { id, password } = e.data;
  try {
    const input = await qpdfInput(e.data);
    const q = await loadQpdf();
    qpdfClearJob(q);
    q.FS.writeFile("/job/in.pdf", input);
    const code = qpdfExec(
      q,
      withPassword(password, [
        "--json=2",
        "--json-key=encrypt",
        "--json-key=pages",
        "--json-key=qpdf",
        "--json-stream-data=none",
        "/job/in.pdf",
        "/job/o.json",
      ]),
    );
    if (code !== 0 && code !== 3) {
      const passwordProblem = qpdfPasswordProblem();
      qpdfClearJob(q);
      self.postMessage({
        id,
        ok: false,
        needsPassword: !password && passwordProblem,
        wrongPassword: !!password && passwordProblem,
      });
      return;
    }
    const json = JSON.parse(new TextDecoder().decode(q.FS.readFile("/job/o.json")));
    q.FS.unlink("/job/o.json");
    const found = scan(json);
    const scripts = found.actions.filter((a) => a.kind === "script");
    readScripts(q, password, scripts);
    qpdfClearJob(q);
    const actions = found.actions.map((a) => {
      const out = { kind: a.kind, type: a.s ? a.s.slice(1) : "", target: a.target, triggers: a.triggers, auto: a.triggers.some((t) => AUTO.has(t.on)) };
      if (a.kind === "script") {
        if (a.stream && a.code === undefined) out.unreadable = true;
        else if (a.unreadable || !readable(a.code)) out.unreadable = true;
        else {
          out.code = a.code.length > MAX_SCRIPT_CHARS ? a.code.slice(0, MAX_SCRIPT_CHARS) : a.code;
          out.truncated = a.code.length > MAX_SCRIPT_CHARS;
        }
      }
      return out;
    });
    self.postMessage({
      id,
      ok: true,
      pages: found.pages,
      warnings: code === 3,
      encryption: encryption(json.encrypt, password),
      actions,
      attachments: found.attachments,
      xfa: found.xfa,
      media: found.media,
    });
  } catch (err) {
    self.postMessage({ id, ok: false, fatal: String((err && err.message) || err) });
  }
};
