import { fitQuality } from "../../core/image/quality.js";

const TOP_QUALITY = 92;
const MAX_COMMENT = 65533;
const FILLER_NOTE = "Blank filler to reach the form's minimum file size. ";

const be16 = (b, i) => (b[i] << 8) | b[i + 1];

function* segments(b) {
  let pos = 2;
  while (pos + 4 <= b.length && b[pos] === 0xff) {
    const marker = b[pos + 1];
    if (marker === 0xda || marker === 0xd9) return;
    const length = be16(b, pos + 2);
    yield { marker, start: pos, body: pos + 4, end: pos + 2 + length };
    pos += 2 + length;
  }
}

const isJfif = (b, s) => s.marker === 0xe0 && s.end - s.body >= 14 && String.fromCharCode(...b.subarray(s.body, s.body + 4)) === "JFIF";

export function readJpeg(b) {
  const info = { ok: false, width: 0, height: 0, dpi: 0, filler: 0 };
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return info;
  for (const s of segments(b)) {
    if (s.end > b.length) return info;
    if (isJfif(b, s) && b[s.body + 7] === 1) info.dpi = be16(b, s.body + 8);
    if (s.marker === 0xfe) info.filler += s.end - s.start;
    const isFrame = s.marker >= 0xc0 && s.marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(s.marker);
    if (isFrame) {
      info.height = be16(b, s.body + 1);
      info.width = be16(b, s.body + 3);
    }
  }
  info.ok = info.width > 0 && info.height > 0;
  return info;
}

function insertAfterHeader(b, parts) {
  let at = 2;
  for (const s of segments(b)) {
    if (s.marker < 0xe0 || s.marker > 0xef) break;
    at = s.end;
  }
  const out = new Uint8Array(b.length + parts.reduce((n, p) => n + p.length, 0));
  out.set(b.subarray(0, at));
  let pos = at;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(b.subarray(at), pos);
  return out;
}

export function setDpi(b, dpi) {
  if (!dpi) return b;
  for (const s of segments(b)) {
    if (!isJfif(b, s)) continue;
    const out = b.slice();
    out.set([1, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255], s.body + 7);
    return out;
  }
  const jfif = Uint8Array.of(0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255, 0, 0);
  const out = new Uint8Array(b.length + jfif.length);
  out.set(b.subarray(0, 2));
  out.set(jfif, 2);
  out.set(b.subarray(2), 2 + jfif.length);
  return out;
}

export function addFiller(b, size) {
  let left = size - b.length;
  if (left <= 0) return b;
  const parts = [];
  while (left > 0) {
    let take = Math.max(5, Math.min(left, MAX_COMMENT + 2));
    if (left - take > 0 && left - take < 5) take -= 5;
    const part = new Uint8Array(take).fill(0x20);
    part.set([0xff, 0xfe, (take - 2) >> 8, (take - 2) & 255]);
    if (!parts.length) for (let i = 0; i < FILLER_NOTE.length && i + 4 < take; i++) part[i + 4] = FILLER_NOTE.charCodeAt(i);
    parts.push(part);
    left -= take;
  }
  return insertAfterHeader(b, parts);
}

export async function fitRange(encode, { min, max }) {
  let best = await fitQuality(encode, TOP_QUALITY, max);
  if (best.data.length > max) return { ...best, plain: best.data.length, filler: 0, met: false };
  if (best.data.length < min && best.quality === TOP_QUALITY) {
    const higher = await fitQuality(encode, 100, max, TOP_QUALITY, best.data);
    if (higher.data.length > best.data.length) best = higher;
  }
  const plain = best.data.length;
  if (plain >= min) return { ...best, plain, filler: 0, met: true };
  const data = addFiller(best.data, Math.floor(min + Math.min(min * 0.05, (max - min) / 2)));
  return { ...best, data, plain, filler: data.length - plain, met: data.length >= min && data.length <= max };
}

export function checkFile(bytes, rule, limits) {
  const info = readJpeg(bytes);
  const { width, height } = info;
  const within = (side) => side >= rule.minSide && side <= rule.maxSide;
  return {
    info,
    format: info.ok,
    size: bytes.length >= limits.min && bytes.length <= limits.max,
    dimensions: width === rule.width && height === rule.height && (!rule.minSide || (within(width) && within(height))),
  };
}
