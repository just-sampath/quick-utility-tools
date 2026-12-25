import {
  initTheme,
  initPasswordToggles,
  formatBytes,
  createJobRunner,
  createStatus,
  bindDropzone,
  bindWorkspaceDrop,
  moveItem,
  downloadName,
} from "../../assets/js/common.js";
import { sniffFile, MAX_PIXELS } from "../../assets/js/codecs.js";
import { openPdf, drawPdfPage } from "../../assets/js/pdfjs.js";
import { bindZipButton } from "../../assets/js/zip.js";
import { looksLikePdf } from "../../core/pdf/files.js";
import { DECODE_ERRORS, OLD_BROWSER, ZIP_FAILED } from "../../core/image/messages.js";
import {
  fullCorners,
  cloneCorners,
  isDefaultCorners,
  rotateCorners,
  isConvexQuad,
  rotatedDims,
} from "./scan-engine.js";
import { buildScanPdf } from "./scan-pdf.js";

initTheme(document.querySelector(".theme-toggle"));
initPasswordToggles();

const $ = (id) => document.getElementById(id);
const dz = $("dropzone");
const panel = dz.closest(".panel");
const fileInput = $("fileInput");
const cameraInput = $("cameraInput");
const cameraBtn = $("cameraBtn");
const cameraStart = $("cameraStart");
const cameraStartBtn = $("cameraStartBtn");
const unlockForm = $("unlockForm");
const unlockLabel = $("unlockLabel");
const unlockInput = $("unlockInput");
const unlockSkipBtn = $("unlockSkipBtn");
const pageBar = $("pageBar");
const pageCount = $("pageCount");
const addBtn = $("addBtn");
const clearBtn = $("clearBtn");
const pageStrip = $("pageStrip");
const stage = $("stage");
const pageTitle = $("pageTitle");
const movePrevBtn = $("movePrevBtn");
const moveNextBtn = $("moveNextBtn");
const deletePageBtn = $("deletePageBtn");
const previewBar = $("previewBar");
const cornerBar = $("cornerBar");
const compareBtn = $("compareBtn");
const autoCornersBtn = $("autoCornersBtn");
const resetCornersBtn = $("resetCornersBtn");
const stageWrap = $("stageWrap");
const stageCanvas = $("stageCanvas");
const cornerKeys = $("cornerKeys");
const stageHint = $("stageHint");
const options = $("options");
const rotLeftBtn = $("rotLeftBtn");
const rotRightBtn = $("rotRightBtn");
const strengthField = $("strengthField");
const strengthRange = $("strengthRange");
const strengthVal = $("strengthVal");
const strengthReset = $("strengthReset");
const aspectSelect = $("aspectSelect");
const applyAllWrap = $("applyAllWrap");
const applyAllBtn = $("applyAllBtn");
const pdfFields = $("pdfFields");
const pdfPageSelect = $("pdfPageSelect");
const pdfMarginSelect = $("pdfMarginSelect");
const qualityField = $("qualityField");
const qualityRange = $("qualityRange");
const qualityVal = $("qualityVal");
const exportBtn = $("exportBtn");
const stopBtn = $("stopBtn");
const loadBar = $("loadBar");
const loadStopBtn = $("loadStopBtn");
const msgBox = $("msg");
const result = $("result");
const resultTitle = $("resultTitle");
const statPages = $("statPages");
const statSize = $("statSize");
const statFormat = $("statFormat");
const resultNote = $("resultNote");
const downloadBtn = $("downloadBtn");
const zipBtn = $("zipBtn");
const outputGrid = $("outputGrid");

const viewRadios = [...document.querySelectorAll('input[name="viewMode"]')];
const modeRadios = [...document.querySelectorAll('input[name="scanMode"]')];
const formatRadios = [...document.querySelectorAll('input[name="exportFormat"]')];
const cornerBtns = [...cornerKeys.querySelectorAll("button")];

const { showMsg, hideMsg } = createStatus(msgBox);
const worker = createJobRunner("./scan-worker.js", "module");
const ctx = stageCanvas.getContext("2d");

const GUTTER = 20;
const PREVIEW_SIDE = 1100;
const RENDER_SIDE = 1000;
const PDF_EXPORT_DPI = 200;
const PX_TO_PT = 0.75;
const IMAGE_KINDS = new Set(["jpeg", "png", "webp", "heic", "avif", "gif"]);
const MAX_PAGES = 200;
const KEEP_OPEN = 4;
const START_LOOK = { mode: "color", strength: 50 };
const CORNER_NAMES = ["Top left", "Top right", "Bottom right", "Bottom left"];
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const CROP_ICON =
  '<svg class="ds-thumb-crop" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>';

class Stopped extends Error {}
class PageLimit extends Error {}

let pages = [];
let activeId = null;
let nextPageId = 1;
let busy = false;
let stopping = false;
let stopRun = null;
let comparing = false;
let rendering = false;
let renderRun = 0;
let openIds = [];
let dragState = null;
let keyCorner = -1;
let drawRect = { g: GUTTER, imgW: 1, imgH: 1, dpr: 1, cssW: 1, cssH: 1 };
let resultUrls = [];
let outputFiles = [];
let pendingUnlock = null;

const zipCtrl = bindZipButton(
  zipBtn,
  () => downloadName(pages[0]?.baseName || "document", "_scanned", "zip"),
  () => outputFiles,
  () => showMsg("error", ZIP_FAILED),
);

function getViewMode() {
  return viewRadios.find((r) => r.checked)?.value || "preview";
}

function setViewMode(mode) {
  for (const r of viewRadios) r.checked = r.value === mode;
  syncViewBars();
}

function getExportFormat() {
  return formatRadios.find((r) => r.checked)?.value || "pdf";
}

function activePage() {
  return pages.find((p) => p.id === activeId) || null;
}

function shapeKey(page) {
  const c = page.corners.map((pt) => `${pt.x.toFixed(4)},${pt.y.toFixed(4)}`).join(";");
  return `${page.rotation}|${page.aspect}|${c}`;
}

function settingsKey(page, mode = page.mode) {
  return `${shapeKey(page)}|${mode}|${mode === "original" ? 0 : page.strength}`;
}

function sameCorners(a, b) {
  return a.every((p, i) => Math.abs(p.x - b[i].x) < 1e-6 && Math.abs(p.y - b[i].y) < 1e-6);
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  return {
    accent: cs.getPropertyValue("--accent").trim() || "#0f766e",
    surface: cs.getPropertyValue("--bg-subtle").trim() || "#e9eaec",
  };
}

function trackUrl(url) {
  resultUrls.push(url);
  return url;
}

function resetResult() {
  result.hidden = true;
  outputGrid.hidden = true;
  outputGrid.replaceChildren();
  resultNote.hidden = true;
  resultNote.textContent = "";
  zipCtrl.reset();
  for (const url of resultUrls) URL.revokeObjectURL(url);
  resultUrls = [];
  outputFiles = [];
  downloadBtn.href = "#";
}

function releasePdfRef(pdfDoc) {
  if (!pdfDoc) return;
  pdfDoc.refCount--;
  if (pdfDoc.refCount <= 0) {
    pdfDoc.doc.loadingTask.destroy().catch(() => {});
  }
}

function closePage(page) {
  page.source?.close();
  page.source = null;
  page.render = null;
  page.original = null;
}

function freePage(page) {
  closePage(page);
  openIds = openIds.filter((id) => id !== page.id);
  if (page.thumbUrl) URL.revokeObjectURL(page.thumbUrl);
  releasePdfRef(page.pdfDoc);
}

function closeOldPages() {
  openIds = [activeId, ...openIds.filter((id) => id !== activeId)];
  for (const id of openIds.splice(KEEP_OPEN)) {
    const page = pages.find((p) => p.id === id);
    if (page) closePage(page);
  }
}

function canvasFromRgba(rgba, width, height) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  c.getContext("2d", { alpha: false }).putImageData(new ImageData(rgba, width, height), 0, 0);
  return c;
}

function rgbaFromCanvas(canvas) {
  const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
  return new Uint8ClampedArray(data.buffer.slice(0));
}

function setThumb(page, blob) {
  const prev = page.thumbUrl;
  page.thumbUrl = URL.createObjectURL(blob);
  const img = pageStrip.querySelector(`.ds-thumb[data-id="${page.id}"] img`);
  if (img) img.src = page.thumbUrl;
  if (prev) URL.revokeObjectURL(prev);
}

function lockUi(on, stopButton = null) {
  busy = on;
  for (const el of options.children) el.inert = on && !(stopButton === stopBtn && el === stopBtn.parentElement);
  for (const el of [dz, cameraStart, pageBar, pageStrip, stage]) el.inert = on;
  exportBtn.disabled = on || !pages.length;
  stopBtn.hidden = stopButton !== stopBtn;
  loadBar.hidden = stopButton !== loadStopBtn;
  stopBtn.disabled = loadStopBtn.disabled = false;
  if (!on) pumpRenders();
}

function guard(promise) {
  if (stopping) throw new Stopped();
  return Promise.race([promise, new Promise((_, reject) => (stopRun = () => reject(new Stopped())))]);
}

function stopWork() {
  if (!busy || stopping) return;
  stopping = true;
  stopBtn.disabled = loadStopBtn.disabled = true;
  worker.cancel();
  renderRun++;
  rendering = false;
  finishUnlock(null);
  stopRun?.();
}

function syncExportControls() {
  const fmt = getExportFormat();
  pdfFields.hidden = fmt !== "pdf";
  const allBw = pages.length > 0 && pages.every((p) => p.mode === "bw");
  qualityField.hidden = fmt === "png" || (fmt === "pdf" && allBw);
  const n = pages.length;
  if (fmt === "pdf") {
    exportBtn.textContent = n > 1 ? `Create PDF (${n} pages)` : "Create PDF";
  } else {
    const label = fmt.toUpperCase();
    exportBtn.textContent = n > 1 ? `Save ${n} ${label}s` : `Save ${label}`;
  }
  exportBtn.disabled = busy || !n;
}

function syncViewBars() {
  const view = getViewMode();
  previewBar.hidden = view !== "preview";
  cornerBar.hidden = view !== "corners";
  cornerKeys.hidden = view !== "corners";
  stageCanvas.dataset.view = view;
  const page = activePage();
  if (!page) {
    stageHint.textContent = "";
    return;
  }
  if (view === "corners") {
    syncCornerKeys(page);
    stageHint.textContent = "Drag a corner or an edge to frame the page. Hold a corner to zoom in, or press Tab and use the arrow keys.";
  } else if (isDefaultCorners(page.corners)) {
    stageHint.textContent = page.detected
      ? "Using the full page. If this is a photo of paper, open Adjust corners and press Auto-detect."
      : "Using the full page. Switch to Adjust corners if this photo was taken at an angle.";
  } else if (sameCorners(page.corners, page.autoCorners)) {
    stageHint.textContent = "Cropped to the paper's edges. If something is missing, open Adjust corners and press Full image.";
  } else {
    stageHint.textContent = "Showing the flattened and cleaned scan. Switch to Adjust corners to change the crop.";
  }
  compareBtn.disabled = page.mode === "original";
}

function syncPageControls() {
  const page = activePage();
  const has = pages.length > 0;
  dz.hidden = has;
  cameraStart.hidden = has;
  pageBar.hidden = !has;
  pageStrip.hidden = pages.length <= 1;
  stage.hidden = !has;
  options.hidden = !has;
  applyAllWrap.hidden = pages.length <= 1;

  if (!has || !page) {
    syncExportControls();
    return;
  }

  const idx = pages.indexOf(page);
  pageCount.textContent = `${pages.length} page${pages.length === 1 ? "" : "s"}`;
  pageTitle.textContent = pages.length > 1 ? `Page ${idx + 1} of ${pages.length} · ${page.name}` : page.name;
  movePrevBtn.disabled = idx <= 0;
  moveNextBtn.disabled = idx >= pages.length - 1;

  for (const r of modeRadios) r.checked = r.value === page.mode;
  strengthField.hidden = page.mode === "original";
  strengthRange.value = String(page.strength);
  strengthVal.textContent = `${page.strength}%`;
  strengthReset.disabled = page.strength === 50;
  aspectSelect.value = page.aspect;
  autoCornersBtn.disabled = !page.detected;
  resetCornersBtn.disabled = isDefaultCorners(page.corners);

  syncStripItem(page);
  syncViewBars();
  syncExportControls();
}

function syncStripItem(page) {
  const btn = pageStrip.querySelector(`.ds-thumb[data-id="${page.id}"]`);
  if (!btn) return;
  const cropped = !isDefaultCorners(page.corners);
  btn.querySelector(".ds-thumb-crop").toggleAttribute("hidden", !cropped);
  btn.setAttribute("aria-label", `Page ${pages.indexOf(page) + 1}: ${page.name}${cropped ? ", cropped" : ""}`);
}

function renderStrip() {
  pageStrip.replaceChildren();
  pages.forEach((page, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ds-thumb";
    btn.role = "option";
    btn.dataset.id = String(page.id);
    btn.setAttribute("aria-selected", String(page.id === activeId));

    const img = document.createElement("img");
    img.className = "ds-thumb-img";
    img.alt = "";
    if (page.thumbUrl) img.src = page.thumbUrl;

    const num = document.createElement("span");
    num.className = "ds-thumb-num";
    num.innerHTML = CROP_ICON;
    num.append(String(i + 1));

    btn.append(img, num);
    btn.addEventListener("click", () => selectPage(page.id));
    pageStrip.append(btn);
    syncStripItem(page);
  });
}

function selectPage(id) {
  if (!pages.some((p) => p.id === id)) return;
  activeId = id;
  comparing = false;
  dragState = null;
  closeOldPages();
  for (const el of pageStrip.children) {
    const sel = Number(el.dataset.id) === id;
    el.setAttribute("aria-selected", String(sel));
    if (sel) el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  syncPageControls();
  refreshStage();
}

function sizeCanvas(contentW, contentH, gutter) {
  const cs = getComputedStyle(stageWrap);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const availW = Math.max(160, stageWrap.clientWidth - padX);
  const maxH = Math.max(260, Math.min(620, innerHeight * 0.62));
  const maxImgW = Math.max(80, availW - gutter * 2);
  const maxImgH = Math.max(80, maxH - gutter * 2);
  const scale = Math.min(maxImgW / contentW, maxImgH / contentH);
  const imgCssW = Math.max(1, Math.round(contentW * scale));
  const imgCssH = Math.max(1, Math.round(contentH * scale));
  const cssW = imgCssW + gutter * 2;
  const cssH = imgCssH + gutter * 2;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  stageCanvas.width = Math.round(cssW * dpr);
  stageCanvas.height = Math.round(cssH * dpr);
  stageCanvas.style.width = cssW + "px";
  stageCanvas.style.height = cssH + "px";
  drawRect = { g: gutter * dpr, imgW: imgCssW * dpr, imgH: imgCssH * dpr, dpr, cssW, cssH, imgCssW, imgCssH, gutter };
}

function drawRotatedSource(targetCtx, source, rot, x, y, w, h) {
  targetCtx.save();
  targetCtx.translate(x + w / 2, y + h / 2);
  targetCtx.rotate((rot * Math.PI) / 180);
  if (rot === 90 || rot === 270) targetCtx.drawImage(source, -h / 2, -w / 2, h, w);
  else targetCtx.drawImage(source, -w / 2, -h / 2, w, h);
  targetCtx.restore();
}

function drawCornersView(page) {
  const { width: rotW, height: rotH } = rotatedDims(page.previewW, page.previewH, page.rotation);
  sizeCanvas(rotW, rotH, GUTTER);
  const { g, imgW, imgH, dpr } = drawRect;
  const colors = themeColors();

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = colors.surface;
  ctx.fillRect(0, 0, stageCanvas.width, stageCanvas.height);

  ctx.save();
  ctx.beginPath();
  ctx.rect(g, g, imgW, imgH);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  drawRotatedSource(ctx, page.source, page.rotation, g, g, imgW, imgH);

  const pts = page.corners.map((c) => ({ x: g + c.x * imgW, y: g + c.y * imgH }));

  ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
  ctx.beginPath();
  ctx.rect(g, g, imgW, imgH);
  ctx.moveTo(pts[0].x, pts[0].y);
  ctx.lineTo(pts[1].x, pts[1].y);
  ctx.lineTo(pts[2].x, pts[2].y);
  ctx.lineTo(pts[3].x, pts[3].y);
  ctx.closePath();
  ctx.fill("evenodd");
  ctx.restore();

  ctx.lineWidth = Math.max(1, dpr);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
  ctx.beginPath();
  for (let t = 1; t < 3; t++) {
    const f = t / 3;
    ctx.moveTo(pts[0].x + (pts[1].x - pts[0].x) * f, pts[0].y + (pts[1].y - pts[0].y) * f);
    ctx.lineTo(pts[3].x + (pts[2].x - pts[3].x) * f, pts[3].y + (pts[2].y - pts[3].y) * f);
    ctx.moveTo(pts[0].x + (pts[3].x - pts[0].x) * f, pts[0].y + (pts[3].y - pts[0].y) * f);
    ctx.lineTo(pts[1].x + (pts[2].x - pts[1].x) * f, pts[1].y + (pts[2].y - pts[1].y) * f);
  }
  ctx.stroke();

  ctx.lineWidth = 2.5 * dpr;
  ctx.strokeStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  ctx.lineTo(pts[1].x, pts[1].y);
  ctx.lineTo(pts[2].x, pts[2].y);
  ctx.lineTo(pts[3].x, pts[3].y);
  ctx.closePath();
  ctx.stroke();

  ctx.lineWidth = 1.5 * dpr;
  ctx.strokeStyle = colors.accent;
  ctx.stroke();

  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    ctx.beginPath();
    ctx.arc(mx, my, 4.5 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeStyle = colors.accent;
    ctx.stroke();
  }

  for (let i = 0; i < 4; i++) {
    const active = heldCorner() === i;
    const r = (active ? 12 : 9.5) * dpr;
    ctx.beginPath();
    ctx.arc(pts[i].x, pts[i].y, r, 0, Math.PI * 2);
    ctx.fillStyle = active ? colors.accent : "#ffffff";
    ctx.fill();
    ctx.lineWidth = 2.5 * dpr;
    ctx.strokeStyle = active ? "#ffffff" : colors.accent;
    ctx.stroke();
  }

  if (heldCorner() >= 0) drawLoupe(page, page.corners[heldCorner()], colors.accent);
}

function heldCorner() {
  if (dragState) return dragState.type === "corner" ? dragState.index : -1;
  return keyCorner;
}

async function showCorners(page) {
  if (!page.source) {
    try {
      const source = await createImageBitmap(page.preview);
      if (page.source || !pages.includes(page) || !openIds.includes(page.id)) source.close();
      else page.source = source;
    } catch {
      showMsg("error", "Couldn't show this page. Try adding it again.");
      return;
    }
  }
  if (page.source && activePage() === page && getViewMode() === "corners") drawCornersView(page);
}

function drawLoupe(page, normPt, accent) {
  const { g, imgW, imgH, dpr } = drawRect;
  const radius = Math.min(56 * dpr, Math.min(imgW, imgH) * 0.24);
  if (radius < 24 * dpr) return;
  const margin = 12 * dpr;
  const placeRight = normPt.x < 0.5;
  const placeBottom = normPt.y < 0.35;
  const lx = placeRight ? g + imgW - radius - margin : g + radius + margin;
  const ly = placeBottom ? g + imgH - radius - margin : g + radius + margin;
  const zoom = 2.4;

  ctx.save();
  ctx.beginPath();
  ctx.arc(lx, ly, radius, 0, Math.PI * 2);
  ctx.fillStyle = "#111214";
  ctx.fill();
  ctx.clip();

  const px = normPt.x * imgW;
  const py = normPt.y * imgH;
  drawRotatedSource(ctx, page.source, page.rotation, lx - px * zoom, ly - py * zoom, imgW * zoom, imgH * zoom);

  ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
  ctx.lineWidth = 2.5 * dpr;
  ctx.beginPath();
  ctx.moveTo(lx - 12 * dpr, ly);
  ctx.lineTo(lx + 12 * dpr, ly);
  ctx.moveTo(lx, ly - 12 * dpr);
  ctx.lineTo(lx, ly + 12 * dpr);
  ctx.stroke();

  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5 * dpr;
  ctx.beginPath();
  ctx.moveTo(lx - 10 * dpr, ly);
  ctx.lineTo(lx + 10 * dpr, ly);
  ctx.moveTo(lx, ly - 10 * dpr);
  ctx.lineTo(lx, ly + 10 * dpr);
  ctx.stroke();
  ctx.restore();

  ctx.beginPath();
  ctx.arc(lx, ly, radius, 0, Math.PI * 2);
  ctx.lineWidth = 3 * dpr;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.lineWidth = 1.5 * dpr;
  ctx.strokeStyle = accent;
  ctx.stroke();
}

function drawPreviewCanvas(source) {
  sizeCanvas(source.width, source.height, 4);
  const { g, imgW, imgH } = drawRect;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = themeColors().surface;
  ctx.fillRect(0, 0, stageCanvas.width, stageCanvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, g, g, imgW, imgH);
}

function shownRender(page) {
  return comparing ? page.original : page.render;
}

function shownKey(page) {
  return settingsKey(page, comparing ? "original" : page.mode);
}

function nextRender() {
  if (busy) return null;
  const page = activePage();
  if (page && getViewMode() === "preview" && shownRender(page)?.key !== shownKey(page)) {
    return { page, compare: comparing, mode: comparing ? "original" : page.mode, key: shownKey(page), shape: shapeKey(page) };
  }
  const stale = pages.find((p) => p.thumbKey !== settingsKey(p));
  return stale ? { page: stale, thumb: true, mode: stale.mode, key: settingsKey(stale) } : null;
}

function finishRender(job, reply) {
  const { page } = job;
  if (!pages.includes(page)) return;
  if (job.thumb) {
    page.thumbKey = job.key;
    if (reply?.ok) setThumb(page, reply.thumb);
    return;
  }
  const canvas = reply?.ok ? canvasFromRgba(reply.rgba, reply.width, reply.height) : null;
  if (openIds.includes(page.id)) page[job.compare ? "original" : "render"] = { key: job.key, canvas };
  const current =
    page === activePage() &&
    getViewMode() === "preview" &&
    job.compare === comparing &&
    (comparing || job.mode === page.mode) &&
    job.shape === shapeKey(page);
  if (!current) return;
  if (canvas) drawPreviewCanvas(canvas);
  else showMsg("error", "Couldn't update the preview. Try reloading the page.");
}

async function pumpRenders() {
  if (rendering) return;
  rendering = true;
  const run = renderRun;
  try {
    for (let job = nextRender(); job; job = nextRender()) {
      const { page } = job;
      const reply = await worker
        .run({
          action: job.thumb ? "renderThumb" : "renderPreview",
          pageId: page.id,
          preview: page.preview,
          previewWidth: page.previewW,
          previewHeight: page.previewH,
          corners: page.corners,
          rotation: page.rotation,
          aspect: page.aspect,
          mode: job.mode,
          strength: page.strength,
          maxSide: RENDER_SIDE,
        })
        .catch(() => null);
      if (run !== renderRun) return;
      finishRender(job, reply);
    }
  } finally {
    if (run === renderRun) rendering = false;
  }
}

function refreshStage() {
  const page = activePage();
  if (!page) return;
  if (getViewMode() === "corners") {
    if (page.source) drawCornersView(page);
    else showCorners(page);
  } else {
    const shown = shownRender(page);
    if (shown?.canvas && shown.key === shownKey(page)) drawPreviewCanvas(shown.canvas);
  }
  pumpRenders();
}

function moveCorners(page, next) {
  if (!isConvexQuad(next)) return;
  page.corners = next;
  resetResult();
  resetCornersBtn.disabled = isDefaultCorners(next);
  syncStripItem(page);
  syncCornerKeys(page);
  drawCornersView(page);
}

function syncCornerKeys(page) {
  cornerBtns.forEach((btn, i) => {
    const { x, y } = page.corners[i];
    btn.textContent = `${CORNER_NAMES[i]} corner, ${Math.round(x * 100)}% across, ${Math.round(y * 100)}% down`;
  });
}

function pointerNorm(e) {
  const rect = stageCanvas.getBoundingClientRect();
  const x = (e.clientX - rect.left - drawRect.gutter) / Math.max(1, drawRect.imgCssW);
  const y = (e.clientY - rect.top - drawRect.gutter) / Math.max(1, drawRect.imgCssH);
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}

function hitTestCorners(e, page) {
  const rect = stageCanvas.getBoundingClientRect();
  const px = e.clientX - rect.left - drawRect.gutter;
  const py = e.clientY - rect.top - drawRect.gutter;
  const pts = page.corners.map((c) => ({ x: c.x * drawRect.imgCssW, y: c.y * drawRect.imgCssH }));
  const hitR = e.pointerType === "touch" ? 36 : 24;

  let bestCorner = -1;
  let bestDist = hitR;
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(px - pts[i].x, py - pts[i].y);
    if (d < bestDist) {
      bestDist = d;
      bestCorner = i;
    }
  }
  if (bestCorner >= 0) return { type: "corner", index: bestCorner };

  let bestEdge = -1;
  let edgeDist = e.pointerType === "touch" ? 26 : 16;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1) continue;
    const t = Math.min(1, Math.max(0, ((px - a.x) * dx + (py - a.y) * dy) / lenSq));
    const d = Math.hypot(px - (a.x + dx * t), py - (a.y + dy * t));
    if (d < edgeDist) {
      edgeDist = d;
      bestEdge = i;
    }
  }
  if (bestEdge >= 0) {
    return { type: "edge", index: bestEdge, start: pointerNorm(e), origin: cloneCorners(page.corners) };
  }
  return null;
}

stageCanvas.addEventListener("pointerdown", (e) => {
  if (busy || getViewMode() !== "corners") return;
  const page = activePage();
  if (!page?.source) return;
  const hit = hitTestCorners(e, page);
  if (!hit) return;
  e.preventDefault();
  dragState = { ...hit, pointerId: e.pointerId };
  stageCanvas.setPointerCapture(e.pointerId);
  drawCornersView(page);
});

stageCanvas.addEventListener("pointermove", (e) => {
  if (!dragState || e.pointerId !== dragState.pointerId) return;
  const page = activePage();
  if (!page?.source) return;
  e.preventDefault();
  const pt = pointerNorm(e);
  const next = cloneCorners(page.corners);

  if (dragState.type === "corner") {
    next[dragState.index] = pt;
  } else {
    const i = dragState.index;
    const j = (i + 1) % 4;
    const dx = pt.x - dragState.start.x;
    const dy = pt.y - dragState.start.y;
    next[i] = {
      x: Math.min(1, Math.max(0, dragState.origin[i].x + dx)),
      y: Math.min(1, Math.max(0, dragState.origin[i].y + dy)),
    };
    next[j] = {
      x: Math.min(1, Math.max(0, dragState.origin[j].x + dx)),
      y: Math.min(1, Math.max(0, dragState.origin[j].y + dy)),
    };
  }

  moveCorners(page, next);
});

function endCornerDrag(e) {
  if (!dragState || e.pointerId !== dragState.pointerId) return;
  dragState = null;
  refreshStage();
}

cornerBtns.forEach((btn, i) => {
  btn.addEventListener("focus", () => {
    keyCorner = i;
    refreshStage();
  });
  btn.addEventListener("blur", () => {
    keyCorner = -1;
    refreshStage();
  });
  btn.addEventListener("keydown", (e) => {
    const page = activePage();
    const step = ARROWS[e.key];
    if (!step || !page?.source || busy) return;
    e.preventDefault();
    const size = e.shiftKey ? 10 : 1;
    const next = cloneCorners(page.corners);
    next[i] = {
      x: Math.min(1, Math.max(0, next[i].x + (step[0] * size) / drawRect.imgCssW)),
      y: Math.min(1, Math.max(0, next[i].y + (step[1] * size) / drawRect.imgCssH)),
    };
    moveCorners(page, next);
  });
});

stageCanvas.addEventListener("pointerup", endCornerDrag);
stageCanvas.addEventListener("pointercancel", endCornerDrag);

function askPdfPassword(fileName, wrong = false) {
  return new Promise((resolve) => {
    pendingUnlock = resolve;
    unlockLabel.textContent = wrong
      ? `Wrong password for ${fileName}. Try again:`
      : `Enter password to open ${fileName}`;
    unlockInput.value = "";
    unlockForm.hidden = false;
    unlockInput.focus();
  });
}

function finishUnlock(value) {
  if (!pendingUnlock) return;
  const resolve = pendingUnlock;
  pendingUnlock = null;
  unlockForm.hidden = true;
  unlockInput.value = "";
  resolve(value);
}

unlockForm.addEventListener("submit", (e) => {
  e.preventDefault();
  finishUnlock(unlockInput.value);
});

unlockSkipBtn.addEventListener("click", () => finishUnlock(null));

async function openPdfWithPrompt(file) {
  const bytes = new Uint8Array(await guard(file.arrayBuffer()));
  let password = "";
  let wrong = false;
  while (true) {
    try {
      return await guard(openPdf(bytes, password));
    } catch (err) {
      if (err?.code === "needsPassword" || err?.code === "wrongPassword") {
        wrong = err.code === "wrongPassword";
        const entered = await askPdfPassword(file.name, wrong);
        if (entered === null) return null;
        password = entered;
        continue;
      }
      throw err;
    }
  }
}

function addPage(added, pageId, reply, details) {
  const page = {
    id: pageId,
    file: null,
    pdfDoc: null,
    pdfPageNum: 0,
    preview: reply.preview,
    previewW: reply.width,
    previewH: reply.height,
    corners: cloneCorners(reply.corners),
    autoCorners: cloneCorners(reply.found),
    detected: reply.detected,
    rotation: 0,
    aspect: "auto",
    ...START_LOOK,
    thumbUrl: URL.createObjectURL(reply.thumb),
    source: null,
    render: null,
    original: null,
    ...details,
  };
  page.thumbKey = settingsKey(page);
  pages.push(page);
  added.push(page);
}

async function importPdfFile(file, added) {
  showMsg("info", `Opening ${file.name}…`, true);
  const doc = await openPdfWithPrompt(file);
  if (!doc) return;
  const shared = { doc, file, refCount: 0 };
  const total = doc.numPages;
  try {
    for (let p = 1; p <= total; p++) {
      if (pages.length >= MAX_PAGES) throw new PageLimit();
      showMsg("info", `Loading ${file.name} (page ${p} of ${total})…`, true);
      const pdfPage = await guard(doc.getPage(p));
      const base = pdfPage.getViewport({ scale: 1 });
      const scale = Math.min(2, PREVIEW_SIDE / Math.max(base.width, base.height));
      const canvas = await guard(drawPdfPage(pdfPage, pdfPage.getViewport({ scale })));
      pdfPage.cleanup?.();
      const { width, height } = canvas;
      const rgba = rgbaFromCanvas(canvas);
      canvas.width = canvas.height = 0;
      const pageId = nextPageId++;
      const reply = await guard(
        worker.run({ action: "preparePdfPage", pageId, rgba, width, height, look: START_LOOK }, [rgba.buffer]),
      );
      if (!reply.ok) throw new Error(reply.error);
      shared.refCount++;
      addPage(added, pageId, reply, {
        pdfDoc: shared,
        pdfPageNum: p,
        name: total > 1 ? `${file.name} · p. ${p}` : file.name,
        baseName: file.name,
      });
    }
  } finally {
    if (!shared.refCount) doc.loadingTask.destroy().catch(() => {});
  }
}

async function importImageFile(file, added) {
  const pageId = nextPageId++;
  const reply = await guard(
    worker.run({ action: "prepareImage", pageId, file, previewMax: PREVIEW_SIDE, look: START_LOOK }, [], (progress) =>
      showMsg("info", progress, true),
    ),
  );
  if (!reply.ok) throw new Error(reply.error);
  addPage(added, pageId, reply, { file, name: file.name, baseName: file.name });
}

function openFailure(err) {
  if (err?.code === "engine") return "Couldn't load the PDF reader. Check your connection and try again.";
  if (err?.code === "damaged") return "This PDF can't be read. It may be damaged.";
  return DECODE_ERRORS[err?.message] || "Couldn't open this file. It may be damaged, moved or too large for this device.";
}

function failureNote(failures) {
  if (failures.length === 1) return `${failures[0].name}: ${failures[0].reason}`;
  const names = failures.slice(0, 3).map((f) => f.name);
  const more = failures.length - names.length;
  return `Couldn't open ${failures.length} files: ${names.join(", ")}${more ? ` and ${more} more` : ""}.`;
}

async function importFile(file, label, added) {
  if (looksLikePdf(await guard(file.slice(0, 1024).arrayBuffer()))) {
    await importPdfFile(file, added);
    return true;
  }
  const { kind } = await guard(sniffFile(file));
  if (!IMAGE_KINDS.has(kind) && !(kind === null && /^image\/bmp$/i.test(file.type))) return false;
  showMsg("info", `${label}…`, true);
  await importImageFile(file, added);
  return true;
}

async function addFiles(files) {
  if (busy) return;
  if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    showMsg("error", OLD_BROWSER);
    return;
  }
  resetResult();
  hideMsg();
  stopping = false;
  lockUi(true, loadStopBtn);

  const added = [];
  const failures = [];
  let unsupported = 0;
  let full = false;

  for (const [i, file] of files.entries()) {
    if (stopping || full) break;
    try {
      if (pages.length >= MAX_PAGES) throw new PageLimit();
      const label = files.length > 1 ? `Preparing ${file.name} (${i + 1} of ${files.length})` : `Preparing ${file.name}`;
      if (!(await importFile(file, label, added))) unsupported++;
    } catch (err) {
      if (err instanceof PageLimit) full = true;
      else if (!stopping) failures.push({ name: file.name, reason: openFailure(err) });
    }
  }

  stopRun = null;
  hideMsg();
  if (added.length) {
    activeId = added[0].id;
    renderStrip();
  }
  lockUi(false);
  if (added.length) selectPage(activeId);
  else syncPageControls();

  const notes = [];
  if (stopping) notes.push(added.length ? `Stopped. Kept the ${plural(added.length, "page")} already loaded.` : "Stopped.");
  if (full) notes.push(`The scanner holds up to ${MAX_PAGES} pages, so the rest were left out.`);
  const cropped = added.filter((p) => !isDefaultCorners(p.corners)).length;
  if (cropped && added.length > 1) {
    notes.push(`Cropped ${cropped} of ${added.length} pages to the paper's edges. They have a crop mark, and Full image undoes it.`);
  }
  if (unsupported) notes.push(`Skipped ${plural(unsupported, "unsupported file")}. Choose JPG, PNG, WebP, HEIC, AVIF or PDF files.`);
  if (failures.length) notes.push(failureNote(failures));
  if (notes.length) showMsg(failures.length || (unsupported && !added.length) ? "error" : "info", notes.join(" "));
}

function rotateActive(steps) {
  const page = activePage();
  if (!page || busy) return;
  page.rotation = (((page.rotation + steps * 90) % 360) + 360) % 360;
  page.corners = rotateCorners(page.corners, steps);
  page.autoCorners = rotateCorners(page.autoCorners, steps);
  resetResult();
  syncPageControls();
  refreshStage();
}

function updateActiveMode(mode) {
  const page = activePage();
  if (!page || busy) return;
  page.mode = mode;
  resetResult();
  if (getViewMode() === "corners") setViewMode("preview");
  syncPageControls();
  refreshStage();
}

function updateActiveStrength(val) {
  const page = activePage();
  if (!page || busy) return;
  page.strength = val;
  strengthVal.textContent = `${val}%`;
  strengthReset.disabled = val === 50;
  resetResult();
  if (getViewMode() === "corners") setViewMode("preview");
  refreshStage();
}

async function renderPdfPageFull(page) {
  const pdfPage = await page.pdfDoc.doc.getPage(page.pdfPageNum);
  const baseVp = pdfPage.getViewport({ scale: 1 });
  let scale = PDF_EXPORT_DPI / 72;
  const estPixels = baseVp.width * scale * baseVp.height * scale;
  let scaled = false;
  if (estPixels > MAX_PIXELS) {
    scale *= Math.sqrt(MAX_PIXELS / estPixels);
    scaled = true;
  }
  const vp = pdfPage.getViewport({ scale });
  const canvas = await drawPdfPage(pdfPage, vp);
  pdfPage.cleanup?.();
  const rgba = rgbaFromCanvas(canvas);
  const width = canvas.width;
  const height = canvas.height;
  canvas.width = canvas.height = 0;
  return { rgba, width, height, scaled, ptPerPx: 1 / scale };
}

async function runExport() {
  if (busy || !pages.length) return;
  resetResult();
  hideMsg();
  stopping = false;
  lockUi(true, stopBtn);

  const format = getExportFormat();
  const quality = Number(qualityRange.value);
  const pdfPageSize = pdfPageSelect.value;
  const pdfMargin = Number(pdfMarginSelect.value);
  const rendered = [];
  let anyScaled = false;
  let savedSize = 0;

  try {
    for (const [i, page] of pages.entries()) {
      showMsg("info", pages.length > 1 ? `Cleaning page ${i + 1} of ${pages.length}…` : "Cleaning scan…", true);
      const job = {
        action: "processPage",
        file: page.file,
        corners: page.corners,
        rotation: page.rotation,
        aspect: page.aspect,
        mode: page.mode,
        strength: page.strength,
        format,
        quality,
      };
      let ptPerPx = PX_TO_PT;
      if (page.pdfDoc) {
        const full = await guard(renderPdfPageFull(page));
        if (full.scaled) anyScaled = true;
        ptPerPx = full.ptPerPx;
        Object.assign(job, { rgba: full.rgba, width: full.width, height: full.height });
      }
      const reply = await guard(
        worker.run(job, job.rgba ? [job.rgba.buffer] : [], (progress) => showMsg("info", progress, true)),
      );
      if (!reply.ok) throw new Error(DECODE_ERRORS[reply.error] || `Couldn't process page ${i + 1}.`);
      if (reply.scaled) anyScaled = true;
      rendered.push({ ...reply, page, ptPerPx });
    }

    hideMsg();
    if (format === "pdf") {
      const blob = buildScanPdf(rendered, pdfPageSize, pdfMargin);
      const url = trackUrl(URL.createObjectURL(blob));
      const outName = downloadName(pages[0].baseName, "_scanned", "pdf");
      resultTitle.textContent = "PDF scan ready";
      statPages.textContent = String(rendered.length);
      savedSize = blob.size;
      statSize.textContent = formatBytes(savedSize);
      statFormat.textContent = "PDF";
      downloadBtn.href = url;
      downloadBtn.download = outName;
      downloadBtn.textContent = "Download PDF";
      downloadBtn.hidden = false;
      zipBtn.hidden = true;
      outputGrid.hidden = true;
    } else {
      const ext = format;
      const pad = String(rendered.length).length;
      const stem = pages[0].baseName.replace(/\.[^./]+$/, "");
      outputFiles = rendered.map((item, i) => {
        const blob = new Blob([item.bytes], { type: item.type });
        savedSize += blob.size;
        const name =
          rendered.length === 1
            ? downloadName(item.page.baseName, "_scanned", ext)
            : `${stem}_page-${String(i + 1).padStart(pad, "0")}.${ext}`;
        return { name, blob, width: item.width, height: item.height };
      });

      resultTitle.textContent = rendered.length === 1 ? "Scan ready" : `${rendered.length} scans ready`;
      statPages.textContent = String(rendered.length);
      statSize.textContent = formatBytes(savedSize);
      statFormat.textContent = ext.toUpperCase();

      if (outputFiles.length === 1) {
        const only = outputFiles[0];
        downloadBtn.href = trackUrl(URL.createObjectURL(only.blob));
        downloadBtn.download = only.name;
        downloadBtn.textContent = `Download ${ext.toUpperCase()}`;
        downloadBtn.hidden = false;
        zipBtn.hidden = true;
        outputGrid.hidden = true;
      } else {
        downloadBtn.hidden = true;
        zipBtn.hidden = false;
        outputGrid.hidden = false;
        outputGrid.replaceChildren();
        for (let i = 0; i < outputFiles.length; i++) {
          const item = outputFiles[i];
          const url = trackUrl(URL.createObjectURL(item.blob));
          const li = document.createElement("li");
          li.className = "page-card";
          const frame = document.createElement("div");
          frame.className = "page-frame";
          const img = document.createElement("img");
          img.className = "page-img";
          img.src = url;
          img.alt = `Scanned page ${i + 1}`;
          frame.append(img);

          const label = document.createElement("span");
          label.className = "page-label";
          label.textContent = `Page ${i + 1} · ${item.width}×${item.height} · ${formatBytes(item.blob.size)}`;

          const link = document.createElement("a");
          link.className = "btn btn-secondary btn-sm";
          link.href = url;
          link.download = item.name;
          link.textContent = "Download";
          link.setAttribute("aria-label", `Download page ${i + 1}`);

          li.append(frame, label, link);
          outputGrid.append(li);
        }
      }
    }

    const notes = [];
    if (pages.some((p) => p.pdfDoc)) notes.push("PDF pages are saved as pictures, so their text can't be selected or searched.");
    const before = [...new Set(pages.map((p) => p.file || p.pdfDoc.file))].reduce((sum, file) => sum + file.size, 0);
    if (savedSize > before) notes.push(`This is bigger than what you added (${formatBytes(before)} to ${formatBytes(savedSize)}).`);
    if (anyScaled) notes.push("One or more pages were over about 16.7 megapixels and were scaled down to fit the browser limit.");
    resultNote.textContent = notes.join(" ");
    resultNote.hidden = !notes.length;
    result.hidden = false;
    result.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (err) {
    if (stopping) showMsg("info", "Stopped before saving.");
    else showMsg("error", err?.message || "Couldn't finish saving the scan. Try again with fewer pages.");
  } finally {
    stopRun = null;
    lockUi(false);
    syncExportControls();
  }
}

bindDropzone(dz, fileInput, addFiles);
bindWorkspaceDrop(panel, addFiles, () => !busy);

addBtn.addEventListener("click", () => fileInput.click());
for (const btn of [cameraBtn, cameraStartBtn]) btn.addEventListener("click", () => cameraInput.click());
cameraInput.addEventListener("change", () => {
  if (cameraInput.files.length) addFiles([...cameraInput.files]);
  cameraInput.value = "";
});

clearBtn.addEventListener("click", () => {
  if (busy) return;
  for (const p of pages) freePage(p);
  pages = [];
  activeId = null;
  openIds = [];
  renderRun++;
  rendering = false;
  worker.close();
  resetResult();
  hideMsg();
  renderStrip();
  syncPageControls();
});

movePrevBtn.addEventListener("click", () => {
  const page = activePage();
  if (!page || busy || !moveItem(pages, page, -1)) return;
  resetResult();
  renderStrip();
  syncPageControls();
});

moveNextBtn.addEventListener("click", () => {
  const page = activePage();
  if (!page || busy || !moveItem(pages, page, 1)) return;
  resetResult();
  renderStrip();
  syncPageControls();
});

deletePageBtn.addEventListener("click", () => {
  const page = activePage();
  if (!page || busy) return;
  const idx = pages.indexOf(page);
  pages.splice(idx, 1);
  freePage(page);
  resetResult();
  hideMsg();
  if (!pages.length) {
    activeId = null;
    renderStrip();
    syncPageControls();
    return;
  }
  const next = pages[Math.min(idx, pages.length - 1)];
  renderStrip();
  selectPage(next.id);
});

for (const r of viewRadios) {
  r.addEventListener("change", () => {
    comparing = false;
    dragState = null;
    syncViewBars();
    refreshStage();
  });
}

function setCompare(on) {
  const page = activePage();
  if (!page || page.mode === "original" || getViewMode() !== "preview") return;
  if (comparing === on) return;
  comparing = on;
  refreshStage();
}

compareBtn.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  compareBtn.setPointerCapture?.(e.pointerId);
  setCompare(true);
});
compareBtn.addEventListener("pointerup", () => setCompare(false));
compareBtn.addEventListener("pointercancel", () => setCompare(false));
compareBtn.addEventListener("lostpointercapture", () => setCompare(false));
compareBtn.addEventListener("keydown", (e) => {
  if (e.key === " " || e.key === "Enter") setCompare(true);
});
compareBtn.addEventListener("keyup", () => setCompare(false));
compareBtn.addEventListener("blur", () => setCompare(false));

autoCornersBtn.addEventListener("click", () => {
  const page = activePage();
  if (!page || !page.detected || busy) return;
  page.corners = cloneCorners(page.autoCorners);
  resetResult();
  syncPageControls();
  refreshStage();
});

resetCornersBtn.addEventListener("click", () => {
  const page = activePage();
  if (!page || busy) return;
  page.corners = fullCorners();
  resetResult();
  syncPageControls();
  refreshStage();
});

rotLeftBtn.addEventListener("click", () => rotateActive(-1));
rotRightBtn.addEventListener("click", () => rotateActive(1));

for (const r of modeRadios) {
  r.addEventListener("change", () => {
    if (r.checked) updateActiveMode(r.value);
  });
}

strengthRange.addEventListener("input", () => updateActiveStrength(Number(strengthRange.value)));
strengthReset.addEventListener("click", () => {
  strengthRange.value = "50";
  updateActiveStrength(50);
});

aspectSelect.addEventListener("change", () => {
  const page = activePage();
  if (!page || busy) return;
  page.aspect = aspectSelect.value;
  resetResult();
  if (getViewMode() === "corners") setViewMode("preview");
  refreshStage();
});

applyAllBtn.addEventListener("click", () => {
  const cur = activePage();
  if (!cur || busy || pages.length <= 1) return;
  for (const p of pages) {
    if (p === cur) continue;
    p.mode = cur.mode;
    p.strength = cur.strength;
  }
  resetResult();
  syncExportControls();
  pumpRenders();
  showMsg("info", `Applied the ${modeName(cur.mode)} look to all ${pages.length} pages.`);
});

function modeName(mode) {
  if (mode === "color") return "Clean color";
  if (mode === "gray") return "Grayscale";
  if (mode === "bw") return "Black & white";
  return "Original";
}

for (const r of formatRadios) {
  r.addEventListener("change", () => {
    resetResult();
    syncExportControls();
  });
}

pdfPageSelect.addEventListener("change", resetResult);
pdfMarginSelect.addEventListener("change", resetResult);

qualityRange.addEventListener("input", () => {
  qualityVal.textContent = `${qualityRange.value}%`;
  resetResult();
});

exportBtn.addEventListener("click", runExport);

for (const btn of [stopBtn, loadStopBtn]) btn.addEventListener("click", stopWork);

new ResizeObserver(() => {
  if (!stage.hidden && activePage()) refreshStage();
}).observe(stageWrap);

syncPageControls();
