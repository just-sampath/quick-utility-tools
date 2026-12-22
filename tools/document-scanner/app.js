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
import { sniffFile, capSize, MAX_PIXELS } from "../../assets/js/codecs.js";
import { openPdf, drawPdfPage } from "../../assets/js/pdfjs.js";
import { bindZipButton } from "../../assets/js/zip.js";
import { looksLikePdf } from "../../core/pdf/files.js";
import { DECODE_ERRORS, OLD_BROWSER, ZIP_FAILED } from "../../core/image/messages.js";
import { createPdf } from "../images-to-pdf/pdf-writer.js";
import {
  fullCorners,
  cloneCorners,
  isDefaultCorners,
  rotateCorners,
  isConvexQuad,
  rotatedDims,
} from "./scan-engine.js";

initTheme(document.querySelector(".theme-toggle"));
initPasswordToggles();

const $ = (id) => document.getElementById(id);
const dz = $("dropzone");
const panel = dz.closest(".panel");
const fileInput = $("fileInput");
const cameraInput = $("cameraInput");
const cameraBtn = $("cameraBtn");
const unlockForm = $("unlockForm");
const unlockLabel = $("unlockLabel");
const unlockInput = $("unlockInput");
const unlockBtn = $("unlockBtn");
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

const { showMsg, hideMsg } = createStatus(msgBox);
const worker = createJobRunner("./scan-worker.js", "module");
const ctx = stageCanvas.getContext("2d");

const GUTTER = 20;
const PDF_PREVIEW_MAX = 1100;
const PDF_EXPORT_DPI = 200;
const PDF_PAGES = { a4: [595.28, 841.89], letter: [612, 792] };
const IMAGE_KINDS = new Set(["jpeg", "png", "webp", "heic", "avif", "gif"]);

let pages = [];
let activeId = null;
let nextPageId = 1;
let busy = false;
let stopping = false;
let comparing = false;
let previewToken = 0;
let dragState = null;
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

function pageSettingsKey(page, mode = page.mode, strength = page.strength) {
  const c = page.corners.map((pt) => `${pt.x.toFixed(4)},${pt.y.toFixed(4)}`).join(";");
  return `${page.rotation}|${page.aspect}|${mode}|${strength}|${c}`;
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

function freePage(page) {
  if (page.thumbUrl) URL.revokeObjectURL(page.thumbUrl);
  releasePdfRef(page.pdfDoc);
  worker.run({ action: "dropPage", pageId: page.id }).catch(() => {});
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

function makeThumbUrl(canvas) {
  return new Promise((resolve) => {
    const scale = Math.min(1, 160 / Math.max(canvas.width, canvas.height));
    const tw = Math.max(16, Math.round(canvas.width * scale));
    const th = Math.max(16, Math.round(canvas.height * scale));
    const t = document.createElement("canvas");
    t.width = tw;
    t.height = th;
    const tctx = t.getContext("2d", { alpha: false });
    tctx.fillStyle = "#fff";
    tctx.fillRect(0, 0, tw, th);
    tctx.drawImage(canvas, 0, 0, tw, th);
    t.toBlob((blob) => {
      t.width = t.height = 0;
      resolve(blob ? URL.createObjectURL(blob) : null);
    }, "image/jpeg", 0.78);
  });
}

async function updateThumb(page, sourceCanvas) {
  const nextUrl = await makeThumbUrl(sourceCanvas);
  if (!nextUrl) return;
  if (!pages.includes(page)) {
    URL.revokeObjectURL(nextUrl);
    return;
  }
  const prev = page.thumbUrl;
  page.thumbUrl = nextUrl;
  const img = pageStrip.querySelector(`.ds-thumb[data-id="${page.id}"] img`);
  if (img) img.src = nextUrl;
  if (prev) URL.revokeObjectURL(prev);
}

function lockUi(on, allowStop = false) {
  busy = on;
  for (const el of options.children) {
    if (allowStop && el === stopBtn.parentElement) continue;
    el.inert = on;
  }
  pageBar.inert = on;
  pageStrip.inert = on;
  stage.inert = on;
  exportBtn.disabled = on || !pages.length;
  stopBtn.hidden = !(on && allowStop);
  stopBtn.disabled = false;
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
  const page = activePage();
  if (!page) {
    stageHint.textContent = "";
    return;
  }
  if (view === "corners") {
    stageHint.textContent = "Drag the four corner handles or any edge to frame the page. Hold a corner to zoom in.";
  } else if (page.detected && !isDefaultCorners(page.corners)) {
    stageHint.textContent = "Page corners were detected automatically. Switch to Adjust corners to fine-tune them.";
  } else if (isDefaultCorners(page.corners)) {
    stageHint.textContent = "Using the full page. Switch to Adjust corners if this photo was taken at an angle.";
  } else {
    stageHint.textContent = "Showing flattened and cleaned scan. Switch to Adjust corners to tweak the crop.";
  }
  compareBtn.disabled = page.mode === "original";
}

function syncPageControls() {
  const page = activePage();
  const has = pages.length > 0;
  dz.hidden = has;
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

  syncViewBars();
  syncExportControls();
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
    btn.setAttribute("aria-label", `Page ${i + 1}: ${page.name}`);

    const img = document.createElement("img");
    img.className = "ds-thumb-img";
    img.alt = "";
    if (page.thumbUrl) img.src = page.thumbUrl;

    const num = document.createElement("span");
    num.className = "ds-thumb-num";
    num.textContent = String(i + 1);

    btn.append(img, num);
    btn.addEventListener("click", () => selectPage(page.id));
    pageStrip.append(btn);
  });
}

function selectPage(id) {
  if (!pages.some((p) => p.id === id)) return;
  activeId = id;
  comparing = false;
  dragState = null;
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
  drawRotatedSource(ctx, page.previewCanvas, page.rotation, g, g, imgW, imgH);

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
    const active = dragState?.type === "corner" && dragState.index === i;
    const r = (active ? 12 : 9.5) * dpr;
    ctx.beginPath();
    ctx.arc(pts[i].x, pts[i].y, r, 0, Math.PI * 2);
    ctx.fillStyle = active ? colors.accent : "#ffffff";
    ctx.fill();
    ctx.lineWidth = 2.5 * dpr;
    ctx.strokeStyle = active ? "#ffffff" : colors.accent;
    ctx.stroke();
  }

  if (dragState?.type === "corner") {
    drawLoupe(page, page.corners[dragState.index], colors.accent);
  }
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
  drawRotatedSource(ctx, page.previewCanvas, page.rotation, lx - px * zoom, ly - py * zoom, imgW * zoom, imgH * zoom);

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

async function runWorkerPreview(page, mode, strength) {
  let reply = await worker.run({
    action: "renderPreview",
    pageId: page.id,
    corners: page.corners,
    rotation: page.rotation,
    aspect: page.aspect,
    mode,
    strength,
    maxSide: 1000,
  });
  if (!reply.ok && reply.error === "missingCache") {
    const rgba = rgbaFromCanvas(page.previewCanvas);
    await worker.run(
      { action: "registerPreview", pageId: page.id, rgba, width: page.previewW, height: page.previewH, detect: false },
      [rgba.buffer],
    );
    reply = await worker.run({
      action: "renderPreview",
      pageId: page.id,
      corners: page.corners,
      rotation: page.rotation,
      aspect: page.aspect,
      mode,
      strength,
      maxSide: 1000,
    });
  }
  return reply;
}

async function refreshStage() {
  const page = activePage();
  if (!page) return;
  if (getViewMode() === "corners") {
    drawCornersView(page);
    return;
  }

  const showMode = comparing ? "original" : page.mode;
  const key = pageSettingsKey(page, showMode, page.strength);
  const cached = comparing ? page.compareCanvas : page.enhancedCanvas;
  const cachedKey = comparing ? page.compareKey : page.enhancedKey;
  if (cached && cachedKey === key) {
    drawPreviewCanvas(cached);
    return;
  }

  const token = ++previewToken;
  try {
    const reply = await runWorkerPreview(page, showMode, page.strength);
    if (!reply.ok || token !== previewToken || activePage() !== page) return;
    const outCanvas = canvasFromRgba(reply.rgba, reply.width, reply.height);
    if (comparing) {
      page.compareCanvas = outCanvas;
      page.compareKey = key;
    } else {
      page.enhancedCanvas = outCanvas;
      page.enhancedKey = key;
      updateThumb(page, outCanvas);
    }
    if (getViewMode() === "preview") drawPreviewCanvas(outCanvas);
  } catch {
    if (token === previewToken && activePage() === page) {
      showMsg("error", "Couldn't update the preview. Try refreshing the page.");
    }
  }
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
  if (!page) return;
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
  if (!page) return;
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

  if (isConvexQuad(next)) {
    page.corners = next;
    page.enhancedKey = "";
    page.compareKey = "";
    resetResult();
    resetCornersBtn.disabled = isDefaultCorners(page.corners);
    drawCornersView(page);
  }
});

function endCornerDrag(e) {
  if (!dragState || (e && e.pointerId !== dragState.pointerId)) return;
  const page = activePage();
  dragState = null;
  if (page && getViewMode() === "corners") {
    drawCornersView(page);
    runWorkerPreview(page, page.mode, page.strength)
      .then((reply) => {
        if (!reply.ok || !pages.includes(page)) return;
        const c = canvasFromRgba(reply.rgba, reply.width, reply.height);
        page.enhancedCanvas = c;
        page.enhancedKey = pageSettingsKey(page);
        updateThumb(page, c);
      })
      .catch(() => {});
  }
}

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
  const bytes = new Uint8Array(await file.arrayBuffer());
  let password = "";
  let wrong = false;
  while (true) {
    try {
      const doc = await openPdf(bytes, password);
      return { doc, bytes };
    } catch (err) {
      if (err?.code === "needsPassword" || err?.code === "wrongPassword") {
        wrong = err.code === "wrongPassword";
        const entered = await askPdfPassword(file.name, wrong);
        if (entered === null) return { skippedPassword: true };
        password = entered;
        continue;
      }
      throw err;
    }
  }
}

async function importPdfFile(file, added) {
  showMsg("info", `Opening ${file.name}…`, true);
  const opened = await openPdfWithPrompt(file);
  if (opened.skippedPassword) return { skipped: true };
  const { doc } = opened;
  const shared = { doc, name: file.name, refCount: 0 };
  const total = doc.numPages;

  for (let p = 1; p <= total; p++) {
    showMsg("info", `Loading ${file.name} (page ${p} of ${total})…`, true);
    const pdfPage = await doc.getPage(p);
    const baseVp = pdfPage.getViewport({ scale: 1 });
    const scale = Math.min(2, PDF_PREVIEW_MAX / Math.max(baseVp.width, baseVp.height));
    const vp = pdfPage.getViewport({ scale });
    const canvas = await drawPdfPage(pdfPage, vp);
    pdfPage.cleanup?.();

    const pageId = nextPageId++;
    const rgba = rgbaFromCanvas(canvas);
    const reply = await worker.run(
      { action: "registerPreview", pageId, rgba, width: canvas.width, height: canvas.height, detect: true },
      [rgba.buffer],
    );
    const corners = reply.ok && reply.corners ? reply.corners : fullCorners();
    const detected = Boolean(reply.ok && reply.detected);
    const fullVp = pdfPage.getViewport({ scale: PDF_EXPORT_DPI / 72 });
    const capped = capSize(Math.round(fullVp.width), Math.round(fullVp.height));

    shared.refCount++;
    const page = {
      id: pageId,
      kind: "pdf",
      file: null,
      pdfDoc: shared,
      pdfPageNum: p,
      name: total > 1 ? `${file.name} · p. ${p}` : file.name,
      baseName: file.name,
      previewCanvas: canvas,
      previewW: canvas.width,
      previewH: canvas.height,
      fullW: capped.width,
      fullH: capped.height,
      scaled: capped.capped,
      corners: cloneCorners(corners),
      autoCorners: cloneCorners(corners),
      detected,
      rotation: 0,
      aspect: "auto",
      mode: "color",
      strength: 50,
      thumbUrl: await makeThumbUrl(canvas),
      enhancedCanvas: null,
      enhancedKey: "",
      compareCanvas: null,
      compareKey: "",
    };
    pages.push(page);
    added.push(page);
  }
  if (shared.refCount === 0) doc.loadingTask.destroy().catch(() => {});
  return { skipped: false };
}

async function importImageFile(file, added) {
  const pageId = nextPageId++;
  const reply = await worker.run(
    { action: "prepareImage", pageId, file, previewMax: 1100 },
    [],
    (progress) => showMsg("info", progress, true),
  );
  if (!reply.ok) throw new Error(reply.error || "decode");

  const canvas = canvasFromRgba(reply.previewRgba, reply.width, reply.height);
  const corners = reply.corners || fullCorners();
  const page = {
    id: pageId,
    kind: "image",
    file,
    pdfDoc: null,
    pdfPageNum: 0,
    name: file.name,
    baseName: file.name,
    previewCanvas: canvas,
    previewW: reply.width,
    previewH: reply.height,
    fullW: reply.fullWidth,
    fullH: reply.fullHeight,
    scaled: Boolean(reply.scaled),
    corners: cloneCorners(corners),
    autoCorners: cloneCorners(corners),
    detected: Boolean(reply.detected),
    rotation: 0,
    aspect: "auto",
    mode: "color",
    strength: 50,
    thumbUrl: await makeThumbUrl(canvas),
    enhancedCanvas: null,
    enhancedKey: "",
    compareCanvas: null,
    compareKey: "",
  };
  pages.push(page);
  added.push(page);
}

async function addFiles(fileList) {
  if (busy) return;
  if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    showMsg("error", OLD_BROWSER);
    return;
  }
  resetResult();
  hideMsg();
  lockUi(true, false);

  const added = [];
  let unsupported = 0;
  const failures = [];

  try {
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (await looksLikePdf(file)) {
        try {
          await importPdfFile(file, added);
        } catch (err) {
          const code = err?.code;
          failures.push(
            code === "engine"
              ? "Couldn't load the PDF reader. Check your connection and try again."
              : `Couldn't read ${file.name}. It may be damaged.`,
          );
        }
        continue;
      }

      const info = await sniffFile(file);
      const isBmp = !info.kind && /^image\/bmp$/i.test(file.type || "");
      if (!IMAGE_KINDS.has(info.kind) && !isBmp) {
        unsupported++;
        continue;
      }

      showMsg("info", fileList.length > 1 ? `Preparing ${file.name} (${i + 1} of ${fileList.length})…` : `Preparing ${file.name}…`, true);
      try {
        await importImageFile(file, added);
      } catch (err) {
        const msg = DECODE_ERRORS[err.message] || `Couldn't read ${file.name}.`;
        failures.push(`${file.name}: ${msg}`);
      }
    }
  } finally {
    lockUi(false);
  }

  hideMsg();
  if (added.length) {
    renderStrip();
    selectPage(added[0].id);
  } else {
    syncPageControls();
  }

  const notes = [];
  if (unsupported) {
    notes.push(`Skipped ${unsupported} unsupported file${unsupported > 1 ? "s" : ""}. Choose JPG, PNG, WebP, HEIC, AVIF or PDF files.`);
  }
  if (failures.length) notes.push(failures[0]);
  if (notes.length) showMsg(added.length ? "info" : "error", notes.join(" "));
}

function rotateActive(steps) {
  const page = activePage();
  if (!page || busy) return;
  page.rotation = (((page.rotation + steps * 90) % 360) + 360) % 360;
  page.corners = rotateCorners(page.corners, steps);
  page.autoCorners = rotateCorners(page.autoCorners, steps);
  page.enhancedKey = "";
  page.compareKey = "";
  resetResult();
  syncPageControls();
  refreshStage();
}

function updateActiveMode(mode) {
  const page = activePage();
  if (!page || busy) return;
  page.mode = mode;
  page.enhancedKey = "";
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
  page.enhancedKey = "";
  resetResult();
  if (getViewMode() === "corners") setViewMode("preview");
  refreshStage();
}

function buildPdfBlob(renderedPages, pageSetting, marginPt) {
  const pdf = createPdf();
  const catalogId = pdf.reserve();
  const pagesId = pdf.reserve();
  const infoId = pdf.reserve();
  const pageIds = [];
  const num = (n) => n.toFixed(2);

  for (const item of renderedPages) {
    const imageId = pdf.reserve();
    const contentId = pdf.reserve();
    const pageId = pdf.reserve();

    let dict;
    if (item.pdfKind === "bw1") {
      dict = `/Type /XObject /Subtype /Image /Width ${item.width} /Height ${item.height} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode`;
    } else if (item.pdfKind === "grayJpeg") {
      dict = `/Type /XObject /Subtype /Image /Width ${item.width} /Height ${item.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode`;
    } else {
      dict = `/Type /XObject /Subtype /Image /Width ${item.width} /Height ${item.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`;
    }
    pdf.object(imageId, dict, item.bytes);

    let pw;
    let ph;
    let x;
    let y;
    let w;
    let h;
    if (pageSetting === "fit") {
      const iw = item.width * 0.75;
      const ih = item.height * 0.75;
      pw = iw + marginPt * 2;
      ph = ih + marginPt * 2;
      x = marginPt;
      y = marginPt;
      w = iw;
      h = ih;
    } else {
      [pw, ph] = PDF_PAGES[pageSetting];
      if (item.width > item.height) [pw, ph] = [ph, pw];
      const availW = pw - marginPt * 2;
      const availH = ph - marginPt * 2;
      const scale = Math.min(availW / item.width, availH / item.height);
      w = item.width * scale;
      h = item.height * scale;
      x = (pw - w) / 2;
      y = (ph - h) / 2;
    }

    const content = new TextEncoder().encode(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y)} cm /Im0 Do Q`);
    pdf.object(contentId, "", content);
    pdf.object(
      pageId,
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(pw)} ${num(ph)}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  pdf.object(pagesId, `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((p) => p + " 0 R").join(" ")}] >>`);
  pdf.object(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  pdf.object(infoId, "<< /Producer (Quick Utility Tools) >>");
  return pdf.finish(catalogId, infoId);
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
  return { rgba, width, height, scaled };
}

async function runExport() {
  if (busy || !pages.length) return;
  resetResult();
  hideMsg();
  stopping = false;
  lockUi(true, true);

  const format = getExportFormat();
  const quality = Number(qualityRange.value);
  const pdfPageSize = pdfPageSelect.value;
  const pdfMargin = Number(pdfMarginSelect.value);
  const rendered = [];
  let anyScaled = false;

  try {
    for (let i = 0; i < pages.length; i++) {
      if (stopping) break;
      const page = pages[i];
      showMsg("info", pages.length > 1 ? `Cleaning page ${i + 1} of ${pages.length}…` : "Cleaning scan…", true);
      let reply;
      if (page.kind === "pdf") {
        const full = await renderPdfPageFull(page);
        if (full.scaled) anyScaled = true;
        if (stopping) break;
        reply = await worker.run(
          {
            action: "processPage",
            rgba: full.rgba,
            width: full.width,
            height: full.height,
            corners: page.corners,
            rotation: page.rotation,
            aspect: page.aspect,
            mode: page.mode,
            strength: page.strength,
            format,
            quality,
          },
          [full.rgba.buffer],
        );
      } else {
        reply = await worker.run(
          {
            action: "processPage",
            file: page.file,
            corners: page.corners,
            rotation: page.rotation,
            aspect: page.aspect,
            mode: page.mode,
            strength: page.strength,
            format,
            quality,
          },
          [],
          (progress) => showMsg("info", progress, true),
        );
      }
      if (stopping) break;
      if (!reply.ok) {
        throw new Error(DECODE_ERRORS[reply.error] || `Couldn't process page ${i + 1}.`);
      }
      if (reply.scaled || page.scaled) anyScaled = true;
      rendered.push({ ...reply, page });
    }

    if (stopping || !rendered.length) {
      hideMsg();
      if (stopping) showMsg("info", "Stopped before saving.");
      return;
    }

    hideMsg();
    if (format === "pdf") {
      const blob = buildPdfBlob(rendered, pdfPageSize, pdfMargin);
      const url = trackUrl(URL.createObjectURL(blob));
      const outName = downloadName(pages[0].baseName, "_scanned", "pdf");
      resultTitle.textContent = "PDF scan ready";
      statPages.textContent = String(rendered.length);
      statSize.textContent = formatBytes(blob.size);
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
      let totalSize = 0;

      outputFiles = rendered.map((item, i) => {
        const blob = new Blob([item.bytes], { type: item.type });
        totalSize += blob.size;
        const name =
          rendered.length === 1
            ? downloadName(item.page.baseName, "_scanned", ext)
            : `${stem}_page-${String(i + 1).padStart(pad, "0")}.${ext}`;
        return { name, blob, width: item.width, height: item.height };
      });

      resultTitle.textContent = rendered.length === 1 ? "Scan ready" : `${rendered.length} scans ready`;
      statPages.textContent = String(rendered.length);
      statSize.textContent = formatBytes(totalSize);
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

    if (anyScaled) {
      resultNote.textContent = "One or more pages were over about 16.7 megapixels and were scaled down to fit the browser limit.";
      resultNote.hidden = false;
    }
    result.hidden = false;
    result.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (err) {
    if (!stopping) {
      showMsg("error", err?.message || "Couldn't finish saving the scan. Try again with fewer pages.");
    }
  } finally {
    lockUi(false);
    syncExportControls();
  }
}

bindDropzone(dz, fileInput, addFiles);
bindWorkspaceDrop(panel, addFiles, () => !busy);

addBtn.addEventListener("click", () => fileInput.click());
cameraBtn.addEventListener("click", () => cameraInput.click());
cameraInput.addEventListener("change", () => {
  if (cameraInput.files.length) addFiles([...cameraInput.files]);
  cameraInput.value = "";
});

clearBtn.addEventListener("click", () => {
  if (busy) return;
  for (const p of pages) {
    if (p.thumbUrl) URL.revokeObjectURL(p.thumbUrl);
    releasePdfRef(p.pdfDoc);
  }
  pages = [];
  activeId = null;
  resetResult();
  hideMsg();
  worker.run({ action: "clearCache" }).catch(() => {});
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
  page.enhancedKey = "";
  page.compareKey = "";
  resetResult();
  syncPageControls();
  refreshStage();
});

resetCornersBtn.addEventListener("click", () => {
  const page = activePage();
  if (!page || busy) return;
  page.corners = fullCorners();
  page.enhancedKey = "";
  page.compareKey = "";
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
  page.enhancedKey = "";
  page.compareKey = "";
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
    p.aspect = cur.aspect;
    p.enhancedKey = "";
  }
  resetResult();
  syncExportControls();
  showMsg("info", `Applied "${modeName(cur.mode)}" look to all ${pages.length} pages.`);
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

stopBtn.addEventListener("click", () => {
  if (!busy) return;
  stopping = true;
  stopBtn.disabled = true;
  worker.cancel();
  showMsg("info", "Stopping…", true);
});

new ResizeObserver(() => {
  if (!stage.hidden && activePage()) refreshStage();
}).observe(stageWrap);

syncPageControls();
