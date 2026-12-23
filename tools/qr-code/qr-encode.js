const LEVELS = {
  L: {
    bits: 1,
    check: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    blocks: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  },
  M: {
    bits: 0,
    check: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    blocks: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  },
  Q: {
    bits: 3,
    check: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    blocks: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  },
  H: {
    bits: 2,
    check: [17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    blocks: [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
  },
};

const ALNUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => ((x / 3 | 0) + (y / 2 | 0)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

export const QUIET_ZONE = 4;

const EXP = new Uint8Array(255);
const LOG = new Uint8Array(256);
for (let i = 0, v = 1; i < 255; i++) {
  EXP[i] = v;
  LOG[v] = i;
  v = (v << 1) ^ (v & 0x80 ? 0x11d : 0);
}
const times = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function checkBytes(data, count) {
  let gen = [1];
  for (let i = 0; i < count; i++) {
    const next = new Array(gen.length + 1).fill(0);
    gen.forEach((g, j) => {
      next[j] ^= g;
      next[j + 1] ^= times(g, EXP[i]);
    });
    gen = next;
  }
  const rest = new Uint8Array(data.length + count);
  rest.set(data);
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i];
    if (lead) for (let j = 0; j <= count; j++) rest[i + j] ^= times(gen[j], lead);
  }
  return rest.subarray(data.length);
}

function alignmentCenters(version) {
  if (version === 1) return [];
  const count = (version / 7 | 0) + 2;
  const last = version * 4 + 10;
  const step = version === 32 ? 26 : Math.ceil((last - 6) / (2 * count - 2)) * 2;
  const centers = [6];
  for (let i = count - 2; i >= 0; i--) centers.push(last - i * step);
  return centers;
}

function totalBytes(version) {
  let cells = (16 * version + 128) * version + 64;
  if (version > 1) {
    const n = (version / 7 | 0) + 2;
    cells -= (25 * n - 10) * n - 55;
    if (version > 6) cells -= 36;
  }
  return cells >> 3;
}

const dataBytes = (version, level) => totalBytes(version) - LEVELS[level].check[version - 1] * LEVELS[level].blocks[version - 1];

function pickMode(text) {
  if (/^[0-9]+$/.test(text)) return { id: 1, count: text.length, sizes: [10, 12, 14], bits: 10 * (text.length / 3 | 0) + [0, 4, 7][text.length % 3] };
  if (/^[0-9A-Z $%*+\-./:]+$/.test(text)) return { id: 2, count: text.length, sizes: [9, 11, 13], bits: 11 * (text.length >> 1) + 6 * (text.length % 2) };
  const bytes = new TextEncoder().encode(text);
  return { id: 4, count: bytes.length, sizes: [8, 16, 16], bits: 8 * bytes.length, bytes };
}

const countBits = (mode, version) => mode.sizes[version < 10 ? 0 : version < 27 ? 1 : 2];

function packData(text, mode, version, capacity) {
  const out = new Uint8Array(capacity);
  let pos = 0;
  const put = (value, bits) => {
    for (let i = bits - 1; i >= 0; i--, pos++) if ((value >> i) & 1) out[pos >> 3] |= 0x80 >> (pos & 7);
  };
  put(mode.id, 4);
  put(mode.count, countBits(mode, version));
  if (mode.id === 1) {
    for (let i = 0; i < text.length; i += 3) {
      const part = text.slice(i, i + 3);
      put(Number(part), part.length * 3 + 1);
    }
  } else if (mode.id === 2) {
    for (let i = 0; i < text.length; i += 2) {
      const a = ALNUM.indexOf(text[i]);
      if (i + 1 < text.length) put(a * 45 + ALNUM.indexOf(text[i + 1]), 11);
      else put(a, 6);
    }
  } else {
    for (const b of mode.bytes) put(b, 8);
  }
  pos = Math.min(pos + 4, capacity * 8);
  for (let i = Math.ceil(pos / 8), pad = 0xec; i < capacity; i++, pad ^= 0xec ^ 0x11) out[i] = pad;
  return out;
}

function interleave(data, version, level) {
  const total = totalBytes(version);
  const blockCount = LEVELS[level].blocks[version - 1];
  const checkCount = LEVELS[level].check[version - 1];
  const shortBlocks = blockCount - (total % blockCount);
  const shortLength = (total / blockCount | 0) - checkCount;
  const blocks = [];
  for (let i = 0, at = 0; i < blockCount; i++) {
    const length = shortLength + (i < shortBlocks ? 0 : 1);
    const part = data.subarray(at, at + length);
    blocks.push({ part, check: checkBytes(part, checkCount) });
    at += length;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i <= shortLength; i++) for (const b of blocks) if (i < b.part.length) out[pos++] = b.part[i];
  for (let i = 0; i < checkCount; i++) for (const b of blocks) out[pos++] = b.check[i];
  return out;
}

function remainder(value, poly, bits) {
  let rest = value;
  for (let i = 0; i < bits; i++) rest = (rest << 1) ^ ((rest >> (bits - 1)) * poly);
  return (value << bits) | rest;
}

function drawFormat(grid, size, level, mask) {
  const bits = remainder((LEVELS[level].bits << 3) | mask, 0x537, 10) ^ 0x5412;
  const bit = (i) => (bits >> i) & 1;
  for (let i = 0; i < 8; i++) {
    grid[8 * size + size - 1 - i] = bit(i);
    grid[(i < 6 ? i : i + 1) * size + 8] = bit(i);
  }
  for (let i = 8; i < 15; i++) {
    grid[(size - 15 + i) * size + 8] = bit(i);
    grid[8 * size + (i === 8 ? 7 : 14 - i)] = bit(i);
  }
  grid[(size - 8) * size + 8] = 1;
}

function drawFrame(version) {
  const size = version * 4 + 17;
  const grid = new Uint8Array(size * size);
  const fixed = new Uint8Array(size * size);
  const set = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    grid[y * size + x] = dark ? 1 : 0;
    fixed[y * size + x] = 1;
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let y = -4; y <= 4; y++) {
      for (let x = -4; x <= 4; x++) {
        const ring = Math.max(Math.abs(x), Math.abs(y));
        set(cx + x, cy + y, ring !== 2 && ring !== 4);
      }
    }
  }
  const centers = alignmentCenters(version);
  const last = centers.length - 1;
  centers.forEach((cy, i) => centers.forEach((cx, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  }));
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      set(8, i, 0);
      set(i, 8, 0);
    }
    if (i < 8) {
      set(size - 1 - i, 8, 0);
      set(8, size - 1 - i, 0);
    }
  }
  if (version > 6) {
    const bits = remainder(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = i / 3 | 0;
      set(a, b, (bits >> i) & 1);
      set(b, a, (bits >> i) & 1);
    }
  }
  return { size, grid, fixed };
}

function drawData({ size, grid, fixed }, bytes) {
  let bit = 0;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const y = up ? size - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (fixed[y * size + x]) continue;
        if (bit < bytes.length * 8) grid[y * size + x] = (bytes[bit >> 3] >> (7 - (bit & 7))) & 1;
        bit++;
      }
    }
  }
}

const FINDER_LIKE = [0b10111010000, 0b00001011101];

function penalty(grid, size) {
  let score = 0;
  let dark = 0;
  for (const across of [true, false]) {
    for (let a = 0; a < size; a++) {
      let run = 0;
      let last = -1;
      let window = 0;
      for (let b = 0; b < size; b++) {
        const v = across ? grid[a * size + b] : grid[b * size + a];
        run = v === last ? run + 1 : 1;
        last = v;
        if (run === 5) score += 3;
        else if (run > 5) score++;
        window = ((window << 1) | v) & 0x7ff;
        if (b >= 10 && FINDER_LIKE.includes(window)) score += 40;
        if (across) dark += v;
      }
    }
  }
  for (let y = 1; y < size; y++) {
    for (let x = 1; x < size; x++) {
      const at = y * size + x;
      const sum = grid[at] + grid[at - 1] + grid[at - size] + grid[at - size - 1];
      if (sum === 0 || sum === 4) score += 3;
    }
  }
  return score + 10 * Math.floor(Math.abs((dark * 20) / (size * size) - 10));
}

export function encodeQr(text, level = "M", forcedMask = -1) {
  const mode = pickMode(text);
  const fits = (version, name) => 4 + countBits(mode, version) + mode.bits <= dataBytes(version, name) * 8;
  let version = 1;
  while (version <= 40 && !fits(version, level)) version++;
  if (version > 40) throw new RangeError("too long");
  for (const name of ["M", "Q", "H"]) {
    if ("LMQH".indexOf(name) > "LMQH".indexOf(level) && fits(version, name)) level = name;
  }

  const frame = drawFrame(version);
  const { size, fixed } = frame;
  drawData(frame, interleave(packData(text, mode, version, dataBytes(version, level)), version, level));
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    if (forcedMask >= 0 && mask !== forcedMask) continue;
    const grid = frame.grid.slice();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) if (!fixed[y * size + x] && MASKS[mask](x, y)) grid[y * size + x] ^= 1;
    }
    drawFormat(grid, size, level, mask);
    const score = penalty(grid, size);
    if (!best || score < best.score) best = { grid, mask, score };
  }
  return { size, version, level, mask: best.mask, grid: best.grid };
}

export function qrSvg({ size, grid }) {
  const full = size + QUIET_ZONE * 2;
  let path = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!grid[y * size + x]) continue;
      let end = x + 1;
      while (end < size && grid[y * size + end]) end++;
      path += `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h${end - x}v1h${x - end}z`;
      x = end;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" width="${full * 10}" height="${full * 10}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${full}v${full}H0z"/><path d="${path}"/></svg>\n`;
}

export function qrPixels({ size, grid }, wanted) {
  const full = size + QUIET_ZONE * 2;
  const scale = Math.max(4, Math.ceil(wanted / full));
  const width = full * scale;
  const rgba = new Uint8ClampedArray(width * width * 4).fill(255);
  const words = new Uint32Array(rgba.buffer);
  const black = new Uint32Array(Uint8Array.of(0, 0, 0, 255).buffer)[0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!grid[y * size + x]) continue;
      for (let row = 0; row < scale; row++) {
        const at = ((y + QUIET_ZONE) * scale + row) * width + (x + QUIET_ZONE) * scale;
        words.fill(black, at, at + scale);
      }
    }
  }
  return { rgba, width, height: width, scale };
}
