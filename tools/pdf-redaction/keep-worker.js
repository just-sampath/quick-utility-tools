importScripts("../../assets/js/qpdf.js", "../../assets/js/pdf-json.js", "../../assets/js/pdf-extract-images.js", "./keep-content.js", "./keep-document.js");

const PDFIUM = "https://cdn.jsdelivr.net/npm/@embedpdf/pdfium@2.15.1/dist/";
const TABLES = ["/Font", "/XObject", "/ExtGState", "/ColorSpace", "/Pattern", "/Shading", "/Properties"];
const DEFAULT_SPACES = new Set(["/DefaultGray", "/DefaultRGB", "/DefaultCMYK"]);
const LOSSY = new Set(["/DCTDecode", "/JPXDecode"]);
let pdfiumReady = null;

function loadPdfium() {
  pdfiumReady ||= (async () => {
    const [engine, wasm] = await Promise.all([import(PDFIUM + "index.browser.js"), fetch(PDFIUM + "pdfium.wasm")]);
    if (!wasm.ok) throw new Error("engine download failed");
    const m = await engine.init({ wasmBinary: await wasm.arrayBuffer() });
    m.PDFiumExt_Init();
    return m;
  })().catch((err) => {
    pdfiumReady = null;
    throw err;
  });
  return pdfiumReady;
}

function eraseContent(m, bytes, jobs) {
  const { wasmExports, setValue } = m.pdfium;
  const { malloc, free } = wasmExports;
  const memory = () => m.pdfium.HEAPU8;
  const input = malloc(bytes.length);
  if (!input) throw new RangeError("out of memory");
  memory().set(bytes, input);
  const doc = m.FPDF_LoadMemDocument(input, bytes.length, "");
  const failed = [];
  try {
    if (!doc) return { bytes: null, failed: jobs.map((j) => j.number) };
    for (const { number, boxes } of jobs) {
      const page = m.FPDF_LoadPage(doc, number - 1);
      if (!page) {
        failed.push(number);
        continue;
      }
      const quads = malloc(32 * boxes.length);
      boxes.forEach(([l, b, r, t], i) => [l, t, r, t, l, b, r, b].forEach((v, k) => setValue(quads + i * 32 + k * 4, v, "float")));
      if (m.EPDFText_RedactInQuads(page, quads, boxes.length, true, false) && !m.FPDFPage_GenerateContent(page)) failed.push(number);
      free(quads);
      m.FPDF_ClosePage(page);
    }
    const writer = m.PDFiumExt_OpenFileWriter();
    m.PDFiumExt_SaveAsCopy(doc, writer);
    const size = m.PDFiumExt_GetFileWriterSize(writer);
    const at = malloc(size);
    m.PDFiumExt_GetFileWriterData(writer, at, size);
    const out = memory().slice(at, at + size);
    free(at);
    m.PDFiumExt_CloseFileWriter(writer);
    return { bytes: size ? out : null, failed };
  } finally {
    if (doc) m.FPDF_CloseDocument(doc);
    free(input);
  }
}

function openJson(q, file) {
  const code = qpdfExec(q, ["--json=2", "--json-key=pages", "--json-key=qpdf", "--json-stream-data=none", file, "/job/read.json"]);
  if (!pdfOk(code)) return null;
  const json = pdfReadJson(q, "/job/read.json");
  return { ...createDocument(json), pages: json.pages, file };
}

function saveJson(q, doc, from, to, options = []) {
  q.FS.writeFile("/job/update.json", new TextEncoder().encode(JSON.stringify({ version: 2, qpdf: [doc.head, doc.out] })));
  const code = qpdfExec(q, [...options, "--min-version=1.5", from, "--update-from-json=/job/update.json", to]);
  q.FS.unlink("/job/update.json");
  return pdfOk(code);
}

function drawnRefs(doc, resources) {
  const refs = new Set();
  const seen = new Set();
  const stack = [resources];
  while (stack.length) {
    const dict = doc.dict(stack.pop());
    if (!dict || seen.has(dict)) continue;
    seen.add(dict);
    for (const table of ["/XObject", "/Pattern"]) {
      for (const value of Object.values(doc.dict(dict[table]) || {})) {
        const stream = isRef(value) ? doc.entry(value)?.stream : null;
        if (!stream || refs.has(value)) continue;
        refs.add(value);
        if (stream.dict["/Resources"]) stack.push(stream.dict["/Resources"]);
      }
    }
  }
  return refs;
}

const formsOf = (doc, refs) => [...refs].filter((ref) => doc.entry(ref).stream.dict["/Subtype"] === "/Form");
const isPlain = (m) => m.every((v, i) => Math.abs(v - [1, 0, 0, 1, 0, 0][i]) < 1e-9);
const matrixOf = (doc, dict) => {
  const m = doc.list(dict["/Matrix"]).map((v) => Number(doc.get(v)));
  return m.length === 6 && m.every(Number.isFinite) ? m : [1, 0, 0, 1, 0, 0];
};

function readStreams(q, file, refs, level) {
  const out = new Map();
  for (let i = 0; i < refs.length; i += 500) {
    const batch = refs.slice(i, i + 500);
    const args = ["--json=2", "--json-key=qpdf", "--json-stream-data=file", "--json-stream-prefix=/job/s", "--decode-level=" + level, ...batch.map((ref) => "--json-object=" + ref.split(" ").slice(0, 2).join(",")), file, "/job/data.json"];
    q.FS.writeFile("/job/args", args.join("\n") + "\n");
    if (!pdfOk(qpdfExec(q, ["@/job/args"]))) throw new Error("streams unreadable");
    const objects = pdfReadJson(q, "/job/data.json").qpdf[1];
    for (const ref of batch) {
      const stream = objects["obj:" + ref]?.stream;
      const bytes = streamBytes(q, stream);
      if (bytes && (level === "none" || !stream.dict["/Filter"])) out.set(ref, bytes);
    }
  }
  return out;
}

function flattenForms(q, doc, jobs) {
  const forms = new Set(jobs.flatMap((j) => formsOf(doc, drawnRefs(doc, doc.dict(j.ref)["/Resources"]))).filter((ref) => !isPlain(matrixOf(doc, doc.entry(ref).stream.dict))));
  if (!forms.size) return doc;
  const streams = readStreams(q, "/job/base.pdf", [...forms], "generalized");
  const flat = { ...doc, out: {} };
  for (const ref of forms) {
    const bytes = streams.get(ref);
    const { "/Matrix": _, "/Filter": filter, "/DecodeParms": parms, "/Length": size, ...dict } = doc.entry(ref).stream.dict;
    const box = rectOf(doc, dict["/BBox"]);
    if (!bytes || !box) continue;
    const m = matrixOf(doc, doc.entry(ref).stream.dict);
    const inner = editContent(bytes, { boxes: [], dropSpoken: () => false }).bytes;
    const head = `q\n${m.map((v) => String(Number(v.toFixed(8)))).join(" ")} cm\n${box[0]} ${box[1]} ${box[2] - box[0]} ${box[3] - box[1]} re\nW\nn\n`;
    flat.out["obj:" + ref] = { stream: { dict: { ...dict, "/BBox": boxThrough(m, box) }, data: toBase64(concat([latin1(head), inner, latin1("\nQ\n")])) } };
  }
  if (!saveJson(q, flat, "/job/base.pdf", "/job/flat.pdf")) return doc;
  const made = openJson(q, "/job/flat.pdf");
  const refs = Object.keys(doc.objects);
  const aligned = made && refs.length === Object.keys(made.objects).length && refs.every((key) => key === "trailer" || flat.out[key] || JSON.stringify(made.objects[key]) === JSON.stringify(doc.objects[key]));
  return aligned ? { ...made, file: "/job/flat.pdf" } : doc;
}

function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function sameBytes(a, b) {
  return Boolean(a && b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function createImporter(q, doc, flat, red) {
  const known = new Map();
  const copies = new Map();
  const images = [];
  const replaced = new Set();
  let raw = null;
  let files = 0;

  const load = (refs) => {
    const list = [...refs].filter((ref) => red.entry(ref)?.stream);
    raw = { red: readStreams(q, "/job/red.pdf", list, "none"), flat: readStreams(q, flat.file, list.filter((ref) => flat.entry(ref)?.stream), "none") };
  };
  const file = (bytes) => {
    const path = `/job/new-${++files}`;
    q.FS.writeFile(path, bytes);
    return path;
  };
  const kids = (value, found = []) => {
    if (isRef(value)) found.push(value);
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) if (k !== "/Parent" && k !== "/P" && k !== "/Pg") kids(v, found);
    return found;
  };
  const same = (ref) => {
    if (known.has(ref)) return known.get(ref);
    known.set(ref, true);
    const a = red.entry(ref);
    const b = flat.entry(ref);
    let equal = Boolean(a && b) && JSON.stringify(a) === JSON.stringify(b);
    if (equal && a.stream) equal = sameBytes(raw.red.get(ref), raw.flat.get(ref));
    if (equal) equal = kids(a.stream ? a.stream.dict : a.value).every(same);
    known.set(ref, equal);
    return equal;
  };
  const bring = (value) => {
    if (isRef(value)) {
      if (same(value)) return value;
      if (doc.entry(value)) replaced.add(value);
      if (copies.has(value)) return copies.get(value);
      const source = red.entry(value);
      if (!source) return null;
      if (!source.stream) {
        const ref = doc.add({ value: null });
        copies.set(value, ref);
        doc.out["obj:" + ref] = { value: bring(source.value) };
        return ref;
      }
      const ref = doc.add({ value: null });
      copies.set(value, ref);
      const bytes = raw.red.get(value);
      if (!bytes) throw new Error("missing stream");
      doc.out["obj:" + ref] = { stream: { dict: bring(source.stream.dict), datafile: file(bytes) } };
      if (source.stream.dict["/Subtype"] === "/Image") images.push({ ref, red: value, lossy: filtersOf(doc.dict(value)?.["/Filter"]).some((f) => LOSSY.has(f)) });
      return ref;
    }
    if (Array.isArray(value)) return value.map(bring);
    if (!isDict(value)) return value;
    return Object.fromEntries(Object.entries(value).filter(([k]) => !HIDDEN_PARTS.includes(k) && k !== "/Parent" && k !== "/StructParent" && k !== "/StructParents").map(([k, v]) => [k, bring(v)]));
  };
  return { load, bring, file, images, replaced };
}

async function packImages(q, doc, images, file) {
  if (!images.length) return;
  const plain = readStreams(q, "/job/red.pdf", images.map((i) => i.red), "generalized");
  for (const { ref, red, lossy } of images) {
    const entry = doc.out["obj:" + ref];
    const dict = entry.stream.dict;
    const data = plain.get(red);
    const [w, h] = [dict["/Width"], dict["/Height"]];
    const channels = { "/DeviceRGB": 3, "/DeviceGray": 1 }[dict["/ColorSpace"]];
    if (!data || !channels || dict["/BitsPerComponent"] !== 8 || dict["/Decode"] || dict["/Mask"] || data.length !== w * h * channels) continue;
    let gray = true;
    let ink = true;
    for (let i = 0; i < data.length && gray; i += channels) {
      if (channels === 3 && (data[i] !== data[i + 1] || data[i] !== data[i + 2])) gray = false;
      if (data[i] !== 0 && data[i] !== 255) ink = false;
    }
    const base = { ...dict };
    delete base["/Filter"];
    delete base["/DecodeParms"];
    delete base["/Length"];
    let best = null;
    if (gray && ink) {
      const row = (w + 7) >> 3;
      const bits = new Uint8Array(row * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * channels]) bits[y * row + (x >> 3)] |= 128 >> (x & 7);
      best = { dict: { ...base, "/ColorSpace": "/DeviceGray", "/BitsPerComponent": 1, "/Filter": "/FlateDecode" }, bytes: await deflate(bits) };
    } else if (gray && channels === 3) {
      const tones = new Uint8Array(w * h);
      for (let i = 0; i < tones.length; i++) tones[i] = data[i * 3];
      best = { dict: { ...base, "/ColorSpace": "/DeviceGray", "/Filter": "/FlateDecode" }, bytes: await deflate(tones) };
    }
    const size = best ? best.bytes.length : q.FS.stat(entry.stream.datafile).size;
    if (lossy && size > 65536 && typeof OffscreenCanvas === "function") {
      const jpeg = await toJpeg(data, w, h, channels);
      if (jpeg && jpeg.length < size) best = { dict: { ...base, "/ColorSpace": "/DeviceRGB", "/BitsPerComponent": 8, "/Filter": "/DCTDecode" }, bytes: jpeg };
    }
    if (!best) continue;
    entry.stream = { dict: best.dict, datafile: file(best.bytes) };
  }
}

async function toJpeg(data, w, h, channels) {
  try {
    const canvas = new OffscreenCanvas(w, h);
    const pixels = new ImageData(w, h);
    for (let i = 0, k = 0; i < data.length; i += channels) {
      pixels.data[k++] = data[i];
      pixels.data[k++] = data[i + (channels > 1 ? 1 : 0)];
      pixels.data[k++] = data[i + (channels > 1 ? 2 : 0)];
      pixels.data[k++] = 255;
    }
    canvas.getContext("2d").putImageData(pixels, 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 })).arrayBuffer());
    return isJpeg(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

function createPageEditor({ doc, red, importer, plain, finder }) {
  let names = 0;
  const fresh = (table) => {
    let name;
    do name = `/Kept${++names}`; while (name in table);
    return name;
  };

  const namesIn = (bytes, into) => {
    for (let i = 0, tok; (tok = nextToken(bytes, i)); i = tok.end) if (tok.kind === "name") into.add(tok.value);
  };

  const resourcesFor = (resources, used, added) => {
    const out = {};
    for (const [key, value] of Object.entries(resources)) {
      if (!TABLES.includes(key)) {
        if (key === "/ProcSet") out[key] = importer.bring(value);
        continue;
      }
      const table = {};
      for (const [name, item] of Object.entries(red.dict(value) || {})) if (used.has(name) || (key === "/ColorSpace" && DEFAULT_SPACES.has(name))) table[name] = importer.bring(item);
      if (Object.keys(table).length) out[key] = table;
    }
    for (const [key, table] of Object.entries(added)) if (Object.keys(table).length) out[key] = { ...out[key], ...table };
    return out;
  };

  const edit = (bytes, resources, matrix, boxes, depth) => {
    const added = { "/XObject": {}, "/Properties": {} };
    const borrowed = new Set();
    const xobjects = red.dict(resources["/XObject"]) || {};
    const properties = red.dict(resources["/Properties"]) || {};
    const dropSpoken = (key, text) => key !== "/ActualText" || finder.has(text);
    const result = editContent(bytes, {
      matrix,
      boxes,
      dropSpoken,
      onDraw: (name, ctm) => {
        const value = xobjects[name];
        const dict = red.dict(value);
        if (dict?.["/Subtype"] !== "/Form") return null;
        const content = plain.get(value);
        const inside = matMul(matrixOf(red, dict), ctm);
        const bbox = rectOf(red, dict["/BBox"]);
        const own = dict["/Resources"] ? red.dict(dict["/Resources"]) || {} : null;
        if (content && !own) namesIn(content, borrowed);
        if (bbox && !boxes.some((b) => boxesTouch(boxThrough(inside, bbox), b))) return null;
        if (!content || depth > 12) throw new Error("unreadable form");
        const inner = edit(content, own || resources, inside, boxes, depth + 1);
        if (!inner.changed) return null;
        const { "/Filter": _, "/DecodeParms": parms, "/Length": size, "/Resources": res, ...rest } = dict;
        const next = importer.bring(rest);
        delete next["/Ref"];
        const ref = doc.add({ stream: { dict: { ...next, "/Resources": resourcesFor(own || resources, inner.used, inner.added) }, datafile: importer.file(inner.bytes) } });
        if (doc.entry(value)) importer.replaced.add(value);
        const label = fresh(xobjects);
        added["/XObject"][label] = ref;
        return label;
      },
      onMarks: (name) => {
        const dict = red.dict(properties[name]);
        if (!dict || dict["/Type"] === "/OCG" || dict["/Type"] === "/OCMD") return null;
        const kept = Object.entries(dict).filter(([k, v]) => !(SPOKEN.has(k) && dropSpoken(k, pdfText(red.get(v)))));
        if (kept.length === Object.keys(dict).length) return null;
        const label = fresh(properties);
        added["/Properties"][label] = importer.bring(Object.fromEntries(kept));
        return label;
      },
    });
    if (result.failed) throw new Error("unreadable content");
    for (const name of borrowed) result.used.add(name);
    return { ...result, added };
  };

  return (page, job) => {
    const resources = red.dict(page["/Resources"]) || {};
    const bytes = concat(job.contents.flatMap((ref) => {
      const part = plain.get(ref);
      if (!part) throw new Error("unreadable content");
      return [part, NEWLINE];
    }));
    const { bytes: body, used, added } = edit(bytes, resources, undefined, job.boxes, 0);
    return { body, resources: resourcesFor(resources, used, added) };
  };
}

function maskOps(boxes) {
  return `/Redacted BMC\nq\n0 g\n${boxes.map(([l, b, r, t]) => `${[l, b, r - l, t - b].map(pdfNumber).join(" ")} re\n`).join("")}f\nQ\nEMC\n`;
}

async function keepText(q, input, { password, boxes, areas, pictures, needles, say }) {
  const pw = password ? ["--password=" + password] : [];
  q.FS.writeFile("/job/in.pdf", input);
  if (!pdfOk(qpdfExec(q, [...pw, "--decrypt", "--object-streams=disable", "/job/in.pdf", "/job/base.pdf"]))) {
    return { ok: false, damaged: !qpdfPasswordProblem(), needsPassword: !password && qpdfPasswordProblem(), wrongPassword: !!password && qpdfPasswordProblem() };
  }
  q.FS.unlink("/job/in.pdf");
  const doc = openJson(q, "/job/base.pdf");
  if (!doc) return { ok: false, damaged: true };
  const pages = doc.pages.map((info, i) => ({ ref: info.object, contents: info.contents, number: i + 1, boxes: boxes[i + 1] || [], picture: pictures[i + 1] || null }));
  const unsafe = [];
  const jobs = pages.filter((p) => p.boxes.length && !p.picture);
  const replaced = new Set();
  const doomed = new Set();
  const { wordFinder } = await import("./words.js");
  const finder = wordFinder(needles);
  const ready = new Map();

  if (jobs.length) {
    const flat = flattenForms(q, doc, jobs);
    const start = flat.objects;
    say("Loading the engine that removes text (about 2.2 MB the first time)…");
    const engine = await loadPdfium();
    say("Removing what is under your boxes…");
    const erased = eraseContent(engine, q.FS.readFile(flat.file), jobs.map((j) => ({ number: j.number, boxes: areas[j.number] || j.boxes })));
    unsafe.push(...erased.failed);
    if (erased.bytes) {
      q.FS.writeFile("/job/red.pdf", erased.bytes);
      const red = openJson(q, "/job/red.pdf");
      if (!red || red.pages.length !== pages.length) return { ok: false, damaged: true };
      const importer = createImporter(q, doc, { file: flat.file, entry: (ref) => start["obj:" + ref] }, red);
      const live = jobs.filter((j) => !erased.failed.includes(j.number));
      const sources = live.map((j) => red.pages[j.number - 1]);
      importer.load(reachable(red, sources.flatMap((s) => [red.dict(s.object)["/Resources"]]), (ref, key) => key === "/Parent" || key === "/P" || key === "/Pg"));
      const readable = new Set(sources.flatMap((s) => [...s.contents, ...formsOf(red, drawnRefs(red, red.dict(s.object)["/Resources"]))]));
      const plain = readStreams(q, "/job/red.pdf", [...readable], "generalized");
      const editPage = createPageEditor({ doc, red, importer, plain, finder });
      live.forEach((job, i) => {
        try {
          ready.set(job.number, editPage(red.dict(sources[i].object), { boxes: job.boxes, contents: sources[i].contents }));
        } catch {
          unsafe.push(job.number);
        }
      });
      await packImages(q, doc, importer.images, importer.file);
      for (const ref of importer.replaced) replaced.add(ref);
    } else {
      unsafe.push(...jobs.map((j) => j.number));
    }
  }

  for (const p of pages) {
    if (!p.boxes.length && !p.picture) continue;
    for (const ref of p.contents) doomed.add(ref);
    for (const ref of drawnRefs(doc, doc.dict(p.ref)["/Resources"])) if (p.picture || replaced.has(ref)) doomed.add(ref);
  }
  const notes = cleanDocument(doc, pages, { finder, replaced });
  for (const p of pages) {
    if (!p.boxes.length && !p.picture) continue;
    let content;
    let resources = {};
    if (p.picture) {
      const { width, height, data, matrix } = p.picture;
      const path = `/job/picture-${p.number}`;
      q.FS.writeFile(path, data);
      const image = doc.add({ stream: { dict: { "/Type": "/XObject", "/Subtype": "/Image", "/Width": width, "/Height": height, "/ColorSpace": "/DeviceRGB", "/BitsPerComponent": 8, "/Filter": "/FlateDecode" }, datafile: path } });
      content = latin1(`q\n${matrix.map((v) => String(Number(v.toFixed(6)))).join(" ")} cm\n/Page Do\nQ\n`);
      resources = { "/XObject": { "/Page": image } };
    } else {
      const made = ready.get(p.number);
      content = made ? concat([latin1("q\n"), made.body, latin1(`\nQ\n${maskOps(p.boxes)}`)]) : latin1("");
      if (made) resources = made.resources;
    }
    const path = `/job/page-${p.number}`;
    q.FS.writeFile(path, content);
    doc.set(p.ref, { ...doc.dict(p.ref), "/Contents": doc.add({ stream: { dict: {}, datafile: path } }), "/Resources": resources });
  }
  dropLeftovers(doc, pages, doomed);
  const mentions = findMentions(doc, pages, finder);
  say("Writing the new PDF…");
  if (!saveJson(q, doc, "/job/base.pdf", "/job/out.pdf", ["--object-streams=generate"])) return { ok: false, damaged: true };
  return { ok: true, bytes: q.FS.readFile("/job/out.pdf"), unsafe: [...new Set(unsafe)], notes, mentions };
}

self.onmessage = async (e) => {
  const { id, password = "", boxes, areas = {}, pictures = {}, needles = [] } = e.data;
  try {
    const input = await qpdfInput(e.data);
    const q = await loadQpdf();
    qpdfClearJob(q);
    const reply = await keepText(q, input, { password, boxes, areas, pictures, needles, say: (progress) => self.postMessage({ id, progress }) });
    qpdfClearJob(q);
    self.postMessage({ id, ...reply }, reply.bytes ? [reply.bytes.buffer] : []);
  } catch (err) {
    self.postMessage({ id, ok: false, fatal: String((err && err.message) || err) });
  }
};
