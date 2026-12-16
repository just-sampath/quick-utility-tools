export const DET_THRESH = 0.3;
export const BOX_THRESH = 0.6;
export const UNCLIP = 1.5;
export const MIN_SIDE = 3;
export const DROP_SCORE = 0.5;

export function hull(points) {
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

export function minRect(pts) {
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

export function orderQuad(corners) {
  const byX = [...corners].sort((a, b) => a[0] - b[0]);
  const [l1, l2] = byX[0][1] <= byX[1][1] ? [byX[0], byX[1]] : [byX[1], byX[0]];
  const [r1, r2] = byX[2][1] <= byX[3][1] ? [byX[2], byX[3]] : [byX[3], byX[2]];
  return [l1[0], l1[1], r1[0], r1[1], r2[0], r2[1], l2[0], l2[1]];
}

export function boxes(prob, w, h) {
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

export function group(found) {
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

export function decodeCtc(probs, steps, classes, chars) {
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

export function summarize(found) {
  const kept = found.filter((f) => f.conf >= DROP_SCORE);
  let chars = 0;
  let score = 0;
  let unclear = 0;
  for (const f of found) {
    const n = [...f.text].length;
    chars += n;
    score += n * f.conf;
    if (f.conf < DROP_SCORE) unclear += n;
  }
  return { kept, conf: chars ? (100 * score) / chars : 0, unclear: chars ? unclear / chars : 0 };
}

export function linesOf(kept) {
  return group(kept).map((row) => ({
    text: row.items.map((i) => i.text).join(" "),
    words: row.items.map((i) => ({ text: i.text, quad: i.quad })),
  }));
}
