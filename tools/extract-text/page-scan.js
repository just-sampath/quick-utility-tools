export const NATIVE_CHARS = 16;
export const SCAN_TEXT_CHARS = 200;
const MIN_PIXELS = 30000;
const MIN_COVER = 0.02;
const FULL_COVER = 0.8;

const det = (m) => (Array.isArray(m) && m.length >= 4 ? m[0] * m[3] - m[1] * m[2] : 1);

export function imagesOnPage(fnArray, argsArray, OPS, pageArea) {
  const found = [];
  const stack = [];
  let scale = 1;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] || [];
    if (fn === OPS.save) stack.push(scale);
    else if (fn === OPS.restore) scale = stack.length ? stack.pop() : 1;
    else if (fn === OPS.transform) scale *= det(args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(scale);
      scale *= det(args[0]);
    } else if (fn === OPS.paintFormXObjectEnd) scale = stack.length ? stack.pop() : 1;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const w = fn === OPS.paintImageXObject ? args[1] : args[0]?.width;
      const h = fn === OPS.paintImageXObject ? args[2] : args[0]?.height;
      found.push({ pixels: (w || 0) * (h || 0), cover: pageArea > 0 ? Math.abs(scale) / pageArea : 0 });
    }
  }
  return found;
}

export function ocrNeed(nativeChars, images) {
  if (nativeChars < NATIVE_CHARS) return "scan";
  const big = images.filter((i) => i.pixels >= MIN_PIXELS && i.cover >= MIN_COVER);
  if (!big.length) return "none";
  if (big.some((i) => i.cover >= FULL_COVER) && nativeChars >= SCAN_TEXT_CHARS) return "none";
  return "images";
}

const tokens = (text) => text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) || [];

export function extraLines(lines, native) {
  const known = new Set(tokens(native));
  return lines.filter((line) => {
    const words = tokens(line.words.map((w) => w.text).join(" "));
    if (!words.length) return false;
    const seen = words.filter((w) => known.has(w)).length;
    return seen < words.length / 2;
  });
}
