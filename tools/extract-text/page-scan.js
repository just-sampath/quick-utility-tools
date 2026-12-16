export const NATIVE_CHARS = 16;
export const SCAN_TEXT_CHARS = 200;
export const OUTLINE_PATHS = 20;
const MIN_PIXELS = 60000;
const MIN_COVER = 0.03;
const FULL_COVER = 0.8;
const PAD = 8;
const MIN_REGION = 24;

export function mul(m, n) {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const isMatrix = (m) => Array.isArray(m) && m.length >= 6 && m.every((v) => Number.isFinite(v));

export function imagesOnPage(fnArray, argsArray, OPS, pageArea) {
  const found = [];
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] || [];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.length ? stack.pop() : [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) {
      if (isMatrix(args)) ctm = mul(ctm, args);
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (isMatrix(args[0])) ctm = mul(ctm, args[0]);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.length ? stack.pop() : [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const w = fn === OPS.paintImageXObject ? args[1] : args[0]?.width;
      const h = fn === OPS.paintImageXObject ? args[2] : args[0]?.height;
      const area = Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]);
      found.push({ pixels: (w || 0) * (h || 0), cover: pageArea > 0 ? area / pageArea : 0, corners: [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 1, 1), apply(ctm, 0, 1)] });
    }
  }
  return found;
}

export function drawnPaths(fnArray, OPS) {
  let n = 0;
  for (const fn of fnArray) if (fn === OPS.constructPath) n++;
  return n;
}

export const bigImages = (images) => images.filter((i) => i.pixels >= MIN_PIXELS && i.cover >= MIN_COVER);

export function ocrNeed(nativeChars, images, paths = 0) {
  const big = bigImages(images);
  if (nativeChars < NATIVE_CHARS) return big.length || paths >= OUTLINE_PATHS ? "scan" : "none";
  if (!big.length) return "none";
  if (big.some((i) => i.cover >= FULL_COVER) && nativeChars >= SCAN_TEXT_CHARS) return "none";
  return "images";
}

function bounds(points) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

const meets = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

export function imageRegions(images, transform, width, height) {
  let rects = bigImages(images).map((img) => {
    const b = bounds(img.corners.map(([x, y]) => apply(transform, x, y)));
    return { x0: Math.max(0, Math.floor(b.x0 - PAD)), y0: Math.max(0, Math.floor(b.y0 - PAD)), x1: Math.min(width, Math.ceil(b.x1 + PAD)), y1: Math.min(height, Math.ceil(b.y1 + PAD)) };
  });
  rects = rects.filter((r) => r.x1 - r.x0 >= MIN_REGION && r.y1 - r.y0 >= MIN_REGION);
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < rects.length && !merged; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        if (!meets(rects[i], rects[j])) continue;
        const [a, b] = [rects[i], rects[j]];
        rects[i] = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
        rects.splice(j, 1);
        merged = true;
        break;
      }
    }
  }
  return rects.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

export function textBoxes(items, transform) {
  const scale = Math.hypot(transform[0], transform[1]);
  const out = [];
  for (const item of items) {
    if (!("str" in item) || !item.str.trim() || !isMatrix(item.transform)) continue;
    const m = mul(transform, item.transform);
    const size = Math.hypot(m[2], m[3]);
    const along = Math.hypot(m[0], m[1]);
    if (!size || !along) continue;
    const width = (item.width || 0) * scale;
    const ux = (m[0] / along) * width;
    const uy = (m[1] / along) * width;
    const o = [m[4] - 0.25 * m[2], m[5] - 0.25 * m[3]];
    out.push(bounds([o, [o[0] + ux, o[1] + uy], [o[0] + ux + 1.25 * m[2], o[1] + uy + 1.25 * m[3]], [o[0] + 1.25 * m[2], o[1] + 1.25 * m[3]]]));
  }
  return out;
}

function covered(quad, boxes) {
  const w = bounds([
    [quad[0], quad[1]],
    [quad[2], quad[3]],
    [quad[4], quad[5]],
    [quad[6], quad[7]],
  ]);
  const area = (w.x1 - w.x0) * (w.y1 - w.y0);
  if (area <= 0) return false;
  let hit = 0;
  for (const b of boxes) {
    const iw = Math.min(w.x1, b.x1) - Math.max(w.x0, b.x0);
    const ih = Math.min(w.y1, b.y1) - Math.max(w.y0, b.y0);
    if (iw > 0 && ih > 0) hit += iw * ih;
  }
  return hit >= 0.5 * area;
}

export function outsideText(lines, boxes) {
  if (!boxes.length) return lines;
  return lines.filter((line) => {
    const words = line.words.filter((w) => w.text.trim());
    if (!words.length) return false;
    return words.filter((w) => covered(w.quad, boxes)).length < words.length / 2;
  });
}

export function unturn(deg, width, height) {
  if (deg === 90) return (x, y) => [y, height - x];
  if (deg === 180) return (x, y) => [width - x, height - y];
  if (deg === 270) return (x, y) => [width - y, x];
  return (x, y) => [x, y];
}
