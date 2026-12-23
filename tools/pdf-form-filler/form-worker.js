importScripts("../../assets/js/qpdf.js");

const REF = /^\d+ \d+ R$/;
const NAME = /^(?:n:)?\//;
const HAS = {
  readOnly: 1,
  required: 1 << 1,
  multiline: 1 << 12,
  password: 1 << 13,
  radio: 1 << 15,
  push: 1 << 16,
  combo: 1 << 17,
  edit: 1 << 18,
  file: 1 << 20,
  multi: 1 << 21,
  comb: 1 << 24,
  unison: 1 << 25,
};
const HIDDEN = 1 | 2 | 32;
const PRINT = 4;
const MARKS = { 4: 0.846, l: 0.791, 8: 0.76, u: 0.788, n: 0.761, H: 0.816 };
const DATE_HINT = /AF(?:Date|Time)_(?:Format|Keystroke)Ex\(\s*["']([^"']{2,40})["']\s*\)/;

const PDF_DOC = new Map([..."˘ˇˆ˙˝˛˚˜"].map((ch, i) => [0x18 + i, ch]).concat([..."•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž"].map((ch, i) => [0x80 + i, ch]), [[0xa0, "€"]]));

const isRef = (v) => typeof v === "string" && REF.test(v);
const isDict = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const num = (v, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const fixed = (n) => String(Math.round(n * 1000) / 1000);

function decodeText(raw) {
  if (typeof raw !== "string") return "";
  if (raw.startsWith("u:")) return raw.slice(2);
  if (raw.startsWith("b:")) return raw.slice(2).replace(/../g, (h) => PDF_DOC.get(parseInt(h, 16)) || String.fromCharCode(parseInt(h, 16)));
  return "";
}

function decodeName(raw) {
  return typeof raw === "string" && NAME.test(raw) ? raw.replace(NAME, "") : "";
}

function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function withPassword(password, args) {
  return password ? ["--password=" + password, ...args] : args;
}

function readJson(q) {
  return JSON.parse(new TextDecoder().decode(q.FS.readFile("/job/o.json"))).qpdf;
}

function hasObjectStreams(bytes) {
  const word = [47, 79, 98, 106, 83, 116, 109];
  for (let at = bytes.indexOf(47); at >= 0; at = bytes.indexOf(47, at + 1)) {
    if (word.every((code, i) => bytes[at + i] === code)) return true;
  }
  return false;
}

function openDoc(q, input, password) {
  qpdfClearJob(q);
  q.FS.writeFile("/job/file.pdf", input);
  const flat = qpdfExec(q, withPassword(password, ["--object-streams=disable", "/job/file.pdf", "/job/in.pdf"]));
  if (flat !== 0 && flat !== 3) return { problem: qpdfPasswordProblem() };
  q.FS.unlink("/job/file.pdf");
  const code = qpdfExec(q, withPassword(password, ["--json=2", "--json-key=qpdf", "--json-stream-data=none", "/job/in.pdf", "/job/o.json"]));
  if (code !== 0 && code !== 3) return { problem: qpdfPasswordProblem() };
  const [head, objects] = readJson(q);
  let nextId = head.maxobjectid || 0;
  const dirty = new Set();
  const entry = (ref) => (isRef(ref) ? objects["obj:" + ref] : null);
  const isStream = (ref) => Boolean(entry(ref)?.stream);
  const get = (v) => {
    for (let i = 0; i < 20 && isRef(v); i++) v = entry(v)?.stream?.dict ?? entry(v)?.value ?? null;
    return v ?? null;
  };
  const add = (value) => {
    const ref = `${++nextId} 0 R`;
    objects["obj:" + ref] = { value };
    dirty.add(ref);
    return ref;
  };
  const addStream = (dict, bytes) => {
    const ref = `${++nextId} 0 R`;
    objects["obj:" + ref] = { stream: { dict, data: base64(typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes) } };
    dirty.add(ref);
    return ref;
  };
  const list = (owner, key) => {
    const raw = get(owner)?.[key];
    const items = get(raw);
    if (!Array.isArray(items)) return [];
    items.forEach((item, i) => {
      if (!isDict(item)) return;
      items[i] = add(item);
      dirty.add(isRef(raw) ? raw : owner);
    });
    return items.filter((item) => isRef(item) && isDict(get(item)));
  };
  const packing = hasObjectStreams(input) ? "generate" : "preserve";
  const save = (extra = []) => {
    const update = {};
    for (const key of dirty) update[key === "trailer" ? key : "obj:" + key] = key === "trailer" ? objects.trailer : objects["obj:" + key];
    q.FS.writeFile("/job/u.json", JSON.stringify({ version: 2, qpdf: [{ jsonversion: 2 }, update] }));
    const saved = qpdfExec(q, withPassword(password, [...extra, "--object-streams=" + packing, "--update-from-json=/job/u.json", "/job/in.pdf", "/job/out.pdf"]));
    return saved === 0 || saved === 3 ? q.FS.readFile("/job/out.pdf") : null;
  };
  return { q, password, objects, dirty, entry, isStream, get, add, addStream, list, save, rootRef: objects.trailer?.value?.["/Root"] };
}

function readPages(doc) {
  const pages = [];
  const seen = new Set();
  const visit = (ref, resources) => {
    if (seen.has(ref)) return;
    seen.add(ref);
    const node = doc.get(ref);
    if (!isDict(node)) return;
    const own = node["/Resources"] ?? resources;
    if (node["/Kids"]) for (const kid of doc.get(node["/Kids"]) || []) visit(kid, own);
    else pages.push({ ref, resources: own });
  };
  visit(doc.get(doc.rootRef)?.["/Pages"], null);
  return pages;
}

function toRgb(parts) {
  if (!Array.isArray(parts)) return null;
  const v = parts.map((n) => Math.min(1, Math.max(0, num(n))));
  if (v.length === 1) return [v[0], v[0], v[0]];
  if (v.length === 3) return v;
  if (v.length === 4) return v.slice(0, 3).map((c) => (1 - c) * (1 - v[3]));
  return null;
}

function fontStyle(name) {
  const plain = name.replace(/^[A-Z]{6}\+/, "");
  const bold = /bold|black|heavy|^(?:HeBo|TiBo|CoBo|HeBI|TiBI|CoBI)$/i.test(plain);
  if (/cour|mono|consol|^Co(?:Bo|BI|Ob)$/i.test(plain)) return { family: "Courier", bold };
  if (/times|roman|serif|georgia|garamond|cambria|^Ti(?:Ro|Bo|BI|It)$/i.test(plain) && !/sans/i.test(plain)) return { family: "Times", bold };
  return { family: "Helvetica", bold };
}

function readStyle(doc, da, resources) {
  const words = decodeText(da).split(/\s+/).filter(Boolean);
  let fontName = "";
  let size = 0;
  let color = [0, 0, 0];
  words.forEach((word, i) => {
    if (word === "Tf") {
      fontName = (words[i - 2] || "").replace(/^\//, "");
      size = Math.abs(parseFloat(words[i - 1])) || 0;
    }
    const count = { g: 1, rg: 3, k: 4 }[word];
    if (count && i >= count) color = toRgb(words.slice(i - count, i).map(Number)) || color;
  });
  let base = fontName;
  for (const res of resources) {
    const font = doc.get(doc.get(doc.get(res)?.["/Font"])?.["/" + fontName]);
    if (!font) continue;
    base = decodeName(doc.get(font["/BaseFont"])) || fontName;
    break;
  }
  return { ...fontStyle(base), size, color };
}

function scriptText(doc, action) {
  const js = doc.get(action)?.["/JS"];
  return doc.isStream(js) ? "" : decodeText(doc.get(js));
}

function readForm(doc) {
  const root = doc.get(doc.rootRef) || {};
  const acro = doc.get(root["/AcroForm"]);
  const pages = readPages(doc);
  const form = { root, acro, pages, fields: new Map(), widgets: new Map(), signed: false, scripts: false, calculated: 0, skipped: 0, xfa: Boolean(acro?.["/XFA"]) };
  if (!isDict(acro)) return form;
  const needAppearances = acro["/NeedAppearances"] === true;
  const acroRef = isRef(root["/AcroForm"]) ? root["/AcroForm"] : doc.rootRef;

  const parents = new Map();
  const climb = (list, parent, depth) => {
    for (const ref of list) {
      if (parents.has(ref) || depth > 40) continue;
      parents.set(ref, parent);
      climb(doc.list(ref, "/Kids"), ref, depth + 1);
    }
  };
  if (acroRef === doc.rootRef) {
    const fields = doc.get(acro["/Fields"]);
    if (Array.isArray(fields)) climb(fields.filter((f) => isRef(f) && isDict(doc.get(f))), null, 0);
  } else {
    climb(doc.list(acroRef, "/Fields"), null, 0);
  }
  const parentOf = (ref) => {
    const own = doc.get(ref)?.["/Parent"];
    return isRef(own) && isDict(doc.get(own)) ? own : parents.get(ref) || null;
  };
  const chainOf = (ref) => {
    const chain = [];
    for (let at = ref; at && !chain.includes(at); at = parentOf(at)) chain.push(at);
    return chain;
  };
  const calcOrder = new Set((doc.get(acro["/CO"]) || []).filter?.(isRef) || []);

  pages.forEach((page, pageIndex) => {
    for (const ref of doc.list(page.ref, "/Annots")) {
      const widget = doc.get(ref);
      if (widget["/Subtype"] !== "/Widget" || form.widgets.has(ref)) continue;
      const chain = chainOf(ref);
      const find = (key) => {
        for (const at of chain) {
          const v = doc.get(doc.get(at)[key]);
          if (v !== null) return v;
        }
        return null;
      };
      const type = decodeName(find("/FT"));
      const flags = num(find("/Ff"));
      const has = (name) => (flags & HAS[name]) !== 0;
      const node = chain.find((at) => doc.get(doc.get(at)["/T"]) !== null) || ref;
      const names = chain.map((at) => decodeText(doc.get(doc.get(at)["/T"]))).filter(Boolean).reverse();
      const info = { ref, node, page: pageIndex, type, flags: num(doc.get(widget["/F"])), field: null };
      form.widgets.set(ref, info);
      if (type === "Sig" && isDict(find("/V"))) form.signed = true;

      let kind = null;
      if (type === "Tx") kind = has("password") || has("file") ? "skip" : "text";
      else if (type === "Btn") kind = has("push") ? null : has("radio") ? "radio" : "check";
      else if (type === "Ch") kind = has("combo") ? "combo" : "list";
      if (!kind) continue;

      const rect = (doc.get(widget["/Rect"]) || []).map((v) => num(doc.get(v)));
      const [x1, y1, x2, y2] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
      const visible = rect.length === 4 && x2 - x1 > 1 && y2 - y1 > 1 && !(info.flags & HIDDEN);
      if (kind === "skip") {
        if (visible) form.skipped++;
        continue;
      }

      const actions = find("/AA");
      const calculated = Boolean(actions?.["/C"]) || chain.some((at) => calcOrder.has(at));
      if (actions && ["/K", "/F", "/V", "/C"].some((k) => actions[k])) form.scripts = true;

      const key = names.length ? `${kind}:${names.join(".")}` : ref;
      let field = form.fields.get(key);
      if (!field) {
        const named = (names.length > 2 ? names.slice(-1) : names).map((n) => n.replace(/\[\d+\]$/, "").replace(/_+/g, " ").trim()).join(" ");
        const optRaw = kind === "combo" || kind === "list" ? find("/Opt") : null;
        const word = (v) => (NAME.test(v) ? decodeName(v) : decodeText(v));
        const options = (Array.isArray(optRaw) ? optRaw : []).map((o) => {
          const item = doc.get(o);
          const pair = Array.isArray(item) ? item.map((v) => word(doc.get(v))) : [word(item), word(item)];
          return { value: pair[0] || "", text: pair[1] ?? pair[0] ?? "" };
        });
        const rawValue = chain.map((at) => doc.get(at)["/V"]).find((v) => v !== undefined && v !== null);
        const value = doc.get(rawValue);
        const plain = (v) => word(doc.get(v)).replace(/\r\n?/g, "\n");
        const locked = has("readOnly") && !calculated;
        field = {
          key,
          kind,
          label: decodeText(find("/TU")).trim() || named,
          required: has("required"),
          locked,
          calculated,
          multiline: kind === "text" && has("multiline"),
          comb: kind === "text" && has("comb") && !has("multiline") && num(find("/MaxLen")) > 0,
          maxLen: kind === "text" ? Math.max(0, num(find("/MaxLen"))) : 0,
          editable: kind === "combo" && has("edit"),
          multi: kind === "list" && has("multi"),
          unison: has("unison"),
          hint: (["/F", "/K"].map((k) => DATE_HINT.exec(scriptText(doc, actions?.[k]))).find(Boolean) || [])[1] || "",
          options,
          value: kind === "list" ? (Array.isArray(value) ? value.map(plain) : value === null ? [] : [plain(value)]) : kind === "text" || kind === "combo" ? (isDict(value) ? "" : plain(value)) : null,
          stale: false,
          nodes: new Set(),
          widgets: [],
        };
        form.fields.set(key, field);
        if (calculated) form.calculated++;
      }
      field.nodes.add(node);

      const mk = doc.get(widget["/MK"]) || {};
      const bs = doc.get(widget["/BS"]) || {};
      const oldBorder = doc.get(widget["/Border"]);
      const borderColor = toRgb(doc.get(mk["/BC"]));
      const looks = doc.get(doc.get(widget["/AP"])?.["/N"]);
      const text = kind === "text" || kind === "combo" || kind === "list";
      const states = !text && isDict(looks) && !doc.isStream(doc.get(widget["/AP"])?.["/N"]) ? Object.keys(looks) : [];
      const pressed = doc.get(doc.get(widget["/AP"])?.["/D"]);
      const onState = [...states, ...(isDict(pressed) && !doc.isStream(doc.get(widget["/AP"])?.["/D"]) ? Object.keys(pressed) : [])].find((s) => s !== "/Off");
      const as = doc.get(widget["/AS"]);
      const on = onState || (typeof as === "string" && as !== "/Off" ? as : kind === "radio" ? `/${field.widgets.length + 1}` : "/Yes");
      const drawn = doc.isStream(text ? doc.get(widget["/AP"])?.["/N"] : looks?.[on]);
      const current = as ?? find("/V");
      const turn = (((Math.round(num(doc.get(mk["/R"])) / 90) * 90) % 360) + 360) % 360;
      const w = {
        ref,
        node,
        page: pageIndex,
        rect: [x1, y1, x2, y2],
        turn,
        width: turn % 180 ? y2 - y1 : x2 - x1,
        height: turn % 180 ? x2 - x1 : y2 - y1,
        visible,
        drawn,
        on,
        checked: (kind === "check" || kind === "radio") && current === on,
        fill: toRgb(doc.get(mk["/BG"])),
        border: borderColor,
        borderWidth: borderColor ? num(doc.get(bs["/W"]), Array.isArray(oldBorder) ? num(oldBorder[2], 1) : 1) : 0,
        borderStyle: decodeName(doc.get(bs["/S"])) || "S",
        mark: decodeText(doc.get(mk["/CA"])).slice(0, 1),
        align: Math.min(2, Math.max(0, num(find("/Q") ?? acro["/Q"]))),
        style: readStyle(doc, find("/DA") ?? doc.get(acro["/DA"]), [find("/DR"), acro["/DR"]]),
      };
      w.shown = visible && !(field.locked && drawn && !needAppearances);
      info.field = field;
      field.widgets.push(w);
      if (text && !isDict(doc.get(chain.map((at) => doc.get(at)["/V"]).find((v) => v != null))) && (needAppearances || !drawn)) field.stale = true;
    }
  });
  for (const [key, field] of form.fields) if (!field.widgets.length) form.fields.delete(key);
  return form;
}

const paint = (rgb, op) => `${rgb.map(fixed).join(" ")} ${op}`;

function frame(w, round, cells = 0) {
  const parts = [];
  const b = w.borderWidth;
  const r = Math.min(w.width, w.height) / 2;
  const circle = (radius) => {
    const k = radius * 0.5523;
    const [cx, cy] = [w.width / 2, w.height / 2];
    const p = (x, y) => `${fixed(cx + x)} ${fixed(cy + y)}`;
    return `${p(radius, 0)} m ${p(radius, k)} ${p(k, radius)} ${p(0, radius)} c ${p(-k, radius)} ${p(-radius, k)} ${p(-radius, 0)} c ${p(-radius, -k)} ${p(-k, -radius)} ${p(0, -radius)} c ${p(k, -radius)} ${p(radius, -k)} ${p(radius, 0)} c h`;
  };
  if (w.fill) parts.push(paint(w.fill, "rg"), round ? circle(r) : `0 0 ${fixed(w.width)} ${fixed(w.height)} re`, "f");
  if (w.border && b > 0) {
    parts.push(paint(w.border, "RG"), `${fixed(b)} w`);
    if (w.borderStyle === "D") parts.push("[3] 0 d");
    if (round) parts.push(circle(r - b / 2), "S");
    else if (w.borderStyle === "U") parts.push(`0 ${fixed(b / 2)} m ${fixed(w.width)} ${fixed(b / 2)} l S`);
    else parts.push(`${fixed(b / 2)} ${fixed(b / 2)} ${fixed(w.width - b)} ${fixed(w.height - b)} re S`);
    for (let i = 1; i < cells; i++) parts.push(`${fixed((w.width * i) / cells)} 0 m ${fixed((w.width * i) / cells)} ${fixed(w.height)} l S`);
  }
  return parts.length ? `q ${parts.join(" ")} Q\n` : "";
}

function formDict(w, resources) {
  const [W, H] = [w.rect[2] - w.rect[0], w.rect[3] - w.rect[1]];
  const dict = { "/Type": "/XObject", "/Subtype": "/Form", "/BBox": [0, 0, w.width, w.height], "/Resources": resources };
  const matrix = { 90: [0, 1, -1, 0, W, 0], 180: [-1, 0, 0, -1, W, H], 270: [0, -1, 1, 0, 0, H] }[w.turn];
  if (matrix) dict["/Matrix"] = matrix;
  return dict;
}

function fontRef(doc, name) {
  doc.fonts ||= new Map();
  if (!doc.fonts.has(name)) {
    const font = { "/Type": "/Font", "/Subtype": "/Type1", "/BaseFont": "/" + name };
    if (name !== "ZapfDingbats") font["/Encoding"] = "/WinAnsiEncoding";
    doc.fonts.set(name, doc.add(font));
  }
  return doc.fonts.get(name);
}

function writeTextLook(doc, field, w, look) {
  const resources = {};
  if (look.font) resources["/Font"] = { "/QF": fontRef(doc, look.font) };
  let body = look.ops;
  if (look.image) {
    const { width, height, color, alpha } = look.image;
    const size = { "/Type": "/XObject", "/Subtype": "/Image", "/Width": width, "/Height": height, "/BitsPerComponent": 8 };
    const mask = doc.addStream({ ...size, "/ColorSpace": "/DeviceGray", "/Filter": "/FlateDecode" }, new Uint8Array(alpha));
    const picture = doc.addStream({ ...size, "/ColorSpace": "/DeviceRGB", "/SMask": mask, "/Filter": "/FlateDecode" }, new Uint8Array(color));
    resources["/XObject"] = { "/QI": picture };
    body += `q ${fixed(w.width)} 0 0 ${fixed(w.height)} 0 0 cm /QI Do Q\n`;
  }
  const b = w.borderWidth;
  const clip = `${fixed(b)} ${fixed(b)} ${fixed(Math.max(0, w.width - 2 * b))} ${fixed(Math.max(0, w.height - 2 * b))} re W n`;
  const content = `${frame(w, false, field.comb ? field.maxLen : 0)}/Tx BMC\nq ${clip}\n${body}Q\nEMC\n`;
  doc.get(w.ref)["/AP"] = { "/N": doc.addStream(formDict(w, resources), content) };
  doc.dirty.add(w.ref);
}

function writeMarks(doc, field, w) {
  const mark = MARKS[w.mark] ? w.mark : field.kind === "radio" ? "l" : "4";
  const round = field.kind === "radio" && mark === "l";
  const size = Math.max(1, Math.min(w.width, w.height) - 2 * w.borderWidth) * (round ? 0.62 : 0.86);
  const x = (w.width - MARKS[mark] * size) / 2;
  const y = w.height / 2 - 0.346 * size;
  const off = frame(w, round);
  const on = `${off}q BT ${paint(w.style.color, "rg")} /QF ${fixed(size)} Tf ${fixed(x)} ${fixed(y)} Td (${mark}) Tj ET Q\n`;
  doc.get(w.ref)["/AP"] = {
    "/N": {
      [w.on]: doc.addStream(formDict(w, { "/Font": { "/QF": fontRef(doc, "ZapfDingbats") } }), on),
      "/Off": doc.addStream(formDict(w, {}), off),
    },
  };
  doc.dirty.add(w.ref);
}

function applyChange(doc, form, change) {
  const field = form.fields.get(change.key);
  if (!field) return;
  const setNodes = (key, value) => {
    for (const ref of field.nodes) {
      const dict = doc.get(ref);
      if (value === undefined) delete dict[key];
      else dict[key] = value;
      doc.dirty.add(ref);
    }
  };
  if (field.kind === "check" || field.kind === "radio") {
    if (!change.checked) return;
    const first = change.checked.indexOf(true);
    setNodes("/V", first < 0 ? "/Off" : field.widgets[first].on);
    field.widgets.forEach((w, i) => {
      doc.get(w.ref)["/AS"] = change.checked[i] ? w.on : "/Off";
      doc.dirty.add(w.ref);
    });
  } else {
    if ("value" in change) {
      if (field.kind === "list") {
        setNodes("/V", change.value.length ? (change.value.length === 1 ? "u:" + change.value[0] : change.value.map((v) => "u:" + v)) : undefined);
        const picked = field.options.map((o, i) => (change.value.includes(o.value) ? i : -1)).filter((i) => i >= 0);
        setNodes("/I", picked.length ? picked : undefined);
      } else {
        setNodes("/V", "u:" + change.value.replace(/\n/g, "\r"));
        setNodes("/I", undefined);
        setNodes("/RV", undefined);
      }
    }
    field.widgets.forEach((w, i) => {
      if (!change.looks?.[i]) return;
      writeTextLook(doc, field, w, change.looks[i]);
      if (field.kind === "list") doc.get(w.node)["/TI"] = change.looks[i].top || 0;
    });
  }
  for (const w of field.widgets) {
    if (w.ref !== w.node && ("value" in change || change.checked)) delete doc.get(w.ref)["/V"];
  }
}

function contentDepth(bytes) {
  const text = new TextDecoder("latin1").decode(bytes);
  const token = /%[^\r\n]*|<<|>>|<[^>]*>|\((?:\\[\s\S]|[^\\()])*\)|\bBI\b[\s\S]*?\bID\s[\s\S]*?\sEI(?=\s|$)|[^\s()<>[\]{}/%]+|[\s\S]/g;
  let depth = 0;
  let lowest = 0;
  for (const [word] of text.matchAll(token)) {
    if (word === "q") depth++;
    else if (word === "Q") lowest = Math.min(lowest, --depth);
  }
  return { open: 1 - lowest, close: 1 - lowest + depth };
}

function readContents(doc, refs) {
  const { q, password } = doc;
  const args = ["--json=2", "--json-key=qpdf", "--json-stream-data=inline", "--decode-level=generalized"];
  for (const ref of refs) args.push("--json-object=" + ref.replace(/ R$/, "").replace(" ", ","));
  const code = qpdfExec(q, withPassword(password, [...args, "/job/in.pdf", "/job/o.json"]));
  if (code !== 0 && code !== 3) return new Map();
  const objects = readJson(q)[1];
  return new Map(refs.map((ref) => {
    const stream = objects["obj:" + ref]?.stream;
    if (!stream?.data || stream.dict?.["/Filter"]) return [ref, null];
    return [ref, Uint8Array.from(atob(stream.data), (c) => c.charCodeAt(0))];
  }));
}

function placeForm(box, matrix, rect) {
  const [a, b, c, d, e, f] = matrix;
  const xs = [];
  const ys = [];
  for (const x of [box[0], box[2]]) {
    for (const y of [box[1], box[3]]) {
      xs.push(a * x + c * y + e);
      ys.push(b * x + d * y + f);
    }
  }
  const [left, right, bottom, top] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sx = right > left ? (rect[2] - rect[0]) / (right - left) : 1;
  const sy = top > bottom ? (rect[3] - rect[1]) / (top - bottom) : 1;
  return [sx, 0, 0, sy, rect[0] - left * sx, rect[1] - bottom * sy];
}

function lockAnswers(doc, form) {
  const jobs = [];
  form.pages.forEach((page, index) => {
    const dict = doc.get(page.ref);
    const raw = dict["/Annots"];
    const annots = doc.get(raw);
    if (!Array.isArray(annots)) return;
    const widgets = annots.filter((ref) => form.widgets.get(ref)?.page === index);
    if (!widgets.length) return;
    dict["/Annots"] = annots.filter((ref) => !widgets.includes(ref));
    doc.dirty.add(page.ref);
    const draws = [];
    for (const ref of widgets) {
      const { flags, type } = form.widgets.get(ref);
      const widget = doc.get(ref);
      const push = type === "Btn" && !form.widgets.get(ref).field;
      if (flags & HIDDEN || (push && !(flags & PRINT))) continue;
      let look = doc.get(widget["/AP"])?.["/N"];
      if (!doc.isStream(look)) look = doc.get(look)?.[doc.get(widget["/AS"]) || "/Off"];
      const rect = (doc.get(widget["/Rect"]) || []).map((v) => num(doc.get(v)));
      if (!doc.isStream(look) || rect.length !== 4) continue;
      const shape = doc.get(look);
      if (shape["/Subtype"] !== "/Form") {
        shape["/Subtype"] = "/Form";
        doc.dirty.add(look);
      }
      const box = (doc.get(shape["/BBox"]) || [0, 0, 1, 1]).map((v) => num(doc.get(v)));
      const matrix = (doc.get(shape["/Matrix"]) || [1, 0, 0, 1, 0, 0]).map((v) => num(doc.get(v)));
      const sorted = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
      draws.push({ look, at: placeForm(box, matrix, sorted) });
    }
    if (!draws.length) return;
    const contents = doc.get(dict["/Contents"]);
    const refs = Array.isArray(contents) ? contents.filter(isRef) : isRef(dict["/Contents"]) ? [dict["/Contents"]] : [];
    jobs.push({ page, dict, draws, refs });
  });
  const data = readContents(doc, [...new Set(jobs.flatMap((job) => job.refs))].filter((ref) => doc.isStream(ref)));
  for (const { page, dict, draws, refs } of jobs) {
    const parts = refs.map((ref) => data.get(ref));
    let depth = { open: 1, close: 1 };
    if (parts.length && parts.every(Boolean)) {
      const joined = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0)).fill(10);
      let at = 0;
      for (const p of parts) {
        joined.set(p, at);
        at += p.length + 1;
      }
      depth = contentDepth(joined);
    }
    const resources = { ...(doc.get(page.resources) || {}) };
    const xobjects = { ...(doc.get(resources["/XObject"]) || {}) };
    let n = 0;
    const lines = draws.map(({ look, at }) => {
      while (`/QForm${n}` in xobjects) n++;
      xobjects[`/QForm${n}`] = look;
      return `q ${at.map(fixed).join(" ")} cm /QForm${n} Do Q`;
    });
    resources["/XObject"] = xobjects;
    dict["/Resources"] = resources;
    dict["/Contents"] = [doc.addStream({}, "q\n".repeat(depth.open)), ...refs, doc.addStream({}, "\n" + "Q\n".repeat(depth.close) + lines.join("\n") + "\n")];
    doc.dirty.add(page.ref);
  }
  delete form.root["/AcroForm"];
}

function fillForm(doc, form, changes, lock) {
  for (const change of changes) applyChange(doc, form, change);
  for (const field of form.fields.values()) {
    if (field.kind !== "check" && field.kind !== "radio") continue;
    for (const w of field.widgets) if (!w.drawn) writeMarks(doc, field, w);
  }
  delete form.acro["/NeedAppearances"];
  delete form.acro["/XFA"];
  delete form.root["/NeedsRendering"];
  const perms = doc.get(form.root["/Perms"]);
  if (perms && (perms["/UR"] || perms["/UR3"])) {
    const kept = { ...perms };
    delete kept["/UR"];
    delete kept["/UR3"];
    if (Object.keys(kept).length) form.root["/Perms"] = kept;
    else delete form.root["/Perms"];
  }
  if (isRef(form.root["/AcroForm"])) doc.dirty.add(form.root["/AcroForm"]);
  doc.dirty.add(doc.rootRef);
  if (lock) lockAnswers(doc, form);
  return doc.save();
}

function makeBackground(doc, form) {
  for (const page of form.pages) {
    const dict = doc.get(page.ref);
    const annots = doc.get(dict["/Annots"]);
    if (!Array.isArray(annots)) continue;
    dict["/Annots"] = annots.filter((ref) => !form.widgets.get(ref)?.field?.widgets.find((w) => w.ref === ref)?.shown);
    doc.dirty.add(page.ref);
  }
  return doc.save(["--decrypt"]);
}

function publicField(field) {
  const { nodes, widgets, ...rest } = field;
  return {
    ...rest,
    widgets: widgets.map(({ ref, node, visible, drawn, on, mark, borderStyle, ...w }) => ({ ...w, on: decodeName(on) })),
  };
}

self.onmessage = async (e) => {
  const { id, op, password, changes, lock } = e.data;
  try {
    const input = await qpdfInput(e.data);
    const q = await loadQpdf();
    const doc = openDoc(q, input, password);
    if (!doc.objects) {
      qpdfClearJob(q);
      self.postMessage({ id, ok: false, needsPassword: !password && doc.problem, wrongPassword: !!password && doc.problem });
      return;
    }
    const form = readForm(doc);
    if (op === "read") {
      const fields = [...form.fields.values()].filter((f) => f.widgets.some((w) => w.shown));
      const usable = fields.some((f) => !f.locked);
      const dynamic = !usable && form.xfa;
      const background = usable ? makeBackground(doc, form) : null;
      qpdfClearJob(q);
      if (usable && !background) {
        self.postMessage({ id, ok: false, damaged: true });
        return;
      }
      const { signed, scripts, calculated, skipped, xfa } = form;
      const reply = { id, ok: true, usable, dynamic, signed, scripts, calculated, skipped, xfa, pages: form.pages.length, fields: fields.map(publicField), background };
      self.postMessage(reply, background ? [background.buffer] : []);
      return;
    }
    const out = fillForm(doc, form, changes, lock);
    qpdfClearJob(q);
    if (!out) {
      self.postMessage({ id, ok: false, damaged: true });
      return;
    }
    self.postMessage({ id, ok: true, bytes: out }, [out.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, fatal: String((err && err.message) || err) });
  }
};
