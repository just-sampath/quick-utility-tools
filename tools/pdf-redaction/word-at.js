const TALL = /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u0fff\u1780-\u17ff]/;
const DIGITS = /^[\dXx*•]+$/;

const limit = (v, low, high) => Math.min(high, Math.max(low, v));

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
