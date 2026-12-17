import {
  MIN_REGION,
  clampRegion,
  normalizeRect,
  scaleRegionOutward,
  resizeRegion,
  applyRedaction,
} from "./redact.js";
import {
  initTheme,
  formatBytes,
  createStatus,
  downloadName,
  bindDropzone,
  bindWorkspaceDrop,
  bindRangeSync,
} from "../../assets/js/common.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const dz = $("dropzone");
const panel = dz.closest(".panel");
const fileInput = $("fileInput");
const stage = $("stage");
const view = $("view");
const canvas = $("canvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const options = $("options");
const imageName = $("imageName");
const areaSummary = $("areaSummary");
const undoBtn = $("undoBtn");
const removeBtn = $("removeBtn");
const originalBtn = $("originalBtn");
const effectHint = $("effectHint");
const strengthField = $("strengthField");
const strengthRange = $("strengthRange");
const strengthInput = $("strengthInput");
const fillField = $("fillField");
const formatSelect = $("formatSelect");
const qualityField = $("qualityField");
const qualityRange = $("qualityRange");
const qualityInput = $("qualityInput");
const bgField = $("bgField");
const saveBtn = $("saveBtn");
const clearBtn = $("clearBtn");
const result = $("result");
const resultFlag = $("resultFlag");
const downloadBtn = $("downloadBtn");
const { showMsg, hideMsg } = createStatus($("msg"));

const MAX_PIXELS = 16000000;
const PREVIEW_MAX = 3072;
const HANDLE_HIT = 24;
const GUTTER = 12;
const MIN_DRAW_CSS = 6;
const MAX_HISTORY = 50;
const OUTPUT_TYPES = { jpeg: "image/jpeg", webp: "image/webp", png: "image/png" };
const EXTENSIONS = { jpeg: "jpg", webp: "webp", png: "png" };
const EFFECT_HINTS = {
  pixelate: "Pixelation works well for faces and backgrounds. Use Solid for text.",
  blur: "Heavy blur works well for faces. Use Solid for text, since light blur can sometimes be guessed.",
  solid: "Solid blackout replaces every pixel completely and is the safest choice for text.",
};
const CURSORS = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  move: "move",
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

let file = null;
let img = null;
let preview = null;
let theme = null;
let regions = [];
let selectedId = null;
let nextRegionId = 1;
let history = [];
let toolStyle = { mode: "pixelate", strength: 55, color: "black" };
let showOriginal = false;
let scale = 1;
let drag = null;
let draft = null;
let downloadUrl = null;
let frame = 0;
let resizeFrame = 0;
let lastViewWidth = 0;
let loadToken = 0;
let editVersion = 0;
let working = false;
let strengthUndoArmed = true;

function makePreview(bitmap) {
  const longSide = Math.max(bitmap.width, bitmap.height);
  if (longSide <= PREVIEW_MAX) return bitmap;
  const f = PREVIEW_MAX / longSide;
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bitmap.width * f));
  c.height = Math.max(1, Math.round(bitmap.height * f));
  const g = c.getContext("2d");
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.drawImage(bitmap, 0, 0, c.width, c.height);
  return c;
}

function themeColors() {
  if (!theme) {
    const css = getComputedStyle(document.documentElement);
    theme = {
      surface: css.getPropertyValue("--surface").trim() || "#ffffff",
      surface2: css.getPropertyValue("--surface-2").trim() || "#888",
      accent: css.getPropertyValue("--accent").trim() || "#2453d6",
    };
  }
  return theme;
}

function snapshot() {
  return {
    regions: regions.map((r) => ({ ...r })),
    selectedId,
  };
}

function pushHistory(snap = snapshot()) {
  history.push(snap);
  if (history.length > MAX_HISTORY) history.shift();
}

function selectedRegion() {
  return regions.find((r) => r.id === selectedId) || null;
}

function outputKind() {
  if (formatSelect.value !== "same") return formatSelect.value;
  const m = file && file.type;
  if (m === "image/jpeg") return "jpeg";
  if (m === "image/webp") return "webp";
  return "png";
}

function syncFormat() {
  const kind = outputKind();
  qualityField.hidden = kind === "png";
  bgField.hidden = kind !== "jpeg";
}

function syncControls() {
  const active = selectedRegion() || toolStyle;
  for (const radio of document.querySelectorAll('input[name="effect"]')) {
    radio.checked = radio.value === active.mode;
  }
  strengthRange.value = String(active.strength);
  strengthInput.value = String(active.strength);
  for (const radio of document.querySelectorAll('input[name="fillColor"]')) {
    radio.checked = radio.value === active.color;
  }
  effectHint.textContent = EFFECT_HINTS[active.mode];
  strengthField.hidden = active.mode === "solid";
  fillField.hidden = active.mode !== "solid";

  const count = regions.length;
  if (count === 0) {
    areaSummary.textContent = "No areas marked yet";
  } else {
    const idx = selectedId ? regions.findIndex((r) => r.id === selectedId) + 1 : 0;
    const base = `${count} area${count === 1 ? "" : "s"} marked`;
    areaSummary.textContent = idx ? `${base} · Area ${idx} selected` : base;
  }

  undoBtn.disabled = working || history.length === 0;
  removeBtn.disabled = working || selectedId === null;
  originalBtn.disabled = working || count === 0;
  originalBtn.setAttribute("aria-pressed", String(showOriginal && count > 0));
  saveBtn.disabled = working || count === 0;
  clearBtn.disabled = working || count === 0;
}

function clearResult() {
  editVersion++;
  if (working) hideMsg();
  result.hidden = true;
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = null;
  downloadBtn.removeAttribute("href");
}

function layout() {
  if (!img) return;
  const W = img.width;
  const H = img.height;
  const cs = getComputedStyle(view);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const availW = Math.max(120, view.clientWidth - padX);
  const maxH = Math.max(260, innerHeight * 0.65);
  const maxImgW = Math.max(60, Math.floor(availW - GUTTER * 2));
  const maxImgH = Math.max(60, Math.floor(maxH - GUTTER * 2));
  scale = Math.min(maxImgW / W, maxImgH / H);
  const imgCssW = Math.max(1, Math.round(W * scale));
  const imgCssH = Math.max(1, Math.round(H * scale));
  const cssW = imgCssW + GUTTER * 2;
  const cssH = imgCssH + GUTTER * 2;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.width = cssW + "px";
  canvas.style.height = cssH + "px";
  lastViewWidth = view.clientWidth;
  draw();
}

function requestDraw() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    draw();
  });
}

function handlePoints(x, y, w, h) {
  const mx = x + w / 2;
  const my = y + h / 2;
  return [
    { n: "nw", x, y },
    { n: "ne", x: x + w, y },
    { n: "sw", x, y: y + h },
    { n: "se", x: x + w, y: y + h },
    { n: "n", x: mx, y },
    { n: "s", x: mx, y: y + h },
    { n: "w", x, y: my },
    { n: "e", x: x + w, y: my },
  ];
}

function applyRegionsToContext(targetCtx, list, ox, oy, kx, ky, outW, outH) {
  const ref = Math.max(outW, outH);
  for (const r of list) {
    const box = scaleRegionOutward(r, kx, outW, outH, ky);
    const sx = Math.round(ox + box.x);
    const sy = Math.round(oy + box.y);
    const sw = Math.min(box.w, targetCtx.canvas.width - sx);
    const sh = Math.min(box.h, targetCtx.canvas.height - sy);
    if (sw <= 0 || sh <= 0) continue;
    const imageData = targetCtx.getImageData(sx, sy, sw, sh);
    applyRedaction(imageData.data, sw, sh, r, ref);
    targetCtx.putImageData(imageData, sx, sy);
  }
}

function draw() {
  if (!img) return;
  const W = img.width;
  const H = img.height;
  const cssW = Math.max(1, parseFloat(canvas.style.width) || canvas.width);
  const dpr = canvas.width / cssW;
  const g = Math.round(GUTTER * dpr);
  const k = scale * dpr;
  const imgW = Math.max(1, Math.round(W * k));
  const imgH = Math.max(1, Math.round(H * k));
  const colors = themeColors();

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = colors.surface;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.beginPath();
  ctx.rect(g, g, imgW, imgH);
  ctx.clip();
  ctx.fillStyle = colors.surface2;
  ctx.fillRect(g, g, imgW, imgH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(preview || img, g, g, imgW, imgH);

  const kx = imgW / W;
  const ky = imgH / H;
  const visible = draft ? [...regions, draft] : regions;
  if (!showOriginal && visible.length) {
    applyRegionsToContext(ctx, visible, g, g, kx, ky, imgW, imgH);
  }
  ctx.restore();

  for (const r of visible) {
    const x = g + r.x * kx;
    const y = g + r.y * ky;
    const w = r.w * kx;
    const h = r.h * ky;
    const isSelected = r.id === selectedId || r === draft;

    if (showOriginal) {
      ctx.fillStyle = isSelected ? "rgba(36, 83, 214, 0.16)" : "rgba(0, 0, 0, 0.12)";
      ctx.fillRect(x, y, w, h);
    }

    if (isSelected) {
      ctx.save();
      ctx.lineWidth = 2 * dpr;
      ctx.strokeStyle = "#ffffff";
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.strokeStyle = colors.accent;
      ctx.strokeRect(x, y, w, h);
      ctx.restore();

      if (r !== draft) {
        const rad = 7 * dpr;
        for (const p of handlePoints(x, y, w, h)) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
          ctx.fillStyle = "#ffffff";
          ctx.fill();
          ctx.lineWidth = 2 * dpr;
          ctx.strokeStyle = colors.accent;
          ctx.stroke();
        }
      }
    } else {
      ctx.save();
      ctx.lineWidth = Math.max(1, dpr);
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.7)";
      ctx.strokeRect(x, y, w, h);
      ctx.lineDashOffset = 4 * dpr;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
  }
}

function hitRegionHandles(region, px, py) {
  const x = region.x * scale;
  const y = region.y * scale;
  const w = region.w * scale;
  const h = region.h * scale;
  const pts = handlePoints(x, y, w, h);
  let best = null;
  let bestD = HANDLE_HIT;
  const reach = Math.min(HANDLE_HIT, Math.max(10, Math.min(w, h) / 3));
  for (const p of pts) {
    const d = Math.hypot(p.x - px, p.y - py);
    const limit = p.n.length === 2 ? HANDLE_HIT : reach;
    if (d < bestD && d <= limit) {
      best = p.n;
      bestD = d;
    }
  }
  if (best) return best;
  const near = Math.min(HANDLE_HIT / 2, Math.max(6, Math.min(w, h) / 4));
  const inX = px >= x - near && px <= x + w + near;
  const inY = py >= y - near && py <= y + h + near;
  if (inX && Math.abs(py - y) <= near) return "n";
  if (inX && Math.abs(py - (y + h)) <= near) return "s";
  if (inY && Math.abs(px - x) <= near) return "w";
  if (inY && Math.abs(px - (x + w)) <= near) return "e";
  return null;
}

function hitTest(px, py) {
  const sel = selectedRegion();
  if (sel) {
    const h = hitRegionHandles(sel, px, py);
    if (h) return { kind: h, region: sel };
  }
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i];
    const x = r.x * scale;
    const y = r.y * scale;
    const w = r.w * scale;
    const h = r.h * scale;
    if (px >= x && px <= x + w && py >= y && py <= y + h) {
      return { kind: "move", region: r };
    }
  }
  return null;
}

function pointerPos(e) {
  const rect = canvas.getBoundingClientRect();
  const cssW = parseFloat(canvas.style.width) || rect.width || 1;
  const cssH = parseFloat(canvas.style.height) || rect.height || 1;
  return {
    x: ((e.clientX - rect.left) * cssW) / Math.max(1, rect.width) - GUTTER,
    y: ((e.clientY - rect.top) * cssH) / Math.max(1, rect.height) - GUTTER,
  };
}

function insideImage(p) {
  return p.x >= -GUTTER && p.y >= -GUTTER && p.x <= img.width * scale + GUTTER && p.y <= img.height * scale + GUTTER;
}

canvas.addEventListener("pointerdown", (e) => {
  if (!img || working) return;
  const p = pointerPos(e);
  const hit = hitTest(p.x, p.y);
  if (hit) {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const before = snapshot();
    if (selectedId !== hit.region.id) {
      selectedId = hit.region.id;
      strengthUndoArmed = true;
      toolStyle = { mode: hit.region.mode, strength: hit.region.strength, color: hit.region.color };
      syncControls();
      requestDraw();
    }
    drag = {
      id: e.pointerId,
      kind: hit.kind,
      regionId: hit.region.id,
      start: { ...hit.region },
      origin: p,
      before,
      moved: false,
    };
    return;
  }
  if (!insideImage(p)) return;
  e.preventDefault();
  canvas.setPointerCapture(e.pointerId);
  const ox = clamp(p.x / scale, 0, img.width);
  const oy = clamp(p.y / scale, 0, img.height);
  drag = {
    id: e.pointerId,
    kind: "draw",
    origin: p,
    startPt: { x: ox, y: oy },
    before: snapshot(),
    moved: false,
  };
});

canvas.addEventListener("pointermove", (e) => {
  if (!img) return;
  const p = pointerPos(e);
  if (!drag) {
    if (e.pointerType === "mouse") {
      const hit = hitTest(p.x, p.y);
      canvas.style.cursor = hit ? CURSORS[hit.kind] : "crosshair";
    }
    return;
  }
  if (e.pointerId !== drag.id) return;

  if (drag.kind === "draw") {
    const dist = Math.hypot(p.x - drag.origin.x, p.y - drag.origin.y);
    if (dist < MIN_DRAW_CSS && !drag.moved) return;
    drag.moved = true;
    const rect = normalizeRect(drag.startPt.x, drag.startPt.y, p.x / scale, p.y / scale, img.width, img.height);
    draft = { id: 0, ...rect, ...toolStyle };
    requestDraw();
    return;
  }

  const target = regions.find((r) => r.id === drag.regionId);
  if (!target) return;
  const W = img.width;
  const H = img.height;
  let next;
  if (drag.kind === "move") {
    const dx = (p.x - drag.origin.x) / scale;
    const dy = (p.y - drag.origin.y) / scale;
    next = {
      ...drag.start,
      x: Math.round(clamp(drag.start.x + dx, 0, W - drag.start.w)),
      y: Math.round(clamp(drag.start.y + dy, 0, H - drag.start.h)),
    };
  } else {
    next = resizeRegion(drag.kind, drag.start, { x: p.x / scale, y: p.y / scale }, W, H, MIN_REGION);
  }
  if (next.x !== target.x || next.y !== target.y || next.w !== target.w || next.h !== target.h) {
    drag.moved = true;
    clearResult();
    Object.assign(target, next);
    requestDraw();
  }
});

function finishDrag(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const current = drag;
  drag = null;

  if (current.kind === "draw") {
    if (current.moved && draft) {
      const box = clampRegion(draft, img.width, img.height, Math.min(4, img.width, img.height));
      draft = null;
      pushHistory(current.before);
      const created = { ...box, id: nextRegionId++ };
      regions.push(created);
      selectedId = created.id;
      clearResult();
      hideMsg();
      syncControls();
      draw();
    } else {
      draft = null;
      if (selectedId !== null) {
        selectedId = null;
        syncControls();
        draw();
      }
    }
    return;
  }

  if (current.moved) {
    pushHistory(current.before);
    syncControls();
  }
}

canvas.addEventListener("pointerup", finishDrag);
canvas.addEventListener("pointercancel", finishDrag);

function updateSelectedStyle(patch, recordUndo = true) {
  toolStyle = { ...toolStyle, ...patch };
  const sel = selectedRegion();
  if (sel) {
    const changed = Object.keys(patch).some((k) => sel[k] !== patch[k]);
    if (changed) {
      if (recordUndo) pushHistory();
      Object.assign(sel, patch);
      clearResult();
      requestDraw();
    }
  }
  syncControls();
}

for (const radio of document.querySelectorAll('input[name="effect"]')) {
  radio.addEventListener("change", () => {
    if (radio.checked) updateSelectedStyle({ mode: radio.value });
  });
}

for (const radio of document.querySelectorAll('input[name="fillColor"]')) {
  radio.addEventListener("change", () => {
    if (radio.checked) updateSelectedStyle({ color: radio.value });
  });
}

bindRangeSync(strengthRange, strengthInput, () => {
  const val = clamp(Math.round(Number(strengthRange.value) || 55), 1, 100);
  const record = strengthUndoArmed;
  strengthUndoArmed = false;
  updateSelectedStyle({ strength: val }, record);
});
strengthRange.addEventListener("change", () => {
  strengthUndoArmed = true;
});
strengthInput.addEventListener("change", () => {
  strengthUndoArmed = true;
});

function removeSelected() {
  if (selectedId === null || working) return;
  pushHistory();
  regions = regions.filter((r) => r.id !== selectedId);
  selectedId = null;
  if (regions.length === 0) showOriginal = false;
  clearResult();
  syncControls();
  draw();
}

function undo() {
  if (!history.length || working) return;
  const prev = history.pop();
  regions = prev.regions;
  selectedId = prev.selectedId;
  if (regions.length === 0) showOriginal = false;
  clearResult();
  syncControls();
  draw();
}

undoBtn.addEventListener("click", undo);
removeBtn.addEventListener("click", removeSelected);

originalBtn.addEventListener("click", () => {
  if (!regions.length) return;
  showOriginal = !showOriginal;
  syncControls();
  draw();
});

clearBtn.addEventListener("click", () => {
  if (!regions.length || working) return;
  pushHistory();
  regions = [];
  selectedId = null;
  showOriginal = false;
  clearResult();
  hideMsg();
  syncControls();
  draw();
});

document.addEventListener("keydown", (e) => {
  if (!img || working) return;
  const active = document.activeElement;
  const tag = active?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active?.isContentEditable) return;
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
    if (history.length) {
      e.preventDefault();
      undo();
    }
    return;
  }
  if ((e.key === "Delete" || e.key === "Backspace") && selectedId !== null) {
    e.preventDefault();
    removeSelected();
    return;
  }
  if (e.key === "Escape" && selectedId !== null) {
    selectedId = null;
    syncControls();
    draw();
  }
});

formatSelect.addEventListener("change", () => {
  clearResult();
  syncFormat();
});
bindRangeSync(qualityRange, qualityInput, clearResult);
for (const radio of document.querySelectorAll('input[name="background"]')) {
  radio.addEventListener("change", clearResult);
}

$("newBtn").addEventListener("click", () => fileInput.click());

function scheduleLayout() {
  if (resizeFrame) cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    if (img && view.clientWidth !== lastViewWidth) layout();
  });
}

new ResizeObserver(() => {
  if (img && view.clientWidth !== lastViewWidth) scheduleLayout();
}).observe(view);
addEventListener("orientationchange", () => setTimeout(scheduleLayout, 200));
new MutationObserver(() => {
  theme = null;
  if (img) requestDraw();
}).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  theme = null;
  if (img) requestDraw();
});

async function loadFile(f, notice = "") {
  const token = ++loadToken;
  clearResult();
  hideMsg();
  showMsg("info", "Opening image…", true);
  let bitmap;
  try {
    bitmap = await createImageBitmap(f, { imageOrientation: "from-image" });
  } catch {
    if (token !== loadToken) return;
    showMsg("error", "Couldn't read this image. Use a JPG, PNG or WebP file. HEIC files only open in browsers that support them.");
    return;
  }
  if (token !== loadToken) {
    bitmap.close();
    return;
  }
  if (img) img.close();
  if (preview && preview !== img) preview.width = preview.height = 0;
  clearResult();
  img = bitmap;
  preview = makePreview(bitmap);
  file = f;
  regions = [];
  selectedId = null;
  history = [];
  draft = null;
  drag = null;
  showOriginal = false;
  strengthUndoArmed = true;
  imageName.textContent = `${f.name} · ${img.width} × ${img.height} · ${formatBytes(f.size)}`;
  dz.hidden = true;
  stage.hidden = false;
  options.hidden = false;
  if (notice) showMsg("info", notice);
  else hideMsg();
  syncFormat();
  syncControls();
  layout();
}

function handleFiles(files) {
  if (!files.length) return;
  const notice = files.length > 1 ? "Only the first image was opened. This tool edits one image at a time." : "";
  loadFile(files[0], notice);
}

bindDropzone(dz, fileInput, handleFiles);
bindWorkspaceDrop(panel, handleFiles, () => !!img);

function drawBackground(g, w, h) {
  const bg = document.querySelector('input[name="background"]:checked').value;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = bg === "black" ? "#000000" : "#ffffff";
  g.fillRect(0, 0, w, h);
}

saveBtn.addEventListener("click", async () => {
  if (!img || !regions.length) return;
  clearResult();
  const version = editVersion;
  working = true;
  syncControls();
  showMsg("info", "Creating image…", true);
  const out = document.createElement("canvas");
  try {
    const kind = outputKind();
    const type = OUTPUT_TYPES[kind];
    const k = Math.min(1, Math.sqrt(MAX_PIXELS / (img.width * img.height)));
    const ow = Math.max(1, Math.floor(img.width * k));
    const oh = Math.max(1, Math.floor(img.height * k));
    out.width = ow;
    out.height = oh;
    const g = out.getContext("2d", { willReadFrequently: true });
    if (kind === "jpeg") drawBackground(g, ow, oh);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, ow, oh);
    applyRegionsToContext(g, regions, 0, 0, ow / img.width, oh / img.height, ow, oh);
    const quality = clamp(Number(qualityInput.value) || 92, 1, 100);
    const blob = await new Promise((resolve, reject) =>
      out.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), type, quality / 100)
    );
    if (version !== editVersion) return;
    const gotKind = blob.type === "image/jpeg" ? "jpeg" : blob.type === "image/webp" ? "webp" : "png";
    downloadUrl = URL.createObjectURL(blob);
    downloadBtn.href = downloadUrl;
    downloadBtn.download = downloadName(file.name, "_redacted", EXTENSIONS[gotKind]);
    $("statDims").textContent = `${ow} × ${oh} px`;
    $("statAreas").textContent = String(regions.length);
    $("statBefore").textContent = formatBytes(file.size);
    $("statAfter").textContent = formatBytes(blob.size);
    const notes = [];
    if (k < 1) notes.push(`The result was scaled down from ${img.width} × ${img.height} px to stay under this tool's limit of 16 megapixels.`);
    if (gotKind !== kind) notes.push(`This browser can't save ${kind === "webp" ? "WebP" : "JPG"} files, so the image was saved as ${gotKind.toUpperCase()}.`);
    if (blob.size > file.size) notes.push("The new file is larger than the original. Lower the quality or choose JPG or WebP to make it smaller.");
    resultFlag.textContent = notes.join(" ");
    resultFlag.hidden = notes.length === 0;
    hideMsg();
    result.hidden = false;
    result.scrollIntoView({ block: "nearest", behavior: "smooth" });
  } catch {
    if (version === editVersion) showMsg("error", "Couldn't create the image. It may be too large for this device.");
  } finally {
    out.width = out.height = 0;
    working = false;
    syncControls();
  }
});
