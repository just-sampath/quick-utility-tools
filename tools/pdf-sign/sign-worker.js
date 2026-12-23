importScripts("../../assets/js/qpdf.js", "../../assets/js/pdf-extract-images.js");

const MARKUP = new Set(["/Link", "/Popup", "/Highlight", "/Underline", "/StrikeOut", "/Squiggly"]);

function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

const num = (v) => String(Math.round(v * 1e5) / 1e5 + 0);

function isCertified(objects) {
  const root = dictOf(objects, dictOf(objects, objects.trailer?.value)?.["/Root"]);
  const perms = dictOf(objects, root?.["/Perms"]) || {};
  const rights = [perms["/UR3"], perms["/UR"]].filter(Boolean);
  const seals = (dict) => Boolean(dict && dict["/ByteRange"] && dict["/Contents"]);
  return Object.entries(objects).some(([key, entry]) => {
    const dict = entry?.value;
    if (!dict || typeof dict !== "object" || Array.isArray(dict)) return false;
    if (seals(dict)) return !rights.includes(key.slice(4));
    const value = dict["/V"];
    return Boolean(value && typeof value === "object" && seals(value));
  });
}

function readPdf(q, pw) {
  const code = qpdfExec(q, [...pw, "--json=2", "--json-key=pages", "--json-key=qpdf", "--json-stream-data=none", "/job/in.pdf", "/job/in.json"]);
  return pdfOk(code) ? pdfReadJson(q, "/job/in.json") : null;
}

function readContents(q, pw, refs) {
  const args = [...pw, "--json=2", "--json-key=qpdf", "--json-stream-data=inline", "--decode-level=generalized", ...refs.map((ref) => `--json-object=${ref.split(" ").slice(0, 2).join(",")}`), "/job/in.pdf", "/job/contents.json"];
  q.FS.writeFile("/job/args", args.join("\n") + "\n");
  if (!pdfOk(qpdfExec(q, ["@/job/args"]))) return new Map();
  const objects = pdfReadJson(q, "/job/contents.json").qpdf[1];
  return new Map(refs.map((ref) => {
    const stream = objects[`obj:${ref}`]?.stream;
    return [ref, stream?.data === undefined || stream.dict?.["/Filter"] ? null : fromBase64(stream.data)];
  }));
}

function stateLeft(streams) {
  let depth = 0;
  let lowest = 0;
  let inText = false;
  for (const bytes of streams) {
    if (!bytes) return { before: 1, after: 1, inText: false };
    let i = 0;
    for (let tok = nextToken(bytes, i); tok; tok = nextToken(bytes, i)) {
      i = tok.end;
      if (tok.kind !== "word") continue;
      if (tok.value === "q") depth++;
      else if (tok.value === "Q") lowest = Math.min(lowest, --depth);
      else if (tok.value === "BT") inText = true;
      else if (tok.value === "ET") inText = false;
      else if (tok.value === "BI") {
        const id = findKeyword(bytes, i, "ID");
        const end = id ? findRawEI(bytes, id.end + 1) : -1;
        if (end < 0) break;
        i = end;
      }
    }
  }
  const before = 1 - lowest;
  return { before, after: before + depth, inText };
}

function stampBox([a, b, c, d, e, f]) {
  const xs = [e, e + a, e + c, e + a + c];
  const ys = [f, f + b, f + d, f + b + d];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function isCovered(objects, page, boxes) {
  const annots = pdfResolve(objects, page["/Annots"]);
  if (!Array.isArray(annots)) return false;
  return annots.some((item) => {
    const annot = dictOf(objects, item);
    const rect = pdfResolve(objects, annot?.["/Rect"]);
    if (!annot?.["/AP"] || !Array.isArray(rect) || (Number(annot["/F"]) || 0) & 2 || MARKUP.has(annot["/Subtype"])) return false;
    if (annot["/Subtype"] === "/Widget") {
      const fill = pdfResolve(objects, dictOf(objects, annot["/MK"])?.["/BG"]);
      if (!Array.isArray(fill) || !fill.length) return false;
    }
    const [x1, y1, x2, y2] = rect.map((v) => Number(pdfResolve(objects, v)));
    return boxes.some((b) => Math.min(x1, x2) < b[2] && Math.max(x1, x2) > b[0] && Math.min(y1, y2) < b[3] && Math.max(y1, y2) > b[1]);
  });
}

function pageResources(objects, page) {
  let node = page;
  for (let i = 0; node && i < 64; i++) {
    if (node["/Resources"] !== undefined) return { ...(dictOf(objects, node["/Resources"]) || {}) };
    node = dictOf(objects, node["/Parent"]);
  }
  return {};
}

function signatureUpdate(json, signatures, stamps, contents) {
  const [head, objects] = json.qpdf;
  const out = {};
  const covered = [];
  let next = head.maxobjectid;
  const add = (dict, bytes) => {
    const ref = `${++next} 0 R`;
    out[`obj:${ref}`] = { stream: { dict, data: toBase64(bytes) } };
    return ref;
  };
  const refs = signatures.map((sig) => {
    if (sig.kind === "ink") return add({ "/Type": "/XObject", "/Subtype": "/Form", "/BBox": [0, 0, sig.width, sig.height], "/Resources": {} }, latin1(sig.ops));
    const image = { "/Type": "/XObject", "/Subtype": "/Image", "/Width": sig.width, "/Height": sig.height, "/BitsPerComponent": 8 };
    const mask = sig.alpha ? { "/SMask": add({ ...image, "/ColorSpace": "/DeviceGray" }, sig.alpha) } : {};
    return add({ ...image, "/ColorSpace": "/DeviceRGB", ...mask }, sig.rgb);
  });
  const opened = new Map();
  for (const number of new Set(stamps.map((s) => s.page))) {
    const info = json.pages[number - 1];
    const page = info && objects[`obj:${info.object}`]?.value;
    if (!page) throw new Error("page not found");
    const mine = stamps.filter((s) => s.page === number);
    const resources = pageResources(objects, page);
    const xobjects = { ...(dictOf(objects, resources["/XObject"]) || {}) };
    const names = new Map();
    let draw = "";
    for (const { sig, matrix } of mine) {
      if (!names.has(sig)) {
        let n = 1;
        while (`/Signature${n}` in xobjects) n++;
        names.set(sig, `/Signature${n}`);
        xobjects[`/Signature${n}`] = refs[sig];
      }
      const { kind, width, height } = signatures[sig];
      const [w, h] = kind === "ink" ? [width, height] : [1, 1];
      const [a, b, c, d, e, f] = matrix;
      draw += `q ${[a / w, b / w, c / h, d / h, e, f].map(num).join(" ")} cm ${names.get(sig)} Do Q\n`;
    }
    const state = stateLeft(info.contents.map((ref) => contents.get(ref)));
    const start = "q\n".repeat(state.before);
    if (!opened.has(start)) opened.set(start, add({}, latin1(start)));
    const end = add({}, latin1(`\n${state.inText ? "ET\n" : ""}${"Q\n".repeat(state.after)}${draw}`));
    out[`obj:${info.object}`] = { value: { ...page, "/Resources": { ...resources, "/XObject": xobjects }, "/Contents": [opened.get(start), ...info.contents, end] } };
    if (isCovered(objects, page, mine.map((s) => stampBox(s.matrix)))) covered.push(number);
  }
  return { update: { qpdf: [head, out] }, covered: covered.sort((x, y) => x - y) };
}

function sign(q, pw, { signatures, stamps }) {
  const json = readPdf(q, pw);
  if (!json) return { ok: false };
  const refs = [...new Set(stamps.flatMap((s) => json.pages[s.page - 1]?.contents || []))];
  const { update, covered } = signatureUpdate(json, signatures, stamps, refs.length ? readContents(q, pw, refs) : new Map());
  q.FS.writeFile("/job/update.json", new TextEncoder().encode(JSON.stringify(update)));
  const code = qpdfExec(q, [...pw, "--min-version=1.4", "/job/in.pdf", "--update-from-json=/job/update.json", "/job/out.pdf"]);
  return pdfOk(code) ? { ok: true, bytes: q.FS.readFile("/job/out.pdf"), covered } : { ok: false };
}

self.onmessage = async (e) => {
  const { id, op, password } = e.data;
  const pw = password ? ["--password=" + password] : [];
  try {
    const input = await qpdfInput(e.data);
    const q = await loadQpdf();
    qpdfClearJob(q);
    q.FS.writeFile("/job/in.pdf", input);
    let reply;
    if (op === "inspect") {
      const json = readPdf(q, pw);
      reply = json
        ? { ok: true, pages: json.pages.length, certified: isCertified(json.qpdf[1]) }
        : { ok: false, needsPassword: !password && qpdfPasswordProblem(), wrongPassword: !!password && qpdfPasswordProblem() };
    } else {
      reply = sign(q, pw, e.data);
    }
    qpdfClearJob(q);
    self.postMessage({ id, ...reply }, reply.bytes ? [reply.bytes.buffer] : []);
  } catch (err) {
    self.postMessage({ id, ok: false, fatal: String((err && err.message) || err) });
  }
};
