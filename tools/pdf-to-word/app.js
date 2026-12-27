import { initTheme, formatBytes, downloadName } from "../../assets/js/common.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { parsePageRanges, pagesIn } from "../../core/pdf/page-ranges.js";
import { openPdf, drawPdfPage } from "../../assets/js/pdfjs.js";
import { textLines, buildDocx } from "./docx.js";

initTheme(document.querySelector(".theme-toggle"));

const options = document.getElementById("options");
const rangeInput = document.getElementById("rangeInput");
const pagesHint = document.getElementById("pagesHint");
const convertBtn = document.getElementById("convertBtn");
const passwordForm = document.getElementById("passwordBlock");
const result = document.getElementById("result");
const resultNote = document.getElementById("resultNote");
const statPages = document.getElementById("statBefore");
const statSize = document.getElementById("statAfter");
const downloadBtn = document.getElementById("downloadBtn");

let doc = null;
let url = null;
let token = 0;
let working = false;

const tool = createPdfFileTool({
  worker: null,
  password: {
    form: passwordForm,
    input: document.getElementById("passwordInput"),
    button: document.getElementById("unlockBtn"),
  },
  onFile: load,
  onReset: reset,
});

function choice(name) {
  return document.querySelector(`input[name="${name}"]:checked`).value;
}

function clearOutput() {
  if (url) URL.revokeObjectURL(url);
  url = null;
  downloadBtn.removeAttribute("href");
  result.hidden = true;
}

function setBusy(on) {
  working = on;
  convertBtn.disabled = on;
  options.inert = on;
  passwordForm.querySelector("button[type=submit]").disabled = on;
}

function reset() {
  token++;
  setBusy(false);
  options.hidden = true;
  clearOutput();
  doc?.loadingTask.destroy().catch(() => {});
  doc = null;
  rangeInput.value = "";
  pagesHint.textContent = "";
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
  syncPages();
}

function selectedPages() {
  if (choice("pages") === "all") return { pages: Array.from({ length: doc.numPages }, (_, i) => i + 1) };
  const r = parsePageRanges(rangeInput.value, doc.numPages);
  return r.error ? r : { pages: pagesIn(r.list) };
}

function syncPages() {
  const some = choice("pages") === "some";
  rangeInput.hidden = !some;
  if (!doc) return;
  const total = `This PDF has ${doc.numPages} ${doc.numPages === 1 ? "page" : "pages"}.`;
  const r = some && rangeInput.value.trim() ? selectedPages() : null;
  pagesHint.textContent = r?.error || (r ? `${total} ${r.pages.length} selected.` : total);
}

async function readPage(document, number, keepImage) {
  const page = await document.getPage(number);
  try {
    const lines = textLines(await page.getTextContent());
    if (lines.length || !keepImage) return { lines, number };
    const original = page.getViewport({ scale: 1 });
    const scale = Math.min(150 / 72, Math.sqrt(16000000 / (original.width * original.height)), 8192 / original.width, 8192 / original.height);
    const canvas = await drawPdfPage(page, page.getViewport({ scale }));
    try {
      const image = await new Promise((resolve, reject) => canvas.toBlob(b => b?.type === "image/jpeg" ? resolve(b) : reject(new Error("encode")), "image/jpeg", 0.88));
      return { number, image, width: canvas.width, height: canvas.height };
    } finally {
      canvas.width = canvas.height = 0;
    }
  } finally {
    page.cleanup();
  }
}

async function convert() {
  if (!doc || working) return;
  const picked = selectedPages();
  if (picked.error) {
    tool.showMsg("error", picked.error);
    return;
  }
  if (!picked.pages.length) {
    tool.showMsg("error", "Choose at least one page.");
    return;
  }
  const mine = ++token;
  const source = doc;
  const file = tool.file;
  const keepImage = choice("scans") === "image";
  clearOutput();
  setBusy(true);
  const pages = [];
  let imageBytes = 0;
  try {
    for (const number of picked.pages) {
      if (mine !== token) return;
      tool.showMsg("info", `Reading page ${pages.length + 1} of ${picked.pages.length}…`, true);
      const page = await readPage(source, number, keepImage);
      imageBytes += page.image?.size || 0;
      if (imageBytes > 150 * 1024 * 1024) throw new Error("Too many image pages");
      pages.push(page);
    }
    if (mine !== token) return;
    tool.showMsg("info", "Building the Word document…", true);
    const blob = await buildDocx(pages);
    if (mine !== token) return;
    url = URL.createObjectURL(blob);
    downloadBtn.href = url;
    downloadBtn.download = downloadName(file.name, "_editable", "docx");
    statPages.textContent = String(pages.length);
    statSize.textContent = formatBytes(blob.size);
    const scanned = pages.filter(p => p.image).length;
    const skipped = pages.filter(p => !p.image && !p.lines.length).length;
    const notes = [
      `${pages.length - scanned - skipped} pages with editable text.`,
      scanned ? `${scanned} image-only pages kept as pictures, not editable text.` : "",
      skipped ? `${skipped} pages had no extractable text; placeholders added.` : "",
      blob.size > file.size ? "The DOCX is larger than the original PDF." : "",
      "The Word file has no password. Check the reading order and layout before sharing.",
    ];
    resultNote.textContent = notes.filter(Boolean).join(" ");
    tool.hideMsg();
    result.hidden = false;
    result.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch {
    if (mine === token) tool.showMsg("error", "Could not finish the document. Try selecting fewer pages, or download the PDF again if a page is damaged.");
  } finally {
    if (mine === token) setBusy(false);
  }
}

for (const radio of document.querySelectorAll('input[name="pages"]')) {
  radio.addEventListener("change", () => {
    syncPages();
    if (choice("pages") === "some") rangeInput.focus();
  });
}
rangeInput.addEventListener("input", syncPages);
options.addEventListener("input", () => {
  clearOutput();
  tool.hideMsg();
});
convertBtn.addEventListener("click", convert);
