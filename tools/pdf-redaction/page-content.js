const IDENTITY = [1, 0, 0, 1, 0, 0];
const EDGE = 0.3;
const MARKS = /^[\p{P}\p{Cc}^~`´¨¯¸·°]$/u;

export function multiply(a, b) {
  return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
}

export function imageMatrix({ width, height, transform: [a, b, c, d, e, f] }) {
  const det = a * d - b * c;
  return multiply([width, 0, 0, -height, 0, height], [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]);
}

const apply = ([a, b, c, d, e, f], x, y) => [a * x + c * y + e, b * x + d * y + f];

export function boundsOf(matrix, x0, y0, x1, y1) {
  const p = [apply(matrix, x0, y0), apply(matrix, x1, y0), apply(matrix, x0, y1), apply(matrix, x1, y1)];
  const xs = p.map((v) => v[0]);
  const ys = p.map((v) => v[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function onPage(glyph, { transform, width, height, rotation }) {
  const [x0, y0, x1, y1] = boundsOf(transform, ...glyph.box);
  return { text: glyph.text, turned: rotation % 180 ? glyph.upright : !glyph.upright, at: [x0 / width, y0 / height, x1 / width, y1 / height] };
}

export function overlap(a, b) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
}

export function userBoxes(rects, viewport) {
  return rects.map((r) => {
    const a = viewport.convertToPdfPoint(r.x * viewport.width, r.y * viewport.height);
    const b = viewport.convertToPdfPoint(r.right * viewport.width, r.bottom * viewport.height);
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  });
}

function pathLines(matrix, data, close) {
  const lines = [];
  let at = [0, 0];
  let from = [0, 0];
  const to = (p) => {
    lines.push([at, p]);
    at = p;
  };
  for (let i = 0; i < data.length; ) {
    const kind = data[i++];
    if (kind === 0) {
      if (close && at !== from) to(from);
      at = from = apply(matrix, data[i], data[i + 1]);
      i += 2;
    } else if (kind === 1) {
      to(apply(matrix, data[i], data[i + 1]));
      i += 2;
    } else if (kind === 2 || kind === 3) {
      const p = [at];
      for (let k = 0; k < (kind === 2 ? 3 : 2); k++, i += 2) p.push(apply(matrix, data[i], data[i + 1]));
      const [a, b, c, d] = kind === 2 ? p : [p[0], ...[0, 1].map((k) => p[k ? 2 : 0].map((v, n) => v + (2 / 3) * (p[1][n] - v))), p[2]];
      for (let k = 1; k <= 24; k++) {
        const t = k / 24;
        const u = 1 - t;
        to([0, 1].map((n) => u * u * u * a[n] + 3 * u * u * t * b[n] + 3 * u * t * t * c[n] + t * t * t * d[n]));
      }
    } else if (kind === 4) {
      to(from);
    } else {
      return null;
    }
  }
  if (close && at !== from) to(from);
  return lines;
}

function crosses([[x0, y0], [x1, y1]], box) {
  let from = 0;
  let to = 1;
  for (const [p, q] of [[x0 - x1, x0 - box[0]], [x1 - x0, box[2] - x0], [y0 - y1, y0 - box[1]], [y1 - y0, box[3] - y0]]) {
    if (p === 0) {
      if (q <= 0) return false;
      continue;
    }
    if (p < 0) from = Math.max(from, q / p);
    else to = Math.min(to, q / p);
  }
  return to - from > 1e-6;
}

const inside = ([x, y], box) => x > box[0] && x < box[2] && y > box[1] && y < box[3];

export function readContent(list, OPS, fontOf) {
  const glyphs = [];
  const images = [];
  const paths = [];
  const odd = new Set();
  const fresh = () => ({ ctm: IDENTITY, font: null, size: 0, dir: 1, char: 0, word: 0, scale: 1, rise: 0, leading: 0, tm: IDENTITY, x: 0, y: 0, lineX: 0, lineY: 0, tiled: false });
  let s = fresh();
  const stack = [];
  const move = (x, y) => {
    s.x = s.lineX += x;
    s.y = s.lineY += y;
  };
  const show = (items) => {
    const font = s.font;
    if (!font || !s.size) return;
    const fm = font.fontMatrix || [0.001, 0, 0, 0.001, 0, 0];
    const vertical = font.vertical;
    const k = s.size * fm[0];
    const across = s.scale * s.dir;
    const base = multiply([1, 0, 0, 1, s.x, s.y + s.rise], multiply(s.tm, s.ctm));
    const [low, high] = font.isType3Font ? [0, 0.7] : [-0.2, 0.75];
    let along = 0;
    for (const g of items) {
      if (typeof g === "number") {
        along += ((vertical ? 1 : -1) * g * s.size) / 1000;
        continue;
      }
      if (!g) continue;
      const gap = (g.isSpace ? s.word : 0) + s.char;
      let box;
      let core;
      let ink;
      let middle;
      if (vertical && g.vmetric) {
        const [w, vx, vy] = g.vmetric;
        const left = -vx * k * s.scale;
        const top = -along - vy * k + s.size * 0.88;
        box = boundsOf(base, left, top - s.size, left + g.width * k * s.scale, top);
        core = box;
        ink = box;
        middle = apply(base, left + (g.width * k * s.scale) / 2, top - s.size / 2);
        along += -w * k - gap * s.dir;
      } else {
        const x0 = along * across;
        const x1 = (along + g.width * k) * across;
        box = boundsOf(base, x0, low * s.size * s.dir, x1, high * s.size * s.dir);
        ink = boundsOf(base, x0, -0.26 * s.size * s.dir, x1, 0.8 * s.size * s.dir);
        core = boundsOf(base, x0, 0, x1, 0.7 * s.size * s.dir);
        middle = apply(base, (x0 + x1) / 2, 0.25 * s.size * s.dir);
        along += g.width * k + gap * s.dir;
      }
      if (g.unicode || g.width) glyphs.push({ text: g.unicode || "", box, core, ink, middle, upright: Math.abs(vertical ? base[2] : base[0]) >= Math.abs(vertical ? base[3] : base[1]) });
    }
    if (vertical) s.y -= along;
    else s.x += along * across;
  };
  const image = (id, matrix, part) => images.push({ id, matrix, part, box: boundsOf(matrix, 0, 0, 1, 1) });
  const pattern = (args) => {
    s.tiled = args?.[0] === "TilingPattern";
  };
  const { fnArray, argsArray } = list;
  for (let i = 0; i < fnArray.length; i++) {
    const a = argsArray[i] || [];
    switch (fnArray[i]) {
      case OPS.save:
      case OPS.beginGroup:
        stack.push({ ...s });
        break;
      case OPS.restore:
      case OPS.endGroup:
      case OPS.paintFormXObjectEnd:
        if (stack.length) s = stack.pop();
        break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ...s });
        if (a[0]) s.ctm = multiply([...a[0]], s.ctm);
        break;
      case OPS.transform:
        s.ctm = multiply(a, s.ctm);
        break;
      case OPS.setGState:
        for (const [key, value] of a[0] || []) {
          if (key === "Font") {
            s.font = fontOf(value[0]);
            s.size = Math.abs(value[1]);
            s.dir = value[1] < 0 ? -1 : 1;
          }
        }
        break;
      case OPS.beginText:
        s.tm = IDENTITY;
        s.x = s.y = s.lineX = s.lineY = 0;
        break;
      case OPS.setCharSpacing:
        s.char = a[0];
        break;
      case OPS.setWordSpacing:
        s.word = a[0];
        break;
      case OPS.setHScale:
        s.scale = a[0] / 100;
        break;
      case OPS.setLeading:
        s.leading = -a[0];
        break;
      case OPS.setTextRise:
        s.rise = a[0];
        break;
      case OPS.setFont:
        s.font = fontOf(a[0]);
        s.size = Math.abs(a[1]);
        s.dir = a[1] < 0 ? -1 : 1;
        break;
      case OPS.moveText:
        move(a[0], a[1]);
        break;
      case OPS.setLeadingMoveText:
        s.leading = a[1];
        move(a[0], a[1]);
        break;
      case OPS.nextLine:
        move(0, s.leading);
        break;
      case OPS.setTextMatrix:
        s.tm = Array.isArray(a[0]) || ArrayBuffer.isView(a[0]) ? [...a[0]] : [...a];
        s.x = s.y = s.lineX = s.lineY = 0;
        break;
      case OPS.showText:
        show(a[0]);
        break;
      case OPS.setFillColorN:
      case OPS.setStrokeColorN:
        pattern(a);
        break;
      case OPS.setFillRGBColor:
      case OPS.setFillTransparent:
        s.tiled = false;
        break;
      case OPS.constructPath: {
        const data = a[1]?.[0];
        const lines = data ? pathLines(s.ctm, data, a[0] !== OPS.stroke) : [];
        if (!lines) odd.add("path");
        else paths.push({ lines, tiled: s.tiled, clip: a[0] === OPS.endPath });
        break;
      }
      case OPS.shadingFill:
        paths.push({ lines: [], shading: a[0] });
        break;
      case OPS.paintImageXObject:
        image(a[0], s.ctm);
        break;
      case OPS.paintInlineImageXObject:
        image(a[0], s.ctm);
        break;
      case OPS.paintImageMaskXObject:
        image(a[0], s.ctm);
        break;
      case OPS.paintImageXObjectRepeat:
        for (let k = 0; k < a[3].length; k += 2) image(a[0], multiply([a[1], 0, 0, a[2], a[3][k], a[3][k + 1]], s.ctm));
        break;
      case OPS.paintImageMaskXObjectRepeat:
        for (let k = 0; k < a[5].length; k += 2) image(a[0], multiply([a[1], a[2] || 0, a[3] || 0, a[4], a[5][k], a[5][k + 1]], s.ctm));
        break;
      case OPS.paintImageMaskXObjectGroup:
        for (const item of a[0]) image(item, multiply([...item.transform], s.ctm));
        break;
      case OPS.paintInlineImageXObjectGroup:
        for (const item of a[1]) image(a[0], multiply([...item.transform], s.ctm), item);
        break;
      case OPS.paintSolidColorImageMask:
        paths.push({ lines: [], solid: boundsOf(s.ctm, 0, 0, 1, 1) });
        break;
      default:
    }
  }
  return { glyphs, images, paths, odd };
}

export async function pageContent(page, OPS) {
  const list = await page.getOperatorList({ annotationMode: 0 });
  const fonts = new Map();
  const fontOf = (id) => {
    if (!fonts.has(id)) fonts.set(id, page.commonObjs.has(id) ? page.commonObjs.get(id) : null);
    return fonts.get(id);
  };
  return { ...readContent(list, OPS, fontOf), list };
}
