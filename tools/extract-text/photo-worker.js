const DET_SIDE = 1280;
const DET_THRESH = 0.3;
const BOX_THRESH = 0.6;
const UNCLIP = 1.5;
const MIN_SIDE = 3;
const REC_H = 48;
const REC_MIN_W = 320;
const REC_MAX_W = 3200;
const DROP_SCORE = 0.5;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let ort = null;
let det = null;
let rec = null;
let chars = [];

async function init({ ortUrl, wasm, detModel, recModel, dict }) {
  if (!ort) {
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

function hull(points) {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of points) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function minRect(pts) {
  let best = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of pts) {
      const u = p[0] * ux + p[1] * uy;
      const v = -p[0] * uy + p[1] * ux;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) best = { area, ux, uy, minU, maxU, minV, maxV };
  }
  return best;
}

function orderQuad(corners) {
  const byX = [...corners].sort((a, b) => a[0] - b[0]);
  const [l1, l2] = byX[0][1] <= byX[1][1] ? [byX[0], byX[1]] : [byX[1], byX[0]];
  const [r1, r2] = byX[2][1] <= byX[3][1] ? [byX[2], byX[3]] : [byX[3], byX[2]];
  return [l1[0], l1[1], r1[0], r1[1], r2[0], r2[1], l2[0], l2[1]];
}

function boxes(prob, w, h) {
  const labels = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const found = [];
  let next = 0;
  for (let start = 0; start < w * h; start++) {
    if (labels[start] || prob[start] <= DET_THRESH) continue;
    next++;
    let top = 0;
    stack[top++] = start;
    labels[start] = next;
    let sum = 0;
    let count = 0;
    const rows = new Map();
    const visit = (j) => {
      if (labels[j] || prob[j] <= DET_THRESH) return;
      labels[j] = next;
      stack[top++] = j;
    };
    while (top) {
      const i = stack[--top];
      const x = i % w;
      const y = (i - x) / w;
      sum += prob[i];
      count++;
      const r = rows.get(y);
      if (r) {
        if (x < r[0]) r[0] = x;
        if (x > r[1]) r[1] = x;
      } else rows.set(y, [x, x]);
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y < h - 1) visit(i + w);
    }
    if (count < 10 || sum / count < BOX_THRESH) continue;
    const pts = [];
    for (const [y, [x0, x1]] of rows) pts.push([x0, y], [x1 + 1, y], [x0, y + 1], [x1 + 1, y + 1]);
    const r = minRect(hull(pts));
    if (!r) continue;
    const rw = r.maxU - r.minU;
    const rh = r.maxV - r.minV;
    if (Math.min(rw, rh) < MIN_SIDE) continue;
    const d = (rw * rh * UNCLIP) / (2 * (rw + rh));
    const u0 = r.minU - d;
    const u1 = r.maxU + d;
    const v0 = r.minV - d;
    const v1 = r.maxV + d;
    const at = (u, v) => [u * r.ux - v * r.uy, u * r.uy + v * r.ux];
    const quad = orderQuad([at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)]);
    found.push(quad.map((v, i) => Math.min(Math.max(v, 0), i % 2 ? h : w)));
  }
  return found;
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
  const probs = t.data;
  let text = "";
  let score = 0;
  let n = 0;
  let prev = -1;
  for (let s = 0; s < steps; s++) {
    let best = 0;
    let bestP = -1;
    for (let c = 0; c < classes; c++) {
      const p = probs[s * classes + c];
      if (p > bestP) {
        bestP = p;
        best = c;
      }
    }
    if (best !== 0 && best !== prev) {
      text += chars[best - 1] ?? "";
      score += bestP;
      n++;
    }
    prev = best;
  }
  return { text: text.trim(), conf: n ? score / n : 0 };
}

function group(found) {
  const items = found.map((f) => {
    const ys = [f.quad[1], f.quad[3], f.quad[5], f.quad[7]];
    const xs = [f.quad[0], f.quad[2], f.quad[4], f.quad[6]];
    return { ...f, top: Math.min(...ys), bottom: Math.max(...ys), left: Math.min(...xs) };
  });
  items.sort((p, q) => (p.top + p.bottom) / 2 - (q.top + q.bottom) / 2);
  const rows = [];
  for (const it of items) {
    const row = rows[rows.length - 1];
    const overlap = row ? Math.min(row.bottom, it.bottom) - Math.max(row.top, it.top) : 0;
    if (row && overlap > 0.5 * Math.min(row.bottom - row.top, it.bottom - it.top)) {
      row.items.push(it);
      row.top = Math.min(row.top, it.top);
      row.bottom = Math.max(row.bottom, it.bottom);
    } else rows.push({ top: it.top, bottom: it.bottom, items: [it] });
  }
  for (const row of rows) row.items.sort((p, q) => p.left - q.left);
  return rows;
}

async function run({ bitmap }, progress) {
  const quads = await detect(bitmap);
  const found = [];
  for (let i = 0; i < quads.length; i++) {
    if (i % 8 === 0) progress(i / Math.max(1, quads.length));
    const line = cropLine(bitmap, quads[i]);
    if (!line) continue;
    const r = await recognize(line);
    if (r.text && r.conf >= DROP_SCORE) found.push({ ...r, quad: quads[i] });
  }
  const rows = group(found);
  const lines = rows.map((row) => ({
    text: row.items.map((i) => i.text).join(" "),
    words: row.items.map((i) => ({ text: i.text, quad: i.quad })),
  }));
  const text = lines.map((l) => l.text).join("\n");
  const conf = found.length ? (100 * found.reduce((s, f) => s + f.conf, 0)) / found.length : 0;
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  return { text, lines, conf, width, height };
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
