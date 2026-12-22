const ASPECTS = {
  a4: 210 / 297,
  letter: 8.5 / 11,
  id: 53.98 / 85.6,
};

export function fullCorners() {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
}

export function cloneCorners(pts) {
  return pts.map((p) => ({ x: p.x, y: p.y }));
}

export function isDefaultCorners(pts, eps = 0.002) {
  const def = fullCorners();
  for (let i = 0; i < 4; i++) {
    if (Math.abs(pts[i].x - def[i].x) > eps || Math.abs(pts[i].y - def[i].y) > eps) return false;
  }
  return true;
}

export function rotateCorners(pts, steps) {
  const turns = ((steps % 4) + 4) % 4;
  let cur = cloneCorners(pts);
  for (let t = 0; t < turns; t++) {
    const rot = cur.map((p) => ({ x: 1 - p.y, y: p.x }));
    cur = [rot[3], rot[0], rot[1], rot[2]];
  }
  return cur;
}

function cross(a, b, c) {
  return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
}

export function quadArea(pts) {
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

export function isConvexQuad(pts, minArea = 0.004) {
  if (!pts || pts.length !== 4) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross(pts[i], pts[(i + 1) % 4], pts[(i + 2) % 4]);
    if (Math.abs(c) < 1e-6) return false;
    const s = c > 0 ? 1 : -1;
    if (sign && s !== sign) return false;
    sign = s;
  }
  return quadArea(pts) >= minArea;
}

export function orderCorners(pts) {
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) * 0.25;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) * 0.25;
  const sorted = pts
    .map((p) => ({ x: p.x, y: p.y, a: Math.atan2(p.y - cy, p.x - cx) }))
    .sort((u, v) => u.a - v.a)
    .map(({ x, y }) => ({ x, y }));
  let start = 0;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const score = sorted[i].x + sorted[i].y;
    if (score < best) {
      best = score;
      start = i;
    }
  }
  return [0, 1, 2, 3].map((k) => sorted[(start + k) % 4]);
}

export function rotatedDims(rawW, rawH, rotation = 0) {
  const rot = ((rotation % 360) + 360) % 360;
  return rot === 90 || rot === 270 ? { width: rawH, height: rawW } : { width: rawW, height: rawH };
}

export function mapRotatedToRaw(rx, ry, rawW, rawH, rotation = 0) {
  const rot = ((rotation % 360) + 360) % 360;
  if (rot === 90) return { x: ry, y: rawH - 1 - rx };
  if (rot === 180) return { x: rawW - 1 - rx, y: rawH - 1 - ry };
  if (rot === 270) return { x: rawW - 1 - ry, y: rx };
  return { x: rx, y: ry };
}

export function estimateOutputSize(corners, rotW, rotH, aspect = "auto", maxPixels = 16777216, maxSide = 0) {
  const p = corners.map((c) => ({ x: c.x * rotW, y: c.y * rotH }));
  const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  let w = Math.max(16, Math.round(Math.max(dist(p[0], p[1]), dist(p[3], p[2]))));
  let h = Math.max(16, Math.round(Math.max(dist(p[0], p[3]), dist(p[1], p[2]))));
  const fixed = ASPECTS[aspect];
  if (fixed) {
    const ratio = w > h ? 1 / fixed : fixed;
    const longSide = Math.max(w, h);
    if (ratio >= 1) {
      w = longSide;
      h = Math.max(16, Math.round(longSide / ratio));
    } else {
      h = longSide;
      w = Math.max(16, Math.round(longSide * ratio));
    }
  }
  if (maxSide > 0 && Math.max(w, h) > maxSide) {
    const s = maxSide / Math.max(w, h);
    w = Math.max(16, Math.round(w * s));
    h = Math.max(16, Math.round(h * s));
  }
  if (maxPixels > 0 && w * h > maxPixels) {
    const s = Math.sqrt(maxPixels / (w * h));
    w = Math.max(16, Math.floor(w * s));
    h = Math.max(16, Math.floor(h * s));
  }
  return { width: w, height: h };
}

export function solveHomography(dstW, dstH, srcQuad) {
  const uMax = Math.max(1, dstW - 1);
  const vMax = Math.max(1, dstH - 1);
  const dst = [
    [0, 0],
    [uMax, 0],
    [uMax, vMax],
    [0, vMax],
  ];
  const m = Array.from({ length: 8 }, () => new Float64Array(9));
  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i];
    const x = srcQuad[i].x;
    const y = srcQuad[i].y;
    const r0 = m[i * 2];
    r0[0] = u;
    r0[1] = v;
    r0[2] = 1;
    r0[6] = -u * x;
    r0[7] = -v * x;
    r0[8] = x;
    const r1 = m[i * 2 + 1];
    r1[3] = u;
    r1[4] = v;
    r1[5] = 1;
    r1[6] = -u * y;
    r1[7] = -v * y;
    r1[8] = y;
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    let best = Math.abs(m[col][col]);
    for (let row = col + 1; row < 8; row++) {
      const val = Math.abs(m[row][col]);
      if (val > best) {
        best = val;
        pivot = row;
      }
    }
    if (best < 1e-10) return null;
    if (pivot !== col) [m[col], m[pivot]] = [m[pivot], m[col]];
    const diag = m[col][col];
    for (let k = col; k < 9; k++) m[col][k] /= diag;
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const f = m[row][col];
      if (f === 0) continue;
      for (let k = col; k < 9; k++) m[row][k] -= f * m[col][k];
    }
  }
  return new Float64Array([m[0][8], m[1][8], m[2][8], m[3][8], m[4][8], m[5][8], m[6][8], m[7][8], 1]);
}

export function warpRgba(src, rawW, rawH, corners, outW, outH, rotation = 0) {
  const rot = ((rotation % 360) + 360) % 360;
  const { width: rotW, height: rotH } = rotatedDims(rawW, rawH, rot);
  const out = new Uint8ClampedArray(outW * outH * 4);

  if (isDefaultCorners(corners) && outW === rotW && outH === rotH) {
    if (rot === 0) {
      out.set(src);
      return out;
    }
    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        let sx;
        let sy;
        if (rot === 90) {
          sx = y;
          sy = rawH - 1 - x;
        } else if (rot === 180) {
          sx = rawW - 1 - x;
          sy = rawH - 1 - y;
        } else {
          sx = rawW - 1 - y;
          sy = x;
        }
        const si = (sy * rawW + sx) * 4;
        const di = (y * outW + x) * 4;
        out[di] = src[si];
        out[di + 1] = src[si + 1];
        out[di + 2] = src[si + 2];
        out[di + 3] = 255;
      }
    }
    return out;
  }

  const rawQuad = corners.map((c) => mapRotatedToRaw(c.x * (rotW - 1), c.y * (rotH - 1), rawW, rawH, rot));
  const H = solveHomography(outW, outH, rawQuad);
  if (!H) {
    out.fill(255);
    return out;
  }

  const h0 = H[0];
  const h1 = H[1];
  const h2 = H[2];
  const h3 = H[3];
  const h4 = H[4];
  const h5 = H[5];
  const h6 = H[6];
  const h7 = H[7];
  const maxX = rawW - 1;
  const maxY = rawH - 1;

  for (let v = 0; v < outH; v++) {
    let wx = h1 * v + h2;
    let wy = h4 * v + h5;
    let ww = h7 * v + 1;
    let di = v * outW * 4;
    for (let u = 0; u < outW; u++) {
      const inv = 1 / ww;
      let sx = wx * inv;
      let sy = wy * inv;
      if (sx < 0) sx = 0;
      else if (sx > maxX) sx = maxX;
      if (sy < 0) sy = 0;
      else if (sy > maxY) sy = maxY;

      const x0 = sx | 0;
      const y0 = sy | 0;
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * rawW + x0) * 4;
      const i10 = (y0 * rawW + x1) * 4;
      const i01 = (y1 * rawW + x0) * 4;
      const i11 = (y1 * rawW + x1) * 4;

      out[di] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11 + 0.5;
      out[di + 1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11 + 0.5;
      out[di + 2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11 + 0.5;
      out[di + 3] = 255;

      wx += h0;
      wy += h3;
      ww += h6;
      di += 4;
    }
  }
  return out;
}

function downscaleGray(rgba, w, h, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const dw = Math.max(16, Math.round(w * scale));
  const dh = Math.max(16, Math.round(h * scale));
  const out = new Float32Array(dw * dh);
  const rx = w / dw;
  const ry = h / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * ry);
    const y1 = Math.min(h, Math.max(y0 + 1, Math.floor((y + 1) * ry)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * rx);
      const x1 = Math.min(w, Math.max(x0 + 1, Math.floor((x + 1) * rx)));
      let sum = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy++) {
        let idx = (sy * w + x0) * 4;
        for (let sx = x0; sx < x1; sx++, idx += 4) {
          sum += 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
          count++;
        }
      }
      out[y * dw + x] = sum / count;
    }
  }
  return { data: out, width: dw, height: dh };
}

function boxBlur1d(src, dst, w, h, r, horizontal) {
  if (r <= 0) {
    dst.set(src);
    return;
  }
  if (horizontal) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += src[row + Math.min(w - 1, Math.max(0, k))];
      const span = 2 * r + 1;
      for (let x = 0; x < w; x++) {
        dst[row + x] = sum / span;
        const add = src[row + Math.min(w - 1, x + r + 1)];
        const rem = src[row + Math.max(0, x - r)];
        sum += add - rem;
      }
    }
  } else {
    const span = 2 * r + 1;
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += src[Math.min(h - 1, Math.max(0, k)) * w + x];
      for (let y = 0; y < h; y++) {
        dst[y * w + x] = sum / span;
        const add = src[Math.min(h - 1, y + r + 1) * w + x];
        const rem = src[Math.max(0, y - r) * w + x];
        sum += add - rem;
      }
    }
  }
}

function boxBlur(src, w, h, r, passes = 1) {
  let a = new Float32Array(src);
  let b = new Float32Array(src.length);
  for (let p = 0; p < passes; p++) {
    boxBlur1d(a, b, w, h, r, true);
    boxBlur1d(b, a, w, h, r, false);
  }
  return a;
}

function maxFilter(src, w, h, r) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let m = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      for (let k = x0; k <= x1; k++) {
        const v = src[row + k];
        if (v > m) m = v;
      }
      tmp[row + x] = m;
    }
  }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let k = y0; k <= y1; k++) {
        const v = tmp[k * w + x];
        if (v > m) m = v;
      }
      out[y * w + x] = m;
    }
  }
  return out;
}

function intersectLines(a, b) {
  const det = a.cos * b.sin - a.sin * b.cos;
  if (Math.abs(det) < 0.25) return null;
  const x = (a.rho * b.sin - b.rho * a.sin) / det;
  const y = (a.cos * b.rho - b.cos * a.rho) / det;
  return { x, y };
}

function angleCos(a, b, c) {
  const ux = a.x - b.x;
  const uy = a.y - b.y;
  const vx = c.x - b.x;
  const vy = c.y - b.y;
  const d = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return d < 1e-6 ? 1 : (ux * vx + uy * vy) / d;
}

export function detectCorners(rgba, width, height) {
  const { data: gray, width: w, height: h } = downscaleGray(rgba, width, height, 220);
  const smooth = boxBlur(gray, w, h, 1, 2);
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  const hist = new Uint32Array(256);
  let total = 0;

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const dx =
        -smooth[i - w - 1] +
        smooth[i - w + 1] -
        2 * smooth[i - 1] +
        2 * smooth[i + 1] -
        smooth[i + w - 1] +
        smooth[i + w + 1];
      const dy =
        -smooth[i - w - 1] -
        2 * smooth[i - w] -
        smooth[i - w + 1] +
        smooth[i + w - 1] +
        2 * smooth[i + w] +
        smooth[i + w + 1];
      const m = Math.hypot(dx, dy) * 0.25;
      gx[i] = dx * 0.25;
      gy[i] = dy * 0.25;
      mag[i] = m;
      hist[Math.min(255, m | 0)]++;
      total++;
    }
  }

  let acc = 0;
  let thresh = 20;
  const target = total * 0.88;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= target) {
      thresh = Math.max(16, b);
      break;
    }
  }

  const thetaBins = 180;
  const maxRho = Math.ceil(Math.hypot(w, h));
  const rhoBins = maxRho * 2 + 1;
  const cosTable = new Float32Array(thetaBins);
  const sinTable = new Float32Array(thetaBins);
  for (let t = 0; t < thetaBins; t++) {
    const rad = (t * Math.PI) / 180;
    cosTable[t] = Math.cos(rad);
    sinTable[t] = Math.sin(rad);
  }

  const votes = new Float32Array(thetaBins * rhoBins);
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < thresh) continue;
      let deg = Math.round((Math.atan2(gy[i], gx[i]) * 180) / Math.PI);
      if (deg < 0) deg += 180;
      deg %= 180;
      for (let dt = -1; dt <= 1; dt++) {
        const tb = (deg + dt + 180) % 180;
        const r = Math.round(x * cosTable[tb] + y * sinTable[tb]) + maxRho;
        const wt = dt === 0 ? m : m * 0.5;
        const base = tb * rhoBins + r;
        votes[base] += wt;
        if (r > 0) votes[base - 1] += wt * 0.4;
        if (r + 1 < rhoBins) votes[base + 1] += wt * 0.4;
      }
    }
  }

  const peaks = [];
  const tWin = 7;
  const rWin = Math.max(6, Math.round(Math.min(w, h) * 0.045));
  for (let t = 0; t < thetaBins; t++) {
    for (let r = 0; r < rhoBins; r++) {
      const v = votes[t * rhoBins + r];
      if (v < thresh * 6) continue;
      let isMax = true;
      for (let dt = -tWin; dt <= tWin && isMax; dt++) {
        const tt = (t + dt + thetaBins) % thetaBins;
        const flip = t + dt < 0 || t + dt >= thetaBins;
        const rc = flip ? 2 * maxRho - r : r;
        const r0 = Math.max(0, rc - rWin);
        const r1 = Math.min(rhoBins - 1, rc + rWin);
        const row = tt * rhoBins;
        for (let rr = r0; rr <= r1; rr++) {
          if (votes[row + rr] > v) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) {
        peaks.push({ t, rho: r - maxRho, cos: cosTable[t], sin: sinTable[t], score: v });
      }
    }
  }

  peaks.sort((a, b) => b.score - a.score);
  const horiz = peaks.filter((l) => Math.abs(l.sin) >= Math.abs(l.cos)).slice(0, 8);
  const vert = peaks.filter((l) => Math.abs(l.cos) > Math.abs(l.sin)).slice(0, 8);

  if (horiz.length < 2 || vert.length < 2) {
    return { corners: fullCorners(), detected: false };
  }

  const samples = 36;
  function edgeSupport(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 12) return { mean: 0, ratio: 0 };
    const nx = -dy / len;
    const ny = dx / len;
    let sum = 0;
    let hits = 0;
    for (let k = 1; k < samples; k++) {
      const f = k / samples;
      const px = a.x + dx * f;
      const py = a.y + dy * f;
      let best = 0;
      for (let off = -1; off <= 1; off++) {
        const ix = Math.round(px + nx * off);
        const iy = Math.round(py + ny * off);
        if (ix <= 0 || ix >= w - 1 || iy <= 0 || iy >= h - 1) continue;
        const idx = iy * w + ix;
        const aligned = Math.abs(gx[idx] * nx + gy[idx] * ny);
        if (aligned > best) best = aligned;
      }
      sum += best;
      if (best >= thresh * 0.55) hits++;
    }
    return { mean: sum / (samples - 1), ratio: hits / (samples - 1) };
  }

  const cx = w * 0.5;
  const cy = h * 0.5;
  let bestQuad = null;
  let bestScore = 0;

  for (let i = 0; i < horiz.length; i++) {
    for (let j = i + 1; j < horiz.length; j++) {
      const y1 = (horiz[i].rho - cx * horiz[i].cos) / horiz[i].sin;
      const y2 = (horiz[j].rho - cx * horiz[j].cos) / horiz[j].sin;
      const top = y1 < y2 ? horiz[i] : horiz[j];
      const bot = y1 < y2 ? horiz[j] : horiz[i];
      if (Math.abs(y2 - y1) < h * 0.22) continue;

      for (let m = 0; m < vert.length; m++) {
        for (let n = m + 1; n < vert.length; n++) {
          const x1 = (vert[m].rho - cy * vert[m].sin) / vert[m].cos;
          const x2 = (vert[n].rho - cy * vert[n].sin) / vert[n].cos;
          const left = x1 < x2 ? vert[m] : vert[n];
          const right = x1 < x2 ? vert[n] : vert[m];
          if (Math.abs(x2 - x1) < w * 0.22) continue;

          const tl = intersectLines(top, left);
          const tr = intersectLines(top, right);
          const br = intersectLines(bot, right);
          const bl = intersectLines(bot, left);
          if (!tl || !tr || !br || !bl) continue;

          const pts = [tl, tr, br, bl];
          const padX = w * 0.04;
          const padY = h * 0.04;
          if (pts.some((p) => p.x < -padX || p.x > w - 1 + padX || p.y < -padY || p.y > h - 1 + padY)) continue;

          const norm = pts.map((p) => ({
            x: Math.min(1, Math.max(0, p.x / (w - 1))),
            y: Math.min(1, Math.max(0, p.y / (h - 1))),
          }));
          if (!isConvexQuad(norm, 0.14)) continue;
          const area = quadArea(norm);
          if (area > 0.98) continue;

          let badAngle = false;
          for (let k = 0; k < 4; k++) {
            const c = Math.abs(angleCos(pts[(k + 3) % 4], pts[k], pts[(k + 1) % 4]));
            if (c > 0.65) {
              badAngle = true;
              break;
            }
          }
          if (badAngle) continue;

          const e0 = edgeSupport(tl, tr);
          const e1 = edgeSupport(tr, br);
          const e2 = edgeSupport(br, bl);
          const e3 = edgeSupport(bl, tl);
          const minRatio = Math.min(e0.ratio, e1.ratio, e2.ratio, e3.ratio);
          const avgRatio = (e0.ratio + e1.ratio + e2.ratio + e3.ratio) * 0.25;
          if (minRatio < 0.32 || avgRatio < 0.5) continue;

          const meanGrad = (e0.mean + e1.mean + e2.mean + e3.mean) * 0.25;
          const score = meanGrad * avgRatio * (0.55 + 0.45 * Math.sqrt(area));
          if (score > bestScore) {
            bestScore = score;
            bestQuad = orderCorners(norm);
          }
        }
      }
    }
  }

  if (!bestQuad || isDefaultCorners(bestQuad, 0.015)) {
    return { corners: fullCorners(), detected: false };
  }
  return { corners: bestQuad, detected: true };
}

function estimateBgSingle(rgba, w, h) {
  const { data: small, width: bw, height: bh } = downscaleGray(rgba, w, h, 180);
  const rMax = Math.max(2, Math.round(Math.min(bw, bh) * 0.024));
  const rBlur = Math.max(4, Math.round(Math.min(bw, bh) * 0.06));
  const dilated = maxFilter(small, bw, bh, rMax);
  const bg = boxBlur(dilated, bw, bh, rBlur, 2);
  return { bg, bw, bh };
}

function estimateBgRgb(rgba, w, h) {
  const scale = Math.min(1, 180 / Math.max(w, h));
  const bw = Math.max(16, Math.round(w * scale));
  const bh = Math.max(16, Math.round(h * scale));
  const sr = new Float32Array(bw * bh);
  const sg = new Float32Array(bw * bh);
  const sb = new Float32Array(bw * bh);
  const rx = w / bw;
  const ry = h / bh;

  for (let y = 0; y < bh; y++) {
    const y0 = Math.floor(y * ry);
    const y1 = Math.min(h, Math.max(y0 + 1, Math.floor((y + 1) * ry)));
    for (let x = 0; x < bw; x++) {
      const x0 = Math.floor(x * rx);
      const x1 = Math.min(w, Math.max(x0 + 1, Math.floor((x + 1) * rx)));
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy++) {
        let idx = (sy * w + x0) * 4;
        for (let sx = x0; sx < x1; sx++, idx += 4) {
          rSum += rgba[idx];
          gSum += rgba[idx + 1];
          bSum += rgba[idx + 2];
          count++;
        }
      }
      const o = y * bw + x;
      sr[o] = rSum / count;
      sg[o] = gSum / count;
      sb[o] = bSum / count;
    }
  }

  const rMax = Math.max(2, Math.round(Math.min(bw, bh) * 0.024));
  const rBlur = Math.max(4, Math.round(Math.min(bw, bh) * 0.06));
  return {
    bgR: boxBlur(maxFilter(sr, bw, bh, rMax), bw, bh, rBlur, 2),
    bgG: boxBlur(maxFilter(sg, bw, bh, rMax), bw, bh, rBlur, 2),
    bgB: boxBlur(maxFilter(sb, bw, bh, rMax), bw, bh, rBlur, 2),
    bw,
    bh,
  };
}

function sampleMap(map, bw, bh, fx, fy) {
  const x0 = fx | 0;
  const y0 = fy | 0;
  const x1 = x0 + 1 < bw ? x0 + 1 : bw - 1;
  const y1 = y0 + 1 < bh ? y0 + 1 : bh - 1;
  const tx = fx - x0;
  const ty = fy - y0;
  const i00 = y0 * bw + x0;
  const i10 = y0 * bw + x1;
  const i01 = y1 * bw + x0;
  const i11 = y1 * bw + x1;
  return map[i00] * (1 - tx) * (1 - ty) + map[i10] * tx * (1 - ty) + map[i01] * (1 - tx) * ty + map[i11] * tx * ty;
}

function stretchChannel(v, blackPt, invSpan, gamma) {
  let n = (v - blackPt) * invSpan;
  if (n <= 0) return 0;
  if (n >= 1) return 255;
  if (gamma !== 1) n = Math.pow(n, gamma);
  return Math.round(n * 255);
}

export function enhanceScan(rgba, width, height, { mode = "color", strength = 50 } = {}) {
  if (mode === "original") return new Uint8ClampedArray(rgba);
  const s = Math.min(1, Math.max(0, strength / 100));
  const out = new Uint8ClampedArray(rgba.length);

  if (mode === "color") {
    const { bgR, bgG, bgB, bw, bh } = estimateBgRgb(rgba, width, height);
    const sx = bw > 1 ? (bw - 1) / Math.max(1, width - 1) : 0;
    const sy = bh > 1 ? (bh - 1) / Math.max(1, height - 1) : 0;
    const illMix = 0.65 + 0.35 * s;
    const blackPt = 6 + 26 * s;
    const whitePt = 250 - 28 * s;
    const invSpan = 1 / Math.max(16, whitePt - blackPt);
    const gamma = 1 + 0.32 * s;
    const satBoost = 1 + 0.14 * s;

    for (let y = 0; y < height; y++) {
      const fy = y * sy;
      let idx = y * width * 4;
      for (let x = 0; x < width; x++, idx += 4) {
        const fx = x * sx;
        const br = Math.max(28, sampleMap(bgR, bw, bh, fx, fy));
        const bg = Math.max(28, sampleMap(bgG, bw, bh, fx, fy));
        const bb = Math.max(28, sampleMap(bgB, bw, bh, fx, fy));

        const r0 = rgba[idx];
        const g0 = rgba[idx + 1];
        const b0 = rgba[idx + 2];

        const nr = r0 + illMix * (Math.min(255, (r0 / br) * 255) - r0);
        const ng = g0 + illMix * (Math.min(255, (g0 / bg) * 255) - g0);
        const nb = b0 + illMix * (Math.min(255, (b0 / bb) * 255) - b0);

        let r = stretchChannel(nr, blackPt, invSpan, gamma);
        let g = stretchChannel(ng, blackPt, invSpan, gamma);
        let b = stretchChannel(nb, blackPt, invSpan, gamma);

        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum < 245) {
          r = Math.min(255, Math.max(0, Math.round(lum + (r - lum) * satBoost)));
          g = Math.min(255, Math.max(0, Math.round(lum + (g - lum) * satBoost)));
          b = Math.min(255, Math.max(0, Math.round(lum + (b - lum) * satBoost)));
        }

        out[idx] = r;
        out[idx + 1] = g;
        out[idx + 2] = b;
        out[idx + 3] = 255;
      }
    }
    return out;
  }

  const { bg, bw, bh } = estimateBgSingle(rgba, width, height);
  const sx = bw > 1 ? (bw - 1) / Math.max(1, width - 1) : 0;
  const sy = bh > 1 ? (bh - 1) / Math.max(1, height - 1) : 0;

  if (mode === "gray") {
    const blackPt = 10 + 34 * s;
    const whitePt = 248 - 30 * s;
    const invSpan = 1 / Math.max(16, whitePt - blackPt);
    const gamma = 1 + 0.42 * s;
    for (let y = 0; y < height; y++) {
      const fy = y * sy;
      let idx = y * width * 4;
      for (let x = 0; x < width; x++, idx += 4) {
        const l = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
        const b = Math.max(28, sampleMap(bg, bw, bh, x * sx, fy));
        const nl = Math.min(255, (l / b) * 255);
        const v = stretchChannel(nl, blackPt, invSpan, gamma);
        out[idx] = v;
        out[idx + 1] = v;
        out[idx + 2] = v;
        out[idx + 3] = 255;
      }
    }
    return out;
  }

  const norm = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const fy = y * sy;
    let idx = y * width * 4;
    let p = y * width;
    for (let x = 0; x < width; x++, idx += 4, p++) {
      const l = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      const b = Math.max(28, sampleMap(bg, bw, bh, x * sx, fy));
      norm[p] = Math.min(255, (l / b) * 255);
    }
  }

  const stride = width + 1;
  const sum = new Float64Array(stride * (height + 1));
  const sumSq = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    let rowSq = 0;
    const rowOff = (y + 1) * stride;
    const prevOff = y * stride;
    const pOff = y * width;
    for (let x = 0; x < width; x++) {
      const v = norm[pOff + x];
      rowSum += v;
      rowSq += v * v;
      sum[rowOff + x + 1] = sum[prevOff + x + 1] + rowSum;
      sumSq[rowOff + x + 1] = sumSq[prevOff + x + 1] + rowSq;
    }
  }

  const half = Math.min(28, Math.max(7, Math.round(Math.min(width, height) * 0.018)));
  const k = 0.34 - 0.24 * s;
  const whiteGuard = 240 - 20 * s;

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - half);
    const y1 = Math.min(height, y + half + 1);
    const r0 = y0 * stride;
    const r1 = y1 * stride;
    let idx = y * width * 4;
    let p = y * width;
    for (let x = 0; x < width; x++, idx += 4, p++) {
      const x0 = Math.max(0, x - half);
      const x1 = Math.min(width, x + half + 1);
      const count = (x1 - x0) * (y1 - y0);
      const s1 = sum[r1 + x1] - sum[r0 + x1] - sum[r1 + x0] + sum[r0 + x0];
      const s2 = sumSq[r1 + x1] - sumSq[r0 + x1] - sumSq[r1 + x0] + sumSq[r0 + x0];
      const mean = s1 / count;
      const variance = Math.max(0, s2 / count - mean * mean);
      const std = Math.sqrt(variance);
      const val = norm[p];
      const thresh = mean * (1 + k * (std / 128 - 1));
      const v = val >= whiteGuard && std < 12 ? 255 : val < thresh ? 0 : 255;
      out[idx] = v;
      out[idx + 1] = v;
      out[idx + 2] = v;
      out[idx + 3] = 255;
    }
  }
  return out;
}

export function pack1Bit(rgba, width, height) {
  const rowBytes = Math.ceil(width / 8);
  const packed = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    let idx = y * width * 4;
    for (let x = 0; x < width; x++, idx += 4) {
      if (rgba[idx] >= 128) {
        packed[rowOff + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return packed;
}
