export const PAD = 16;
const MOST = 10;
const HANDLE = 14;
const TALL = /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u0fff\u1780-\u17ff]/;
const DIGITS = /^[\dXx*•]+$/;

const limit = (v, low, high) => Math.min(high, Math.max(low, v));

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
  return { x: r.x + x, y: r.y + y, right: r.right + x, bottom: r.bottom + y };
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

function spread(glyph) {
  return TALL.test(glyph.text) ? [0.25, 0.3] : [0.12, 0.1];
}

const tall = (g) => g.at[3] - g.at[1];
const textOf = (glyphs) => glyphs.map((g) => g.text).join("");

function wordAround(glyphs, from, aspect) {
  const line = glyphs.filter((g) => Math.min(g.at[3], from.at[3]) - Math.max(g.at[1], from.at[1]) > 0.6 * Math.min(tall(g), tall(from))).sort((a, b) => a.at[0] - b.at[0]);
  const words = [];
  let right = -Infinity;
  for (const g of line) {
    const em = tall(g) * aspect;
    const gap = (g.at[0] - right) / em;
    if (gap > 0.18) words.push({ glyphs: [], gap });
    words.at(-1).glyphs.push(g);
    right = Math.max(right, g.at[2]);
  }
  let first = words.findIndex((w) => w.glyphs.includes(from));
  let last = first;
  if (DIGITS.test(textOf(words[first].glyphs))) {
    while (first > 0 && words[first].gap < 0.7 && DIGITS.test(textOf(words[first - 1].glyphs))) first--;
    while (last < words.length - 1 && words[last + 1].gap < 0.7 && DIGITS.test(textOf(words[last + 1].glyphs))) last++;
  }
  const chosen = words.slice(first, last + 1).flatMap((w) => w.glyphs);
  const above = Math.max(...chosen.map((g) => tall(g) * spread(g)[0]));
  const below = Math.max(...chosen.map((g) => tall(g) * spread(g)[1]));
  const side = Math.max(...chosen.map(tall)) * aspect * 0.06;
  const both = from.turned ? Math.max(above, below) : 0;
  return [
    Math.min(...chosen.map((g) => g.at[0])) - side,
    Math.min(...chosen.map((g) => g.at[1])) - (both || above),
    Math.max(...chosen.map((g) => g.at[2])) + side,
    Math.max(...chosen.map((g) => g.at[3])) + (both || below),
  ];
}

export function wordAt(glyphs, page, x, y, reach) {
  let from = null;
  let best = Infinity;
  for (const g of glyphs) {
    if (!g.text.trim()) continue;
    const [x0, y0, x1, y1] = g.at;
    const off = Math.hypot(Math.max(x0 - x, x - x1, 0) * page.width, Math.max(y0 - y, y - y1, 0) * page.height);
    if (off <= reach && off < best) {
      best = off;
      from = g;
    }
  }
  if (!from) return null;
  const flip = (g) => ({ ...g, at: [g.at[1], g.at[0], g.at[3], g.at[2]] });
  const same = glyphs.filter((g) => g.text.trim() && Boolean(g.turned) === Boolean(from.turned));
  const aspect = page.height / page.width;
  let area;
  if (from.turned) {
    const turned = same.map(flip);
    const [a, b, c, d] = wordAround(turned, turned[same.indexOf(from)], 1 / aspect);
    area = [b, a, d, c];
  } else {
    area = wordAround(same, from, aspect);
  }
  const [x0, y0, x1, y1] = area.map((v) => limit(v, 0, 1));
  return { x: x0, y: y0, right: x1, bottom: y1 };
}
