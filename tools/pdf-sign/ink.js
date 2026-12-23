export const PAD = { width: 1000, height: 500 };

const round = (v) => String(Math.round(v * 100) / 100 + 0);

function widths(points, base) {
  let last = null;
  return points.map((p, i) => {
    let want = base;
    if (p.pressure) want = base * (0.35 + 1.15 * p.pressure);
    else if (i) {
      const before = points[i - 1];
      const speed = Math.hypot(p.x - before.x, p.y - before.y) / Math.max(1, p.t - before.t);
      want = base * (0.55 + 0.6 / (1 + speed * 0.9));
    }
    last = last === null ? want : last * 0.65 + want * 0.35;
    return last;
  });
}

function curve(from, control, to, w0, w1, base, out) {
  const parts = Math.min(8, Math.max(1, Math.ceil(Math.abs(w1 - w0) / (base * 0.08))));
  const at = (t) => {
    const u = 1 - t;
    return { x: u * u * from.x + 2 * u * t * control.x + t * t * to.x, y: u * u * from.y + 2 * u * t * control.y + t * t * to.y };
  };
  const slope = (t) => ({
    x: 2 * (1 - t) * (control.x - from.x) + 2 * t * (to.x - control.x),
    y: 2 * (1 - t) * (control.y - from.y) + 2 * t * (to.y - control.y),
  });
  for (let i = 0; i < parts; i++) {
    const t0 = i / parts;
    const t1 = (i + 1) / parts;
    const [a, b, da, db] = [at(t0), at(t1), slope(t0), slope(t1)];
    const k = (t1 - t0) / 3;
    out.push({ width: w0 + (w1 - w0) * (t0 + t1) / 2, x0: a.x, y0: a.y, x1: a.x + da.x * k, y1: a.y + da.y * k, x2: b.x - db.x * k, y2: b.y - db.y * k, x3: b.x, y3: b.y });
  }
}

export function strokePieces(points, base) {
  const out = [];
  if (!points.length) return out;
  const w = widths(points, base);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  if (points.length === 1) {
    const { x, y } = points[0];
    return [{ width: base * 1.3, x0: x, y0: y, x1: x, y1: y, x2: x + 0.1, y2: y, x3: x + 0.1, y3: y }];
  }
  let from = points[0];
  let fromW = w[0];
  for (let i = 1; i < points.length; i++) {
    const last = i === points.length - 1;
    const to = last ? points[i] : mid(points[i], points[i + 1]);
    const toW = last ? w[i] : (w[i] + w[i + 1]) / 2;
    curve(from, last ? mid(from, to) : points[i], to, fromW, toW, base, out);
    from = to;
    fromW = toW;
  }
  return out;
}

export function inkBox(pieces) {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const p of pieces) {
    const r = p.width / 2 + 1;
    box.left = Math.min(box.left, p.x0 - r, p.x1 - r, p.x2 - r, p.x3 - r);
    box.right = Math.max(box.right, p.x0 + r, p.x1 + r, p.x2 + r, p.x3 + r);
    box.top = Math.min(box.top, p.y0 - r, p.y1 - r, p.y2 - r, p.y3 - r);
    box.bottom = Math.max(box.bottom, p.y0 + r, p.y1 + r, p.y2 + r, p.y3 + r);
  }
  return { x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top };
}

export function drawInk(ctx, pieces, color, scale, offset = { x: 0, y: 0 }) {
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, -offset.x * scale, -offset.y * scale);
  ctx.strokeStyle = `rgb(${color.join(" ")})`;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const p of pieces) {
    ctx.lineWidth = p.width;
    ctx.beginPath();
    ctx.moveTo(p.x0, p.y0);
    ctx.bezierCurveTo(p.x1, p.y1, p.x2, p.y2, p.x3, p.y3);
    ctx.stroke();
  }
  ctx.restore();
}

export function inkOps(pieces, color, box) {
  const x = (v) => round(v - box.x);
  const y = (v) => round(box.height - (v - box.y));
  let ops = `${color.map((v) => String(Math.round((v / 255) * 1000) / 1000)).join(" ")} RG\n1 J 1 j\n`;
  for (const p of pieces) {
    ops += `${round(p.width)} w ${x(p.x0)} ${y(p.y0)} m ${x(p.x1)} ${y(p.y1)} ${x(p.x2)} ${y(p.y2)} ${x(p.x3)} ${y(p.y3)} c S\n`;
  }
  return ops;
}
