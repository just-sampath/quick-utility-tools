import { initTheme, formatBytes } from "../../assets/js/common.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { parsePageRanges, pagesIn } from "../../core/pdf/page-ranges.js";
import { openPdf, drawPdfPage } from "../../assets/js/pdfjs.js";
import { printPdf } from "./sheet-pdf.js";
import { mmToPt, sheetSize, arrange, slots, fit } from "./layout.js";

initTheme(document.querySelector(".theme-toggle"));
const byId = id => document.getElementById(id);
const options = byId("options"), range = byId("rangeInput"), layout = byId("layout");
const orientation = byId("orientation"), margin = byId("margin"), gap = byId("gap");
const printHint = byId("printHint"), pagesHint = byId("pagesHint"), grid = byId("pageGrid");
const passwordForm = byId("passwordBlock"), convertBtn = byId("convertBtn");
let doc = null, token = 0, working = false, urls = [];

const tool = createPdfFileTool({
  worker: null,
  password: { form: passwordForm, input: byId("passwordInput"), button: byId("unlockBtn") },
  onFile: load, onReset: reset,
});

function clearPreview() {
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
  grid.replaceChildren();
  byId("downloadBtn").hidden = true;
  tool.clearResult();
}

function setBusy(on) {
  working = on;
  convertBtn.disabled = on;
  options.inert = on;
  byId("unlockBtn").disabled = on;
}

function reset() {
  token++;
  options.hidden = true;
  clearPreview();
  doc?.loadingTask.destroy().catch(() => {});
  doc = null;
  setBusy(false);
}

async function load() {
  const mine = ++token;
  const file = tool.file;
  setBusy(true);
  tool.showMsg("info", "Loading the PDF engine…", true);
  let opened;
  try {
    opened = await openPdf(new Uint8Array(await file.arrayBuffer()), tool.password);
  } catch (err) {
    if (mine !== token) return;
    setBusy(false);
    if (err.code === "engine") tool.showMsg("error", ENGINE_FAILED);
    else tool.fail({ [err.code]: true }, damaged("read"));
    return;
  }
  if (mine !== token) {
    await opened.loadingTask.destroy().catch(() => {});
    return;
  }
  doc = opened;
  setBusy(false);
  tool.hideMsg();
  passwordForm.hidden = true;
  options.hidden = false;
  sync();
}

function settings() {
  const all = !range.value.trim();
  const parsed = all ? null : parsePageRanges(range.value, doc.numPages);
  if (parsed?.error) throw new Error(parsed.error);
  const pages = all ? Array.from({ length: doc.numPages }, (_, i) => i + 1) : pagesIn(parsed.list);
  const type = layout.value;
  const [width, height] = sheetSize(byId("paper").value, type === "booklet" ? "landscape" : orientation.value);
  if (!margin.validity.valid || !gap.validity.valid || margin.value === "" || gap.value === "") throw new Error("Enter a margin between 0 and 25 mm and a gap between 0 and 20 mm.");
  const cells = slots(type, width, height, mmToPt(Number(margin.value)), mmToPt(Number(gap.value)));
  return { pages, groups: arrange(pages, type), cells, width, height, dpi: Number(byId("dpi").value) };
}

function sync() {
  orientation.disabled = layout.value === "booklet";
  if (!doc) return;
  pagesHint.textContent = `This PDF has ${doc.numPages} pages. Leave blank for all pages.`;
  try {
    const { pages, groups } = settings();
    printHint.textContent = `${pages.length} source pages → ${groups.length} printable sides.` + (layout.value === "booklet" ? " Landscape, duplex, flip on the short edge." : "");
  } catch (err) { printHint.textContent = err.message; }
}

function encode(canvas, quality) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob?.type === "image/jpeg" ? resolve(blob) : reject(new Error("Couldn't encode the print sheet.")), "image/jpeg", quality));
}

async function renderSheet(source, group, settings, mine) {
  const { width, height, dpi, cells } = settings;
  const scale = dpi / 72;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Couldn't allocate the print sheet.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    for (const [i, pageNo] of group.entries()) {
      if (pageNo === null) continue;
      if (mine !== token) throw new Error("Cancelled");
      const page = await source.getPage(pageNo);
      try {
        const vp = page.getViewport({ scale: 1 });
        const placed = fit(vp.width, vp.height, cells[i]);
        const vpScaled = page.getViewport({ scale: placed.scale * scale });
        const rendered = await drawPdfPage(page, vpScaled);
        try {
          ctx.drawImage(rendered, placed.x * scale, placed.y * scale, placed.w * scale, placed.h * scale);
        } finally { rendered.width = rendered.height = 0; }
      } finally { page.cleanup(); }
    }
    const blob = await encode(canvas, 0.95);
    const thumb = document.createElement("canvas");
    const k = 320 / Math.max(canvas.width, canvas.height);
    thumb.width = Math.max(1, Math.round(canvas.width * k));
    thumb.height = Math.max(1, Math.round(canvas.height * k));
    thumb.getContext("2d").drawImage(canvas, 0, 0, thumb.width, thumb.height);
    const preview = await encode(thumb, 0.8);
    thumb.width = thumb.height = 0;
    return { bytes: new Uint8Array(await blob.arrayBuffer()), preview, w: canvas.width, h: canvas.height };
  } finally { canvas.width = canvas.height = 0; }
}

function addPreview(out, i, group) {
  const card = byId("pageTemplate").content.firstElementChild.cloneNode(true);
  const url = URL.createObjectURL(out.preview);
  urls.push(url);
  const label = `Side ${i + 1} · Pages ${group.map(p => p ?? "blank").join(", ")}`;
  card.querySelector("img").src = url;
  card.querySelector("img").alt = label;
  card.querySelector(".page-label").textContent = label;
  grid.append(card);
}

async function convert() {
  if (!doc || working) return;
  let chosen;
  try { chosen = settings(); }
  catch (err) { tool.showMsg("error", err.message); return; }
  if (chosen.groups.length > 200) {
    tool.showMsg("error", "Select at most 200 printable sides per download.");
    return;
  }
  clearPreview();
  const mine = ++token, source = doc;
  setBusy(true);
  const pdf = printPdf(chosen.width, chosen.height);
  const { groups } = chosen;
  let bytesTotal = 0;
  try {
    for (const [i, group] of groups.entries()) {
      tool.showMsg("info", `Creating side ${i + 1} of ${groups.length}…`, true);
      const out = await renderSheet(source, group, chosen, mine);
      if (mine !== token) return;
      bytesTotal += out.bytes.byteLength;
      if (bytesTotal > 150 * 1024 * 1024) throw new Error("The print copy is too large. Use fewer pages or choose 150 DPI.");
      pdf.add(out);
      addPreview(out, i, group);
    }
    const result = pdf.finish();
    const bytes = await result.arrayBuffer();
    if (mine !== token) return;
    tool.showResult(bytes, "_print-layout");
    byId("statBefore").textContent = String(groups.length);
    byId("statAfter").textContent = formatBytes(result.size);
    byId("downloadBtn").hidden = false;
  } catch (err) {
    if (mine !== token) return;
    clearPreview();
    tool.showMsg("error", err.message || "Couldn't create the print layout. Try fewer pages.");
  } finally { if (mine === token) setBusy(false); }
}

options.addEventListener("input", () => { clearPreview(); tool.hideMsg(); sync(); });
convertBtn.addEventListener("click", convert);
