const PDF_STRUCTURE = ["--object-streams=generate", "--compress-streams=y", "--recompress-flate", "--compression-level=9"];
let pdfCodecs = null;

function pdfOk(code) {
  return code === 0 || code === 3;
}

function pdfReadJson(q, path) {
  const json = JSON.parse(new TextDecoder().decode(q.FS.readFile(path)));
  q.FS.unlink(path);
  return json;
}

function pdfResolve(objects, value) {
  return typeof value === "string" && / R$/.test(value) ? objects["obj:" + value]?.value ?? objects["obj:" + value]?.stream?.dict : value;
}

function pdfChannels(objects, colorSpace) {
  const cs = pdfResolve(objects, colorSpace);
  if (cs === "/DeviceRGB") return 3;
  if (cs === "/DeviceGray") return 1;
  if (Array.isArray(cs) && cs[0] === "/ICCBased") return pdfResolve(objects, cs[1])?.["/N"];
  return 0;
}

function pdfIsJpeg(filter) {
  return filter === "/DCTDecode" || (Array.isArray(filter) && filter.length === 1 && filter[0] === "/DCTDecode");
}

function pdfImageScale(opts, w, h) {
  const scale = opts.unit === "percent" ? opts.size / 100 : opts.size / Math.max(w, h);
  return scale < 1 ? scale : 1;
}

function pdfFindImages(q, pw, src) {
  if (!pdfOk(qpdfExec(q, [...pw, "--json=2", "--json-key=qpdf", "--json-stream-data=none", src, "/job/dicts.json"]))) return null;
  const [header, objects] = pdfReadJson(q, "/job/dicts.json").qpdf;
  const targets = [];
  for (const [key, obj] of Object.entries(objects)) {
    const d = obj.stream?.dict;
    if (!d || d["/Subtype"] !== "/Image" || !pdfIsJpeg(d["/Filter"])) continue;
    if (d["/BitsPerComponent"] !== 8 || d["/ImageMask"] || d["/Decode"] || d["/DecodeParms"] || Array.isArray(d["/Mask"])) continue;
    if (typeof d["/Width"] !== "number" || typeof d["/Height"] !== "number") continue;
    const n = pdfChannels(objects, d["/ColorSpace"]);
    if (n !== 1 && n !== 3) continue;
    targets.push({ key, num: key.match(/^obj:(\d+) (\d+) R$/), dict: d, gray: n === 1 });
  }
  return { header, targets };
}

function pdfExportImages(q, pw, src, targets) {
  if (!targets.length) return true;
  const args = [...pw, "--json=2", "--json-key=qpdf", "--json-stream-data=file", "--json-stream-prefix=/job/s", "--decode-level=none"];
  for (const t of targets) args.push(`--json-object=${t.num[1]},${t.num[2]}`);
  if (!pdfOk(qpdfExec(q, [...args, src, "/job/data.json"]))) return false;
  const exported = pdfReadJson(q, "/job/data.json").qpdf[1];
  for (const t of targets) {
    const file = exported[t.key]?.stream?.datafile;
    if (!file) continue;
    t.raw = q.FS.readFile(file);
    q.FS.unlink(file);
  }
  return true;
}

async function pdfLoadCodecs() {
  pdfCodecs ??= await import("./codecs.js");
}

async function pdfDecodeRaw(raw) {
  const blob = new Blob([raw], { type: "image/jpeg" });
  try {
    return await createImageBitmap(blob, { imageOrientation: "none", colorSpaceConversion: "none" });
  } catch {
    return createImageBitmap(blob, { colorSpaceConversion: "none" });
  }
}

async function pdfEncodeImage(target, opts) {
  let bitmap;
  try {
    bitmap = await pdfDecodeRaw(target.raw);
  } catch {
    return null;
  }
  if (bitmap.width !== target.dict["/Width"] || bitmap.height !== target.dict["/Height"]) {
    bitmap.close();
    return null;
  }
  const scale = pdfImageScale(opts, bitmap.width, bitmap.height);
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const imageData = ctx.getImageData(0, 0, width, height);
  canvas.width = canvas.height = 0;
  const bytes = await pdfCodecs.encodeJpeg(imageData, opts.quality, target.gray);
  return { bytes: new Uint8Array(bytes), width, height };
}

async function pdfShrinkImages(q, pw, header, targets, src, dest, opts, progress) {
  const update = {};
  let updated = 0;
  let resized = 0;
  for (const [i, t] of targets.entries()) {
    progress(i, targets.length);
    if (!t.raw) continue;
    const out = await pdfEncodeImage(t, opts);
    if (!out || out.bytes.byteLength >= t.raw.byteLength) continue;
    const path = `/job/r-${t.num[1]}.jpg`;
    q.FS.writeFile(path, out.bytes);
    const dict = { ...t.dict, "/Width": out.width, "/Height": out.height };
    delete dict["/Length"];
    update[t.key] = { stream: { dict, datafile: path } };
    updated++;
    if (out.width !== t.dict["/Width"] || out.height !== t.dict["/Height"]) resized++;
  }
  if (!updated) return { updated: 0, resized: 0 };
  q.FS.writeFile("/job/update.json", JSON.stringify({ qpdf: [header, update] }));
  const done = pdfOk(qpdfExec(q, [...pw, src, "--update-from-json=/job/update.json", dest]));
  for (const t of Object.values(update)) q.FS.unlink(t.stream.datafile);
  q.FS.unlink("/job/update.json");
  return done ? { updated, resized } : { updated: 0, resized: 0 };
}
