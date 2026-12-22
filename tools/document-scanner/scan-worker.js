import { decodeImage, sniffImage, capSize, encodeJpeg, encodePng, JobError, MAX_PIXELS } from "../../assets/js/codecs.js";
import { flate } from "../images-to-pdf/pdf-writer.js";
import { detectCorners, estimateOutputSize, fullCorners, warpRgba, enhanceScan, rotatedDims, pack1Bit } from "./scan-engine.js";

const PREVIEW_CACHE = 3;
const THUMB_SIDE = 240;
const previews = new Map();

function cachePreview(pageId, preview) {
  previews.delete(pageId);
  previews.set(pageId, preview);
  if (previews.size > PREVIEW_CACHE) previews.delete(previews.keys().next().value);
}

async function canvasBlob(rgba, width, height, type, quality) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type, quality });
  canvas.width = canvas.height = 0;
  return blob;
}

async function canvasEncode(rgba, width, height, type, quality) {
  return new Uint8Array(await (await canvasBlob(rgba, width, height, type, quality)).arrayBuffer());
}

async function encodeScanJpeg(rgba, width, height, quality, gray) {
  try {
    const buf = await encodeJpeg(new ImageData(rgba, width, height), quality, gray);
    return { bytes: new Uint8Array(buf), gray };
  } catch {
    return { bytes: await canvasEncode(rgba, width, height, "image/jpeg", quality / 100), gray: false };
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

function readBitmapRgba(bitmap, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const data = ctx.getImageData(0, 0, width, height).data;
  canvas.width = canvas.height = 0;
  return data;
}

async function openImage(id, file) {
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  return decodeImage(file, sniffImage(head).kind, (progress) => self.postMessage({ id, progress }));
}

function renderScan({ rgba, width, height }, { corners, rotation, aspect, mode, strength }, maxSide) {
  const rot = rotatedDims(width, height, rotation);
  const size = estimateOutputSize(corners, rot.width, rot.height, aspect, 0, maxSide);
  const warped = warpRgba(rgba, width, height, corners, size.width, size.height, rotation);
  return { rgba: enhanceScan(warped, size.width, size.height, { mode, strength, inPlace: true }), ...size };
}

async function thumbBlob(preview, settings) {
  const thumb = renderScan(preview, settings, THUMB_SIDE);
  return canvasBlob(thumb.rgba, thumb.width, thumb.height, "image/jpeg", 0.8);
}

async function finishPrepare(id, pageId, preview, autoCrop, look) {
  const { corners: found, detected } = detectCorners(preview.rgba, preview.width, preview.height);
  const corners = detected && autoCrop ? found : fullCorners();
  cachePreview(pageId, preview);
  self.postMessage({
    id,
    ok: true,
    preview: await canvasBlob(preview.rgba, preview.width, preview.height, "image/jpeg", 0.92),
    thumb: await thumbBlob(preview, { corners, rotation: 0, aspect: "auto", ...look }),
    width: preview.width,
    height: preview.height,
    corners,
    found,
    detected,
  });
}

async function handlePrepareImage({ id, pageId, file, previewMax, look }) {
  const bitmap = await openImage(id, file);
  const full = capSize(bitmap.width, bitmap.height);
  const scale = Math.min(1, previewMax / Math.max(full.width, full.height));
  const width = Math.max(16, Math.round(full.width * scale));
  const height = Math.max(16, Math.round(full.height * scale));
  const rgba = readBitmapRgba(bitmap, width, height);
  await finishPrepare(id, pageId, { rgba, width, height }, true, look);
}

function handlePreparePdfPage({ id, pageId, rgba, width, height, look }) {
  return finishPrepare(id, pageId, { rgba, width, height }, false, look);
}

async function loadPreview({ pageId, preview, previewWidth: width, previewHeight: height }) {
  let cached = previews.get(pageId);
  if (!cached) cached = { rgba: readBitmapRgba(await createImageBitmap(preview), width, height), width, height };
  cachePreview(pageId, cached);
  return cached;
}

async function handleRenderPreview(data) {
  const scan = renderScan(await loadPreview(data), data, data.maxSide);
  self.postMessage({ id: data.id, ok: true, ...scan }, [scan.rgba.buffer]);
}

async function handleRenderThumb(data) {
  self.postMessage({ id: data.id, ok: true, thumb: await thumbBlob(await loadPreview(data), data) });
}

async function handleProcessPage(data) {
  const { id, corners, rotation, aspect, mode, strength, format, quality } = data;
  let raw = data.rgba;
  let { width: rawW, height: rawH } = data;
  let scaled = false;
  data.rgba = null;
  if (data.file) {
    const bitmap = await openImage(id, data.file);
    const cap = capSize(bitmap.width, bitmap.height);
    rawW = cap.width;
    rawH = cap.height;
    scaled = cap.capped;
    raw = readBitmapRgba(bitmap, rawW, rawH);
  }

  const rot = rotatedDims(rawW, rawH, rotation);
  const { width, height } = estimateOutputSize(corners, rot.width, rot.height, aspect, MAX_PIXELS, 0);
  const warped = warpRgba(raw, rawW, rawH, corners, width, height, rotation);
  raw = null;
  const scan = enhanceScan(warped, width, height, { mode, strength, inPlace: true });

  let reply;
  if (format === "pdf" && mode === "bw") {
    reply = { pdfKind: "bw1", bytes: await flate(pack1Bit(scan, width, height)) };
  } else if (format === "pdf") {
    const { bytes, gray } = await encodeScanJpeg(scan, width, height, quality, mode === "gray");
    reply = { pdfKind: gray ? "grayJpeg" : "rgbJpeg", bytes };
  } else if (format === "png") {
    reply = { type: "image/png", bytes: await encodeScanPng(scan, width, height) };
  } else {
    const { bytes } = await encodeScanJpeg(scan, width, height, quality, mode === "gray" || mode === "bw");
    reply = { type: "image/jpeg", bytes };
  }
  self.postMessage({ id, ok: true, ...reply, width, height, scaled }, [reply.bytes.buffer]);
}

const ACTIONS = {
  prepareImage: handlePrepareImage,
  preparePdfPage: handlePreparePdfPage,
  renderPreview: handleRenderPreview,
  renderThumb: handleRenderThumb,
  processPage: handleProcessPage,
};

self.onmessage = async ({ data }) => {
  try {
    await ACTIONS[data.action](data);
  } catch (err) {
    self.postMessage({ id: data.id, ok: false, error: err instanceof JobError ? err.code : "crashed" });
  }
};
