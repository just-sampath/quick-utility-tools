export const EM = 128;
const UNITS = 1000;
const LEVEL = 127.5;
const TOLERANCE = 0.13;

const CP1252 = "€\u0000‚ƒ„…†‡ˆ‰Š‹Œ\u0000Ž\u0000\u0000‘’“”•–—˜™š›œ\u0000žŸ";
const LATIN = new Map([...CP1252].map((ch, i) => [ch, 128 + i]).filter(([ch]) => ch !== "\u0000"));

export function latinCode(ch) {
  const code = ch.codePointAt(0);
  if ((code >= 32 && code < 127) || (code >= 161 && code < 256 && code !== 173)) return code;
  return LATIN.get(ch) || 0;
}

const EMOJI_PART = "(?:\\p{Emoji}\\p{Emoji_Modifier}|\\p{Emoji}\\ufe0f\\u20e3?|\\p{Emoji_Presentation}|\\p{Extended_Pictographic})(?:[\\u{e0020}-\\u{e007e}]+\\u{e007f})?";
const CLUSTER = new RegExp(
  `(\\p{Regional_Indicator}\\p{Regional_Indicator}|[0-9#*]\\ufe0f?\\u20e3|${EMOJI_PART}(?:\\u200d${EMOJI_PART})*)` +
    "|(\\P{M}\\p{M}*(?:[\\u200c\\u200d]\\p{M}*)*(?:(?<=[\\u094d\\u09cd\\u0a4d\\u0acd\\u0b4d\\u0bcd\\u0c4d\\u0ccd\\u0d4d\\u0dca\\u1039\\u17d2][\\u200c\\u200d]?)\\p{L}\\p{M}*(?:[\\u200c\\u200d]\\p{M}*)*)*)|\\p{M}+",
  "gu",
);
const JOINING = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mongolian}\p{Script=Nko}\p{Script=Hebrew}\p{Script=Thaana}]/u;

export function clusters(token) {
  const text = token.normalize("NFC");
  if (JOINING.test(text)) {
    return text
      .split(/([\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mongolian}\p{Script=Nko}\p{Script=Hebrew}\p{Script=Thaana}\p{M}\u200c\u200d]+)/u)
      .flatMap((part, i) => (i % 2 ? [{ text: part, emoji: false }] : splitClusters(part)));
  }
  return splitClusters(text);
}

function splitClusters(text) {
  const out = [];
  for (const m of text.matchAll(CLUSTER)) {
    const ch = m[0];
    const emoji = Boolean(m[1]) && !(latinCode(ch) && [...ch].length === 1);
    out.push({ text: ch, emoji });
  }
  return out;
}

function simplify(points) {
  const keep = new Uint8Array(points.length);
  const far = Math.floor(points.length / 2);
  keep[0] = keep[far] = 1;
  const stack = [[0, far], [far, points.length]];
  while (stack.length) {
    const [from, to] = stack.pop();
    const [ax, ay] = points[from];
    const [bx, by] = points[to % points.length];
    const dx = bx - ax;
    const dy = by - ay;
    const length = Math.hypot(dx, dy) || 1;
    let worst = TOLERANCE;
    let index = -1;
    for (let i = from + 1; i < to; i++) {
      const off = Math.abs((points[i][0] - ax) * dy - (points[i][1] - ay) * dx) / length;
      if (off > worst) {
        worst = off;
        index = i;
      }
    }
    if (index > 0) {
      keep[index] = 1;
      stack.push([from, index], [index, to]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

export function trace({ alpha, width, height, left, baseline }) {
  const at = (x, y) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : alpha[y * width + x]);
  const W = width + 1;
  const edges = new Map();
  const link = (from, to) => edges.set(from, to);
  const cross = (a, b) => (LEVEL - a) / (b - a);
  const place = (key) => {
    const cell = key >> 1;
    const x = (cell % (W + 1)) - 1;
    const y = Math.floor(cell / (W + 1)) - 1;
    return key & 1 ? [x, y + cross(at(x, y), at(x, y + 1))] : [x + cross(at(x, y), at(x + 1, y)), y];
  };
  const across = (x, y) => ((y + 1) * (W + 1) + x + 1) * 2;
  const down = (x, y) => across(x, y) + 1;

  for (let y = -1; y < height; y++) {
    for (let x = -1; x < width; x++) {
      const tl = at(x, y);
      const tr = at(x + 1, y);
      const br = at(x + 1, y + 1);
      const bl = at(x, y + 1);
      const kind = (tl > LEVEL ? 8 : 0) | (tr > LEVEL ? 4 : 0) | (br > LEVEL ? 2 : 0) | (bl > LEVEL ? 1 : 0);
      if (kind === 0 || kind === 15) continue;
      const top = across(x, y);
      const bottom = across(x, y + 1);
      const west = down(x, y);
      const east = down(x + 1, y);
      switch (kind) {
        case 1: link(bottom, west); break;
        case 2: link(east, bottom); break;
        case 3: link(east, west); break;
        case 4: link(top, east); break;
        case 5: link(top, west); link(bottom, east); break;
        case 6: link(top, bottom); break;
        case 7: link(top, west); break;
        case 8: link(west, top); break;
        case 9: link(bottom, top); break;
        case 10: link(west, bottom); link(east, top); break;
        case 11: link(east, top); break;
        case 12: link(west, east); break;
        case 13: link(bottom, east); break;
        case 14: link(west, bottom); break;
      }
    }
  }

  const k = UNITS / EM;
  let path = "";
  const box = [0, 0, 0, 0];
  while (edges.size) {
    const start = edges.keys().next().value;
    const loop = [];
    let key = start;
    while (edges.has(key)) {
      const next = edges.get(key);
      edges.delete(key);
      loop.push(place(key));
      key = next;
    }
    if (loop.length < 4) continue;
    const points = simplify(loop).map(([x, y]) => [Math.round((x + 0.5 - left) * k), Math.round((baseline - y - 0.5) * k)]);
    if (points.length < 3) continue;
    points.forEach(([x, y], i) => {
      path += `${x} ${y} ${i ? "l" : "m"} `;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    });
    path += "h\n";
  }
  return { path: path && path + "f", box };
}

const STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif';
const EMOJI_STACK = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Samsung Color Emoji", sans-serif';
export const EMOJI_PIXELS = 72;

export function createDrawer(makeCanvas, { stack = STACK, emojiStack = EMOJI_STACK } = {}) {
  const canvas = makeCanvas(EM * 4, EM * 4);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  return {
    shape(text, bold) {
      const font = `${bold ? "bold " : ""}${EM}px ${stack}`;
      ctx.font = font;
      const m = ctx.measureText(text);
      const pad = 4;
      const left = Math.ceil(Math.max(0, m.actualBoundingBoxLeft)) + pad;
      const right = Math.ceil(Math.max(m.width, m.actualBoundingBoxRight)) + pad;
      const up = Math.ceil(Math.max(0, m.actualBoundingBoxAscent)) + pad;
      const down = Math.ceil(Math.max(0, m.actualBoundingBoxDescent)) + pad;
      const width = Math.min(left + right, 8192);
      const height = Math.min(up + down, EM * 8);
      if (canvas.width < width) canvas.width = width;
      if (canvas.height < height) canvas.height = height;
      ctx.clearRect(0, 0, width, height);
      ctx.font = font;
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = "#000";
      ctx.fillText(text, left, up);
      const { data } = ctx.getImageData(0, 0, width, height);
      const alpha = new Uint8Array(width * height);
      for (let i = 0, p = 3; i < alpha.length; i++, p += 4) alpha[i] = data[p];
      return { alpha, width, height, left, baseline: up, advance: m.width / EM };
    },
    emoji(text) {
      const size = EMOJI_PIXELS;
      ctx.font = `${size}px ${emojiStack}`;
      const m = ctx.measureText(text);
      const wide = Math.max(1, m.actualBoundingBoxLeft + m.actualBoundingBoxRight);
      const tall = Math.max(1, m.actualBoundingBoxAscent + m.actualBoundingBoxDescent);
      const k = Math.min(1, size / Math.max(wide, tall));
      ctx.save();
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = "#000";
      ctx.textBaseline = "alphabetic";
      ctx.translate((size - wide * k) / 2, (size - tall * k) / 2);
      ctx.scale(k, k);
      ctx.fillText(text, m.actualBoundingBoxLeft, m.actualBoundingBoxAscent);
      ctx.restore();
      const { data } = ctx.getImageData(0, 0, size, size);
      const rgb = new Uint8Array(size * size * 3);
      const alpha = new Uint8Array(size * size);
      for (let i = 0, p = 0, q = 0; i < alpha.length; i++, p += 4, q += 3) {
        alpha[i] = data[p + 3];
        if (!alpha[i]) continue;
        rgb[q] = data[p];
        rgb[q + 1] = data[p + 1];
        rgb[q + 2] = data[p + 2];
      }
      return { rgb, alpha, size };
    },
  };
}
