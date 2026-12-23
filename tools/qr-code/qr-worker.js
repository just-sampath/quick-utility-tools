import { sniffFile, decodeImage, capSize, JobError } from "../../assets/js/codecs.js";
import { encodeQr, qrPixels, qrSvg } from "./qr-encode.js";

const ZXING = "https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.9/dist/";
const OPTIONS = { formats: ["QRCode"], textMode: "Plain", tryHarder: true, maxNumberOfSymbols: 20 };

let reader = null;

function loadReader() {
  reader ||= import(ZXING + "es/reader/index.js")
    .then(async (zxing) => {
      await zxing.prepareZXingModule({ overrides: { locateFile: (file) => ZXING + "reader/" + file }, fireImmediately: true });
      return zxing;
    })
    .catch(() => {
      reader = null;
      throw new JobError("engine");
    });
  return reader;
}

async function readPixels(image) {
  const { readBarcodes } = await loadReader();
  const codes = new Map();
  for (const r of await readBarcodes(image, OPTIONS)) {
    if (r.isValid && !codes.has(r.text)) codes.set(r.text, { text: r.text, part: r.sequenceSize > 1 ? [r.sequenceIndex + 1, r.sequenceSize] : null });
  }
  return [...codes.values()];
}

function pixels(source, width, height, background) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  const image = ctx.getImageData(0, 0, width, height);
  canvas.width = canvas.height = 0;
  return image;
}

async function readBitmap(bitmap, seeThrough) {
  const { width, height } = capSize(bitmap.width, bitmap.height);
  try {
    let codes = await readPixels(pixels(bitmap, width, height, "#fff"));
    if (!codes.length && seeThrough) codes = await readPixels(pixels(bitmap, width, height, "#000"));
    return codes;
  } finally {
    bitmap.close();
  }
}

function encode(text, level, mask) {
  try {
    return encodeQr(text, level, mask);
  } catch (err) {
    if (level !== "M") throw err;
    return encodeQr(text, "L", mask);
  }
}

async function make({ text, level, size }) {
  await loadReader();
  for (let turn = 0; turn < 9; turn++) {
    const qr = encode(text, level, turn - 1);
    const { rgba, width } = qrPixels(qr, size);
    const canvas = new OffscreenCanvas(width, width);
    canvas.getContext("2d").putImageData(new ImageData(rgba, width, width), 0, 0);
    const png = await canvas.convertToBlob({ type: "image/png" });
    const codes = await readBitmap(await createImageBitmap(png), false);
    if (codes.length === 1 && codes[0].text === text) return { png, svg: qrSvg(qr), width, modules: qr.size, version: qr.version };
  }
  throw new JobError("unreadable");
}

async function readFile({ file }, progress) {
  const { kind } = await sniffFile(file);
  return { codes: await readBitmap(await decodeImage(file, kind, progress), kind !== "jpeg") };
}

const ACTIONS = {
  make,
  readFile,
  readFrame: async ({ bitmap }) => ({ codes: await readBitmap(bitmap, false) }),
  readImage: async ({ image }) => ({ codes: await readPixels(image) }),
};

self.onmessage = async (e) => {
  const { id, action, ...job } = e.data;
  const progress = (text) => self.postMessage({ id, progress: text });
  try {
    if (!reader) progress("Loading the code reader (first time only)…");
    self.postMessage({ id, ok: true, ...(await ACTIONS[action](job, progress)) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof JobError ? err.code : err instanceof RangeError ? "long" : "decode" });
  }
};
