import { decodeImage, sniffImage, capSize, encodeJpeg, encodePng, JobError, MAX_PIXELS } from "../../assets/js/codecs.js";
import { flate } from "../images-to-pdf/pdf-writer.js";
import { detectCorners, estimateOutputSize, warpRgba, enhanceScan, rotatedDims, pack1Bit } from "./scan-engine.js";

const previews = new Map();

async function canvasEncode(rgba, width, height, type, quality) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type, quality });
  canvas.width = canvas.height = 0;
  return new Uint8Array(await blob.arrayBuffer());
}

async function encodeScanJpeg(rgba, width, height, quality, gray) {
  try {
    const buf = await encodeJpeg(new ImageData(rgba, width, height), quality, gray);
    return new Uint8Array(buf);
  } catch {
    return canvasEncode(rgba, width, height, "image/jpeg", quality / 100);
  }
}

async function encodeScanPng(rgba, width, height) {
  try {
    const buf = await encodePng(new ImageData(rgba, width, height), 0);
    return new Uint8Array(buf);
  } catch {
    return canvasEncode(rgba, width, height, "image/png");
  }
}

async function readBitmapRgba(bitmap, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  canvas.width = canvas.height = 0;
  return data;
}

async function handlePrepareImage({ id, pageId, file, previewMax = 1100 }) {
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const { kind } = sniffImage(head);
  const bitmap = await decodeImage(file, kind, (progress) => self.postMessage({ id, progress }));
  const full = capSize(bitmap.width, bitmap.height);
  const scale = Math.min(1, previewMax / Math.max(full.width, full.height));
  const pw = Math.max(16, Math.round(full.width * scale));
  const ph = Math.max(16, Math.round(full.height * scale));
  const previewRgba = await readBitmapRgba(bitmap, pw, ph);
  bitmap.close();

  previews.set(pageId, { rgba: new Uint8ClampedArray(previewRgba), width: pw, height: ph });
  const { corners, detected } = detectCorners(previewRgba, pw, ph);
  self.postMessage(
    {
      id,
      ok: true,
      previewRgba,
      width: pw,
      height: ph,
      fullWidth: full.width,
      fullHeight: full.height,
      scaled: full.capped,
      corners,
      detected,
    },
    [previewRgba.buffer],
  );
}

function handleRegisterPreview({ id, pageId, rgba, width, height, detect }) {
  const pixels = rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba);
  previews.set(pageId, { rgba: pixels, width, height });
  const res = detect ? detectCorners(pixels, width, height) : null;
  self.postMessage({ id, ok: true, corners: res?.corners || null, detected: Boolean(res?.detected) });
}

function handleRenderPreview({ id, pageId, corners, rotation, aspect, mode, strength, maxSide = 1000 }) {
  const cached = previews.get(pageId);
  if (!cached) {
    self.postMessage({ id, ok: false, error: "missingCache" });
    return;
  }
  const rot = rotatedDims(cached.width, cached.height, rotation);
  const outSize = estimateOutputSize(corners, rot.width, rot.height, aspect, 0, maxSide);
  const warped = warpRgba(cached.rgba, cached.width, cached.height, corners, outSize.width, outSize.height, rotation);
  const enhanced = enhanceScan(warped, outSize.width, outSize.height, { mode, strength });
  self.postMessage({ id, ok: true, rgba: enhanced, width: outSize.width, height: outSize.height }, [enhanced.buffer]);
}

async function handleProcessPage({ id, file, rgba, width, height, corners, rotation, aspect, mode, strength, format, quality }) {
  let raw;
  let rawW;
  let rawH;
  let scaled = false;

  if (file) {
    const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
    const { kind } = sniffImage(head);
    const bitmap = await decodeImage(file, kind, (progress) => self.postMessage({ id, progress }));
    const cap = capSize(bitmap.width, bitmap.height);
    rawW = cap.width;
    rawH = cap.height;
    scaled = cap.capped;
    raw = await readBitmapRgba(bitmap, rawW, rawH);
    bitmap.close();
  } else {
    raw = rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba);
    rawW = width;
    rawH = height;
  }

  const rot = rotatedDims(rawW, rawH, rotation);
  const outSize = estimateOutputSize(corners, rot.width, rot.height, aspect, MAX_PIXELS, 0);
  const warped = warpRgba(raw, rawW, rawH, corners, outSize.width, outSize.height, rotation);
  raw = null;
  const enhanced = enhanceScan(warped, outSize.width, outSize.height, { mode, strength });

  if (format === "pdf") {
    if (mode === "bw") {
      const packed = pack1Bit(enhanced, outSize.width, outSize.height);
      const bytes = await flate(packed);
      self.postMessage(
        { id, ok: true, pdfKind: "bw1", bytes, width: outSize.width, height: outSize.height, scaled },
        [bytes.buffer],
      );
      return;
    }
    const gray = mode === "gray";
    const bytes = await encodeScanJpeg(enhanced, outSize.width, outSize.height, quality, gray);
    self.postMessage(
      { id, ok: true, pdfKind: gray ? "grayJpeg" : "rgbJpeg", bytes, width: outSize.width, height: outSize.height, scaled },
      [bytes.buffer],
    );
    return;
  }

  if (format === "png") {
    const bytes = await encodeScanPng(enhanced, outSize.width, outSize.height);
    self.postMessage(
      { id, ok: true, type: "image/png", ext: "png", bytes, width: outSize.width, height: outSize.height, scaled },
      [bytes.buffer],
    );
    return;
  }

  const gray = mode === "gray" || mode === "bw";
  const bytes = await encodeScanJpeg(enhanced, outSize.width, outSize.height, quality, gray);
  self.postMessage(
    { id, ok: true, type: "image/jpeg", ext: "jpg", bytes, width: outSize.width, height: outSize.height, scaled },
    [bytes.buffer],
  );
}

self.onmessage = async (e) => {
  const data = e.data;
  try {
    if (data.action === "prepareImage") await handlePrepareImage(data);
    else if (data.action === "registerPreview") handleRegisterPreview(data);
    else if (data.action === "renderPreview") handleRenderPreview(data);
    else if (data.action === "processPage") await handleProcessPage(data);
    else if (data.action === "dropPage") {
      previews.delete(data.pageId);
      self.postMessage({ id: data.id, ok: true });
    } else if (data.action === "clearCache") {
      previews.clear();
      self.postMessage({ id: data.id, ok: true });
    } else {
      self.postMessage({ id: data.id, ok: false, error: "unknown" });
    }
  } catch (err) {
    self.postMessage({ id: data.id, ok: false, error: err instanceof JobError ? err.code : "crashed" });
  }
};
