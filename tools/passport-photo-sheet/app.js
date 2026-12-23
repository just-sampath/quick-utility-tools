import {
  initTheme,
  formatBytes,
  createStatus,
  createJobRunner,
  downloadName,
  bindDropzone,
  bindWorkspaceDrop,
} from "../../assets/js/common.js";
import { DECODE_ERRORS, OLD_BROWSER } from "../../core/image/messages.js";
import { CHECKED_ON, CUSTOM_LIMITS, PHOTO_SIZES, headGuide } from "./sizes.js";
import { MAX_ZOOM, fitView, moveView, pxPerMm, zoomView } from "./framing.js";
import { LINE_GRAY, PAPERS, SHEET_DPI, buildSheetPdf, cutLines, mmToPx, pixelSheet, planSheet, pxPerMmToDpi } from "./sheet.js";
import { setJpegDpi } from "../../assets/js/jpeg-dpi.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const dz = $("dropzone");
const panel = dz.closest(".panel");
const fileInput = $("fileInput");
const stage = $("stage");
const view = $("view");
const canvas = $("canvas");
const ctx = canvas.getContext("2d");
const sheetCanvas = $("sheetCanvas");
const options = $("options");
const sizeSelect = $("sizeSelect");
const customFields = $("customFields");
const customW = $("customW");
const customH = $("customH");
const zoomInput = $("zoomInput");
const angleInput = $("angleInput");
const linesInput = $("linesInput");
const makeBtn = $("makeBtn");
const result = $("result");
const sharpNote = $("sharpNote");
const downloads = [$("jpgBtn"), $("pdfBtn")];
const { showMsg, hideMsg } = createStatus($("msg"));
const runner = createJobRunner("./decode-worker.js", "module");

const PREVIEW_MAX = 1600;
const SHEET_PREVIEW_MAX = 560;
const PDF_DPI = 600;
const JPEG_QUALITY = 0.95;
const EDGE = 24;
const MAX_STEP = 4096;

let file = null;
let img = null;
let preview = null;
let quarter = 0;
let framing = null;
let customSize = { w: 35, h: 45 };
let frameScale = 1;
let frame = 0;
let lastWidth = 0;
let loadToken = 0;
let editVersion = 0;
let urls = [];
const pointers = new Map();

for (const size of PHOTO_SIZES) sizeSelect.add(new Option(`${size.label}, ${size.w} × ${size.h} mm`, size.id));
sizeSelect.add(new Option("Another size", "custom"));

const chosenPreset = () => PHOTO_SIZES.find((s) => s.id === sizeSelect.value) || null;
const photoSize = () => chosenPreset() || customSize;
const paper = () => PAPERS[document.querySelector('input[name="paper"]:checked').value];
const sizeText = ({ w, h }) => `${w} × ${h} mm`;

function makePreview(bitmap) {
  const f = PREVIEW_MAX / Math.max(bitmap.width, bitmap.height);
  if (f >= 1) return bitmap;
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bitmap.width * f));
  c.height = Math.max(1, Math.round(bitmap.height * f));
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(bitmap, 0, 0, c.width, c.height);
  return c;
}

function paintPhoto(g, source, centerX, centerY, scale) {
  const f = scale / pxPerMm(framing, img, photoSize());
  g.save();
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.translate(centerX, centerY);
  g.scale(f, f);
  g.rotate(framing.angle);
  g.drawImage(source, -framing.cx, -framing.cy, img.width, img.height);
  g.restore();
}

function newCanvas(width, height) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

function renderPhoto(width, height, source = img) {
  const photo = photoSize();
  const scale = Math.max(width / photo.w, height / photo.h);
  let step = 1;
  while (pxPerMm(framing, img, photo) / (scale * step) > 2 && Math.max(width, height) * step * 2 <= MAX_STEP) step *= 2;
  let out = newCanvas(width * step, height * step);
  const g = out.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, out.width, out.height);
  paintPhoto(g, source, out.width / 2, out.height / 2, scale * step);
  while (out.width > width) {
    const half = newCanvas(out.width / 2, out.height / 2);
    const h = half.getContext("2d");
    h.imageSmoothingQuality = "high";
    h.drawImage(out, 0, 0, half.width, half.height);
    out.width = out.height = 0;
    out = half;
  }
  return out;
}

function drawSheet(target, sheet, photoCanvas, scale = 1) {
  target.width = Math.round(sheet.pageW * scale);
  target.height = Math.round(sheet.pageH * scale);
  const g = target.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, target.width, target.height);
  g.scale(scale, scale);
  if (linesInput.checked) {
    const level = Math.round(LINE_GRAY * 255);
    g.fillStyle = `rgb(${level}, ${level}, ${level})`;
    const least = 1 / scale;
    for (const l of sheet.lines) g.fillRect(l.x, l.y, Math.max(l.w, least), Math.max(l.h, least));
  }
  for (const c of sheet.cells) g.drawImage(photoCanvas, c.x, c.y, sheet.photo.w, sheet.photo.h);
}

function drawGuide(x, y) {
  const guide = chosenPreset() && headGuide(chosenPreset());
  if (!guide) return;
  const trace = (style, dash) => {
    ctx.beginPath();
    ctx.ellipse(x + guide.x * frameScale, y + guide.y * frameScale, (guide.w / 2) * frameScale, (guide.h / 2) * frameScale, 0, 0, Math.PI * 2);
    ctx.strokeStyle = style;
    ctx.setLineDash(dash);
    ctx.stroke();
  };
  ctx.lineWidth = 1.5;
  trace("rgba(0, 0, 0, 0.55)", []);
  trace("#ffffff", [6, 5]);
  ctx.setLineDash([]);
}

function draw() {
  frame = 0;
  if (!img) return;
  const photo = photoSize();
  const cssW = parseFloat(canvas.style.width);
  const cssH = parseFloat(canvas.style.height);
  const dpr = canvas.width / cssW;
  const w = photo.w * frameScale;
  const h = photo.h * frameScale;
  const x = (cssW - w) / 2;
  const y = (cssH - h) / 2;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  paintPhoto(ctx, preview, cssW / 2, cssH / 2, frameScale);
  ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
  ctx.beginPath();
  ctx.rect(0, 0, cssW, cssH);
  ctx.rect(x, y, w, h);
  ctx.fill("evenodd");
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#ffffff";
  ctx.strokeRect(x, y, w, h);
  drawGuide(x, y);

  const sheet = pixelSheet(planSheet(photo, paper()));
  const scale = SHEET_PREVIEW_MAX / Math.max(sheet.pageW, sheet.pageH);
  const cell = renderPhoto(Math.max(1, Math.round(sheet.photo.w * scale)), Math.max(1, Math.round(sheet.photo.h * scale)), preview);
  drawSheet(sheetCanvas, sheet, cell, scale);
}

function requestDraw() {
  if (!frame) frame = requestAnimationFrame(draw);
}

function layout() {
  if (!img) return;
  const photo = photoSize();
  const cs = getComputedStyle(view);
  const room = view.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const tall = Math.min(440, Math.max(260, innerHeight * 0.55));
  frameScale = Math.min((room - EDGE * 2) / photo.w, (tall - EDGE * 2) / photo.h);
  const cssW = Math.round(photo.w * frameScale + EDGE * 2);
  const cssH = Math.round(photo.h * frameScale + EDGE * 2);
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.width = cssW + "px";
  canvas.style.height = cssH + "px";
  lastWidth = view.clientWidth;
  requestDraw();
}

function syncText() {
  const preset = chosenPreset();
  const photo = photoSize();
  const { count } = planSheet(photo, paper());
  $("countText").textContent = `${count} photo${count === 1 ? "" : "s"} on ${paper().label}`;
  $("countDetail").textContent = `Each one is ${sizeText(photo)}`;
  $("guideNote").hidden = !preset?.head;
  $("sizeRule").textContent = preset ? preset.rule : `Enter the size your form asks for, from ${CUSTOM_LIMITS.min} to ${CUSTOM_LIMITS.max} mm.`;
  $("sizeSource").hidden = !preset;
  if (preset) {
    $("sourceLink").href = preset.url;
    $("sourceLink").textContent = preset.source;
    $("sourceDate").textContent = `, read ${CHECKED_ON}`;
  }
  customFields.hidden = Boolean(preset);
  $("angleValue").textContent = `${angleInput.value}°`;
  if (!img) return;
  zoomInput.value = String(framing.zoom);
  const dpi = pxPerMmToDpi(pxPerMm(framing, img, photo));
  sharpNote.hidden = dpi >= SHEET_DPI;
  sharpNote.textContent = `This will print at about ${dpi} pixels per inch and may look soft. ${framing.zoom > 1.05 ? "Zoom out or use a larger photo." : "Use a larger photo."} ${SHEET_DPI} or more prints sharply.`;
}

function clearResult() {
  editVersion++;
  hideMsg();
  result.hidden = true;
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
  for (const link of downloads) link.removeAttribute("href");
}

function reframe(next) {
  clearResult();
  framing = fitView(next, img, photoSize());
  syncText();
  requestDraw();
}

function resetFraming() {
  quarter = 0;
  angleInput.value = "0";
  reframe({ cx: img.width / 2, cy: img.height / 2, zoom: 1, angle: 0 });
}

const currentAngle = () => ((quarter * 90 + Number(angleInput.value)) * Math.PI) / 180;

function pointerMm(e) {
  const box = canvas.getBoundingClientRect();
  return { x: (e.clientX - box.left - box.width / 2) / frameScale, y: (e.clientY - box.top - box.height / 2) / frameScale };
}

function gesture() {
  const [a, b = a] = pointers.values();
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y) };
}

canvas.addEventListener("pointerdown", (e) => {
  if (!img || options.inert || pointers.size === 2) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, pointerMm(e));
});

canvas.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId) || options.inert) return;
  const before = gesture();
  pointers.set(e.pointerId, pointerMm(e));
  const after = gesture();
  let next = moveView(framing, img, photoSize(), after.x - before.x, after.y - before.y);
  if (before.spread > 0 && after.spread > 0) {
    next = zoomView(next, img, photoSize(), next.zoom * (after.spread / before.spread), after.x, after.y);
  }
  reframe(next);
});

for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, (e) => pointers.delete(e.pointerId));

canvas.addEventListener(
  "wheel",
  (e) => {
    if (!img || options.inert || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const at = pointerMm(e);
    reframe(zoomView(framing, img, photoSize(), framing.zoom * Math.exp(-e.deltaY / 300), at.x, at.y));
  },
  { passive: false },
);

const NUDGE = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

canvas.addEventListener("keydown", (e) => {
  if (!img || options.inert || !NUDGE[e.key]) return;
  e.preventDefault();
  const [dx, dy] = NUDGE[e.key];
  const by = e.shiftKey ? 3 : 0.5;
  reframe(moveView(framing, img, photoSize(), dx * by, dy * by));
});

zoomInput.max = String(MAX_ZOOM);
zoomInput.addEventListener("input", () => reframe(zoomView(framing, img, photoSize(), Number(zoomInput.value))));
angleInput.addEventListener("input", () => reframe({ ...framing, angle: currentAngle() }));
$("rotateBtn").addEventListener("click", () => {
  quarter = (quarter + 1) % 4;
  reframe({ ...framing, angle: currentAngle() });
});
$("resetBtn").addEventListener("click", resetFraming);

function sizeChanged() {
  clearResult();
  if (img) framing = fitView(framing, img, photoSize());
  syncText();
  layout();
}

function customValid() {
  return [customW, customH].every((el) => {
    const v = el.valueAsNumber;
    return Number.isFinite(v) && v >= CUSTOM_LIMITS.min && v <= CUSTOM_LIMITS.max;
  });
}

function customChanged() {
  if (customValid()) customSize = { w: customW.valueAsNumber, h: customH.valueAsNumber };
  sizeChanged();
}

for (const el of [customW, customH]) {
  el.min = String(CUSTOM_LIMITS.min);
  el.max = String(CUSTOM_LIMITS.max);
  el.addEventListener("input", customChanged);
}
sizeSelect.addEventListener("change", sizeChanged);
for (const radio of document.querySelectorAll('input[name="paper"]')) radio.addEventListener("change", sizeChanged);
linesInput.addEventListener("change", () => {
  clearResult();
  requestDraw();
});

function setBusy(on) {
  options.inert = on;
  stage.inert = on;
  makeBtn.disabled = on;
}

async function toJpeg(c) {
  const blob = await new Promise((resolve) => c.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
  if (blob?.type !== "image/jpeg") throw new Error("encode");
  return new Uint8Array(await blob.arrayBuffer());
}

async function makeJpg(plan) {
  const sheet = pixelSheet(plan);
  const cell = renderPhoto(sheet.photo.w, sheet.photo.h);
  const out = document.createElement("canvas");
  drawSheet(out, sheet, cell);
  const bytes = setJpegDpi(await toJpeg(out), SHEET_DPI);
  const text = `${out.width} × ${out.height} px`;
  out.width = out.height = 0;
  return { blob: new Blob([bytes], { type: "image/jpeg" }), text };
}

async function makePdf(plan) {
  const { photo } = plan;
  const dpi = Math.min(PDF_DPI, Math.max(SHEET_DPI, pxPerMmToDpi(pxPerMm(framing, img, photo))));
  const cell = renderPhoto(mmToPx(photo.w, dpi), mmToPx(photo.h, dpi));
  const bytes = setJpegDpi(await toJpeg(cell), dpi);
  return buildSheetPdf(plan, { bytes, width: cell.width, height: cell.height }, linesInput.checked ? cutLines(plan) : []);
}

makeBtn.addEventListener("click", async () => {
  if (!img) return;
  clearResult();
  if (!chosenPreset() && !customValid()) {
    showMsg("error", `Enter a width and height from ${CUSTOM_LIMITS.min} to ${CUSTOM_LIMITS.max} mm.`);
    return;
  }
  const version = editVersion;
  setBusy(true);
  showMsg("info", "Making the sheet…", true);
  try {
    const plan = planSheet(photoSize(), paper());
    const jpg = await makeJpg(plan);
    const pdf = await makePdf(plan);
    if (version !== editVersion) return;
    const suffix = paper() === PAPERS.a4 ? "_sheet_a4" : "_sheet_4x6";
    [[jpg.blob, "jpg"], [pdf, "pdf"]].forEach(([blob, ext], i) => {
      urls[i] = URL.createObjectURL(blob);
      downloads[i].href = urls[i];
      downloads[i].download = downloadName(file.name, suffix, ext);
    });
    $("statCount").textContent = `${plan.count}, each ${sizeText(plan.photo)}`;
    $("statJpg").textContent = `${jpg.text}, ${formatBytes(jpg.blob.size)}`;
    $("statPdf").textContent = formatBytes(pdf.size);
    $("shopNote").textContent = `At a photo shop, ask for ${paper().label} at actual size, with no cropping and no borderless enlargement.`;
    $("measureNote").textContent = `Before you cut, measure one photo with a ruler. It should be ${plan.photo.w} mm wide and ${plan.photo.h} mm tall.`;
    hideMsg();
    result.hidden = false;
    result.scrollIntoView({ block: "nearest", behavior: "smooth" });
  } catch {
    if (version === editVersion) showMsg("error", "Couldn't make the sheet. This device may be short on memory. Close other tabs and try again.");
  } finally {
    setBusy(false);
  }
});

async function loadFile(f) {
  const token = ++loadToken;
  runner.cancel();
  clearResult();
  showMsg("info", "Opening photo…", true);
  let reply;
  try {
    reply = await runner.run({ file: f }, [], (text) => showMsg("info", text, true));
  } catch {
    reply = { error: "crashed" };
  }
  if (token !== loadToken) {
    reply.bitmap?.close();
    return;
  }
  if (!reply.bitmap) {
    showMsg("error", reply.error === "crashed" ? OLD_BROWSER : `${DECODE_ERRORS[reply.error] || DECODE_ERRORS.decode} Try a JPG or PNG copy.`);
    return;
  }
  img?.close();
  img = reply.bitmap;
  preview = makePreview(img);
  file = f;
  $("photoName").textContent = f.name;
  dz.hidden = true;
  stage.hidden = false;
  options.hidden = false;
  resetFraming();
  layout();
}

const pick = ([f]) => loadFile(f);
bindDropzone(dz, fileInput, pick);
bindWorkspaceDrop(panel, pick, () => dz.hidden && !options.inert);
$("newBtn").addEventListener("click", () => fileInput.click());

new ResizeObserver(() => {
  if (img && view.clientWidth !== lastWidth) requestAnimationFrame(layout);
}).observe(view);

syncText();
