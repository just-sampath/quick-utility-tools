import { pageContent, userBoxes, coveredText, outsidePage, clearOfNeighbours, findLeft, textLeft, neighbours, detailLeft, changedPixels, insideBox, rawPixels, spread, sameUnder, overlap, boundsOf } from "./page-content.js";
import { searchWords, wordFinder } from "./words.js";

const grow = (b, by) => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];

function objectOf(page, id) {
  if (!id || typeof id !== "string") return Promise.resolve(id?.data && typeof id.data === "string" ? objectOf(page, id.data) : id);
  const store = id.startsWith("g_") ? page.commonObjs : page.objs;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 8000);
    store.get(id, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function maskSpan({ fnArray, argsArray }, OPS) {
  let from = -1;
  for (let i = fnArray.length - 1; i >= 0; i--) {
    if (fnArray[i] === OPS.beginMarkedContent && argsArray[i]?.[0]?.name === "Redacted") {
      from = i;
      break;
    }
  }
  if (from < 0) return null;
  let to = from;
  while (to < fnArray.length && fnArray[to] !== OPS.endMarkedContent) to++;
  return [from, to];
}

const touching = (glyph, boxes) => {
  const h = Math.max(glyph.box[3] - glyph.box[1], glyph.box[2] - glyph.box[0]) * 0.45;
  const wide = grow(glyph.box, h);
  return boxes.some((b) => overlap(wide, b)) ? wide : null;
};

function lostText(before, after, boxes) {
  const seen = new Map();
  const key = (g, dx, dy) => `${Math.round(g.middle[0] / 2) + dx},${Math.round(g.middle[1] / 2) + dy},${g.text}`;
  for (const g of after.glyphs) seen.set(key(g, 0, 0), true);
  return before.glyphs.some((g) => {
    if (!g.text.trim() || touching(g, boxes)) return false;
    for (const dx of [0, -1, 1]) for (const dy of [0, -1, 1]) if (seen.has(key(g, dx, dy))) return false;
    return true;
  });
}

async function under(page, image, box, readPixels) {
  const data = await objectOf(page, image.id);
  if (!data?.width || !data?.height) return null;
  const tile = image.part ? { left: image.part.x, top: image.part.y, width: image.part.w, height: image.part.h } : { left: 0, top: 0, width: data.width, height: data.height };
  const part = insideBox(image, tile.width, tile.height, box);
  if (!part) return { part: null };
  const [x, y] = [tile.left + part.left, tile.top + part.top];
  const rgba = (data.bitmap && readPixels(data.bitmap, x, y, part.width, part.height)) || rawPixels(data, x, y, part.width, part.height);
  return rgba && { part, rgba };
}

async function hiddenPixels(source, page, content, boxes, readPixels) {
  for (const image of content.images) {
    for (const box of boxes) {
      if (!overlap(image.box, box)) continue;
      const now = await under(page, image, box, readPixels);
      if (!now) return true;
      if (!now.part) continue;
      const range = spread(now.rgba, now.part);
      if (range > 60) return true;
      if (range < 6) continue;
      const twin = source.content.images.find((i) => i.matrix.every((v, k) => Math.abs(v - image.matrix[k]) < 0.01));
      const old = twin && (await under(source.page, twin, box, readPixels));
      if (!old?.part || old.rgba.length !== now.rgba.length || sameUnder(old.rgba, now.rgba, now.part)) return true;
    }
  }
  return false;
}

async function checkPage(source, page, { OPS, render, readPixels }) {
  const after = await pageContent(page, OPS);
  const { boxes, outside, content: before } = source;
  const view = page.getViewport({ scale: 1 });
  if (Math.abs(view.width - source.view.width) > 0.01 || Math.abs(view.height - source.view.height) > 0.01) return "size";
  const span = maskSpan(after.list, OPS);
  if (!span) return "box";
  const own = after.paths.at(-1);
  const rest = { ...after, paths: own ? after.paths.slice(0, -1) : [] };
  const meshes = new Set();
  for (const path of rest.paths) if (path.shading && (await objectOf(page, path.shading))?.[0] === "Mesh") meshes.add(path.shading);
  const left = findLeft(rest, boxes, (id) => meshes.has(id)) || textLeft(rest, outside);
  if (left) return left;
  if (lostText(before, after, [...boxes, ...outside])) return "lost";
  const annotations = await page.getAnnotations();
  const rectOf = (a) => [Math.min(a.rect[0], a.rect[2]), Math.min(a.rect[1], a.rect[3]), Math.max(a.rect[0], a.rect[2]), Math.max(a.rect[1], a.rect[3])];
  if (annotations.some((a) => a.rect && boxes.some((b) => overlap(rectOf(a), grow(b, -0.1))))) return "comment";
  if (await hiddenPixels(source, page, after, boxes, readPixels)) return "picture";

  const scale = Math.min(2, Math.sqrt(4e6 / view.width / view.height));
  const viewport = page.getViewport({ scale });
  const old = await render(source.page, source.page.getViewport({ scale }));
  const now = await render(page, viewport, { operationsFilter: (i) => i < span[0] || i > span[1] });
  const pixels = (b, by) => grow(boundsOf(viewport.transform, ...b), by);
  const allowed = boxes.map((b) => pixels(b, 3));
  for (const g of before.glyphs) {
    const reach = touching(g, boxes);
    if (reach) allowed.push(pixels(reach, 2));
  }
  const kept = new Set(annotations.filter((a) => a.rect).map((a) => rectOf(a).map(Math.round).join()));
  for (const a of await source.page.getAnnotations()) if (a.rect && !kept.has(rectOf(a).map(Math.round).join())) allowed.push(pixels(rectOf(a), 3));
  for (const image of before.images) {
    if (!boxes.some((b) => overlap(image.box, b))) continue;
    const data = await objectOf(source.page, image.id);
    const [a, b, c, d] = image.matrix;
    const step = data?.width ? Math.max(Math.hypot(a, b) / data.width, Math.hypot(c, d) / data.height) : 0;
    for (const box of boxes) if (overlap(image.box, box)) allowed.push(pixels(box, 3 + step * scale * 1.5));
  }
  if (changedPixels(old.rgba, now.rgba, old.width, old.height, allowed) > Math.max(60, old.width * old.height * 2e-4)) return "changed";
  for (const b of boxes) {
    const [x0, y0, x1, y1] = pixels(b, -2).map(Math.round);
    const left0 = Math.max(0, x0);
    const top0 = Math.max(0, y0);
    const w = Math.min(now.width, x1) - left0;
    const h = Math.min(now.height, y1) - top0;
    if (w < 3 || h < 3) continue;
    const part = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) part.set(now.rgba.subarray(((top0 + y) * now.width + left0) * 4, ((top0 + y) * now.width + left0 + w) * 4), y * w * 4);
    const known = neighbours(after, b).map((ink) => pixels(ink, 1).map((v, i) => v - (i % 2 ? top0 : left0)));
    if (detailLeft(part, w, h, known) > Math.max(6, w * h * 0.004)) return "detail";
  }
  return "";
}

async function pagesWith(doc, finder) {
  const found = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const { items } = await page.getTextContent();
    const words = finder.find(items.map((i) => (i.str || "") + (i.hasEOL ? " " : "")).join(""));
    if (words.length) found.push({ page: n, words });
    page.cleanup();
  }
  return found;
}

export async function keepText({ doc, marks, erase, picture, reopen, OPS, render, readPixels, say, guard }) {
  const sources = new Map();
  const phrases = [];
  for (const [n, rects] of [...marks].sort((a, b) => a[0] - b[0])) {
    if (!rects.length) continue;
    say(`Reading page ${n}…`);
    const page = await guard(doc.getPage(n));
    const view = page.getViewport({ scale: 1 });
    const boxes = userBoxes(rects, view);
    const content = await guard(pageContent(page, OPS));
    phrases.push(...coveredText(content.glyphs, boxes));
    const outside = outsidePage(content, page.view);
    sources.set(n, { page, view, boxes, content, outside, erase: [...boxes.map((b) => clearOfNeighbours(content, b)), ...outside] });
  }
  const words = searchWords(phrases);
  const finder = wordFinder(words);
  const boxes = Object.fromEntries([...sources].map(([n, s]) => [n, s.boxes]));
  const areas = Object.fromEntries([...sources].map(([n, s]) => [n, s.erase]));
  const pictures = {};
  const reasons = {};
  for (let round = 0; round < 3; round++) {
    const made = await guard(erase({ boxes, areas, pictures, needles: words }));
    if (!made.ok) return made;
    const bad = new Map(made.unsafe.map((n) => [n, "engine"]));
    let mentions = [];
    if (!bad.size) {
      const result = await guard(reopen(made.bytes));
      try {
        if (result.numPages !== doc.numPages) return { ok: false, damaged: true };
        for (const [n, source] of sources) {
          say(`Checking page ${n}…`);
          const page = await guard(result.getPage(n));
          if (pictures[n]) {
            const { glyphs, images } = await guard(pageContent(page, OPS));
            if (glyphs.length || images.length !== 1) return { ok: false, damaged: true };
            continue;
          }
          const why = await guard(checkPage(source, page, { OPS, render, readPixels }));
          if (why) bad.set(n, why);
          page.cleanup();
        }
        if (!bad.size && words.length) mentions = await guard(pagesWith(result, finder));
      } finally {
        result.loadingTask.destroy().catch(() => {});
      }
    }
    if (!bad.size) return { ok: true, bytes: made.bytes, notes: made.notes, words, pictures: Object.keys(pictures).map(Number), reasons, mentions: { ...made.mentions, pages: mentions } };
    for (const [n, why] of bad) {
      if (pictures[n]) return { ok: false, damaged: true };
      say(`Saving page ${n} as a picture…`);
      reasons[n] = why;
      pictures[n] = await guard(picture(n));
    }
  }
  return { ok: false, damaged: true };
}
