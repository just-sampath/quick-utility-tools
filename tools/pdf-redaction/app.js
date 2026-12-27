import { initTheme, createJobRunner } from "../../assets/js/common.js";
import { openPdf, drawPdfPage } from "../../assets/js/pdfjs.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { rectangle, pixelBounds, fitScale, freshPdf } from "./raster.js";

initTheme(document.querySelector(".theme-toggle"));

const editor = document.getElementById("editor");
const preview = document.getElementById("preview");
const pageInput = document.getElementById("pageInput");
const pageCount = document.getElementById("pageCount");
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const undoBtn = document.getElementById("undoBtn");
const clearPageBtn = document.getElementById("clearPageBtn");
const addBtn = document.getElementById("addBtn");
const saveBtn = document.getElementById("saveBtn");
const summary = document.getElementById("summary");
const leftInput = document.getElementById("leftInput");
const topInput = document.getElementById("topInput");
const widthInput = document.getElementById("widthInput");
const heightInput = document.getElementById("heightInput");
const statPages = document.getElementById("statPages");
const passwordForm = document.getElementById("passwordBlock");
const unlockBtn = document.getElementById("unlockBtn");
const runner = createJobRunner("./redact-worker.js", "module");

let doc = null, page = 1, base = null, drag = null, generation = 0, busy = false;
let marks = new Map();

const tool = createPdfFileTool({
  worker: null,
  password: { form: passwordForm, input: document.getElementById("passwordInput"), button: unlockBtn },
  onFile: load,
  onReset: reset,
});

function pageMarks() {
  return marks.get(page) || [];
}

function count() {
  return Array.from(marks.values()).reduce((n, a) => n + a.length, 0);
}

function sync() {
  prevBtn.disabled = busy || !doc || page <= 1;
  nextBtn.disabled = busy || !doc || page >= doc.numPages;
  pageInput.disabled = busy;
  undoBtn.disabled = busy || !pageMarks().length;
  clearPageBtn.disabled = undoBtn.disabled;
  addBtn.disabled = busy || !base;
  saveBtn.disabled = busy || !count();
  summary.textContent = `${pageMarks().length} redactions on this page · ${count()} in this document.`;
  editor.inert = busy;
  unlockBtn.disabled = busy;
}

function reset() {
  generation++;
  runner.close();
  doc?.loadingTask.destroy().catch(() => {});
  doc = null;
  if (base) base.width = base.height = 0;
  base = null;
  preview.width = preview.height = 1;
  drag = null;
  marks = new Map();
  page = 1;
  busy = false;
  editor.hidden = true;
  sync();
}

async function load() {
  const token = ++generation;
  busy = true;
  sync();
  tool.showMsg("info", "Opening PDF…", true);
  let opened;
  try {
    opened = await openPdf(new Uint8Array(await tool.file.arrayBuffer()), tool.password);
  } catch (err) {
    if (token !== generation) return;
    busy = false;
    sync();
    if (err.code === "engine") tool.showMsg("error", ENGINE_FAILED);
    else tool.fail({ [err.code]: true }, damaged("read"));
    return;
  }
  if (token !== generation) {
    opened.loadingTask.destroy().catch(() => {});
    return;
  }
  doc = opened;
  passwordForm.hidden = true;
  editor.hidden = false;
  pageCount.textContent = "of " + doc.numPages;
  await showPage(1);
}

async function showPage(n) {
  if (!doc || !Number.isInteger(n) || n < 1 || n > doc.numPages) {
    pageInput.value = String(page);
    return;
  }
  const token = ++generation;
  busy = true;
  sync();
  page = n;
  pageInput.value = String(n);
  drag = null;
  if (base) base.width = base.height = 0;
  base = null;
  preview.width = preview.height = 1;
  tool.showMsg("info", `Drawing page ${n}…`, true);
  try {
    const p = await doc.getPage(n);
    const v = p.getViewport({ scale: 1 });
    const scale = Math.min(1.5, 1300 / Math.max(v.width, v.height));
    const canvas = await drawPdfPage(p, p.getViewport({ scale }));
    if (token !== generation) {
      canvas.width = canvas.height = 0;
      return;
    }
    base = canvas;
    preview.width = base.width;
    preview.height = base.height;
    paint();
    tool.hideMsg();
  } catch {
    if (token !== generation) return;
    tool.showMsg("error", "Couldn't draw this page. Remove the file and try again, or try another page.");
  } finally {
    if (token === generation) {
      busy = false;
      sync();
    }
  }
}

function paint(extra) {
  if (!base) return;
  const ctx = preview.getContext("2d", { alpha: false });
  ctx.drawImage(base, 0, 0);
  ctx.fillStyle = "#000";
  for (const rect of [...pageMarks(), ...(extra ? [extra] : [])]) {
    const b = pixelBounds(rect, preview.width, preview.height);
    ctx.fillRect(b.x, b.y, b.right - b.x, b.bottom - b.y);
  }
}

function point(e) {
  const b = preview.getBoundingClientRect();
  return { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height };
}

function add(rect) {
  if (!rect || !base || busy) return;
  marks.set(page, [...pageMarks(), rect]);
  tool.clearResult();
  paint();
  sync();
}

preview.addEventListener("pointerdown", e => {
  if (busy || !base || drag || e.button !== 0) return;
  e.preventDefault();
  drag = { start: point(e), id: e.pointerId };
  preview.setPointerCapture(e.pointerId);
});
preview.addEventListener("pointermove", e => {
  if (drag?.id !== e.pointerId) return;
  const p = point(e);
  paint(rectangle(drag.start.x, drag.start.y, p.x, p.y));
});
preview.addEventListener("pointerup", e => {
  if (drag?.id !== e.pointerId) return;
  const p = point(e);
  const rect = rectangle(drag.start.x, drag.start.y, p.x, p.y);
  drag = null;
  if (rect) add(rect);
  else paint();
});
preview.addEventListener("pointercancel", () => {
  drag = null;
  paint();
});
preview.addEventListener("lostpointercapture", () => {
  drag = null;
  paint();
});

addBtn.addEventListener("click", () => {
  const fields = [leftInput, topInput, widthInput, heightInput];
  if (fields.some(el => !el.value.trim() || !el.checkValidity())) {
    tool.showMsg("error", "Enter percentages between 0 and 100. Width and height must be positive.");
    return;
  }
  const [x, y, w, h] = fields.map(el => Number(el.value) / 100);
  if (x + w > 1.000000001 || y + h > 1.000000001 || w <= 0 || h <= 0) {
    tool.showMsg("error", "The rectangle must stay inside the page.");
    return;
  }
  tool.hideMsg();
  add(rectangle(x, y, x + w, y + h));
});

function replacePageMarks(list) {
  marks.set(page, list);
  tool.clearResult();
  paint();
  sync();
}
undoBtn.addEventListener("click", () => replacePageMarks(pageMarks().slice(0, -1)));
clearPageBtn.addEventListener("click", () => replacePageMarks([]));
prevBtn.addEventListener("click", () => showPage(page - 1));
nextBtn.addEventListener("click", () => showPage(page + 1));
pageInput.addEventListener("change", () => showPage(Number(pageInput.value)));
pageInput.addEventListener("keydown", e => {
  if (e.key === "Enter") showPage(Number(pageInput.value));
});

async function save() {
  if (busy || !doc || !count()) return;
  const token = ++generation, source = doc;
  busy = true;
  sync();
  tool.clearResult();
  const output = freshPdf();
  let capped = false, outputBytes = 0;
  try {
    for (let n = 1; n <= source.numPages; n++) {
      tool.showMsg("info", `Redacting page ${n} of ${source.numPages}…`, true);
      const p = await source.getPage(n);
      const v = p.getViewport({ scale: 1 });
      const fitted = fitScale(v, 200);
      capped ||= fitted.capped;
      const canvas = await drawPdfPage(p, p.getViewport({ scale: fitted.scale }));
      try {
        if (token !== generation) return;
        const width = canvas.width, height = canvas.height;
        const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
        const r = await runner.run({ rgba: rgba.buffer, width, height, rects: marks.get(n) || [] }, [rgba.buffer]);
        if (token !== generation) return;
        if (r.error || !r.data) throw new Error("Encoding failed");
        outputBytes += r.data.byteLength;
        if (outputBytes > 150 * 1024 * 1024) throw new Error("The redacted copy is too large. Split the original PDF into smaller files first.");
        output.add({ width, height, data: r.data, pageWidth: v.width, pageHeight: v.height });
      } finally {
        canvas.width = canvas.height = 0;
        p.cleanup();
      }
    }
    if (token !== generation) return;
    const bytes = new Uint8Array(await output.finish().arrayBuffer());
    if (token !== generation) return;
    statPages.textContent = String(source.numPages);
    tool.showResult(bytes, "_redacted");
    const note = bytes.length > tool.file.size ? "The new file is larger than the original. " : "";
    tool.showMsg("info", note + (capped ? "Large pages were rasterized at a lower resolution. " : "") + "The redacted copy is image-only and not password protected. Verify every page before sharing.");
  } catch (error) {
    if (token === generation) tool.showMsg("error", (error.message?.startsWith("The redacted copy is too large") ? error.message + " " : "Couldn't produce the complete redacted PDF. ") + "No partial file was saved.");
  } finally {
    if (token === generation) {
      busy = false;
      sync();
    }
  }
}
saveBtn.addEventListener("click", save);
