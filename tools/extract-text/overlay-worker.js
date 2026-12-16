importScripts("../../assets/js/qpdf.js");

const encoder = new TextEncoder();
const isRef = (v) => typeof v === "string" && /^\d+ \d+ R$/.test(v);

function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function textLayerUpdate(json, layers, font) {
  const [head, objects] = json.qpdf;
  const get = (v) => (isRef(v) ? objects[`obj:${v}`]?.value : v);
  const out = {};
  let next = head.maxobjectid;
  const add = (entry) => {
    const ref = `${++next} 0 R`;
    out[`obj:${ref}`] = entry;
    return ref;
  };
  const stream = (dict, bytes) => ({ stream: { dict, data: base64(bytes) } });
  const gids = new Uint8Array(131072);
  for (let i = 1; i < gids.length; i += 2) gids[i] = 1;
  const file = add(stream({ "/Length1": font.file.length }, font.file));
  const map = add(stream({}, gids));
  const cmap = add(stream({}, encoder.encode(font.toUnicode)));
  const desc = add({ value: { "/Type": "/FontDescriptor", "/FontName": "/GlyphLessFont", "/Flags": 5, "/FontBBox": [0, 0, 500, 1000], "/ItalicAngle": 0, "/Ascent": 1000, "/Descent": -1, "/CapHeight": 1000, "/StemV": 80, "/FontFile2": file } });
  const cid = add({ value: { "/Type": "/Font", "/Subtype": "/CIDFontType2", "/BaseFont": "/GlyphLessFont", "/CIDSystemInfo": { "/Registry": "u:Adobe", "/Ordering": "u:Identity", "/Supplement": 0 }, "/FontDescriptor": desc, "/CIDToGIDMap": map, "/DW": 500 } });
  const type0 = add({ value: { "/Type": "/Font", "/Subtype": "/Type0", "/BaseFont": "/GlyphLessFont", "/Encoding": "/Identity-H", "/DescendantFonts": [cid], "/ToUnicode": cmap } });
  for (const layer of layers) {
    const info = json.pages[layer.page - 1];
    const page = info && objects[`obj:${info.object}`]?.value;
    if (!page) throw new Error("page not found");
    let resources = page["/Resources"];
    for (let node = get(page["/Parent"]), i = 0; resources === undefined && node && i < 64; node = get(node["/Parent"]), i++) resources = node["/Resources"];
    resources = { ...(get(resources) || {}) };
    const xobjects = { ...(get(resources["/XObject"]) || {}) };
    let name = "/OcrText";
    for (let n = 1; name in xobjects; n++) name = `/OcrText${n}`;
    xobjects[name] = add(
      stream(
        { "/Type": "/XObject", "/Subtype": "/Form", "/BBox": [0, 0, layer.width, layer.height], "/Matrix": layer.matrix, "/Resources": { "/Font": { "/F1": type0 } } },
        encoder.encode(layer.ops),
      ),
    );
    const before = add(stream({}, encoder.encode("q\n")));
    const after = add(stream({}, encoder.encode(`\nQ\n${name} Do\n`)));
    out[`obj:${info.object}`] = { value: { ...page, "/Resources": { ...resources, "/XObject": xobjects }, "/Contents": [before, ...info.contents, after] } };
  }
  return { qpdf: [head, out] };
}

self.onmessage = async (e) => {
  const { id, original, layers, font } = e.data;
  try {
    const q = await loadQpdf();
    qpdfClearJob(q);
    q.FS.writeFile("/job/in.pdf", new Uint8Array(original));
    let code = qpdfExec(q, ["--json=2", "--json-key=pages", "--json-key=qpdf", "--json-stream-data=none", "/job/in.pdf", "/job/in.json"]);
    if (code !== 0 && code !== 3) {
      qpdfClearJob(q);
      self.postMessage({ id, ok: false, error: "damaged" });
      return;
    }
    const json = JSON.parse(new TextDecoder().decode(q.FS.readFile("/job/in.json")));
    q.FS.writeFile("/job/update.json", encoder.encode(JSON.stringify(textLayerUpdate(json, layers, font))));
    code = qpdfExec(q, ["/job/in.pdf", "--update-from-json=/job/update.json", "/job/out.pdf"]);
    const out = code === 0 || code === 3 ? q.FS.readFile("/job/out.pdf") : null;
    qpdfClearJob(q);
    if (out) self.postMessage({ id, ok: true, pdf: out }, [out.buffer]);
    else self.postMessage({ id, ok: false, error: "damaged" });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
