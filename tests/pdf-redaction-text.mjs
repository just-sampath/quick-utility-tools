import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { deflateSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { keepText } from "../tools/pdf-redaction/keep-text.js";
import { wordAt } from "../tools/pdf-redaction/word-at.js";
import { changedPixels, detailLeft, imageMatrix, insideBox, onPage, pageContent, rawPixels, sameUnder, spread } from "../tools/pdf-redaction/page-content.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const offline = process.argv.includes("--offline");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const pin = (rel, name) => new RegExp(`${name} = "([^"]+)"`).exec(read(rel))[1];
const WORKER = "tools/pdf-redaction/keep-worker.js";

const engines = [
  { base: pin("assets/js/qpdf.js", "QPDF_BASE"), files: ["qpdf.js", "qpdf.wasm"], as: "qpdf-wasm" },
  { base: pin(WORKER, "PDFIUM"), files: ["index.browser.js", "pdfium.wasm"], as: "pdfium" },
  { base: pin("assets/js/pdfjs.js", "PDFJS") + "legacy/build/", files: ["pdf.min.mjs", "pdf.worker.min.mjs"], as: "pdfjs-dist" },
];
for (const engine of engines) {
  engine.dir = path.join(os.tmpdir(), "quick-utility-tools-check", `${engine.as}-${/@(\d[^/]*)\//.exec(engine.base)[1]}`);
  for (const file of engine.files) {
    const local = path.join(engine.dir, file);
    if (fs.existsSync(local)) continue;
    if (offline) {
      console.log(`skipped: ${engine.as} is not cached; run once without --offline`);
      process.exit(0);
    }
    fs.mkdirSync(engine.dir, { recursive: true });
    const res = await fetch(engine.base + file);
    if (!res.ok) throw new Error(`download failed: ${engine.base + file} (${res.status})`);
    fs.writeFileSync(local + ".part", Buffer.from(await res.arrayBuffer()));
    fs.renameSync(local + ".part", local);
  }
}
const local = (url) => {
  const engine = engines.find((e) => url.startsWith(e.base));
  return engine ? path.join(engine.dir, url.slice(engine.base.length)) : fileURLToPath(url);
};

function loadEraser(broken = (source) => source) {
  const file = path.join(ROOT, WORKER);
  const here = pathToFileURL(file);
  const pending = new Map();
  const ctx = { console: { log() {}, info() {}, warn() {}, error() {} }, TextDecoder, TextEncoder, URL, WebAssembly, crypto: globalThis.crypto, setTimeout, clearTimeout, performance, atob, btoa, Blob, CompressionStream, DecompressionStream, Response, location: { href: here.href } };
  ctx.fetch = async (url) => new Response(fs.readFileSync(local(String(url))), { headers: { "content-type": "application/wasm" } });
  ctx.loadModule = (url) => import(pathToFileURL(local(new URL(url, here).href)).href);
  const load = (target) => vm.runInContext(broken(fs.readFileSync(target, "utf8"), path.basename(target)).replace(/\bimport\(/g, "loadModule("), ctx, { filename: target });
  ctx.importScripts = (...urls) => urls.forEach((url) => load(local(new URL(url, here).href)));
  ctx.postMessage = (msg) => {
    if ("progress" in msg) return;
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  };
  ctx.self = ctx;
  vm.createContext(ctx);
  load(file);
  let id = 0;
  return {
    ctx,
    run: (job) =>
      new Promise((resolve) => {
        pending.set(++id, resolve);
        ctx.self.onmessage({ data: { ...job, id } });
      }),
  };
}

function buildPdf(objects, trailer) {
  const parts = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let at = parts[0].length;
  const offsets = objects.map((body) => {
    const start = at;
    const n = offsets_.push(0);
    const piece = Buffer.concat([Buffer.from(`${n} 0 obj\n`), Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"), Buffer.from("\nendobj\n")]);
    parts.push(piece);
    at += piece.length;
    return start;
  });
  offsets_.length = 0;
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objects.length + 1} ${trailer} >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}
const offsets_ = [];
const stream = (dict, data) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), Buffer.from(data, "latin1"), Buffer.from("\nendstream")]);
const image = (dict, data) => {
  const packed = deflateSync(data);
  return Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image ${dict} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`), packed, Buffer.from("\nendstream")]);
};

const SECRET = "4512 8890 1234";
const pixels = Buffer.alloc(100 * 50, 255);
for (let y = 0; y < 50; y++) for (let x = 0; x < 100; x++) if ((x >> 2) % 2 && y > 20 && y < 40) pixels[y * 100 + x] = 0;
const first = `BT /F1 12 Tf 60 700 Td (Account ${SECRET} closing) Tj 0 -16 Td (Balance 1,204.50 stays) Tj ET
/Span << /ActualText (${SECRET}) /MCID 0 >> BDC BT /F1 12 Tf 60 640 Td (Holder Ravi Kumar) Tj ET EMC
q /Fm Do Q
q 200 0 0 100 60 400 cm /Im Do Q
1 w 60 560 m 100 572 l 140 556 l 180 574 l S
60 540 300 0.8 re f`;
const objects = [
  "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(notes.txt) 14 0 R] >> /JavaScript << /Names [(run) 15 0 R] >> >> /Outlines 16 0 R /Metadata 18 0 R >>",
  "<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> /XObject << /Fm 10 0 R /Im 11 0 R >> >> /Contents 6 0 R /Annots [12 0 R 13 0 R] >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >> /Contents 7 0 R >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Rotate 90 /Resources << /Font << /F1 9 0 R >> >> /Contents 8 0 R >>",
  stream("", first),
  stream("", `BT /F1 12 Tf 60 700 Td (Copy of ${SECRET} on page two) Tj ET`),
  stream("", "BT /F1 12 Tf 60 700 Td (PIN) Tj 60 0 Td (7391) Tj 60 0 Td (kept) Tj ET"),
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  stream("/Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >>", "BT /F1 12 Tf 60 600 Td (Card 9981 in form) Tj ET"),
  image("/Width 100 /Height 50 /ColorSpace /DeviceGray /BitsPerComponent 8", pixels),
  `<< /Type /Annot /Subtype /Link /Rect [104 696 190 712] /Border [0 0 0] /A << /S /URI /URI (https://example.com/${SECRET.replaceAll(" ", "")}) >> >>`,
  "<< /Type /Annot /Subtype /Link /Rect [60 680 190 694] /Border [0 0 0] /A << /S /URI /URI (https://example.com/keep) >> >>",
  "<< /Type /Filespec /F (notes.txt) /EF << /F 17 0 R >> >>",
  "<< /S /JavaScript /JS (app.alert\\(1\\)) >>",
  "<< /Type /Outlines /First 19 0 R /Last 19 0 R /Count 1 >>",
  stream("/Type /EmbeddedFile", `account ${SECRET}`),
  stream("/Type /Metadata /Subtype /XML", `<x:xmpmeta xmlns:x="adobe:ns:meta/">${SECRET}</x:xmpmeta>`),
  `<< /Title (Account ${SECRET}) /Parent 16 0 R /Dest [3 0 R /Fit] >>`,
  `<< /Title (Statement ${SECRET}) /Author (Ravi Kumar) >>`,
];
const source = buildPdf(objects, "/Root 1 0 R /Info 20 0 R");

const pdfjs = await import(pathToFileURL(local(engines[2].base + "pdf.min.mjs")).href);
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(local(engines[2].base + "pdf.worker.min.mjs")).href;
const open = (bytes) => pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
const textOf = async (doc, n) => (await (await doc.getPage(n)).getTextContent()).items.map((i) => i.str).join(" ");

const rect = (x, y, right, top, turned) => (turned ? { x: y / 842, y: x / 595, right: top / 842, bottom: right / 595 } : { x: x / 595, y: (842 - top) / 842, right: right / 595, bottom: (842 - y) / 842 });
const marks = new Map([
  [1, [rect(106, 698, 190, 711), rect(97, 637, 170, 651), rect(86, 598, 118, 611), rect(100, 420, 160, 470), rect(90, 550, 130, 580)]],
  [3, [rect(116, 698, 150, 711, true)]],
]);

async function redact(eraser, boxes = marks) {
  const doc = await open(source);
  const made = await keepText({
    doc,
    marks: boxes,
    OPS: pdfjs.OPS,
    erase: (job) => eraser.run({ bytes: new Uint8Array(source), password: "", ...job }),
    picture: async (n) => ({ width: 2, height: 2, data: new Uint8Array(deflateSync(Buffer.alloc(12))), matrix: imageMatrix((await doc.getPage(n)).getViewport({ scale: 1 })) }),
    reopen: open,
    render: async (page, viewport) => {
      const [width, height] = [Math.floor(viewport.width / 8), Math.floor(viewport.height / 8)];
      return { width, height, rgba: new Uint8ClampedArray(width * height * 4).fill(255) };
    },
    readPixels: () => null,
    say() {},
    guard: (work) => work,
  });
  await doc.loadingTask.destroy();
  return made;
}

async function unpacked(eraser, bytes) {
  const q = await eraser.ctx.loadQpdf();
  q.FS.writeFile("/check.pdf", bytes);
  q.callMain(["--qdf", "--object-streams=disable", "/check.pdf", "/check-out.pdf"]);
  return Buffer.from(q.FS.readFile("/check-out.pdf")).toString("latin1");
}

const eraser = loadEraser();
const made = await redact(eraser);
assert.ok(made.ok, JSON.stringify(made));
assert.deepEqual(made.reasons, {}, "no page needed a picture");
{
  const doc = await open(made.bytes);
  const one = await textOf(doc, 1);
  for (const gone of ["4512", "8890", "1234", "Ravi", "Kumar", "9981"]) assert.ok(!one.includes(gone), `${gone} is gone from page 1`);
  for (const kept of ["Account", "closing", "Balance 1,204.50 stays", "Holder", "in form"]) assert.ok(one.includes(kept), `${kept} is still text`);
  assert.ok((await textOf(doc, 2)).includes(SECRET), "a page without boxes isn't touched");
  const three = await textOf(doc, 3);
  assert.ok(three.includes("PIN") && three.includes("kept") && !three.includes("7391"), "a turned page works");
  assert.deepEqual((await (await doc.getPage(1)).getAnnotations()).map((a) => a.url), ["https://example.com/keep"]);
  assert.equal((await doc.getOutline())[0].title, "Account [redacted]");
  assert.equal(await doc.getAttachments(), null);
  assert.ok(!(await doc.getMetadata()).info.Title);
  await doc.loadingTask.destroy();
}
assert.ok(made.notes.details && made.notes.attachments === 1 && made.notes.scripts && made.notes.links === 1 && made.notes.bookmarks === 1, JSON.stringify(made.notes));
assert.deepEqual(made.mentions.pages.map((p) => p.page), [2], "the person hears where the number still shows");
{
  const raw = await unpacked(eraser, made.bytes);
  const secrets = raw.split(SECRET).length - 1;
  assert.equal(secrets, 1, "only the untouched page still holds the number");
  for (const gone of ["Ravi", "Kumar", "9981", "7391", "ActualText", "JavaScript", "EmbeddedFile", "xmpmeta", SECRET.replaceAll(" ", "")]) assert.ok(!raw.includes(gone), `${gone} is nowhere in the file`);
}

{
  const doc = await open(source);
  for (const [n, x, y, wanted] of [[1, 130, 704, [106, 697, 194, 712]], [3, 130, 704, [119, 697, 147, 712]]]) {
    const page = await doc.getPage(n);
    const size = page.getViewport({ scale: 1 });
    const glyphs = (await pageContent(page, pdfjs.OPS)).glyphs.map((g) => onPage(g, size));
    const [px, py] = size.convertToViewportPoint(x, y);
    const word = wordAt(glyphs, size, px / size.width, py / size.height, 4);
    const corners = [size.convertToPdfPoint(word.x * size.width, word.y * size.height), size.convertToPdfPoint(word.right * size.width, word.bottom * size.height)];
    const got = [0, 1].flatMap((k) => [0, 1].map((i) => Math[k ? "max" : "min"](corners[0][i], corners[1][i])));
    assert.ok(got.every((v, i) => Math.abs(v - wanted[i]) < 2.5), `a tap finds the number on page ${n}: ${got}`);
  }
  await doc.loadingTask.destroy();
}

const onPicture = new Map([[1, [rect(100, 420, 160, 470)]]]);
{
  const covered = await redact(eraser, onPicture);
  assert.ok(covered.ok && !covered.pictures.length, "a box on a picture keeps the page's text");
  const doc = await open(covered.bytes);
  assert.ok((await textOf(doc, 1)).includes("Holder Ravi Kumar"));
  await doc.loadingTask.destroy();
}

const breaks = {
  "text left in place": [["keep-worker.js", "m.EPDFText_RedactInQuads(page, quads, boxes.length, true, false)", "true"], /text|picture/],
  "picture left in place": [["keep-worker.js", "m.EPDFText_RedactInQuads(page, quads, boxes.length, true, false)", "true"], /picture/, onPicture],
  "no black box": [["keep-worker.js", "/Redacted BMC", "/Other BMC"], /box/],
  "lines left in place": [["keep-content.js", /function mustCut\([^)]*\) \{/, (found) => found + " return false;"], /shape/],
};
for (const [name, [[file, from, to], reason, boxes]] of Object.entries(breaks)) {
  let hit = false;
  const worse = loadEraser((text, at) => {
    if (at !== file) return text;
    const next = text.replace(from, to);
    hit = next !== text;
    return next;
  });
  assert.ok(hit, `the check could break the worker: ${name}`);
  const result = await redact(worse, boxes);
  assert.ok(result.ok && reason.test(result.reasons[1]), `${name} is caught: ${JSON.stringify(result.reasons)}`);
  const doc = await open(result.bytes);
  assert.equal((await textOf(doc, 1)).trim(), "", `${name}: page 1 became a picture`);
  await doc.loadingTask.destroy();
}

{
  const blank = new Uint8ClampedArray(60 * 40 * 4).fill(255);
  const written = blank.slice();
  for (let y = 12; y < 26; y++) for (let x = 20; x < 40; x += 3) written.fill(0, (y * 60 + x) * 4, (y * 60 + x) * 4 + 3);
  assert.equal(detailLeft(blank, 60, 40), 0);
  assert.ok(detailLeft(written, 60, 40) > 50, "letters drawn as shapes under a box are seen");
  assert.equal(detailLeft(written, 60, 40, [[18, 10, 42, 28]]), 0, "a neighbour's letters aren't counted");
  assert.ok(changedPixels(blank, written, 60, 40, []) > 50);
  assert.equal(changedPixels(blank, written, 60, 40, [[18, 10, 42, 28]]), 0);
}
{
  const bits = { data: new Uint8Array([0b10110000, 0b01000000]), width: 4, height: 2, kind: 1 };
  assert.deepEqual([...rawPixels(bits, 0, 0, 4, 2)].filter((_, i) => i % 4 === 0), [255, 0, 255, 255, 0, 255, 0, 0]);
  assert.equal(rawPixels({ data: new Uint8Array(3), width: 4, height: 2, kind: 2 }, 0, 0, 4, 2), null);
  const slanted = { matrix: [70, 70, -70, 70, 100, 100] };
  const part = insideBox(slanted, 50, 50, [80, 150, 120, 190]);
  const all = Array.from({ length: part.width * part.height }, (_, i) => part.has(i % part.width, Math.floor(i / part.width)));
  assert.ok(all.some(Boolean) && !all.every(Boolean), "a slanted picture is only read under the box");
  const flat = new Uint8ClampedArray(part.width * part.height * 4).fill(200);
  const faint = flat.slice();
  all.forEach((inside, i) => inside && i % 3 && (faint[i * 4] = 176));
  assert.equal(spread(flat, part), 0);
  assert.equal(spread(faint, part), 24);
  assert.ok(sameUnder(faint, faint, part) && !sameUnder(faint, flat, part));
}
console.log("PDF redaction with the text kept: removal, leftovers, reports and broken-engine checks passed.");
process.exit(0);
