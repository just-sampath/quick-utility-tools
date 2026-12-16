import { boxes, decodeCtc, summarize, linesOf } from "./photo-ocr.js";

const DET_SIDE = 1280;
const REC_H = 48;
const REC_MIN_W = 320;
const REC_MAX_W = 3200;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let ort = null;
let det = null;
let rec = null;
let chars = [];

async function init({ ortUrl, wasm, detModel, recModel, dict }) {
  if (!ort) {
    if (!String(ortUrl).startsWith("blob:")) throw new Error("photo mode files were not checked");
    ort = await import(ortUrl);
    ort.env.logLevel = "error";
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmBinary = wasm;
  }
  const opts = { executionProviders: ["wasm"], graphOptimizationLevel: "all", logSeverityLevel: 3 };
  det = await ort.InferenceSession.create(new Uint8Array(detModel), opts);
  rec = await ort.InferenceSession.create(new Uint8Array(recModel), opts);
  chars = dict.replace(/\r/g, "").split("\n");
  if (chars[chars.length - 1] === "") chars.pop();
  chars.push(" ");
}

function pixels(bitmap, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

async function detect(bitmap) {
  const W = bitmap.width;
  const H = bitmap.height;
  const k = Math.min(1, DET_SIDE / Math.max(W, H));
  const w = Math.max(32, Math.round((W * k) / 32) * 32);
  const h = Math.max(32, Math.round((H * k) / 32) * 32);
  const data = pixels(bitmap, w, h);
  const plane = w * h;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) input[c * plane + i] = (data[i * 4 + 2 - c] / 255 - MEAN[c]) / STD[c];
  }
  const feeds = { [det.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, h, w]) };
  const out = await det.run(feeds);
  const prob = out[det.outputNames[0]].data;
  return boxes(prob, w, h).map((q) => q.map((v, i) => (i % 2 ? (v * H) / h : (v * W) / w)));
}

function cropLine(bitmap, quad) {
  let [tlx, tly, trx, try_, brx, bry, blx, bly] = quad;
  let cw = Math.hypot(trx - tlx, try_ - tly);
  let ch = Math.hypot(blx - tlx, bly - tly);
  if (ch >= 1.5 * cw) {
    [tlx, tly, trx, try_, brx, bry, blx, bly] = [trx, try_, brx, bry, blx, bly, tlx, tly];
    [cw, ch] = [ch, cw];
  }
  if (cw < 1 || ch < 1) return null;
  const width = Math.min(REC_MAX_W, Math.max(1, Math.ceil((REC_H * cw) / ch)));
  const ux = (trx - tlx) / width;
  const uy = (try_ - tly) / width;
  const vx = (blx - tlx) / REC_H;
  const vy = (bly - tly) / REC_H;
  const det2 = ux * vy - vx * uy;
  if (!det2) return null;
  const a = vy / det2;
  const b = -uy / det2;
  const c = -vx / det2;
  const d = ux / det2;
  const e = -(a * tlx + c * tly);
  const f = -(b * tlx + d * tly);
  const canvas = new OffscreenCanvas(width, REC_H);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, REC_H);
  ctx.imageSmoothingQuality = "high";
  ctx.setTransform(a, b, c, d, e, f);
  ctx.drawImage(bitmap, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return { data: ctx.getImageData(0, 0, width, REC_H).data, width };
}

async function recognize(line) {
  const full = Math.max(REC_MIN_W, line.width);
  const plane = REC_H * full;
  const input = new Float32Array(3 * plane);
  for (let y = 0; y < REC_H; y++) {
    for (let x = 0; x < line.width; x++) {
      const s = (y * line.width + x) * 4;
      const o = y * full + x;
      input[o] = line.data[s + 2] / 127.5 - 1;
      input[plane + o] = line.data[s + 1] / 127.5 - 1;
      input[2 * plane + o] = line.data[s] / 127.5 - 1;
    }
  }
  const out = await rec.run({ [rec.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, REC_H, full]) });
  const t = out[rec.outputNames[0]];
  const [, steps, classes] = t.dims;
  return decodeCtc(t.data, steps, classes, chars);
}

async function run({ bitmap }, progress) {
  const quads = await detect(bitmap);
  const found = [];
  for (let i = 0; i < quads.length; i++) {
    if (i % 8 === 0) progress(i / Math.max(1, quads.length));
    const line = cropLine(bitmap, quads[i]);
    if (!line) continue;
    const r = await recognize(line);
    if (r.text) found.push({ ...r, quad: quads[i] });
  }
  const { kept, conf, unclear } = summarize(found);
  const lines = linesOf(kept);
  const text = lines.map((l) => l.text).join("\n");
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  return { text, lines, conf, unclear, width, height };
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (type === "init") {
      await init(e.data);
      self.postMessage({ id, ok: true });
    } else {
      const page = await run(e.data, (p) => self.postMessage({ id, progress: p }));
      self.postMessage({ id, ok: true, page });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
