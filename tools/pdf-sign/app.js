import { initTheme, createStatus, bindDropzone } from "../../assets/js/common.js";
import { openPdf, drawPdfPage } from "../../assets/js/pdfjs.js";
import { sniffFile, decodeImage, MAX_PIXELS } from "../../assets/js/codecs.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { DECODE_ERRORS } from "../../core/image/messages.js";
import { PAD, strokePieces, inkBox, drawInk, inkOps } from "./ink.js";
import { hasClearPixels, keepPicture, liftInk } from "./paper.js";
import { parsePageRanges, pagesIn } from "../../core/pdf/page-ranges.js";
import { stampMatrix, keepOnPage, resizeMark, firstMark, repeatMark } from "./placement.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const stage = $("stage");
const options = $("options");
const view = $("view");
const sheet = $("sheet");
const pageInput = $("pageInput");
const maker = $("maker");
const pad = $("pad");
const makerDone = $("makerDone");
const makerStatus = createStatus($("makerMsg"));

const ZOOMS = [1, 1.5, 2, 3];
const INKS = { black: [13, 14, 16], blue: [22, 53, 158] };
const LINES = { thin: 5, medium: 8, thick: 13 };
const PICTURE_SIDE = 1400;
const REPEAT_HINT = $("repeatNote").textContent;
const REMOVE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

let session = 0;
let drawToken = 0;
let doc = null;
let pageNumber = 1;
let zoom = 0;
let current = null;
let marks = [];
let selected = null;
let nextGroup = 0;
let signatures = [];
const pageInfos = new Map();

const tool = createPdfFileTool({
  worker: "./sign-worker.js",
  password: { form: $("passwordBlock"), input: $("passwordInput"), button: $("unlockBtn") },
  onFile: load,
  onReset: () => {
    session++;
    drawToken++;
    doc?.loadingTask.destroy().catch(() => {});
    doc = null;
    current = null;
    marks = [];
    selected = null;
    pageInfos.clear();
    sheet.replaceChildren();
    stage.hidden = true;
    options.hidden = true;
    $("certNote").hidden = true;
  },
  onBusy: (on) => {
    stage.inert = on;
    options.inert = on;
  },
});

async function load() {
  const mine = session;
  const r = await tool.run({ op: "inspect" }, tool.password ? "Unlocking…" : "Reading your PDF…");
  if (!r || mine !== session) return;
  if (!r.ok) {
    tool.fail(r);
    return;
  }
  if (r.certified) {
    tool.hideMsg();
    $("certNote").hidden = false;
    return;
  }
  await openEditor();
}

async function openEditor() {
  const mine = session;
  $("certNote").hidden = true;
  tool.showMsg("info", "Opening the pages…", true);
  let opened;
  try {
    opened = await openPdf(new Uint8Array(await tool.file.arrayBuffer()), tool.password);
  } catch (err) {
    if (mine === session) tool.showMsg("error", err.code === "engine" ? ENGINE_FAILED : damaged("shown"));
    return;
  }
  if (mine !== session) {
    opened.loadingTask.destroy().catch(() => {});
    return;
  }
  doc = opened;
  tool.hideMsg();
  zoom = 0;
  $("pageCount").textContent = String(doc.numPages);
  $("repeatField").hidden = doc.numPages < 2;
  stage.hidden = false;
  options.hidden = false;
  refresh();
  await showPage(1);
}

async function pageInfo(number) {
  if (!pageInfos.has(number)) {
    const page = await doc.getPage(number);
    const { width, height, transform } = page.getViewport({ scale: 1 });
    pageInfos.set(number, { width, height, transform });
  }
  return pageInfos.get(number);
}

function sheetWidth() {
  const room = view.clientWidth - parseFloat(getComputedStyle(view).paddingLeft) * 2;
  return Math.max(120, Math.floor(room * ZOOMS[zoom]));
}

function sizeSheet() {
  if (!current) return;
  const width = sheetWidth();
  sheet.style.width = `${width}px`;
  sheet.style.height = `${(width * current.height) / current.width}px`;
}

async function showPage(number) {
  const token = ++drawToken;
  let info;
  try {
    info = await pageInfo(number);
  } catch {
    if (token === drawToken) $("stageHint").textContent = `Page ${number} couldn't be read.`;
    return;
  }
  if (token !== drawToken) return;
  if (selected && selected.page !== number) selected = null;
  pageNumber = number;
  current = info;
  sheet.replaceChildren();
  sizeSheet();
  for (const mark of marks) if (mark.page === number) sheet.append(markElement(mark));
  refresh();
  await paintPage();
}

async function paintPage() {
  const token = ++drawToken;
  const number = pageNumber;
  const { width, height } = current;
  const wanted = (sheetWidth() / width) * Math.min(3, window.devicePixelRatio || 1);
  const scale = Math.min(wanted, Math.sqrt(MAX_PIXELS / (width * height)));
  let canvas = null;
  let page = null;
  try {
    page = await doc.getPage(number);
    canvas = await drawPdfPage(page, page.getViewport({ scale }));
  } catch {
    if (token !== drawToken) return;
  }
  if (token !== drawToken) {
    if (canvas) canvas.width = canvas.height = 0;
    return;
  }
  sheet.querySelector(".sg-paper")?.remove();
  if (canvas) {
    canvas.className = "sg-paper";
    canvas.setAttribute("aria-hidden", "true");
    sheet.prepend(canvas);
  }
  sheet.dataset.failed = String(!canvas);
  hintStage();
}

function hintStage() {
  let text = "Press Add signature to draw one or upload a picture.";
  if (sheet.dataset.failed === "true") text = "This page couldn't be drawn. You can still place a signature on it.";
  else if (marks.some((m) => m.page === pageNumber)) text = "Drag a signature to move it, or drag its corner to resize it. With a keyboard, use the arrow keys, + and −, and Delete.";
  else if (marks.length || signatures.length) text = "Nothing on this page yet.";
  if ($("stageHint").textContent !== text) $("stageHint").textContent = text;
}

function layMark(mark) {
  const { style } = mark.el;
  style.left = `${(mark.x / current.width) * 100}%`;
  style.top = `${(mark.y / current.height) * 100}%`;
  style.width = `${(mark.w / current.width) * 100}%`;
  style.height = `${(mark.h / current.height) * 100}%`;
}

function changeMark(mark, box) {
  Object.assign(mark, box);
  tool.clearResult();
  if (mark.page === pageNumber) layMark(mark);
  if (mark === selected) syncSize();
}

function edgePull(at, low, high) {
  if (at < low + 36) return -Math.min(14, Math.ceil((low + 36 - at) / 3));
  if (at > high - 36) return Math.min(14, Math.ceil((at - high + 36) / 3));
  return 0;
}

function markElement(mark) {
  const el = document.createElement("div");
  el.className = "sg-mark";
  el.tabIndex = 0;
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", `${mark.sig.name} on page ${mark.page}. Arrow keys move it, plus and minus resize it, Delete removes it.`);
  const img = document.createElement("img");
  img.src = mark.sig.url;
  img.alt = "";
  img.draggable = false;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "sg-remove";
  remove.setAttribute("aria-label", "Remove this signature");
  remove.innerHTML = REMOVE_ICON;
  const corner = document.createElement("span");
  corner.className = "sg-corner";
  corner.setAttribute("aria-hidden", "true");
  el.append(img, remove, corner);
  mark.el = el;
  layMark(mark);

  let drag = null;
  const pointAt = () => {
    const box = sheet.getBoundingClientRect();
    const perPoint = current.width / box.width;
    return { x: (drag.x - box.left) * perPoint, y: (drag.y - box.top) * perPoint };
  };
  const follow = () => {
    const at = pointAt();
    const { from, start } = drag;
    const dx = at.x - start.x;
    const dy = at.y - start.y;
    if (drag.resize) {
      const ratio = from.h / from.w;
      changeMark(mark, resizeMark(from, current, from.w + (dx + dy * ratio) / (1 + ratio * ratio)));
    } else {
      changeMark(mark, keepOnPage({ ...from, x: from.x + dx, y: from.y + dy }, current));
    }
  };
  const scrollAlong = () => {
    if (!el.isConnected) drag = null;
    if (!drag) return;
    if (drag.moved) {
      const frame = view.getBoundingClientRect();
      const down = edgePull(drag.y, Math.max(0, document.querySelector(".site-header").getBoundingClientRect().bottom), window.innerHeight);
      const right = edgePull(drag.x, frame.left, frame.right);
      if (down) window.scrollBy(0, down);
      if (right) view.scrollLeft += right;
      if (down || right) follow();
    }
    requestAnimationFrame(scrollAlong);
  };
  el.addEventListener("pointerdown", (e) => {
    if (drag || e.button !== 0 || remove.contains(e.target)) return;
    select(mark);
    el.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: { x: mark.x, y: mark.y, w: mark.w, h: mark.h }, resize: e.target === corner, moved: false };
    drag.start = pointAt();
    requestAnimationFrame(scrollAlong);
  });
  el.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.moved = true;
    follow();
  });
  const stop = (e) => {
    if (drag && e.pointerId === drag.id) drag = null;
  };
  el.addEventListener("pointerup", stop);
  el.addEventListener("pointercancel", stop);
  el.addEventListener("focus", () => select(mark));
  remove.addEventListener("click", () => removeMark(mark));
  el.addEventListener("keydown", (e) => {
    if (e.target !== el || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = e.shiftKey ? 10 : 1;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (move) changeMark(mark, keepOnPage({ ...mark, x: mark.x + move[0], y: mark.y + move[1] }, current));
    else if (e.key === "+" || e.key === "=") changeMark(mark, resizeMark(mark, current, mark.w * 1.05));
    else if (e.key === "-" || e.key === "_") changeMark(mark, resizeMark(mark, current, mark.w / 1.05));
    else if (e.key === "Delete" || e.key === "Backspace") {
      removeMark(mark);
      $("addBtn").focus();
    } else return;
    e.preventDefault();
  });
  return el;
}

function select(mark) {
  if (selected === mark) return;
  selected = mark;
  $("repeatNote").textContent = REPEAT_HINT;
  refresh();
}

function removeMark(mark) {
  marks = marks.filter((m) => m !== mark);
  mark.el?.remove();
  if (selected === mark) selected = null;
  tool.clearResult();
  refresh();
}

function syncSize() {
  if (selected) $("sizeInput").value = String((selected.w / current.width) * 100);
}

function refresh() {
  for (const mark of marks) mark.el?.classList.toggle("is-selected", mark === selected);
  pageInput.value = String(pageNumber);
  $("prevBtn").disabled = pageNumber <= 1;
  $("nextBtn").disabled = !doc || pageNumber >= doc.numPages;
  $("zoomOutBtn").disabled = zoom === 0;
  $("zoomInBtn").disabled = zoom === ZOOMS.length - 1;
  $("selectedPanel").hidden = !selected;
  syncSize();
  $("saveBtn").disabled = !marks.length;
  $("clearMarksBtn").disabled = !marks.length;
  $("addLabel").textContent = signatures.length ? "New signature" : "Add signature";
  $("tray").hidden = !signatures.length;
  $("trayHint").textContent = signatures.length ? "Press one to put it on this page." : "None yet. Add one to get started.";
  listPages();
  hintStage();
}

function listPages() {
  const counts = new Map();
  for (const mark of marks) counts.set(mark.page, (counts.get(mark.page) || 0) + 1);
  const numbers = [...counts.keys()].sort((a, b) => a - b);
  $("placedField").hidden = !numbers.length || !doc || doc.numPages < 2;
  const chips = numbers.slice(0, 12).map((number) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "size-pick";
    chip.textContent = `Page ${number}${counts.get(number) > 1 ? ` (${counts.get(number)})` : ""}`;
    chip.setAttribute("aria-pressed", String(number === pageNumber));
    chip.addEventListener("click", () => {
      showPage(number);
      stage.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    return chip;
  });
  if (numbers.length > 12) {
    const more = document.createElement("span");
    more.className = "hint sg-more";
    more.textContent = `and ${numbers.length - 12} more`;
    chips.push(more);
  }
  $("placedPages").replaceChildren(...chips);
}

function visibleCenter() {
  const box = sheet.getBoundingClientRect();
  const frame = view.getBoundingClientRect();
  const middle = (a0, a1, b0, b1) => (Math.max(a0, b0) + Math.min(a1, b1)) / 2;
  const perPoint = current.width / box.width;
  const x = middle(box.left, box.right, frame.left, frame.right);
  const y = middle(box.top, box.bottom, 0, window.innerHeight);
  return { x: (x - box.left) * perPoint, y: (y - box.top) * perPoint };
}

function place(sig) {
  const center = visibleCenter();
  const taken = marks.filter((m) => m.page === pageNumber).length;
  center.x += taken * 14;
  center.y += taken * 14;
  const mark = { sig, page: pageNumber, group: ++nextGroup, ...firstMark(sig.height / sig.width, current, center) };
  marks.push(mark);
  sheet.append(markElement(mark));
  tool.clearResult();
  selected = mark;
  refresh();
  mark.el.focus({ preventScroll: true });
}

function addSignature(sig) {
  sig.name = `Signature ${(signatures.at(-1)?.number || 0) + 1}`;
  sig.number = (signatures.at(-1)?.number || 0) + 1;
  signatures.push(sig);
  const item = document.createElement("li");
  item.className = "sg-tray-item";
  const use = document.createElement("button");
  use.type = "button";
  use.className = "sg-tray-use";
  use.setAttribute("aria-label", `Put ${sig.name} on this page`);
  const img = document.createElement("img");
  img.src = sig.url;
  img.alt = "";
  use.append(img);
  use.addEventListener("click", () => place(sig));
  const drop = document.createElement("button");
  drop.type = "button";
  drop.className = "btn-danger-ghost";
  drop.textContent = "Delete";
  drop.setAttribute("aria-label", `Delete ${sig.name} from every page`);
  drop.addEventListener("click", () => {
    signatures = signatures.filter((s) => s !== sig);
    for (const mark of marks.filter((m) => m.sig === sig)) removeMark(mark);
    item.remove();
    URL.revokeObjectURL(sig.url);
    refresh();
  });
  item.append(use, drop);
  $("tray").append(item);
  place(sig);
}

async function repeat({ list = [], error }) {
  const mark = selected;
  const targets = pagesIn(list).filter((n) => n !== mark.page);
  if (!targets.length) {
    $("repeatNote").textContent = error || `Type page numbers from 1 to ${doc.numPages}, like 2-4, 7.`;
    return;
  }
  const mine = session;
  const from = await pageInfo(mark.page);
  const copies = [];
  for (const page of targets) {
    copies.push({ sig: mark.sig, page, group: mark.group, ...repeatMark(mark, from, await pageInfo(page)) });
    if (mine !== session) return;
  }
  const replaced = new Set(targets);
  marks = marks.filter((m) => m === mark || m.group !== mark.group || !replaced.has(m.page)).concat(copies);
  tool.clearResult();
  refresh();
  $("repeatInput").value = "";
  $("repeatNote").textContent = `Added to ${targets.length} more ${targets.length === 1 ? "page" : "pages"}. You can still move each one.`;
}

async function save() {
  if (!marks.length) return;
  const mine = session;
  const used = [...new Set(marks.map((m) => m.sig))];
  const stamps = [];
  for (const mark of marks) stamps.push({ page: mark.page, sig: used.indexOf(mark.sig), matrix: stampMatrix((await pageInfo(mark.page)).transform, mark) });
  if (mine !== session) return;
  const r = await tool.run({ op: "sign", signatures: used.map((s) => s.data), stamps }, "Adding your signature…");
  if (!r || mine !== session) return;
  if (!r.ok) {
    tool.fail(r, "Couldn't save the signed PDF.");
    return;
  }
  const notes = [];
  if (r.covered.length) {
    const many = r.covered.length > 1;
    notes.push(`On page${many ? "s" : ""} ${r.covered.slice(0, 8).join(", ")}${r.covered.length > 8 ? " and others" : ""}, a filled-in box or a comment sits on top of the signature and may hide part of it. Check before you send it.`);
  }
  if (tool.password) notes.push("It opens with the same password as before.");
  $("resultNote").textContent = notes.join(" ");
  $("resultNote").hidden = !notes.length;
  $("statMarks").textContent = String(marks.length);
  tool.showResult(r.bytes, "_signed");
}

$("certBtn").addEventListener("click", openEditor);
$("prevBtn").addEventListener("click", () => showPage(pageNumber - 1));
$("nextBtn").addEventListener("click", () => showPage(pageNumber + 1));
pageInput.addEventListener("change", () => {
  const n = Math.round(Number(pageInput.value));
  if (n >= 1 && n <= doc.numPages) showPage(n);
  else pageInput.value = String(pageNumber);
});
pageInput.addEventListener("focus", () => pageInput.select());

function setZoom(next) {
  zoom = Math.min(ZOOMS.length - 1, Math.max(0, next));
  const x = (view.scrollLeft + view.clientWidth / 2) / view.scrollWidth;
  sizeSheet();
  if (selected) selected.el.scrollIntoView({ block: "nearest", inline: "center" });
  else view.scrollLeft = x * view.scrollWidth - view.clientWidth / 2;
  refresh();
  paintPage();
}

$("zoomInBtn").addEventListener("click", () => setZoom(zoom + 1));
$("zoomOutBtn").addEventListener("click", () => setZoom(zoom - 1));

let viewWidth = 0;
let resizeTimer = 0;
new ResizeObserver(() => {
  if (!current || view.clientWidth === viewWidth) return;
  viewWidth = view.clientWidth;
  sizeSheet();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => current && paintPage(), 200);
}).observe(view);

view.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".sg-mark") || !selected) return;
  selected = null;
  refresh();
});

$("sizeInput").addEventListener("input", () => {
  if (!selected) return;
  const w = (Number($("sizeInput").value) / 100) * current.width;
  const h = (w * selected.h) / selected.w;
  changeMark(selected, keepOnPage({ x: selected.x + (selected.w - w) / 2, y: selected.y + (selected.h - h) / 2, w, h }, current));
});
$("repeatBtn").addEventListener("click", () => repeat(parsePageRanges($("repeatInput").value, doc.numPages)));
$("repeatInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("repeatBtn").click();
});
$("repeatAllBtn").addEventListener("click", () => repeat({ list: [[1, doc.numPages]] }));
$("clearMarksBtn").addEventListener("click", () => {
  for (const mark of marks) mark.el?.remove();
  marks = [];
  selected = null;
  tool.clearResult();
  refresh();
});
$("saveBtn").addEventListener("click", save);

let strokes = [];
let stroke = null;
let penSeen = false;
let frame = 0;
let picture = null;
let lifted = null;
let pictureToken = 0;
let strengthTimer = 0;

const choice = (name) => maker.querySelector(`input[name="${name}"]:checked`).value;
const allPieces = () => [...strokes, ...(stroke ? [stroke.points] : [])].flatMap((points) => strokePieces(points, LINES[choice("line")]));

function paintPad() {
  frame = 0;
  const width = pad.clientWidth;
  if (!width) return;
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  const w = Math.round(width * ratio);
  const h = Math.round((w * PAD.height) / PAD.width);
  if (pad.width !== w || pad.height !== h) {
    pad.width = w;
    pad.height = h;
  }
  const ctx = pad.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  drawInk(ctx, allPieces(), INKS[choice("ink")], w / PAD.width);
}

function syncMaker() {
  const drawing = choice("source") === "draw";
  const empty = !strokes.length && !stroke;
  $("drawPanel").hidden = !drawing;
  $("picturePanel").hidden = drawing;
  $("padHint").hidden = !empty;
  $("undoBtn").disabled = empty;
  $("wipeBtn").disabled = empty;
  $("pictureDrop").hidden = Boolean(picture);
  $("pictureEdit").hidden = !picture;
  $("strengthField").hidden = !$("liftCheck").checked;
  makerDone.disabled = drawing ? empty : !lifted;
  if (drawing && !frame) frame = requestAnimationFrame(paintPad);
}

function padPoint(e) {
  const box = pad.getBoundingClientRect();
  return {
    x: ((e.clientX - box.left) / box.width) * PAD.width,
    y: ((e.clientY - box.top) / box.height) * PAD.height,
    t: e.timeStamp,
    pressure: e.pointerType === "pen" ? e.pressure : 0,
  };
}

pad.addEventListener("pointerdown", (e) => {
  if (stroke || e.button !== 0 || (penSeen && e.pointerType === "touch")) return;
  if (e.pointerType === "pen") penSeen = true;
  e.preventDefault();
  pad.setPointerCapture(e.pointerId);
  stroke = { id: e.pointerId, points: [padPoint(e)] };
  syncMaker();
});
pad.addEventListener("pointermove", (e) => {
  if (!stroke || e.pointerId !== stroke.id) return;
  const events = e.getCoalescedEvents?.() || [];
  for (const each of events.length ? events : [e]) {
    const point = padPoint(each);
    const last = stroke.points.at(-1);
    if (Math.hypot(point.x - last.x, point.y - last.y) >= 1.5) stroke.points.push(point);
  }
  if (!frame) frame = requestAnimationFrame(paintPad);
});
function endStroke(e) {
  if (!stroke || e.pointerId !== stroke.id) return;
  strokes.push(stroke.points);
  stroke = null;
  syncMaker();
}
pad.addEventListener("pointerup", endStroke);
pad.addEventListener("pointercancel", endStroke);
new ResizeObserver(() => {
  if (!frame) frame = requestAnimationFrame(paintPad);
}).observe(pad);

$("undoBtn").addEventListener("click", () => {
  strokes.pop();
  syncMaker();
});
$("wipeBtn").addEventListener("click", () => {
  strokes = [];
  syncMaker();
});
for (const input of maker.querySelectorAll('input[type="radio"]')) {
  input.addEventListener("change", () => {
    makerStatus.hideMsg();
    syncMaker();
  });
}

function dropPicture() {
  pictureToken++;
  clearTimeout(strengthTimer);
  if (picture) picture.canvas.width = picture.canvas.height = 0;
  picture = null;
  lifted = null;
}

function closeMaker() {
  strokes = [];
  stroke = null;
  dropPicture();
  makerStatus.hideMsg();
  if (maker.open) maker.close();
}

$("addBtn").addEventListener("click", () => {
  maker.showModal();
  syncMaker();
});
$("makerClose").addEventListener("click", closeMaker);
$("makerCancel").addEventListener("click", closeMaker);
maker.addEventListener("close", closeMaker);

async function pickPicture(file) {
  dropPicture();
  const token = pictureToken;
  makerStatus.showMsg("info", "Reading the picture…", true);
  syncMaker();
  let bitmap = null;
  try {
    const { kind } = await sniffFile(file);
    if (token !== pictureToken) return;
    if (!kind || kind === "gif") {
      makerStatus.showMsg("error", "Choose a JPG, PNG, WebP, HEIC or AVIF picture.");
      return;
    }
    bitmap = await decodeImage(file, kind, (text) => token === pictureToken && makerStatus.showMsg("info", text, true));
  } catch (err) {
    if (token === pictureToken) makerStatus.showMsg("error", DECODE_ERRORS[err.code] || DECODE_ERRORS.decode);
    return;
  }
  if (token !== pictureToken) {
    bitmap.close();
    return;
  }
  const shrink = Math.min(1, PICTURE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * shrink));
  canvas.height = Math.max(1, Math.round(bitmap.height * shrink));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  picture = { canvas };
  $("liftCheck").checked = !hasClearPixels(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
  $("strengthInput").value = "50";
  liftPicture();
}

function liftPicture() {
  if (!picture) return;
  const { canvas } = picture;
  const { data, width, height } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  lifted = $("liftCheck").checked ? liftInk(data, width, height, Number($("strengthInput").value)) : keepPicture(data, width, height);
  if (lifted) {
    makerStatus.hideMsg();
    paintPicture($("picturePreview"), lifted);
  } else {
    $("picturePreview").width = $("picturePreview").height = 1;
    makerStatus.showMsg("error", $("liftCheck").checked ? "Couldn't find a signature in this picture. Move the slider left, or use a clearer photo with dark ink on light paper." : "This picture is empty.");
  }
  syncMaker();
}

function paintPicture(canvas, { width, height, rgb, alpha }) {
  canvas.width = width;
  canvas.height = height;
  const image = new ImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    image.data[i * 4] = rgb[i * 3];
    image.data[i * 4 + 1] = rgb[i * 3 + 1];
    image.data[i * 4 + 2] = rgb[i * 3 + 2];
    image.data[i * 4 + 3] = alpha ? alpha[i] : 255;
  }
  canvas.getContext("2d").putImageData(image, 0, 0);
}

bindDropzone($("pictureDrop"), $("pictureInput"), (files) => pickPicture(files[0]));
$("liftCheck").addEventListener("change", liftPicture);
$("strengthInput").addEventListener("input", () => {
  clearTimeout(strengthTimer);
  strengthTimer = setTimeout(liftPicture, 120);
});
$("turnBtn").addEventListener("click", () => {
  const from = picture.canvas;
  const canvas = document.createElement("canvas");
  canvas.width = from.height;
  canvas.height = from.width;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.translate(canvas.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(from, 0, 0);
  from.width = from.height = 0;
  picture = { canvas };
  liftPicture();
});
$("otherBtn").addEventListener("click", () => {
  dropPicture();
  makerStatus.hideMsg();
  syncMaker();
  $("pictureInput").click();
});

function drawnSignature(canvas) {
  const pieces = allPieces();
  const color = INKS[choice("ink")];
  const box = inkBox(pieces);
  const scale = Math.min(4, 1200 / box.width, 1200 / box.height);
  canvas.width = Math.max(1, Math.ceil(box.width * scale));
  canvas.height = Math.max(1, Math.ceil(box.height * scale));
  drawInk(canvas.getContext("2d"), pieces, color, scale, box);
  return { kind: "ink", width: box.width, height: box.height, ops: inkOps(pieces, color, box) };
}

makerDone.addEventListener("click", async () => {
  makerDone.disabled = true;
  const mine = session;
  const canvas = document.createElement("canvas");
  let data;
  if (choice("source") === "draw") data = drawnSignature(canvas);
  else {
    data = { kind: "image", ...lifted };
    paintPicture(canvas, lifted);
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  canvas.width = canvas.height = 0;
  if (mine !== session || !maker.open) return;
  if (!blob) {
    makerStatus.showMsg("error", "Couldn't prepare the signature. Please try again.");
    syncMaker();
    return;
  }
  closeMaker();
  addSignature({ data, width: data.width, height: data.height, url: URL.createObjectURL(blob) });
});
