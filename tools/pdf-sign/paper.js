const smooth = (grid, cols, rows, pick) => {
  const out = new Float32Array(grid.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const near = [];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx >= 0 && x + dx < cols && y + dy >= 0 && y + dy < rows) near.push(grid[(y + dy) * cols + x + dx]);
        }
      }
      out[y * cols + x] = pick(near);
    }
  }
  return out;
};
const largest = (list) => Math.max(...list);
const average = (list) => list.reduce((a, b) => a + b, 0) / list.length;

function paperColor(rgba, width, height) {
  const cell = Math.max(12, Math.round(Math.max(width, height) / 24));
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const channels = [0, 1, 2].map(() => new Float32Array(cols * rows));
  const hist = new Uint32Array(256);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const x1 = Math.min(width, (cx + 1) * cell);
      const y1 = Math.min(height, (cy + 1) * cell);
      const light = (i) => (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
      hist.fill(0);
      let total = 0;
      for (let y = cy * cell; y < y1; y++) {
        for (let x = cx * cell; x < x1; x++) {
          hist[light((y * width + x) * 4)]++;
          total++;
        }
      }
      let from = 255;
      for (let seen = 0; from > 0 && (seen += hist[from]) < total * 0.4; ) from--;
      const sum = [0, 0, 0];
      let n = 0;
      for (let y = cy * cell; y < y1; y++) {
        for (let x = cx * cell; x < x1; x++) {
          const i = (y * width + x) * 4;
          if (light(i) < from) continue;
          for (let c = 0; c < 3; c++) sum[c] += rgba[i + c];
          n++;
        }
      }
      for (let c = 0; c < 3; c++) channels[c][cy * cols + cx] = Math.max(1, sum[c] / n);
    }
  }
  const maps = channels.map((grid) => smooth(smooth(grid, cols, rows, largest), cols, rows, average));
  return (x, y, out) => {
    const gx = Math.min(cols - 1, Math.max(0, (x + 0.5) / cell - 0.5));
    const gy = Math.min(rows - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const x0 = gx | 0;
    const y0 = gy | 0;
    const x1 = Math.min(cols - 1, x0 + 1);
    const y1 = Math.min(rows - 1, y0 + 1);
    const fx = gx - x0;
    const fy = gy - y0;
    for (let c = 0; c < 3; c++) {
      const m = maps[c];
      out[c] = (m[y0 * cols + x0] * (1 - fx) + m[y0 * cols + x1] * fx) * (1 - fy) + (m[y1 * cols + x0] * (1 - fx) + m[y1 * cols + x1] * fx) * fy;
    }
  };
}

function dropSpecks(alpha, width, height) {
  const label = new Int32Array(alpha.length);
  const stack = new Int32Array(alpha.length);
  const strong = [0];
  for (let start = 0; start < alpha.length; start++) {
    if (label[start] || alpha[start] < 12) continue;
    const id = strong.length;
    strong.push(0);
    let top = 0;
    stack[top++] = start;
    label[start] = id;
    while (top) {
      const at = stack[--top];
      if (alpha[at] > 90) strong[id]++;
      const x = at % width;
      const y = (at / width) | 0;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const next = ny * width + nx;
          if (label[next] || alpha[next] < 12) continue;
          label[next] = id;
          stack[top++] = next;
        }
      }
    }
  }
  const smallest = Math.max(6, strong.reduce((a, b) => Math.max(a, b), 0) * 0.003);
  for (let i = 0; i < alpha.length; i++) if (!label[i] || strong[label[i]] < smallest) alpha[i] = 0;
}

function trim(rgb, alpha, width, height) {
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x] < 26) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  if (right < left) return null;
  left = Math.max(0, left - 2);
  top = Math.max(0, top - 2);
  const w = Math.min(width, right + 3) - left;
  const h = Math.min(height, bottom + 3) - top;
  const out = { width: w, height: h, rgb: new Uint8Array(w * h * 3), alpha: new Uint8Array(w * h) };
  for (let y = 0; y < h; y++) {
    const from = (y + top) * width + left;
    out.alpha.set(alpha.subarray(from, from + w), y * w);
    out.rgb.set(rgb.subarray(from * 3, (from + w) * 3), y * w * 3);
  }
  return out;
}

export function hasClearPixels(rgba) {
  let clear = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 200) clear++;
  return clear > rgba.length / 4 / 50;
}

export function keepPicture(rgba, width, height) {
  const rgb = new Uint8Array(width * height * 3);
  const alpha = new Uint8Array(width * height);
  let solid = true;
  for (let i = 0; i < alpha.length; i++) {
    alpha[i] = rgba[i * 4 + 3];
    if (alpha[i] < 255) solid = false;
    if (alpha[i]) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = rgba[i * 4 + c];
  }
  return solid ? { width, height, rgb, alpha: null } : trim(rgb, alpha, width, height);
}

export function liftInk(rgba, width, height, strength = 50) {
  const count = width * height;
  const paperAt = paperColor(rgba, width, height);
  const paper = [0, 0, 0];
  const dark = new Float32Array(count);
  const flat = new Uint8ClampedArray(count * 3);
  const hist = new Uint32Array(256);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      paperAt(x, y, paper);
      let ratio = 1;
      for (let c = 0; c < 3; c++) {
        const v = rgba[i * 4 + c] / paper[c];
        flat[i * 3 + c] = v * 255;
        if (v < ratio) ratio = v;
      }
      dark[i] = 1 - ratio;
      hist[Math.min(255, (dark[i] * 256) | 0)]++;
    }
  }
  const share = (part, from = 0) => {
    let total = 0;
    for (let i = from; i < 256; i++) total += hist[i];
    let seen = 0;
    for (let i = from; i < 256; i++) if ((seen += hist[i]) >= total * part && hist[i]) return { at: (i + 0.5) / 256, total };
    return { at: 1, total };
  };
  const middle = share(0.5).at;
  const noise = Math.max(0.012, middle - share(0.08).at);
  const cut = Math.min(0.7, Math.max(0.06, middle + noise * 3.2) * 2 ** ((strength - 50) / 25));
  const ink = share(0.75, Math.min(255, Math.ceil((cut + 0.06) * 256)));
  if (ink.total < Math.max(20, count * 0.0002)) return null;
  const full = Math.max(cut + 0.08, cut + (ink.at - cut) * 0.8);
  const alpha = new Uint8Array(count);
  for (let i = 0; i < count; i++) alpha[i] = Math.round(Math.min(1, Math.max(0, (dark[i] - cut) / (full - cut))) * 255);
  dropSpecks(alpha, width, height);
  const mean = [0, 0, 0];
  let solid = 0;
  for (let i = 0; i < count; i++) {
    if (alpha[i] < 230) continue;
    solid++;
    for (let c = 0; c < 3; c++) mean[c] += flat[i * 3 + c];
  }
  if (!solid) return null;
  for (let c = 0; c < 3; c++) mean[c] = Math.round(mean[c] / solid);
  for (let i = 0; i < count; i++) {
    const a = alpha[i] / 255;
    for (let c = 0; c < 3; c++) {
      const at = i * 3 + c;
      flat[at] = a > 0.4 ? (flat[at] - (1 - a) * 255) / a : mean[c];
    }
  }
  return trim(new Uint8Array(flat.buffer), alpha, width, height);
}
