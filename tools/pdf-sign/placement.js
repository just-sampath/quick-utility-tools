export const MIN_WIDTH = 12;

const clamp = (v, lo, hi) => Math.min(Math.max(hi, lo), Math.max(lo, v));

export function stampMatrix([a, b, c, d, e, f], { x, y, w, h }) {
  const det = a * d - b * c;
  const back = (px, py) => [(d * (px - e) - c * (py - f)) / det, (a * (py - f) - b * (px - e)) / det];
  const [ox, oy] = back(x, y + h);
  const [rx, ry] = back(x + w, y + h);
  const [ux, uy] = back(x, y);
  return [rx - ox, ry - oy, ux - ox, uy - oy, ox, oy];
}

export function keepOnPage(mark, page) {
  const ratio = mark.h / mark.w;
  const w = clamp(mark.w, Math.min(MIN_WIDTH, page.width), Math.min(page.width, page.height / ratio));
  const h = w * ratio;
  return { x: clamp(mark.x, 0, page.width - w), y: clamp(mark.y, 0, page.height - h), w, h };
}

export function resizeMark(mark, page, width) {
  const ratio = mark.h / mark.w;
  const room = Math.min(page.width - mark.x, (page.height - mark.y) / ratio);
  const w = clamp(width, Math.min(MIN_WIDTH, room), room);
  return { x: mark.x, y: mark.y, w, h: w * ratio };
}

export function firstMark(ratio, page, center) {
  const w = Math.min(page.width * 0.32, (page.height * 0.14) / ratio);
  const h = w * ratio;
  return keepOnPage({ x: center.x - w / 2, y: center.y - h / 2, w, h }, page);
}

export function repeatMark(mark, from, to) {
  const share = (at, room) => (room > 0 ? at / room : 0);
  const fitted = keepOnPage({ ...mark, x: 0, y: 0 }, to);
  return {
    ...fitted,
    x: share(mark.x, from.width - mark.w) * (to.width - fitted.w),
    y: share(mark.y, from.height - mark.h) * (to.height - fitted.h),
  };
}

export function parsePages(text, count) {
  const found = new Set();
  const parts = text.replace(/\s*[-–]\s*/g, "-").split(/[\s,;]+/).filter(Boolean);
  for (const part of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < 1 || a > count || b > count) return null;
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) found.add(i);
  }
  return found.size ? [...found].sort((x, y) => x - y) : null;
}
