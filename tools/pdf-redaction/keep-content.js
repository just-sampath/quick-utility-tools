const EDGE = 0.05;
const BUILDS = { m: 2, l: 2, c: 6, v: 4, y: 4, h: 0, re: 4 };
const PAINTS = {
  S: { stroke: true },
  s: { stroke: true, close: true },
  f: { fill: true },
  F: { fill: true },
  "f*": { fill: true, even: true },
  B: { fill: true, stroke: true },
  "B*": { fill: true, stroke: true, even: true },
  b: { fill: true, stroke: true, close: true },
  "b*": { fill: true, stroke: true, close: true, even: true },
  n: {},
};
const SPOKEN = new Set(["/Alt", "/E", "/ActualText"]);

function matMul(a, b) {
  return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
}

function matInverse([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

function matPoint([a, b, c, d, e, f], [x, y]) {
  return [a * x + c * y + e, b * x + d * y + f];
}

function boxThrough(matrix, [x0, y0, x1, y1]) {
  const points = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map((p) => matPoint(matrix, p));
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function boxesTouch(a, b, gap = 0) {
  return a[0] < b[2] - gap && a[2] > b[0] + gap && a[1] < b[3] - gap && a[3] > b[1] + gap;
}

function pdfNumber(value) {
  return String(Math.round(value * 1e4) / 1e4 + 0);
}

function insideSpan([x0, y0], [x1, y1], box) {
  let from = 0;
  let to = 1;
  for (const [p, q] of [[x0 - x1, x0 - box[0]], [x1 - x0, box[2] - x0], [y0 - y1, y0 - box[1]], [y1 - y0, box[3] - y0]]) {
    if (p === 0) {
      if (q <= 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) from = Math.max(from, t);
    else to = Math.min(to, t);
  }
  return to - from > 1e-9 ? [from, to] : null;
}

function curvePoints(p0, p1, p2, p3, scale) {
  const reach = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
  const steps = Math.max(4, Math.min(48, Math.ceil(Math.sqrt(reach * scale) * 1.5)));
  const out = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    out.push([0, 1].map((n) => k[0] * p0[n] + k[1] * p1[n] + k[2] * p2[n] + k[3] * p3[n]));
  }
  return out;
}

function mustCut(points, closed, boxes) {
  const all = closed && points.length > 1 ? [...points, points[0]] : points;
  return boxes.some((box) => {
    const inner = [box[0] + EDGE, box[1] + EDGE, box[2] - EDGE, box[3] - EDGE];
    return all.some((p, i) => {
      if (p[0] > inner[0] && p[0] < inner[2] && p[1] > inner[1] && p[1] < inner[3]) return true;
      if (!i) return false;
      const prev = all[i - 1];
      if (Math.abs(prev[0] - p[0]) < EDGE || Math.abs(prev[1] - p[1]) < EDGE) return false;
      return Boolean(insideSpan(prev, p, inner));
    });
  });
}

function clipSide(points, axis, limit, keepBelow) {
  const out = [];
  const ok = (p) => (keepBelow ? p[axis] <= limit : p[axis] >= limit);
  for (let i = 0; i < points.length; i++) {
    const a = points[(i || points.length) - 1];
    const b = points[i];
    if (ok(a) !== ok(b)) {
      const t = (limit - a[axis]) / (b[axis] - a[axis]);
      const cross = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      cross[axis] = limit;
      out.push(cross);
    }
    if (ok(b)) out.push(b);
  }
  return out;
}

function polygonWithout(points, boxes) {
  let pieces = [points];
  for (const [x0, y0, x1, y1] of boxes) {
    pieces = pieces.flatMap((piece) => {
      const xs = piece.map((p) => p[0]);
      const ys = piece.map((p) => p[1]);
      if (Math.min(...xs) >= x1 || Math.max(...xs) <= x0 || Math.min(...ys) >= y1 || Math.max(...ys) <= y0) return [piece];
      const middle = clipSide(clipSide(piece, 0, x0, false), 0, x1, true);
      return [clipSide(piece, 0, x0, true), clipSide(piece, 0, x1, false), clipSide(middle, 1, y0, true), clipSide(middle, 1, y1, false)].filter((part) => part.length > 2);
    });
  }
  return pieces;
}

function lineWithout(points, boxes) {
  const lines = [];
  let line = null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    let spans = [[0, 1]];
    for (const box of boxes) {
      const cut = insideSpan(a, b, box);
      if (cut) spans = spans.flatMap(([s, e]) => [[s, Math.min(e, cut[0])], [Math.max(s, cut[1]), e]]).filter(([s, e]) => e - s > 1e-9);
    }
    const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    for (const [s, e] of spans) {
      if (line && s === 0) line.push(at(e));
      else lines.push((line = [at(s), at(e)]));
      if (e < 1) line = null;
    }
    if (!spans.length) line = null;
  }
  return lines;
}

function createPath() {
  const parts = [];
  let current = null;
  let at = [0, 0];
  const start = (p) => {
    current = { from: p, ops: [], points: [p], closed: false };
    parts.push(current);
    at = p;
  };
  return {
    parts,
    add(op, n, scale) {
      if (op === "re") {
        const [x, y, w, h] = n;
        start([x, y]);
        current.rect = n;
        current.points = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
        current.closed = true;
        current = null;
        return;
      }
      if (op === "m") {
        start([n[0], n[1]]);
        return;
      }
      if (op === "h") {
        if (current) {
          current.closed = true;
          at = current.from;
          current = null;
        }
        return;
      }
      if (!current) start(at);
      if (op === "l") {
        current.ops.push(["l", ...n]);
        current.points.push((at = [n[0], n[1]]));
        return;
      }
      const [p1, p2, p3] = op === "c" ? [[n[0], n[1]], [n[2], n[3]], [n[4], n[5]]] : op === "v" ? [at, [n[0], n[1]], [n[2], n[3]]] : [[n[0], n[1]], [n[2], n[3]], [n[2], n[3]]];
      current.ops.push(["c", ...p1, ...p2, ...p3]);
      current.points.push(...curvePoints(at, p1, p2, p3, scale));
      at = p3;
    },
  };
}

function asWritten(part, close) {
  const f = pdfNumber;
  if (part.rect) return `${part.rect.map(f).join(" ")} re\n`;
  return `${part.from.map(f).join(" ")} m\n${part.ops.map(([op, ...n]) => `${n.map(f).join(" ")} ${op}\n`).join("")}${part.closed || close ? "h\n" : ""}`;
}

function cutPath(path, how, clip, matrix, boxes) {
  const inverse = matInverse(matrix);
  const user = path.parts.map((part) => part.points.map((p) => matPoint(matrix, p)));
  const cut = user.map((points, i) => mustCut(points, path.parts[i].closed || Boolean(how.fill || how.close || clip), boxes));
  if (!cut.some(Boolean)) return null;
  if (!inverse) return "";
  const local = (points) => points.map((p) => matPoint(inverse, p).map(pdfNumber).join(" "));
  const area = () => path.parts.map((part, i) => (cut[i] ? polygonWithout(user[i], boxes).map((piece) => { const p = local(piece); return `${p[0]} m\n${p.slice(1).map((v) => `${v} l\n`).join("")}h\n`; }).join("") : asWritten(part, true))).join("");
  let out = "";
  if (how.fill) out += `${area()}${how.even ? "f*" : "f"}\n`;
  if (how.stroke) {
    const lines = path.parts.map((part, i) => {
      if (!cut[i]) return asWritten(part, how.close);
      const whole = part.closed || how.close ? [...user[i], user[i][0]] : user[i];
      return lineWithout(whole, boxes).map((line) => { const p = local(line); return `${p[0]} m\n${p.slice(1).map((v) => `${v} l\n`).join("")}`; }).join("");
    }).join("");
    if (lines) out += `${lines}S\n`;
  }
  if (clip) out += `${area() || "0 0 0 0 re\n"}${clip}\nn\n`;
  return out;
}

function stringBytes(token) {
  if (token[0] === 60) return hexBytes(String.fromCharCode(...token.filter((c) => !isSpace(c) && c !== 60 && c !== 62)).replace(/^((?:..)*.)$/, (h) => (h.length % 2 ? h + "0" : h))) || new Uint8Array();
  const out = [];
  for (let i = 1; i < token.length - 1; i++) {
    let c = token[i];
    if (c === 92) {
      c = token[++i];
      if (c >= 48 && c <= 55) {
        let n = c - 48;
        for (let k = 0; k < 2 && token[i + 1] >= 48 && token[i + 1] <= 55; k++) n = n * 8 + token[++i] - 48;
        out.push(n & 255);
        continue;
      }
      if (c === 13 || c === 10) {
        if (c === 13 && token[i + 1] === 10) i++;
        continue;
      }
      out.push({ 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 }[c] ?? c);
      continue;
    }
    out.push(c);
  }
  return Uint8Array.from(out);
}

function stringText(bytes) {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes);
  return pdfText("b:" + [...bytes].map((c) => c.toString(16).padStart(2, "0")).join(""));
}

function editContent(bytes, { matrix = [1, 0, 0, 1, 0, 0], boxes, onDraw = () => null, onMarks = () => null, dropSpoken = () => true }) {
  const pieces = [];
  let from = -1;
  let to = -1;
  let changed = false;
  let failed = false;
  const flush = () => {
    if (from >= 0) pieces.push(bytes.subarray(from, to), NEWLINE);
    from = -1;
  };
  const keep = (start, end, joined) => {
    if (from >= 0 && joined) {
      to = end;
      return;
    }
    flush();
    from = start;
    to = end;
  };
  const write = (text) => {
    flush();
    pieces.push(latin1(text));
    changed = true;
  };
  const used = new Set();
  const stack = [];
  let ctm = matrix;
  let inText = false;
  let path = null;
  let pathOps = [];
  let clip = "";
  let marks = 0;
  let args = [];
  let clean = true;
  let i = 0;
  const textOf = (tok) => String.fromCharCode(...bytes.subarray(tok.start, tok.end));
  const numbers = (count) => {
    const n = args.slice(-count).map((tok) => Number(textOf(tok)));
    return count === 0 ? [] : n.length === count && n.every(Number.isFinite) ? n : null;
  };
  while (i < bytes.length) {
    const before = i;
    while (i < bytes.length && isSpace(bytes[i])) i++;
    const plain = bytes[i] !== 37;
    const tok = nextToken(bytes, i);
    if (!tok) break;
    if (!plain) {
      clean = false;
      changed = true;
      while (i < tok.end && (isSpace(bytes[i]) || bytes[i] === 37)) {
        if (bytes[i] === 37) while (i < bytes.length && bytes[i] !== 10 && bytes[i] !== 13) i++;
        else i++;
      }
    }
    tok.start = i;
    i = tok.end;
    if (tok.kind === "name") used.add(tok.value);
    if (tok.kind !== "word" || tok.value === "true" || tok.value === "false" || tok.value === "null") {
      args.push(tok);
      continue;
    }
    const op = tok.value;
    const start = args.length ? args[0].start : tok.start;
    const say = () => (clean ? null : [...args.map(textOf), op].join(" ") + "\n");
    const pass = () => {
      const text = say();
      if (text === null) keep(start, tok.end, from >= 0 && to <= start && start - to <= 64 && bytes.subarray(to, start).every(isSpace));
      else write(text);
    };
    if (op in BUILDS) {
      const n = numbers(BUILDS[op]);
      if (!path) {
        path = createPath();
        pathOps = [];
      }
      if (n) path.add(op, n, Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])));
      else failed = true;
      pathOps.push({ start, end: tok.end, text: say(), build: true });
    } else if (op === "W" || op === "W*") {
      clip = op;
      pathOps.push({ start, end: tok.end, text: say(), build: true });
    } else if (op in PAINTS) {
      const cut = path && path.parts.length ? cutPath(path, PAINTS[op], clip, ctm, boxes) : null;
      const rest = cut === null ? pathOps : pathOps.filter((o) => !o.build);
      for (const o of rest) {
        if (o.text !== null) write(o.text);
        else keep(o.start, o.end, from >= 0 && bytes.subarray(to, o.start).every(isSpace));
      }
      if (cut === null) pass();
      else write(cut);
      path = null;
      pathOps = [];
      clip = "";
    } else if (path) {
      pathOps.push({ start, end: tok.end, text: say(), build: false });
    } else if (op === "q") {
      stack.push(ctm);
      pass();
    } else if (op === "Q") {
      if (stack.length) {
        ctm = stack.pop();
        pass();
      } else {
        flush();
        changed = true;
      }
    } else if (op === "cm") {
      const n = numbers(6);
      if (n) ctm = matMul(n, ctm);
      else failed = true;
      pass();
    } else if (op === "BT" || op === "ET") {
      inText = op === "BT";
      pass();
    } else if (op === "BI") {
      const id = findKeyword(bytes, i, "ID");
      const end = id ? findRawEI(bytes, id.end + 1) : -1;
      if (end < 0) {
        failed = true;
        break;
      }
      for (let at = i; at < id.end; ) {
        const inner = nextToken(bytes, at);
        if (inner.kind === "name") used.add(inner.value);
        at = inner.end;
      }
      keep(start, end, false);
      i = end;
    } else if (op === "Do" && args.length === 1 && args[0].kind === "name") {
      const name = onDraw(args[0].value, ctm);
      if (name) {
        used.add(name);
        write(`${name} Do\n`);
      } else {
        pass();
      }
    } else if (op === "BDC" || op === "DP") {
      if (op === "BDC") marks++;
      const named = args.length === 2 && args[1].kind === "name" ? onMarks(args[1].value) : null;
      const left = args.filter((tok, k) => {
        const key = tok.kind === "name" ? tok.value : args[k - 1]?.kind === "name" ? args[k - 1].value : "";
        const value = tok.kind === "name" ? args[k + 1] : tok;
        return !(k > 1 && SPOKEN.has(key) && value && (bytes[value.start] === 40 || (bytes[value.start] === 60 && bytes[value.start + 1] !== 60)) && dropSpoken(key, stringText(stringBytes(bytes.subarray(value.start, value.end)))));
      });
      if (named) {
        used.add(named);
        write(`${textOf(args[0])} ${named} ${op}\n`);
      } else if (left.length < args.length) {
        write(`${left.map(textOf).join(" ")} ${op}\n`);
      } else {
        pass();
      }
    } else if (op === "BMC") {
      marks++;
      pass();
    } else if (op === "EMC") {
      if (marks) {
        marks--;
        pass();
      } else {
        flush();
        changed = true;
      }
    } else {
      pass();
    }
    args = [];
    clean = true;
    if (i <= before) break;
  }
  flush();
  const tail = `${inText ? "ET\n" : ""}${"EMC\n".repeat(marks)}${"Q\n".repeat(stack.length)}`;
  if (tail) {
    pieces.push(latin1(tail));
    changed = true;
  }
  return { bytes: concat(pieces), changed, failed, used };
}
