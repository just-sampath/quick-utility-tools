import { initTheme, createJobRunner } from "../../assets/js/common.js";
import { openPdf, drawPdfPage, pdfOps } from "../../assets/js/pdfjs.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_CRASHED, ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { rectangle, fitScale, freshPdf } from "./raster.js";
import { createBoxEditor } from "../../core/redaction/editor.js";
import { wordAt } from "./word-at.js";
import { keepText } from "./keep-text.js";
import { pageContent, onPage, imageMatrix } from "./page-content.js";
import { wordFinder } from "./words.js";
import { tipText, pagesOf, resultNotes } from "./messages.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const stage = $("editor");
const options = $("options");
const pageInput = $("pageInput");
const pageCount = $("pageCount");
const prevBtn = $("prevBtn");
const nextBtn = $("nextBtn");
const tip = $("tip");
const undoBtn = $("undoBtn");
const deleteBtn = $("deleteBtn");
const clearPageBtn = $("clearPageBtn");
const addBtn = $("addBtn");
const updateBtn = $("updateBtn");
const saveBtn = $("saveBtn");
const summary = $("summary");
const fields = [$("leftInput"), $("topInput"), $("widthInput"), $("heightInput")];
const statPages = $("statPages");
const notesList = $("resultNotes");
const passwordForm = $("passwordBlock");
const unlockBtn = $("unlockBtn");
const saveModes = [...document.querySelectorAll('input[name="saveMode"]')];
const painter = createJobRunner("./redact-worker.js", "module");
const eraser = createJobRunner("./keep-worker.js");

const TOO_LARGE = "The redacted copy is too large. Split the original PDF into smaller files first.";
const STOPPED = Symbol("stopped");

let doc = null;
let page = 1;
let generation = 0;
let busy = false;
let glyphs = null;
let opening = null;
let marks = new Map();
let past = new Map();

const tool = createPdfFileTool({
  worker: null,
  password: { form: passwordForm, input: $("passwordInput"), button: unlockBtn },
  onFile: load,
  onReset: reset,
});

const pageMarks = () => marks.get(page) || [];
const count = () => [...marks.values()].reduce((n, list) => n + list.length, 0);

const editor = createBoxEditor({
  canvas: $("preview"),
  zoomOutBtn: $("zoomOutBtn"),
  zoomInBtn: $("zoomInBtn"),
  fitBtn: $("fitBtn"),
  modes: [...document.querySelectorAll('input[name="viewMode"]')],
  percent: (scale) => Math.round(scale * 75) + "%",
  busy: () => busy,
  boxes: pageMarks,
  preview: (list) => marks.set(page, list),
  commit: replaceMarks,
  picked: fillFields,
  changed: sync,
  tap,
});

const paperOf = (pdfPage) => {
  const { width, height } = pdfPage.getViewport({ scale: 1 });
  return {
    width,
    height,
    draw: ({ scale, x = 0, y = 0, ...size }) => drawPdfPage(pdfPage, pdfPage.getViewport({ scale, offsetX: x, offsetY: y }), size),
    close: () => pdfPage.cleanup(),
  };
};

function say(text) {
  if (tip.textContent !== text) tip.textContent = text;
}

function sync() {
  const { ready, selected, mode, coarse } = editor;
  const here = pageMarks();
  prevBtn.disabled = busy || !doc || page <= 1;
  nextBtn.disabled = busy || !doc || page >= doc.numPages;
  pageInput.disabled = busy;
  undoBtn.disabled = busy || !past.get(page)?.length;
  deleteBtn.disabled = !ready || !here[selected];
  clearPageBtn.disabled = busy || !here.length;
  addBtn.disabled = !ready;
  updateBtn.disabled = !ready || !here[selected];
  saveBtn.disabled = busy || !count();
  unlockBtn.disabled = busy;
  stage.inert = busy;
  options.inert = busy;
  const pages = [...marks].filter(([, list]) => list.length).map(([n]) => n);
  const total = count();
  summary.textContent = total
    ? `${here.length} ${here.length === 1 ? "box" : "boxes"} on this page, ${total} in the document (${pagesOf(pages)}).`
    : "No boxes yet.";
  if (ready) say(tipText({ mode, coarse, selected: Boolean(here[selected]) }));
  editor.sync();
}

function fillFields(r) {
  const values = [r.x, r.y, r.right - r.x, r.bottom - r.y];
  fields.forEach((el, i) => (el.value = String(Math.round(values[i] * 1e4) / 100)));
}

function replaceMarks(list, before = pageMarks()) {
  past.set(page, [...(past.get(page) || []), before].slice(-60));
  marks.set(page, list);
  tool.clearResult();
}

async function readGlyphs() {
  const pdfPage = await doc.getPage(page);
  const size = pdfPage.getViewport({ scale: 1 });
  const { glyphs: found } = await pageContent(pdfPage, await pdfOps());
  return found.map((g) => onPage(g, size));
}

async function tap([x, y], type) {
  if (!editor.ready) return;
  const token = generation;
  let found = null;
  try {
    glyphs ||= readGlyphs();
    found = await glyphs;
  } catch {
    glyphs = null;
  }
  if (token !== generation || !editor.ready) return;
  const rect = found && wordAt(found, editor.page, x, y, (type === "touch" ? 14 : 3) / editor.scale);
  if (rect) {
    editor.add(rect);
    return;
  }
  editor.select(-1);
  if (!found?.some((g) => g.text.trim())) say(`This page has no words to pick up. ${editor.mode === "draw" ? "Drag" : "Switch to Draw boxes and drag"} over what should go.`);
}

function reset() {
  generation++;
  opening?.abort();
  painter.close();
  eraser.close();
  editor.close();
  doc?.loadingTask.destroy().catch(() => {});
  doc = null;
  glyphs = null;
  marks = new Map();
  past = new Map();
  page = 1;
  busy = false;
  stage.hidden = true;
  options.hidden = true;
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
  stage.hidden = false;
  options.hidden = false;
  tool.hideMsg();
  pageCount.textContent = "of " + doc.numPages;
  await showPage(1);
}

async function showPage(n) {
  if (!doc || !Number.isInteger(n) || n < 1 || n > doc.numPages) {
    pageInput.value = String(page);
    return;
  }
  const token = ++generation;
  opening?.abort();
  const job = (opening = new AbortController());
  editor.close();
  busy = true;
  page = n;
  pageInput.value = String(n);
  const focused = document.activeElement;
  glyphs = null;
  tool.hideMsg();
  sync();
  say(`Opening page ${n}…`);
  try {
    await editor.open(paperOf(await doc.getPage(n)), job.signal);
  } catch {
    if (token === generation) tool.showMsg("error", "Couldn't draw this page. Remove the file and try again, or try another page.");
  }
  if (token !== generation) return;
  busy = false;
  if (!editor.drawn) say("");
  sync();
  if (stage.contains(focused) && !focused.disabled) focused.focus({ preventScroll: true });
}

function typedBox() {
  if (fields.some((el) => !el.value.trim() || !el.checkValidity())) {
    tool.showMsg("error", "Enter percentages between 0 and 100. Width and height must be positive.");
    return null;
  }
  const [x, y, w, h] = fields.map((el) => Number(el.value) / 100);
  if (x + w > 1.000000001 || y + h > 1.000000001 || w <= 0 || h <= 0) {
    tool.showMsg("error", "The box must stay inside the page.");
    return null;
  }
  tool.hideMsg();
  return rectangle(x, y, x + w, y + h);
}

addBtn.addEventListener("click", () => editor.add(typedBox()));
updateBtn.addEventListener("click", () => {
  const own = pageMarks()[editor.selected];
  const rect = own && typedBox();
  if (rect) editor.change(editor.selected, rect, true, own);
});
undoBtn.addEventListener("click", () => {
  const list = past.get(page);
  if (busy || !list?.length) return;
  marks.set(page, list.at(-1));
  past.set(page, list.slice(0, -1));
  tool.clearResult();
  editor.select(-1);
});
deleteBtn.addEventListener("click", editor.remove);
clearPageBtn.addEventListener("click", () => {
  replaceMarks([]);
  editor.select(-1);
});
prevBtn.addEventListener("click", () => showPage(page - 1));
nextBtn.addEventListener("click", () => showPage(page + 1));
pageInput.addEventListener("change", () => showPage(Number(pageInput.value)));
pageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") showPage(Number(pageInput.value));
});
for (const m of saveModes) m.addEventListener("change", () => tool.clearResult());

async function drawRgba(pdfPage, viewport, extra) {
  const drawn = await drawPdfPage(pdfPage, viewport, extra);
  const { width, height } = drawn;
  const { data } = drawn.getContext("2d").getImageData(0, 0, width, height);
  drawn.width = drawn.height = 0;
  return { rgba: data, width, height };
}

function readPixels(bitmap, x, y, width, height) {
  const small = document.createElement("canvas");
  small.width = width;
  small.height = height;
  const ctx = small.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  small.width = small.height = 0;
  return data;
}

async function pagePicture(source, n, guard) {
  const pdfPage = await guard(source.getPage(n));
  const size = pdfPage.getViewport({ scale: 1 });
  const fitted = fitScale(size, 200);
  const { rgba, width, height } = await guard(drawRgba(pdfPage, pdfPage.getViewport({ scale: fitted.scale })));
  const r = await guard(painter.run({ rgba: rgba.buffer, width, height, rects: marks.get(n) || [] }, [rgba.buffer]));
  if (n !== page) pdfPage.cleanup();
  if (r.error || !r.data) throw new Error("Encoding failed");
  return { width, height, data: r.data, size, capped: fitted.capped };
}

async function savePictures(source, guard, progress) {
  const output = freshPdf();
  let capped = false;
  let total = 0;
  for (let n = 1; n <= source.numPages; n++) {
    progress(`Redacting page ${n} of ${source.numPages}…`);
    const made = await pagePicture(source, n, guard);
    capped ||= made.capped;
    total += made.data.byteLength;
    if (total > 150 * 1024 * 1024) throw new Error(TOO_LARGE);
    output.add({ width: made.width, height: made.height, data: made.data, pageWidth: made.size.width, pageHeight: made.size.height });
  }
  return { bytes: new Uint8Array(await guard(output.finish().arrayBuffer())), capped };
}

async function saveText(source, guard, progress) {
  return keepText({
    doc: source,
    marks,
    OPS: await guard(pdfOps()),
    erase: (job) => eraser.run({ file: tool.file, password: tool.password, ...job }, [], progress),
    async picture(n) {
      const { width, height, data, size } = await pagePicture(source, n, guard);
      return { width, height, data, matrix: imageMatrix(size) };
    },
    reopen: (bytes) => openPdf(bytes),
    render: drawRgba,
    readPixels,
    say: progress,
    guard,
  });
}

async function save() {
  if (busy || !doc || !count()) return;
  const token = ++generation;
  const source = doc;
  const guard = async (work) => {
    const value = await work;
    if (token !== generation) throw STOPPED;
    return value;
  };
  const progress = (text) => {
    if (token === generation) tool.showMsg("info", text, true);
  };
  busy = true;
  editor.select(-1);
  editor.stopSharp();
  tool.clearResult();
  const keep = saveModes.find((m) => m.checked).value === "keep";
  progress(keep ? "Loading the PDF engine…" : "Redacting page 1…");
  $("msg").scrollIntoView({ behavior: "smooth", block: "nearest" });
  try {
    let made = keep ? await saveText(source, guard, progress) : null;
    if (made?.fatal) throw Object.assign(new Error(ENGINE_FAILED), { plain: true });
    const swapped = keep && !made.ok;
    if (!made?.ok) made = await savePictures(source, guard, progress);
    statPages.textContent = String(source.numPages);
    tool.showResult(made.bytes, "_redacted");
    const notes = resultNotes({
      ...made,
      keep: keep && !swapped,
      swapped,
      larger: made.bytes.length > tool.file.size,
      locked: Boolean(tool.password),
      renamed: Boolean(made.words?.length) && wordFinder(made.words).has(tool.file.name.replace(/[_-]+/g, " ")),
      total: source.numPages,
    });
    notesList.replaceChildren(...notes.map((text) => Object.assign(document.createElement("li"), { textContent: text })));
  } catch (error) {
    if (token !== generation || error === STOPPED) return;
    const text = error.plain || error.message === TOO_LARGE ? error.message : error.message === "worker crashed" ? ENGINE_CRASHED : "Couldn't produce the complete redacted PDF.";
    tool.showMsg("error", text + " No partial file was saved.");
  } finally {
    if (token === generation) {
      busy = false;
      sync();
    }
  }
}
saveBtn.addEventListener("click", save);
sync();
