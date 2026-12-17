export const MIN_REGION = 8;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function pixelBlockSize(ref, strength) {
  const s = clamp(Number(strength) || 55, 1, 100);
  return Math.max(4, Math.round((Math.max(1, ref) / 1000) * (4 + s * 0.46)));
}

export function blurRadius(ref, strength) {
  const s = clamp(Number(strength) || 55, 1, 100);
  return Math.max(1, Math.min(140, Math.round((Math.max(1, ref) / 1000) * (1.5 + s * 0.28))));
}

export function clampRegion(region, W, H, minSize = 1) {
  const minW = Math.min(minSize, W);
  const minH = Math.min(minSize, H);
  const w = clamp(Math.round(region.w), minW, W);
  const h = clamp(Math.round(region.h), minH, H);
  const x = clamp(Math.round(region.x), 0, W - w);
  const y = clamp(Math.round(region.y), 0, H - h);
  return { ...region, x, y, w, h };
}

export function normalizeRect(x1, y1, x2, y2, W, H) {
  const left = clamp(Math.min(x1, x2), 0, W);
  const right = clamp(Math.max(x1, x2), 0, W);
  const top = clamp(Math.min(y1, y2), 0, H);
  const bottom = clamp(Math.max(y1, y2), 0, H);
  const x = Math.floor(left);
  const y = Math.floor(top);
  const w = Math.max(1, Math.min(W - x, Math.ceil(right) - x));
  const h = Math.max(1, Math.min(H - y, Math.ceil(bottom) - y));
  return { x, y, w, h };
}

export function scaleRegionOutward(region, scaleX, outW, outH, scaleY = scaleX) {
  const x = clamp(Math.floor(region.x * scaleX), 0, Math.max(0, outW - 1));
  const y = clamp(Math.floor(region.y * scaleY), 0, Math.max(0, outH - 1));
  const right = clamp(Math.ceil((region.x + region.w) * scaleX), x + 1, outW);
  const bottom = clamp(Math.ceil((region.y + region.h) * scaleY), y + 1, outH);
  return { x, y, w: right - x, h: bottom - y };
}

export function resizeRegion(handle, start, point, W, H, minSize = MIN_REGION) {
  const px = clamp(point.x, 0, W);
  const py = clamp(point.y, 0, H);
  const left = start.x;
  const top = start.y;
  const right = start.x + start.w;
  const bottom = start.y + start.h;
  const minW = Math.min(minSize, W);
  const minH = Math.min(minSize, H);
  let l = left;
  let t = top;
  let r = right;
  let b = bottom;
  if (handle.includes("w")) l = Math.min(px, right - minW);
  if (handle.includes("e")) r = Math.max(px, left + minW);
  if (handle.includes("n")) t = Math.min(py, bottom - minH);
  if (handle.includes("s")) b = Math.max(py, top + minH);
  return clampRegion({ ...start, x: l, y: t, w: r - l, h: b - t }, W, H, minSize);
}

function applySolid(data, color) {
  const v = color === "white" ? 255 : 0;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
}

function applyPixelate(data, w, h, block) {
  const step = Math.max(2, block);
  for (let ty = 0; ty < h; ty += step) {
    const yEnd = Math.min(h, ty + step);
    for (let tx = 0; tx < w; tx += step) {
      const xEnd = Math.min(w, tx + step);
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      const n = (yEnd - ty) * (xEnd - tx);
      for (let y = ty; y < yEnd; y++) {
        let p = (y * w + tx) * 4;
        for (let x = tx; x < xEnd; x++) {
          const a = data[p + 3];
          const af = a / 255;
          sr += data[p] * af;
          sg += data[p + 1] * af;
          sb += data[p + 2] * af;
          sa += a;
          p += 4;
        }
      }
      const aAvg = sa / n;
      let r = 0;
      let g = 0;
      let b = 0;
      const aOut = Math.round(aAvg);
      if (aAvg > 0.5) {
        const inv = 255 / (aAvg * n);
        r = Math.round(sr * inv);
        g = Math.round(sg * inv);
        b = Math.round(sb * inv);
      }
      for (let y = ty; y < yEnd; y++) {
        let p = (y * w + tx) * 4;
        for (let x = tx; x < xEnd; x++) {
          data[p] = r;
          data[p + 1] = g;
          data[p + 2] = b;
          data[p + 3] = aOut;
          p += 4;
        }
      }
    }
  }
}

function boxBlurH(src, dst, w, h, radius) {
  const win = radius * 2 + 1;
  const inv = 1 / win;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    const first = row;
    const last = row + (w - 1) * 4;
    let sr = src[first] * (radius + 1);
    let sg = src[first + 1] * (radius + 1);
    let sb = src[first + 2] * (radius + 1);
    let sa = src[first + 3] * (radius + 1);
    for (let i = 1; i <= radius; i++) {
      const p = row + Math.min(w - 1, i) * 4;
      sr += src[p];
      sg += src[p + 1];
      sb += src[p + 2];
      sa += src[p + 3];
    }
    for (let x = 0; x < w; x++) {
      const out = row + x * 4;
      dst[out] = sr * inv;
      dst[out + 1] = sg * inv;
      dst[out + 2] = sb * inv;
      dst[out + 3] = sa * inv;
      const lp = x - radius > 0 ? row + (x - radius) * 4 : first;
      const rp = x + radius + 1 < w ? row + (x + radius + 1) * 4 : last;
      sr += src[rp] - src[lp];
      sg += src[rp + 1] - src[lp + 1];
      sb += src[rp + 2] - src[lp + 2];
      sa += src[rp + 3] - src[lp + 3];
    }
  }
}

function boxBlurV(src, dst, w, h, radius) {
  const win = radius * 2 + 1;
  const inv = 1 / win;
  const stride = w * 4;
  for (let x = 0; x < w; x++) {
    const col = x * 4;
    const first = col;
    const last = col + (h - 1) * stride;
    let sr = src[first] * (radius + 1);
    let sg = src[first + 1] * (radius + 1);
    let sb = src[first + 2] * (radius + 1);
    let sa = src[first + 3] * (radius + 1);
    for (let i = 1; i <= radius; i++) {
      const p = col + Math.min(h - 1, i) * stride;
      sr += src[p];
      sg += src[p + 1];
      sb += src[p + 2];
      sa += src[p + 3];
    }
    for (let y = 0; y < h; y++) {
      const out = col + y * stride;
      dst[out] = sr * inv;
      dst[out + 1] = sg * inv;
      dst[out + 2] = sb * inv;
      dst[out + 3] = sa * inv;
      const lp = y - radius > 0 ? col + (y - radius) * stride : first;
      const rp = y + radius + 1 < h ? col + (y + radius + 1) * stride : last;
      sr += src[rp] - src[lp];
      sg += src[rp + 1] - src[lp + 1];
      sb += src[rp + 2] - src[lp + 2];
      sa += src[rp + 3] - src[lp + 3];
    }
  }
}

function applyBlur(data, w, h, radius) {
  if (w <= 1 && h <= 1) return;
  const len = data.length;
  const a = new Float32Array(len);
  const b = new Float32Array(len);
  for (let i = 0; i < len; i += 4) {
    const alpha = data[i + 3];
    const af = alpha / 255;
    a[i] = data[i] * af;
    a[i + 1] = data[i + 1] * af;
    a[i + 2] = data[i + 2] * af;
    a[i + 3] = alpha;
  }
  for (let pass = 0; pass < 3; pass++) {
    boxBlurH(a, b, w, h, radius);
    boxBlurV(b, a, w, h, radius);
  }
  for (let i = 0; i < len; i += 4) {
    const alpha = a[i + 3];
    if (alpha > 0.5) {
      const inv = 255 / alpha;
      data[i] = Math.round(a[i] * inv);
      data[i + 1] = Math.round(a[i + 1] * inv);
      data[i + 2] = Math.round(a[i + 2] * inv);
      data[i + 3] = Math.round(alpha);
    } else {
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = 0;
    }
  }
}

export function applyRedaction(data, w, h, region, ref = Math.max(w, h)) {
  if (w <= 0 || h <= 0) return;
  if (region.mode === "solid") {
    applySolid(data, region.color);
    return;
  }
  if (region.mode === "blur") {
    applyBlur(data, w, h, blurRadius(ref, region.strength));
    return;
  }
  applyPixelate(data, w, h, pixelBlockSize(ref, region.strength));
}
