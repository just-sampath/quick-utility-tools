import { initTheme, createJobRunner } from "../../assets/js/common.js";
import { openPdf, drawPdfPage, pdfOps } from "../../assets/js/pdfjs.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_CRASHED, ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { rectangle, fitScale, freshPdf } from "./raster.js";
import { createPageView } from "./page-view.js";
import { createGestures } from "./gestures.js";
import { zoomAt, panBy, toPage, moved, wordAt } from "./view.js";
import { keepText } from "./keep-text.js";
import { pageContent, onPage, imageMatrix } from "./page-content.js";
import { wordFinder } from "./words.js";
import { tipText, pagesOf, resultNotes } from "./messages.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const editor = $("editor");
const options = $("options");
const canvas = $("preview");
const pageInput = $("pageInput");
const pageCount = $("pageCount");
const prevBtn = $("prevBtn");
const nextBtn = $("nextBtn");
const zoomOutBtn = $("zoomOutBtn");
const zoomInBtn = $("zoomInBtn");
const fitBtn = $("fitBtn");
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
const modes = [...document.querySelectorAll('input[name="viewMode"]')];
const saveModes = [...document.querySelectorAll('input[name="saveMode"]')];
const painter = createJobRunner("./redact-worker.js", "module");
const eraser = createJobRunner("./keep-worker.js");
const coarse = matchMedia("(pointer: coarse)").matches;

const TOO_LARGE = "The redacted copy is too large. Split the original PDF into smaller files first.";
const STOPPED = Symbol("stopped");

let doc = null;
let page = 1;
let generation = 0;
let busy = false;
let selected = -1;
let draft = null;
let focus = null;
let glyphs = null;
let opening = null;
let frame = 0;
let marks = new Map();
let past = new Map();

const view = createPageView(canvas);
view.onSharp(paint);

const tool = createPdfFileTool({
  worker: null,
  password: { form: passwordForm, input: $("passwordInput"), button: unlockBtn },
  onFile: load,
  onReset: reset,
});

const pageMarks = () => marks.get(page) || [];
const swap = (list, index, rect) => list.map((r, i) => (i === index ? rect : r));
const count = () => [...marks.values()].reduce((n, list) => n + list.length, 0);
const mode = () => modes.find((m) => m.checked).value;
const percent = (scale) => Math.round(scale * 75) + "%";
const alive = () => !busy && view.ready;

function paint() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    view.paint({ rects: pageMarks(), selected, draft, focus });
  });
}

function say(text) {
  if (tip.textContent !== text) tip.textContent = text;
}

function sync() {
  const ready = alive();
  const here = pageMarks();
  const [least, most] = view.limits;
  const scale = view.view?.scale ?? 1;
  prevBtn.disabled = busy || !doc || page <= 1;
  nextBtn.disabled = busy || !doc || page >= doc.numPages;
  pageInput.disabled = busy;
  zoomOutBtn.disabled = !ready || scale <= least * 1.001;
  zoomInBtn.disabled = !ready || scale >= most * 0.999;
  fitBtn.disabled = !ready;
  fitBtn.textContent = view.view ? percent(scale) : "100%";
  undoBtn.disabled = busy || !past.get(page)?.length;
  deleteBtn.disabled = !ready || !here[selected];
  clearPageBtn.disabled = busy || !here.length;
  addBtn.disabled = !ready;
  updateBtn.disabled = !ready || !here[selected];
  saveBtn.disabled = busy || !count();
  unlockBtn.disabled = busy;
  editor.inert = busy;
  options.inert = busy;
  const pages = [...marks].filter(([, list]) => list.length).map(([n]) => n);
  const total = count();
  summary.textContent = total
    ? `${here.length} ${here.length === 1 ? "box" : "boxes"} on this page, ${total} in the document (${pagesOf(pages)}).`
    : "No boxes yet.";
  canvas.dataset.mode = mode();
  if (ready) say(tipText({ mode: mode(), coarse, selected: Boolean(here[selected]) }));
  paint();
}

function look(next) {
  view.look(next);
  const [least, most] = view.limits;
  fitBtn.textContent = percent(next.scale);
  zoomOutBtn.disabled = next.scale <= least * 1.001;
  zoomInBtn.disabled = next.scale >= most * 0.999;
  paint();
}

function fillFields(r) {
  const values = [r.x, r.y, r.right - r.x, r.bottom - r.y];
  fields.forEach((el, i) => (el.value = String(Math.round(values[i] * 1e4) / 100)));
}

function select(index) {
  selected = index;
  if (pageMarks()[index]) fillFields(pageMarks()[index]);
  sync();
}

function replaceMarks(list, before = pageMarks()) {
  past.set(page, [...(past.get(page) || []), before].slice(-60));
  marks.set(page, list);
  tool.clearResult();
}

function add(rect) {
  if (!rect || !alive()) return;
  replaceMarks([...pageMarks(), rect]);
  select(pageMarks().length - 1);
}

function change(index, rect, final, from) {
  const list = swap(pageMarks(), index, rect);
  if (!final) {
    marks.set(page, list);
    paint();
    return;
  }
  replaceMarks(list, swap(list, index, from));
  select(index);
}

function removeBox() {
  if (!alive() || !pageMarks()[selected]) return;
  replaceMarks(pageMarks().filter((_, i) => i !== selected));
  select(-1);
}

async function readGlyphs() {
  const pdfPage = await doc.getPage(page);
  const size = pdfPage.getViewport({ scale: 1 });
  const { glyphs: found } = await pageContent(pdfPage, await pdfOps());
  return found.map((g) => onPage(g, size));
}

async function tap([x, y], type) {
  if (!alive()) return;
  const token = generation;
  let found = null;
  try {
    glyphs ||= readGlyphs();
    found = await glyphs;
  } catch {
    glyphs = null;
  }
  if (token !== generation || !alive()) return;
  const rect = found && wordAt(found, view.page, x, y, (type === "touch" ? 14 : 3) / view.view.scale);
  if (rect) {
    add(rect);
    return;
  }
  select(-1);
  if (!found?.some((g) => g.text.trim())) say(`This page has no words to pick up. ${mode() === "draw" ? "Drag" : "Switch to Draw boxes and drag"} over what should go.`);
}

const gestures = createGestures({
  state: () => ({ view: view.view, page: view.page, box: view.box, rects: pageMarks(), selected, mode: mode() }),
  look,
  add,
  change,
  select,
  tap,
  draft(rect) {
    draft = rect;
    paint();
  },
  focus(point) {
    focus = point;
    paint();
  },
  scroll(by) {
    window.scrollBy(0, by);
  },
});

function reset() {
  generation++;
  opening?.abort();
  painter.close();
  eraser.close();
  gestures.cancel();
  view.close();
  doc?.loadingTask.destroy().catch(() => {});
  doc = null;
  glyphs = null;
  marks = new Map();
  past = new Map();
  page = 1;
  selected = -1;
  busy = false;
  editor.hidden = true;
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
  editor.hidden = false;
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
  gestures.cancel();
  view.close();
  busy = true;
  page = n;
  pageInput.value = String(n);
  const focused = document.activeElement;
  selected = -1;
  glyphs = null;
  tool.hideMsg();
  sync();
  say(`Opening page ${n}…`);
  try {
    await view.open(await doc.getPage(n), job.signal);
  } catch {
    if (token === generation) tool.showMsg("error", "Couldn't draw this page. Remove the file and try again, or try another page.");
  }
  if (token !== generation) return;
  busy = false;
  if (!view.ready) say("");
  sync();
  if (editor.contains(focused) && !focused.disabled) focused.focus({ preventScroll: true });
}

const spot = (e) => {
  const b = canvas.getBoundingClientRect();
  return { id: e.pointerId, type: e.pointerType, x: e.clientX - b.left, y: e.clientY - b.top };
};

function follow() {
  if (gestures.step()) requestAnimationFrame(follow);
  else following = false;
}
let following = false;

canvas.addEventListener("pointerdown", (e) => {
  if (!alive() || (e.button > 0 && e.button !== 1)) return;
  if (!gestures.down({ ...spot(e), pan: e.button === 1 })) return;
  e.preventDefault();
  canvas.focus({ preventScroll: true });
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {}
});
canvas.addEventListener("pointermove", (e) => {
  const list = e.getCoalescedEvents?.() || [];
  gestures.move(spot(list.at(-1) || e));
  if (!following && ["draw", "move", "stretch"].includes(gestures.kind)) {
    following = true;
    requestAnimationFrame(follow);
  }
});
canvas.addEventListener("pointerup", (e) => gestures.up(spot(e)));
for (const type of ["pointercancel", "lostpointercapture"]) canvas.addEventListener(type, (e) => gestures.cancel(e.pointerId));
canvas.addEventListener("contextmenu", (e) => {
  if (gestures.touches) e.preventDefault();
});
canvas.addEventListener("wheel", (e) => {
  if (!alive()) return;
  const step = e.deltaMode ? 24 : 1;
  const { x, y } = spot(e);
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    look(zoomAt(view.view, view.page, view.box, Math.exp((-e.deltaY * step) / 240), x, y));
    return;
  }
  const { view: next, left } = panBy(view.view, view.page, view.box, -(e.shiftKey ? e.deltaY : e.deltaX) * step, e.shiftKey ? 0 : -e.deltaY * step);
  if (next.x === view.view.x && next.y === view.view.y) return;
  e.preventDefault();
  look(next);
  if (Math.abs(left[1]) > 1) window.scrollBy(0, -left[1]);
}, { passive: false });

function zoom(by) {
  if (alive()) look(zoomAt(view.view, view.page, view.box, by, view.box.width / 2, view.box.height / 2));
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

canvas.addEventListener("keydown", (e) => {
  if (!alive() || e.ctrlKey || e.metaKey || e.altKey) return;
  const own = pageMarks()[selected];
  const arrow = ARROWS[e.key];
  if (arrow && own) {
    const by = e.shiftKey ? 10 : 1;
    change(selected, moved(own, (arrow[0] * by) / view.page.width, (arrow[1] * by) / view.page.height), true, own);
  } else if (arrow) {
    look(panBy(view.view, view.page, view.box, -arrow[0] * 60, -arrow[1] * 60).view);
  } else if (e.key === "Delete" || e.key === "Backspace") {
    removeBox();
  } else if (e.key === "Escape") {
    if (gestures.kind) gestures.cancel();
    else select(-1);
  } else if (e.key === "Enter" && pageMarks().length) {
    select((selected + (e.shiftKey ? pageMarks().length - 1 : 1) + pageMarks().length) % pageMarks().length);
  } else if (e.key === "+" || e.key === "=") {
    zoom(1.4);
  } else if (e.key === "-") {
    zoom(1 / 1.4);
  } else {
    return;
  }
  e.preventDefault();
});

new ResizeObserver(() => {
  if (!view.fitTo()) return;
  gestures.cancel();
  sync();
}).observe(canvas);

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

addBtn.addEventListener("click", () => add(typedBox()));
updateBtn.addEventListener("click", () => {
  const own = pageMarks()[selected];
  const rect = own && typedBox();
  if (rect) change(selected, rect, true, own);
});
undoBtn.addEventListener("click", () => {
  const list = past.get(page);
  if (busy || !list?.length) return;
  marks.set(page, list.at(-1));
  past.set(page, list.slice(0, -1));
  tool.clearResult();
  select(-1);
});
deleteBtn.addEventListener("click", removeBox);
clearPageBtn.addEventListener("click", () => {
  replaceMarks([]);
  select(-1);
});
zoomInBtn.addEventListener("click", () => zoom(1.5));
zoomOutBtn.addEventListener("click", () => zoom(1 / 1.5));
fitBtn.addEventListener("click", () => zoom(0));
prevBtn.addEventListener("click", () => showPage(page - 1));
nextBtn.addEventListener("click", () => showPage(page + 1));
pageInput.addEventListener("change", () => showPage(Number(pageInput.value)));
pageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") showPage(Number(pageInput.value));
});
for (const m of modes) m.addEventListener("change", sync);
for (const m of saveModes) m.addEventListener("change", () => tool.clearResult());
if (coarse) for (const m of modes) m.checked = m.value === "move";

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
  select(-1);
  view.stopSharp();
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
