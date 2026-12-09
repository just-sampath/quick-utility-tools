import { encodeJpeg, encodeWebp, decodeImage, capSize, JobError } from "../../assets/js/codecs.js";

const TYPES = { jpeg: ["image/jpeg", "jpg"], webp: ["image/webp", "webp"] };
const TOP_QUALITY = 92;
const FLOOR_QUALITY = 50;
const MIN_SIDE = 16;
const MAX_ROUNDS = 14;

async function encode(format, imageData, quality) {
  try {
    return format === "webp" ? await encodeWebp(imageData, quality) : await encodeJpeg(imageData, quality);
  } catch {
    throw new JobError("engine");
  }
}

function render(bitmap, width, height, format, background) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (format === "jpeg") {
    ctx.fillStyle = background === "black" ? "#000" : "#fff";
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height);
  canvas.width = canvas.height = 0;
  return data;
}

async function bestQuality(format, data, target, low, floor, progress) {
  progress();
  const top = await encode(format, data, TOP_QUALITY);
  if (top.byteLength <= target) return { bytes: top, quality: TOP_QUALITY };
  let lo = floor;
  let hi = TOP_QUALITY;
  let fit = { bytes: low, quality: floor };
  while (hi - lo > 2) {
    const mid = (lo + hi) >> 1;
    progress();
    const out = await encode(format, data, mid);
    if (out.byteLength <= target) {
      lo = mid;
      fit = { bytes: out, quality: mid };
    } else {
      hi = mid;
    }
  }
  return fit;
}

async function fit(file, kind, settings, progress) {
  const target = settings.target;
  const format = settings.format === "same" ? (kind === "webp" ? "webp" : "jpeg") : settings.format;
  const [type, ext] = TYPES[format];
  const sameKept = settings.format === "same" && ["jpeg", "png", "webp"].includes(kind);
  if ((format === kind || sameKept) && file.size <= target) {
    return { bytes: await file.arrayBuffer(), type: file.type || type, ext, kept: true, met: true };
  }
  const bitmap = await decodeImage(file, kind, progress);
  const bw = bitmap.width;
  const bh = bitmap.height;
  const full = capSize(bw, bh);
  let scale = full.width / bw;
  let best = null;
  let tries = 0;
  const step = () => progress(`Finding the best quality… try ${++tries}`);
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const width = Math.max(1, Math.round(bw * scale));
      const height = Math.max(1, Math.round(bh * scale));
      const data = render(bitmap, width, height, format, settings.background);
      const floor = settings.resize ? FLOOR_QUALITY : 1;
      step();
      const low = await encode(format, data, floor);
      if (!best || low.byteLength < best.bytes.byteLength) best = { bytes: low, quality: floor, width, height };
      if (low.byteLength <= target) {
        const r = await bestQuality(format, data, target, low, floor, step);
        return { ...r, type, ext, width, height, met: true, resized: width !== bw || height !== bh, capped: full.capped && width === full.width };
      }
      if (!settings.resize || Math.min(width, height) <= MIN_SIDE) break;
      scale *= Math.min(0.9, Math.max(0.25, Math.sqrt(target / low.byteLength) * 0.95));
      scale = Math.max(scale, Math.min(1, MIN_SIDE / Math.min(bw, bh)));
    }
  } finally {
    bitmap.close();
  }
  return { ...best, type, ext, met: false, resized: best.width !== bw || best.height !== bh, capped: full.capped && best.width === full.width };
}

self.onmessage = async (e) => {
  const { id, file, kind, settings } = e.data;
  try {
    const result = await fit(file, kind, settings, (progress) => self.postMessage({ id, progress }));
    self.postMessage({ id, ok: true, ...result }, [result.bytes]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof JobError ? err.code : "decode" });
  }
};
