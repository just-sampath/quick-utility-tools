const MAX_ZOOM = 8;

export const radians = (view) => ((view.quarter * 90 + view.fine) * Math.PI) / 180;

function turned(w, h, rad) {
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return { w: w * c + h * s, h: w * s + h * c };
}

export function coverScale(img, out, rad) {
  const need = turned(out.width, out.height, rad);
  return Math.max(need.w / img.width, need.h / img.height);
}

export function wholeScale(img, out, rad) {
  const size = turned(img.width, img.height, rad);
  return Math.min(out.width / size.w, out.height / size.h);
}

export function zoomRange(img, out, rad) {
  return { low: wholeScale(img, out, rad), high: coverScale(img, out, rad) * MAX_ZOOM };
}

export function place(view, img, out) {
  const rad = radians(view);
  const { low, high } = zoomRange(img, out, rad);
  const scale = Math.min(high, Math.max(low, view.scale));
  const need = turned(out.width, out.height, rad);
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const roomX = Math.abs(img.width * scale - need.w) / 2;
  const roomY = Math.abs(img.height * scale - need.h) / 2;
  const u = Math.min(roomX, Math.max(-roomX, view.x * c + view.y * s));
  const v = Math.min(roomY, Math.max(-roomY, view.y * c - view.x * s));
  return { ...view, scale, x: u * c - v * s, y: u * s + v * c };
}

export function zoomAt(view, scale, px = 0, py = 0) {
  const k = scale / view.scale;
  return { ...view, scale, x: px + (view.x - px) * k, y: py + (view.y - py) * k };
}

export function hasWhiteEdges(view, img, out) {
  const need = turned(out.width, out.height, radians(view));
  return img.width * view.scale < need.w - 0.5 || img.height * view.scale < need.h - 0.5;
}

export function sliderToScale(value, { low, high }) {
  return low * (high / low) ** (value / 100);
}

export function scaleToSlider(scale, { low, high }) {
  return (100 * Math.log(scale / low)) / Math.log(high / low);
}
