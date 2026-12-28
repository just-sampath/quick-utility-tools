export const PAD = 16;
const MOST = 10;
const HANDLE = 14;

const limit = (v, low, high) => Math.min(high, Math.max(low, v));

export function rectangle(x1, y1, x2, y2) {
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const x = limit(Math.min(x1, x2), 0, 1);
  const y = limit(Math.min(y1, y2), 0, 1);
  const right = limit(Math.max(x1, x2), 0, 1);
  const bottom = limit(Math.max(y1, y2), 0, 1);
  if (right <= x || bottom <= y) return null;
  return { x, y, right, bottom };
}

export function zoomLimits(page, box) {
  const least = Math.min((box.width - 2 * PAD) / page.width, (box.height - 2 * PAD) / page.height);
  return [least, Math.max(least * MOST, 6)];
}

function along(at, size, room) {
  if (size + 2 * PAD <= room) return (room - size) / 2;
  return limit(at, room - size - PAD, PAD);
}

export function settle(view, page, box) {
  const [least, most] = zoomLimits(page, box);
  const scale = limit(view.scale, least, most);
  return { scale, x: along(view.x, page.width * scale, box.width), y: along(view.y, page.height * scale, box.height) };
}

export function startView(page, box) {
  const wide = (box.width - 2 * PAD) / page.width;
  return settle({ scale: Math.min(wide, Math.max(1.6, zoomLimits(page, box)[0])), x: 0, y: PAD }, page, box);
}

export function startWhole(page, box) {
  const long = page.height > page.width * 2.5;
  return settle({ scale: long ? (box.width - 2 * PAD) / page.width : 0, x: 0, y: PAD }, page, box);
}

export function zoomAt(view, page, box, factor, x, y) {
  const [least, most] = zoomLimits(page, box);
  const scale = limit(view.scale * factor, least, most);
  const by = scale / view.scale;
  return settle({ scale, x: x - (x - view.x) * by, y: y - (y - view.y) * by }, page, box);
}

export function panBy(view, page, box, dx, dy) {
  const next = settle({ ...view, x: view.x + dx, y: view.y + dy }, page, box);
  return { view: next, left: [dx - (next.x - view.x), dy - (next.y - view.y)] };
}

export function resized(view, page, from, to) {
  const scale = view.scale * (view.scale <= zoomLimits(page, from)[0] * 1.001 ? zoomLimits(page, to)[0] / zoomLimits(page, from)[0] : 1);
  const by = scale / view.scale;
  return settle({ scale, x: to.width / 2 - (from.width / 2 - view.x) * by, y: to.height / 2 - (from.height / 2 - view.y) * by }, page, to);
}

export const toPage = (view, page, x, y) => [(x - view.x) / (page.width * view.scale), (y - view.y) / (page.height * view.scale)];

export function onScreen(view, page, r) {
  const w = page.width * view.scale;
  const h = page.height * view.scale;
  return { x: view.x + r.x * w, y: view.y + r.y * h, right: view.x + r.right * w, bottom: view.y + r.bottom * h };
}

export function handlesOf(view, page, r) {
  const s = onScreen(view, page, r);
  return [[s.x - HANDLE, s.y - HANDLE], [s.right + HANDLE, s.bottom + HANDLE]];
}

export function handleAt(view, page, r, x, y, reach) {
  const near = handlesOf(view, page, r).map(([hx, hy]) => Math.hypot(hx - x, hy - y));
  const which = near[0] < near[1] ? 0 : 1;
  return near[which] <= reach ? which : -1;
}

export function boxAt(rects, view, page, x, y, reach = 0) {
  let best = -1;
  let size = Infinity;
  rects.forEach((r, i) => {
    const s = onScreen(view, page, r);
    const area = (s.right - s.x) * (s.bottom - s.y);
    const wide = Math.max(reach, 0);
    if (x >= s.x - wide && x <= s.right + wide && y >= s.y - wide && y <= s.bottom + wide && area < size) {
      best = i;
      size = area;
    }
  });
  return best;
}

export function moved(r, dx, dy) {
  const x = limit(dx, -r.x, 1 - r.right);
  const y = limit(dy, -r.y, 1 - r.bottom);
  return { ...r, x: r.x + x, y: r.y + y, right: r.right + x, bottom: r.bottom + y };
}

export function stretched(r, which, dx, dy, least = 0.001) {
  if (which === 0) return { ...r, x: limit(r.x + dx, 0, r.right - least), y: limit(r.y + dy, 0, r.bottom - least) };
  return { ...r, right: limit(r.right + dx, r.x + least, 1), bottom: limit(r.bottom + dy, r.y + least, 1) };
}

export function edgePush(x, y, box, band = 32, speed = 9) {
  const push = (at, size) => {
    if (at < band) return speed * limit((band - at) / band, 0, 1);
    if (at > size - band) return -speed * limit((at - size + band) / band, 0, 1);
    return 0;
  };
  return [push(x, box.width), push(y, box.height)];
}
