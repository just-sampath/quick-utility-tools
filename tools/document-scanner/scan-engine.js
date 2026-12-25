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
  for (let i = 0; i < 4; i++) {
    if (cross(pts[i], pts[(i + 1) % 4], pts[(i + 2) % 4]) < 1e-6) return false;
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

const PHONE_FOCAL = 0.75;

export function pageRatio(corners, width, height) {
  const p = corners.map((c) => ({ x: c.x * width, y: c.y * height }));
  const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const edgeW = Math.max(1, dist(p[0], p[1]), dist(p[3], p[2]));
  const edgeH = Math.max(1, dist(p[0], p[3]), dist(p[1], p[2]));
  const flat = edgeW / edgeH;

  const [tl, tr, br, bl] = p.map(({ x, y }) => [x - width / 2, y - height / 2, 1]);
  const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const diagonal = cross3(tl, br);
  const kx = dot(diagonal, bl) / dot(cross3(tr, br), bl);
  const ky = dot(diagonal, tr) / dot(cross3(bl, br), tr);
  const across = tr.map((v, i) => kx * v - tl[i]);
  const down = bl.map((v, i) => ky * v - tl[i]);

  const long = Math.max(width, height);
  let focal = PHONE_FOCAL * long;
  if (Math.min(Math.abs(across[2]), Math.abs(down[2])) > 0.06) {
    const squared = -(across[0] * down[0] + across[1] * down[1]) / (across[2] * down[2]);
    if (squared > 0) focal = Math.min(1.8 * long, Math.max(0.45 * long, Math.sqrt(squared)));
  }
  const length = (n) => (n[0] * n[0] + n[1] * n[1]) / (focal * focal) + n[2] * n[2];
  const ratio = Math.sqrt(length(across) / length(down));
  if (!Number.isFinite(ratio) || ratio <= 0) return { ratio: flat, edgeW, edgeH };
  return { ratio: Math.min(flat * 2, Math.max(flat / 2, ratio)), edgeW, edgeH };
}

export function estimateOutputSize(corners, rotW, rotH, aspect = "auto", maxPixels = 16777216, maxSide = 0) {
  const page = isDefaultCorners(corners) ? { ratio: rotW / rotH, edgeW: rotW, edgeH: rotH } : pageRatio(corners, rotW, rotH);
  const fixed = ASPECTS[aspect];
  const ratio = fixed ? (page.ratio > 1 ? 1 / fixed : fixed) : page.ratio;
  let w = Math.max(16, Math.round(Math.max(page.edgeW, page.edgeH * ratio)));
  let h = Math.max(16, Math.round(Math.max(page.edgeH, page.edgeW / ratio)));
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

      out[di] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
      out[di + 1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
      out[di + 2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
      out[di + 3] = 255;

      wx += h0;
      wy += h3;
      ww += h6;
      di += 4;
    }
  }
  return out;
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

const DETECT_SIDE = 220;

function downscaleRgb(rgba, w, h, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const dw = Math.max(16, Math.round(w * scale));
  const dh = Math.max(16, Math.round(h * scale));
  const channels = [new Float32Array(dw * dh), new Float32Array(dw * dh), new Float32Array(dw * dh)];
  const rx = w / dw;
  const ry = h / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * ry);
    const y1 = Math.min(h, Math.max(y0 + 1, Math.floor((y + 1) * ry)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * rx);
      const x1 = Math.min(w, Math.max(x0 + 1, Math.floor((x + 1) * rx)));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = y0; sy < y1; sy++) {
        let idx = (sy * w + x0) * 4;
        for (let sx = x0; sx < x1; sx++, idx += 4) {
          r += rgba[idx];
          g += rgba[idx + 1];
          b += rgba[idx + 2];
        }
      }
      const count = (y1 - y0) * (x1 - x0);
      const o = y * dw + x;
      channels[0][o] = r / count;
      channels[1][o] = g / count;
      channels[2][o] = b / count;
    }
  }
  return { channels, width: dw, height: dh };
}

function edgeMap(channels, w, h) {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  for (const channel of channels) {
    const s = boxBlur(channel, w, h, 1, 2);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const dx = (s[i - w + 1] - s[i - w - 1] + 2 * (s[i + 1] - s[i - 1]) + s[i + w + 1] - s[i + w - 1]) * 0.25;
        const dy = (s[i + w - 1] - s[i - w - 1] + 2 * (s[i + w] - s[i - w]) + s[i + w + 1] - s[i - w + 1]) * 0.25;
        const m = Math.hypot(dx, dy);
        if (m > mag[i]) {
          mag[i] = m;
          gx[i] = dx;
          gy[i] = dy;
        }
      }
    }
  }
  return { gx, gy, mag };
}

function percentileOf(mag, w, h, fraction) {
  const hist = new Uint32Array(256);
  let total = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      hist[Math.min(255, mag[y * w + x] | 0)]++;
      total++;
    }
  }
  let acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= total * fraction) return b;
  }
  return 255;
}

function findLines({ gx, gy, mag }, w, h, thresh, keep) {
  const thetaBins = 180;
  const maxRho = Math.ceil(Math.hypot(w, h));
  const rhoBins = maxRho * 2 + 1;
  const cos = new Float32Array(thetaBins);
  const sin = new Float32Array(thetaBins);
  for (let t = 0; t < thetaBins; t++) {
    cos[t] = Math.cos((t * Math.PI) / 180);
    sin[t] = Math.sin((t * Math.PI) / 180);
  }
  const votes = new Float32Array(thetaBins * rhoBins);
  const strong = thresh * 2.5;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      if (mag[i] < thresh) continue;
      const m = Math.min(1, mag[i] / strong);
      const deg = (Math.round((Math.atan2(gy[i], gx[i]) * 180) / Math.PI) + 360) % 180;
      for (let dt = -1; dt <= 1; dt++) {
        const tb = (deg + dt + 180) % 180;
        const r = Math.round(x * cos[tb] + y * sin[tb]) + maxRho;
        const wt = dt === 0 ? m : m * 0.5;
        const base = tb * rhoBins + r;
        votes[base] += wt;
        if (r > 0) votes[base - 1] += wt * 0.4;
        if (r + 1 < rhoBins) votes[base + 1] += wt * 0.4;
      }
    }
  }

  const minVotes = Math.min(w, h) * 0.12;
  const tWin = 6;
  const rWin = Math.max(4, Math.round(Math.min(w, h) * 0.025));
  const peaks = [];
  for (let t = 0; t < thetaBins; t++) {
    for (let r = 0; r < rhoBins; r++) {
      const v = votes[t * rhoBins + r];
      if (v < minVotes) continue;
      let isMax = true;
      for (let dt = -tWin; dt <= tWin && isMax; dt++) {
        const tt = (t + dt + thetaBins) % thetaBins;
        const flip = t + dt < 0 || t + dt >= thetaBins;
        const rc = flip ? 2 * maxRho - r : r;
        const row = tt * rhoBins;
        const r1 = Math.min(rhoBins - 1, rc + rWin);
        for (let rr = Math.max(0, rc - rWin); rr <= r1; rr++) {
          if (votes[row + rr] > v) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) peaks.push({ rho: r - maxRho, cos: cos[t], sin: sin[t], score: v });
    }
  }
  peaks.sort((a, b) => b.score - a.score);
  return {
    horiz: peaks.filter((l) => Math.abs(l.sin) >= Math.abs(l.cos)).slice(0, keep),
    vert: peaks.filter((l) => Math.abs(l.cos) > Math.abs(l.sin)).slice(0, keep),
  };
}

function brightLevel(values, count) {
  const used = values.subarray(0, count).sort();
  return used[Math.floor(count * 0.7)];
}

const SIDE_SAMPLES = 40;
const sideBuffers = Array.from({ length: 6 }, () => new Float32Array(SIDE_SAMPLES * 3));

function sideStats(edges, channels, w, h, thresh, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 12) return null;
  const nx = -dy / len;
  const ny = dx / len;
  const inFrame = (x, y) => x >= 0 && x < w && y >= 0 && y < h;
  let hits = 0;
  let count = 0;
  let samples = 0;
  for (let k = 1; k < SIDE_SAMPLES; k++) {
    const px = a.x + (dx * k) / SIDE_SAMPLES;
    const py = a.y + (dy * k) / SIDE_SAMPLES;
    let best = 0;
    for (let off = -2; off <= 2; off++) {
      const ix = Math.round(px + nx * off);
      const iy = Math.round(py + ny * off);
      if (ix <= 0 || ix >= w - 1 || iy <= 0 || iy >= h - 1) continue;
      const i = iy * w + ix;
      best = Math.max(best, Math.abs(edges.gx[i] * nx + edges.gy[i] * ny));
    }
    if (best >= thresh * 0.6) hits++;
    let far = 6;
    while (far >= 2 && !inFrame(Math.round(px - nx * far), Math.round(py - ny * far))) far--;
    if (far < 2) continue;
    samples++;
    for (let step = 0; step < 3; step++) {
      const outOff = Math.max(2, far - step);
      const o = Math.round(py - ny * outOff) * w + Math.round(px - nx * outOff);
      const ix = Math.min(w - 1, Math.max(0, Math.round(px + nx * (4 + step))));
      const iy = Math.min(h - 1, Math.max(0, Math.round(py + ny * (4 + step))));
      const i = iy * w + ix;
      for (let c = 0; c < 3; c++) {
        sideBuffers[c][count] = channels[c][i];
        sideBuffers[c + 3][count] = channels[c][o];
      }
      count++;
    }
  }
  const ratio = hits / (SIDE_SAMPLES - 1);
  if (samples < SIDE_SAMPLES * 0.4) return { ratio, contrast: 0 };
  let contrast = 0;
  for (let c = 0; c < 3; c++) {
    const d = brightLevel(sideBuffers[c], count) - brightLevel(sideBuffers[c + 3], count);
    if (Math.abs(d) > Math.abs(contrast)) contrast = d;
  }
  return { ratio, contrast };
}

function surroundings(mag, channels, w, h, thresh, pts) {
  const pad = 5;
  const luma = (i) => 0.299 * channels[0][i] + 0.587 * channels[1][i] + 0.114 * channels[2][i];
  const inHist = new Uint32Array(256);
  const outHist = new Uint32Array(256);
  let busy = 0;
  let inside = 0;
  let outside = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      let depth = Infinity;
      for (let k = 0; k < 4; k++) {
        const a = pts[k];
        const b = pts[(k + 1) % 4];
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        depth = Math.min(depth, ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / len);
      }
      const i = y * w + x;
      if (depth > pad) {
        inHist[Math.min(255, luma(i) | 0)]++;
        inside++;
      } else if (depth < -pad) {
        outHist[Math.min(255, luma(i) | 0)]++;
        outside++;
        if (mag[i] >= thresh) busy++;
      }
    }
  }
  if (!inside || !outside) return { busy: 0, asBright: 0, printed: false };
  const level = (hist, total, fraction) => {
    let acc = 0;
    for (let b = 0; b < 256; b++) {
      acc += hist[b];
      if (acc >= total * fraction) return b;
    }
    return 255;
  };
  const share = (from, to) => {
    let n = 0;
    for (let b = Math.max(0, from); b <= Math.min(255, to); b++) n += outHist[b];
    return n / outside;
  };
  const paper = level(inHist, inside, 0.75);
  const around = level(outHist, outside, 0.5);
  return {
    busy: busy / outside,
    asBright: share(paper - 8, 255),
    printed: around > 190 && share(around - 4, around + 4) > 0.6 && busy / outside > 0.01,
  };
}

const MIN_CONTRAST = 9;

export function detectCorners(rgba, width, height) {
  const none = { corners: fullCorners(), detected: false };
  const { channels, width: w, height: h } = downscaleRgb(rgba, width, height, DETECT_SIDE);
  const edges = edgeMap(channels, w, h);
  const thresh = Math.min(22, Math.max(6, percentileOf(edges.mag, w, h, 0.84)));
  const { horiz, vert } = findLines(edges, w, h, thresh, 14);
  if (horiz.length < 2 || vert.length < 2) return none;

  const cx = w * 0.5;
  const cy = h * 0.5;
  const padX = w * 0.04;
  const padY = h * 0.04;
  let bestLight = null;
  let bestDark = null;

  for (let i = 0; i < horiz.length; i++) {
    for (let j = i + 1; j < horiz.length; j++) {
      const y1 = (horiz[i].rho - cx * horiz[i].cos) / horiz[i].sin;
      const y2 = (horiz[j].rho - cx * horiz[j].cos) / horiz[j].sin;
      if (Math.abs(y2 - y1) < h * 0.22) continue;
      const top = y1 < y2 ? horiz[i] : horiz[j];
      const bot = y1 < y2 ? horiz[j] : horiz[i];

      for (let m = 0; m < vert.length; m++) {
        for (let n = m + 1; n < vert.length; n++) {
          const x1 = (vert[m].rho - cy * vert[m].sin) / vert[m].cos;
          const x2 = (vert[n].rho - cy * vert[n].sin) / vert[n].cos;
          if (Math.abs(x2 - x1) < w * 0.22) continue;
          const left = x1 < x2 ? vert[m] : vert[n];
          const right = x1 < x2 ? vert[n] : vert[m];

          const pts = [intersectLines(top, left), intersectLines(top, right), intersectLines(bot, right), intersectLines(bot, left)];
          if (pts.some((p) => !p || p.x < -padX || p.x > w - 1 + padX || p.y < -padY || p.y > h - 1 + padY)) continue;
          const norm = pts.map((p) => ({
            x: Math.min(1, Math.max(0, p.x / (w - 1))),
            y: Math.min(1, Math.max(0, p.y / (h - 1))),
          }));
          if (!isConvexQuad(norm, 0.1)) continue;
          const area = quadArea(norm);
          if (area > 0.98) continue;
          if (pts.some((p, k) => Math.abs(angleCos(pts[(k + 3) % 4], p, pts[(k + 1) % 4])) > 0.65)) continue;

          const sides = pts.map((p, k) => sideStats(edges, channels, w, h, thresh, p, pts[(k + 1) % 4]));
          if (sides.some((s) => !s)) continue;
          const avg = (sides[0].ratio + sides[1].ratio + sides[2].ratio + sides[3].ratio) / 4;
          if (avg < 0.55 || sides.some((s) => s.ratio < 0.3)) continue;

          const lighter = sides.filter((s) => s.contrast >= MIN_CONTRAST);
          const darker = sides.filter((s) => s.contrast <= -MIN_CONTRAST * 1.5);
          const strength = sides.reduce((sum, s) => sum + Math.min(40, Math.abs(s.contrast)), 0) / (40 * 4);
          const score = avg * avg * (0.4 + 0.6 * strength) * Math.sqrt(area);
          if (lighter.length >= 3) {
            if (!bestLight || score > bestLight.score) bestLight = { score, norm, pts };
          } else if (darker.length === 4) {
            if (!bestDark || score > bestDark.score) bestDark = { score, norm, pts };
          }
        }
      }
    }
  }

  const around = (quad) => surroundings(edges.mag, channels, w, h, thresh, quad.pts);
  let best = null;
  if (bestLight) {
    const { asBright, printed } = around(bestLight);
    if (asBright < 0.35 && !printed) best = bestLight;
  } else if (bestDark && around(bestDark).busy < 0.02) {
    best = bestDark;
  }
  if (!best || isDefaultCorners(best.norm, 0.015)) return none;
  return { corners: orderCorners(best.norm), detected: true };
}

const BG_SIDE = 180;
const SOLID_DARK = 100;

function fillFromPaper(map, isPaper, w, h, fallback) {
  const weight = new Float32Array(w * h);
  const value = new Float32Array(w * h);
  const out = new Float32Array(map);
  let missing = 0;
  let paperSum = 0;
  let paperCount = 0;
  for (let i = 0; i < map.length; i++) {
    if (isPaper[i]) {
      weight[i] = 1;
      value[i] = map[i];
      paperSum += map[i];
      paperCount++;
    } else {
      out[i] = -1;
      missing++;
    }
  }
  if (!paperCount) return new Float32Array(fallback);
  for (let r = 3; missing && r < Math.max(w, h) * 2; r *= 2) {
    const near = boxBlur(value, w, h, r, 1);
    const seen = boxBlur(weight, w, h, r, 1);
    for (let i = 0; i < out.length; i++) {
      if (out[i] < 0 && seen[i] > 0.02) {
        out[i] = near[i] / seen[i];
        missing--;
      }
    }
  }
  if (missing) {
    const mean = paperSum / paperCount;
    for (let i = 0; i < out.length; i++) if (out[i] < 0) out[i] = mean;
  }
  return out;
}

function findPaper(maps, w, h) {
  const [r, g, b] = maps;
  const n = w * h;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) luma[i] = 0.299 * r[i] + 0.587 * g[i] + 0.114 * b[i];
  const sorted = Float32Array.from(luma).sort();
  const level = Math.max(24, sorted[Math.floor(n * 0.9)]);
  const tone = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (luma[i] < level * 0.92) continue;
    tone[0] += r[i];
    tone[1] += g[i];
    tone[2] += b[i];
    count++;
  }
  const scale = tone.map((v) => (level * count) / Math.max(1, v));

  const tinted = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const cr = r[i] * scale[0];
    const cg = g[i] * scale[1];
    const cb = b[i] * scale[2];
    const top = Math.max(cr, cg, cb, 1);
    tinted[i] = (top - Math.min(cr, cg, cb)) / top > 0.42 ? 1 : 0;
  }

  const state = new Uint8Array(n);
  const stack = [];
  for (let i = 0; i < n; i++) {
    if (!tinted[i] && luma[i] >= level * 0.8) {
      state[i] = 1;
      stack.push(i);
    }
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w;
    const visit = (j) => {
      if (state[j] || tinted[j] || luma[j] < luma[i] * 0.86) return;
      state[j] = 1;
      stack.push(j);
    };
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < n - w) visit(i + w);
  }

  const group = [];
  for (let start = 0; start < n; start++) {
    if (state[start]) continue;
    group.length = 0;
    state[start] = 2;
    stack.push(start);
    let touchesEdge = false;
    let sum = 0;
    let colored = 0;
    while (stack.length) {
      const i = stack.pop();
      const x = i % w;
      group.push(i);
      sum += luma[i];
      colored += tinted[i];
      if (x === 0 || x === w - 1 || i < w || i >= n - w) touchesEdge = true;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < n && !state[j]) {
          state[j] = 2;
          stack.push(j);
        }
      }
    }
    const shadow = touchesEdge && colored < group.length * 0.3 && sum / group.length > level * 0.3;
    if (shadow) for (const i of group) state[i] = 1;
  }
  for (let i = 0; i < n; i++) if (state[i] === 2) state[i] = 0;
  return state;
}

function estimateBackground(rgba, width, height) {
  const { channels, width: bw, height: bh } = downscaleRgb(rgba, width, height, BG_SIDE);
  const rMax = Math.max(2, Math.round(Math.min(bw, bh) * 0.024));
  const rBlur = Math.max(4, Math.round(Math.min(bw, bh) * 0.06));
  const lifted = channels.map((c) => maxFilter(c, bw, bh, rMax));
  const paper = findPaper(lifted, bw, bh);
  let fallback = null;
  if (!paper.some(Boolean)) {
    fallback = new Float32Array(bw * bh);
    for (let i = 0; i < fallback.length; i++) fallback[i] = Math.max(lifted[0][i], lifted[1][i], lifted[2][i]);
  }
  const maps = lifted.map((c) => boxBlur(fillFromPaper(c, paper, bw, bh, fallback), bw, bh, rBlur, 2));
  return { maps, bw, bh };
}

function grayMap([r, g, b]) {
  const out = new Float32Array(r.length);
  for (let i = 0; i < out.length; i++) out[i] = 0.299 * r[i] + 0.587 * g[i] + 0.114 * b[i];
  return out;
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

export function enhanceScan(rgba, width, height, { mode = "color", strength = 50, inPlace = false } = {}) {
  if (mode === "original") return inPlace ? rgba : new Uint8ClampedArray(rgba);
  const s = Math.min(1, Math.max(0, strength / 100));
  const out = inPlace ? rgba : new Uint8ClampedArray(rgba.length);

  if (mode === "color") {
    const { maps, bw, bh } = estimateBackground(rgba, width, height);
    const [bgR, bgG, bgB] = maps;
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

  const { maps, bw, bh } = estimateBackground(rgba, width, height);
  const bg = grayMap(maps);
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

  const half = Math.max(7, Math.round(Math.min(width, height) * 0.018));
  const k = 0.34 - 0.24 * s;
  const whiteGuard = 240 - 20 * s;
  const ringRows = 2 * half + 2;
  const ring = new Float32Array(ringRows * width);
  const colSum = new Float64Array(width);
  const colSq = new Float64Array(width);

  const readRow = (y) => {
    const fy = y * sy;
    const at = (y % ringRows) * width;
    let idx = y * width * 4;
    for (let x = 0; x < width; x++, idx += 4) {
      const l = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      const b = Math.max(28, sampleMap(bg, bw, bh, x * sx, fy));
      const v = Math.min(255, (l / b) * 255);
      ring[at + x] = v;
      colSum[x] += v;
      colSq[x] += v * v;
    }
  };
  const dropRow = (y) => {
    const at = (y % ringRows) * width;
    for (let x = 0; x < width; x++) {
      const v = ring[at + x];
      colSum[x] -= v;
      colSq[x] -= v * v;
    }
  };

  for (let y = 0; y < Math.min(half, height); y++) readRow(y);
  for (let y = 0; y < height; y++) {
    if (y + half < height) readRow(y + half);
    if (y - half - 1 >= 0) dropRow(y - half - 1);
    const rows = Math.min(height - 1, y + half) - Math.max(0, y - half) + 1;
    const at = (y % ringRows) * width;
    let s1 = 0;
    let s2 = 0;
    for (let x = 0; x < Math.min(half, width); x++) {
      s1 += colSum[x];
      s2 += colSq[x];
    }
    let idx = y * width * 4;
    for (let x = 0; x < width; x++, idx += 4) {
      if (x + half < width) {
        s1 += colSum[x + half];
        s2 += colSq[x + half];
      }
      if (x - half - 1 >= 0) {
        s1 -= colSum[x - half - 1];
        s2 -= colSq[x - half - 1];
      }
      const count = rows * (Math.min(width - 1, x + half) - Math.max(0, x - half) + 1);
      const mean = s1 / count;
      const std = Math.sqrt(Math.max(0, s2 / count - mean * mean));
      const val = ring[at + x];
      const thresh = mean * (1 + k * (std / 128 - 1));
      const white = val >= whiteGuard && std < 12;
      const v = white || (val >= SOLID_DARK && val >= thresh) ? 255 : 0;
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
