import {
  initTheme,
  formatBytes,
  createJobRunner,
  createStatus,
  downloadName,
  bindDropzone,
  bindWorkspaceDrop,
  initPasswordToggles,
  moveItem,
} from "../../assets/js/common.js";
import { buildZip } from "../../assets/js/zip.js";
import { isPdfFile, looksLikePdf } from "../../core/pdf/files.js";
import { parsePageRanges } from "../../core/pdf/page-ranges.js";
import { ENGINE_CRASHED, ENGINE_FAILED, REPAIR_HINT, damaged } from "../../core/pdf/messages.js";

initTheme(document.querySelector(".theme-toggle"));

const dz = document.getElementById("dropzone");
const panel = dz.closest(".panel");
const fileInput = document.getElementById("fileInput");
const fileListBar = document.getElementById("fileListBar");
const fileCount = document.getElementById("fileCount");
const fileList = document.getElementById("fileList");
const options = document.getElementById("options");
const splitHow = document.getElementById("splitHow");
const splitSelect = document.getElementById("splitSelect");
const chunkField = document.getElementById("chunkField");
const chunkInput = document.getElementById("chunkInput");
const rangeField = document.getElementById("rangeField");
const rangeLabel = document.getElementById("rangeLabel");
const rangeInput = document.getElementById("rangeInput");
const modeHint = document.getElementById("modeHint");
const runBtn = document.getElementById("runBtn");
const addBtn = document.getElementById("addBtn");
const clearBtn = document.getElementById("clearBtn");
const msg = document.getElementById("msg");
const result = document.getElementById("result");
const resultTitle = document.getElementById("resultTitle");
const statFilesWrap = document.getElementById("statFilesWrap");
const statFilesLabel = document.getElementById("statFilesLabel");
const statFiles = document.getElementById("statFiles");
const statPages = document.getElementById("statPages");
const statSize = document.getElementById("statSize");
const resultNote = document.getElementById("resultNote");
const downloadBtn = document.getElementById("downloadBtn");
const itemTemplate = document.getElementById("itemTemplate");

const runner = createJobRunner("./merge-split-worker.js");
const { showMsg, hideMsg } = createStatus(msg);

const MODE_TEXT = {
  merge: { button: "Merge PDFs", hint: "PDFs are joined in the order shown." },
  split: { button: "Split PDF", hint: "Splits the first PDF into separate files as a ZIP." },
  extract: {
    button: "Extract pages",
    hint: "Enter pages or ranges like 1-3, 5, 8-z (z means the last page). A range like 5-2 puts those pages in reverse order.",
  },
};

let items = [];
let nextItemId = 0;
let working = false;
let runToken = 0;
let outUrl = null;

function mode() {
  return document.querySelector('input[name="mode"]:checked').value;
}

function stripExt(name) {
  return name.replace(/\.[^./]+$/, "");
}

function rangeText([a, b]) {
  return a === b ? String(a) : `${a}-${b}`;
}

function rangeLabelText([a, b]) {
  return a === b ? `page_${a}` : `pages_${a}-${b}`;
}

function isUnused(item) {
  return mode() !== "merge" && items.indexOf(item) > 0;
}

function setItemView(item) {
  const li = item.el;
  const size = li.querySelector(".file-size");
  const form = li.querySelector(".pms-password");
  li.classList.toggle("is-error", item.state === "error" || item.state === "password");
  form.hidden = isUnused(item) || item.state !== "password";
  if (item.state === "checking") {
    size.textContent = `${formatBytes(item.file.size)}, checking…`;
  } else if (item.state === "ready") {
    size.textContent = `${formatBytes(item.file.size)}, ${item.pages} ${item.pages === 1 ? "page" : "pages"}`;
  } else if (item.state === "password") {
    size.textContent = item.wrong ? "Incorrect password. Try again." : "Password required to open this PDF";
  } else {
    size.textContent = item.error;
  }
}

function renderList() {
  const isMerge = mode() === "merge";
  fileList.replaceChildren(...items.map((it) => it.el));
  items.forEach((it, i) => {
    const unused = !isMerge && i > 0;
    it.el.classList.toggle("is-unused", unused);
    it.el.querySelector(".file-badge").hidden = !unused;
    it.el.querySelector(".order-controls").hidden = !isMerge || items.length < 2;
    it.el.querySelector('[data-act="up"]').disabled = working || i === 0;
    it.el.querySelector('[data-act="down"]').disabled = working || i === items.length - 1;
    it.el.querySelector('[data-act="remove"]').disabled = working;
    it.el.querySelector(".pms-password").hidden = unused || it.state !== "password";
  });
  const has = items.length > 0;
  fileListBar.hidden = !has;
  fileCount.textContent = `${items.length} ${items.length === 1 ? "PDF" : "PDFs"}`;
  fileList.hidden = !has;
  options.hidden = !has;
  dz.hidden = has;
  updateControls();
}

function updateControls() {
  const m = mode();
  const split = splitSelect.value;
  splitHow.hidden = m !== "split";
  chunkField.hidden = !(m === "split" && split === "chunks");
  rangeField.hidden = !(m === "extract" || (m === "split" && split === "ranges"));
  rangeLabel.textContent = m === "extract" ? "Pages to extract" : "Page ranges, one file per range";
  modeHint.textContent =
    m === "split" && split === "ranges"
      ? "Each comma-separated range becomes a file (z means the last page, and 5-2 reverses the order)."
      : MODE_TEXT[m].hint;
  runBtn.textContent = MODE_TEXT[m].button;
  options.inert = working;
  const active = m === "merge" ? items : items.slice(0, 1);
  const usable = m === "merge" ? items.length >= 2 : items.length >= 1;
  runBtn.disabled = working || !usable || active.some((it) => it.state !== "ready");
  addBtn.disabled = working;
  clearBtn.disabled = working;
  fileInput.disabled = working;
  addBtn.hidden = m !== "merge";
  clearBtn.hidden = items.length < 2;
}

function clearResult() {
  result.hidden = true;
  if (outUrl) {
    URL.revokeObjectURL(outUrl);
    outUrl = null;
  }
}

async function inspect(item, password) {
  item.state = "checking";
  setItemView(item);
  updateControls();
  let r;
  try {
    r = await runner.run({ op: "inspect", file: item.file, password });
  } catch {
    if (!items.includes(item)) return;
    item.state = "error";
    item.error = ENGINE_CRASHED;
    setItemView(item);
    updateControls();
    return;
  }
  if (!items.includes(item)) return;
  if (r.ok) {
    item.state = "ready";
    item.pages = r.pages;
    item.password = password;
  } else if (r.fatal) {
    item.state = "error";
    item.error = ENGINE_FAILED;
  } else if (r.needsPassword || r.wrongPassword) {
    item.state = "password";
    item.wrong = !!r.wrongPassword;
  } else {
    item.state = "error";
    item.error = damaged("read");
  }
  setItemView(item);
  updateControls();
  if (item.state === "password" && !isUnused(item)) item.el.querySelector(".pms-password input").focus();
}

function createItem(file) {
  const el = itemTemplate.content.firstElementChild.cloneNode(true);
  const item = { id: ++nextItemId, name: file.name, file, pages: 0, password: "", state: "checking", wrong: false, error: "", el };
  el.querySelector(".file-name").textContent = file.name;
  el.querySelector('[data-act="up"]').addEventListener("click", () => move(item, -1));
  el.querySelector('[data-act="down"]').addEventListener("click", () => move(item, 1));
  el.querySelector('[data-act="remove"]').addEventListener("click", () => remove(item));
  const form = el.querySelector(".pms-password");
  const pw = form.querySelector("input");
  initPasswordToggles(el);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!pw.value) return;
    const value = pw.value;
    pw.value = "";
    inspect(item, value);
  });
  return item;
}

function move(item, delta) {
  if (!moveItem(items, item, delta)) return;
  clearResult();
  renderList();
}

function remove(item) {
  items = items.filter((it) => it !== item);
  clearResult();
  hideMsg();
  renderList();
}

async function addFiles(files) {
  if (working) return;
  const single = mode() !== "merge";
  const accepted = [];
  let rejected = 0;
  for (const file of files) {
    if (!isPdfFile(file)) {
      rejected++;
      continue;
    }
    let head;
    try {
      head = await file.slice(0, 1024).arrayBuffer();
    } catch {
      head = null;
    }
    if (!head || !looksLikePdf(head)) {
      rejected++;
      continue;
    }
    accepted.push(createItem(file));
  }
  if (rejected) {
    showMsg("error", rejected === 1 ? "One file was skipped because it isn't a valid PDF." : `${rejected} files were skipped because they aren't valid PDFs.`);
  } else {
    hideMsg();
  }
  if (!accepted.length) return;
  clearResult();
  if (single) {
    items = items.length <= 1 ? accepted : [...accepted, ...items];
    if (!rejected && items.length > 1) {
      showMsg("info", "Only the first PDF is used here. Other files stay ready for Merge.");
    }
  } else {
    items = [...items, ...accepted];
  }
  renderList();
  for (const item of accepted) inspect(item, "");
}

function plan() {
  const m = mode();
  if (m === "merge") {
    return {
      mode: m,
      files: items.map((it) => ({ file: it.file, password: it.password })),
      outputs: [items.map((it, i) => ({ file: i, range: "1-z" }))],
      names: ["merged.pdf"],
      pages: items.reduce((n, it) => n + it.pages, 0),
      title: "Merged PDF ready",
      zipName: "merged.zip",
    };
  }
  const item = items[0];
  const base = stripExt(item.name);
  const files = [{ file: item.file, password: item.password }];
  if (m === "extract") {
    const parsed = parsePageRanges(rangeInput.value, item.pages);
    if (parsed.error) return { error: parsed.error, focus: rangeInput };
    const text = parsed.list.map(rangeText).join(",");
    const count = parsed.list.reduce((n, [a, b]) => n + Math.abs(b - a) + 1, 0);
    return {
      mode: m,
      files,
      outputs: [[{ file: 0, range: text }]],
      names: [downloadName(item.name, "_extracted", "pdf")],
      pages: count,
      title: "Extracted PDF ready",
      zipName: base + "_extracted.zip",
    };
  }
  let list;
  let split = 0;
  if (splitSelect.value === "every") {
    list = Array.from({ length: item.pages }, (_, i) => [i + 1, i + 1]);
    split = 1;
  } else if (splitSelect.value === "chunks") {
    const n = Number(chunkInput.value);
    if (!Number.isInteger(n) || n < 1) return { error: "Enter a whole number of pages per file, 1 or more.", focus: chunkInput };
    list = [];
    for (let a = 1; a <= item.pages; a += n) list.push([a, Math.min(a + n - 1, item.pages)]);
    split = n;
  } else {
    const parsed = parsePageRanges(rangeInput.value, item.pages);
    if (parsed.error) return { error: parsed.error, focus: rangeInput };
    list = parsed.list;
  }
  const used = new Set();
  const names = list.map((r) => {
    let name = `${base}_${rangeLabelText(r)}.pdf`;
    for (let k = 2; used.has(name); k++) name = `${base}_${rangeLabelText(r)}_${k}.pdf`;
    used.add(name);
    return name;
  });
  return {
    mode: m,
    files,
    outputs: list.map((r) => [{ file: 0, range: rangeText(r) }]),
    split,
    names,
    pages: list.reduce((n, [a, b]) => n + Math.abs(b - a) + 1, 0),
    title: list.length === 1 ? "Split PDF ready" : `${list.length} files ready`,
    zipName: base + "_split.zip",
  };
}

async function run() {
  const p = plan();
  if (p.error) {
    showMsg("error", p.error);
    (p.focus || rangeInput).focus();
    return;
  }
  clearResult();
  working = true;
  const token = ++runToken;
  renderList();
  showMsg("info", "Working…", true);
  let r;
  try {
    r = await runner.run({ op: "build", files: p.files, outputs: p.outputs, split: p.split || 0 }, [], (fraction) => {
      if (token === runToken && p.outputs.length > 1) showMsg("info", `Working… ${Math.round(fraction * 100)}%`, true);
    });
  } catch {
    if (token !== runToken) return;
    working = false;
    renderList();
    showMsg("error", ENGINE_CRASHED);
    return;
  }
  if (token !== runToken) return;
  if (!r.ok) {
    working = false;
    renderList();
    showMsg(
      "error",
      r.fatal
        ? ENGINE_FAILED
        : r.passwordProblem
          ? "A PDF in the list couldn't be opened with its password."
          : `The PDF engine couldn't finish. A file may be damaged. ${REPAIR_HINT}`
    );
    return;
  }
  try {
    await finish(p, r.results, token);
  } catch {
    if (token === runToken) {
      clearResult();
      showMsg("error", r.results.length > 1
        ? "Couldn't prepare the ZIP. Try splitting fewer pages at a time."
        : "Couldn't prepare the download. Try again.");
    }
  } finally {
    if (token === runToken) {
      working = false;
      renderList();
    }
  }
}

async function finish(p, results, token) {
  const total = results.reduce((n, b) => n + b.byteLength, 0);
  let blob;
  if (results.length === 1) {
    blob = new Blob([results[0]], { type: "application/pdf" });
    downloadBtn.download = p.names[0];
    downloadBtn.textContent = "Download PDF";
  } else {
    showMsg("info", "Preparing ZIP…", true);
    blob = await buildZip(results.map((bytes, i) => ({ name: p.names[i], bytes })));
    if (token !== runToken) return;
    downloadBtn.download = p.zipName;
    downloadBtn.textContent = "Download all as ZIP";
  }
  outUrl = URL.createObjectURL(blob);
  downloadBtn.href = outUrl;
  resultTitle.textContent = p.title;
  if (p.mode === "merge") {
    statFilesWrap.hidden = false;
    statFilesLabel.textContent = "Merged";
    statFiles.textContent = `${p.files.length} PDFs`;
  } else if (results.length > 1) {
    statFilesWrap.hidden = false;
    statFilesLabel.textContent = "Files";
    statFiles.textContent = `${results.length} PDFs`;
  } else {
    statFilesWrap.hidden = true;
  }
  statPages.textContent = String(p.pages);
  const before = p.files.reduce((n, f) => n + f.file.size, 0);
  const notes = [];
  if (total > before) {
    notes.push(results.length > 1
      ? "Together these files are larger than the original, because fonts and other shared parts are copied into each one."
      : `The new file is larger than the ${p.files.length > 1 ? "originals" : "original"} because the PDF was rewritten.`);
  }
  if (p.files.some((f) => f.password)) notes.push(`${results.length > 1 ? "These files open" : "The new file opens"} without a password.`);
  resultNote.textContent = notes.join(" ");
  resultNote.hidden = !notes.length;
  statSize.textContent = formatBytes(total);
  hideMsg();
  result.hidden = false;
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function resetAll() {
  runToken++;
  runner.cancel();
  working = false;
  items = [];
  clearResult();
  hideMsg();
  renderList();
}

bindDropzone(dz, fileInput, addFiles);
bindWorkspaceDrop(panel, addFiles, () => !working && items.length > 0);

addBtn.addEventListener("click", () => fileInput.click());
clearBtn.addEventListener("click", resetAll);
runBtn.addEventListener("click", run);

for (const radio of document.querySelectorAll('input[name="mode"]')) {
  radio.addEventListener("change", () => {
    clearResult();
    hideMsg();
    if (mode() !== "merge" && items.length > 1) {
      showMsg("info", "Only the first PDF is used here. Other files stay ready for Merge.");
    }
    renderList();
  });
}

splitSelect.addEventListener("change", () => {
  clearResult();
  updateControls();
});

for (const input of [rangeInput, chunkInput]) {
  input.addEventListener("input", () => {
    clearResult();
    hideMsg();
  });
}
