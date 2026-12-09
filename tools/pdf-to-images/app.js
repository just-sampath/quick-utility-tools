import { initTheme, formatBytes, downloadName } from "../../assets/js/common.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { openPdf } from "../../assets/js/pdfjs.js";
import { bindZipButton } from "../../assets/js/zip.js";

initTheme(document.querySelector(".theme-toggle"));

const options = document.getElementById("options");
const rangeInput = document.getElementById("rangeInput");
const pagesHint = document.getElementById("pagesHint");
const dpiHint = document.getElementById("dpiHint");
const convertBtn = document.getElementById("convertBtn");
const passwordForm = document.getElementById("passwordBlock");
const result = document.getElementById("result");
const resultTitle = document.getElementById("resultTitle");
const statPages = document.getElementById("statBefore");
const statSize = document.getElementById("statAfter");
const pageGrid = document.getElementById("pageGrid");
const zipBtn = document.getElementById("zipBtn");
const downloadBtn = document.getElementById("downloadBtn");
const template = document.getElementById("pageTemplate");

const MAX_PIXELS = 16777216;
const MAX_SIDE = 16384;
const THUMB = 320;
const TYPES = { jpeg: ["image/jpeg", "jpg"], png: ["image/png", "png"] };

let doc = null;
let firstPage = null;
let outputs = [];
let urls = [];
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

const zip = bindZipButton(
  zipBtn,
  () => downloadName(tool.file?.name || "pages.pdf", "_images", "zip"),
  () => outputs,
  () => tool.showMsg("error", "Couldn't prepare the ZIP. Download the images one by one instead."),
);

function choice(name) {
  return document.querySelector(`input[name="${name}"]:checked`).value;
}

function clearOutputs() {
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
  outputs = [];
  pageGrid.replaceChildren();
  zip.reset();
  zipBtn.hidden = true;
  downloadBtn.hidden = true;
  result.hidden = true;
}

function reset() {
  token++;
  setBusy(false);
  options.hidden = true;
  clearOutputs();
  doc?.destroy();
  doc = null;
  firstPage = null;
}

function setBusy(on) {
  working = on;
  convertBtn.disabled = on;
  passwordForm.querySelector("button[type=submit]").disabled = on;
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
    opened.destroy();
    return;
  }
  doc = opened;
  firstPage = await doc.getPage(1).then((p) => p.getViewport({ scale: 1 }), () => null);
  if (mine !== token) return;
  setBusy(false);
  tool.hideMsg();
  passwordForm.hidden = true;
  options.hidden = false;
  syncPages();
  syncDpi();
}

function parseRanges(text, count) {
  const pages = new Set();
  const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { error: "Enter the pages to convert, for example 1-3, 5." };
  for (const part of parts) {
    const m = /^(\d+)?\s*(?:(-)\s*(\d+)?)?$/.exec(part);
    if (!m || (!m[1] && !m[3])) return { error: `"${part}" isn't a page or a range like 2-4.` };
    const from = Number(m[1] || 1);
    const to = m[2] ? Number(m[3] || count) : from;
    if (from < 1 || to < 1 || from > count || to > count) return { error: `This PDF has ${count} ${count === 1 ? "page" : "pages"}. "${part}" is outside that.` };
    for (let p = Math.min(from, to); p <= Math.max(from, to); p++) pages.add(p);
  }
  return { pages: [...pages].sort((a, b) => a - b) };
}

function selectedPages() {
  if (choice("pages") === "all") return { pages: Array.from({ length: doc.numPages }, (_, i) => i + 1) };
  return parseRanges(rangeInput.value, doc.numPages);
}

function syncPages() {
  const some = choice("pages") === "some";
  rangeInput.hidden = !some;
  if (!doc) return;
  const total = `This PDF has ${doc.numPages} ${doc.numPages === 1 ? "page" : "pages"}.`;
  if (!some) {
    pagesHint.textContent = total;
    return;
  }
  const r = rangeInput.value.trim() ? parseRanges(rangeInput.value, doc.numPages) : null;
  pagesHint.textContent = r?.error || (r ? `${total} ${r.pages.length} selected.` : total);
}

function fitScale(viewport, dpi) {
  let scale = dpi / 72;
  const w = viewport.width * scale;
  const h = viewport.height * scale;
  const shrink = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)), MAX_SIDE / w, MAX_SIDE / h);
  return { scale: scale * shrink, capped: shrink < 1 };
}

function syncDpi() {
  if (!firstPage) {
    dpiHint.textContent = "";
    return;
  }
  const { scale, capped } = fitScale(firstPage, Number(choice("dpi")));
  const w = Math.floor(firstPage.width * scale);
  const h = Math.floor(firstPage.height * scale);
  dpiHint.textContent = `Page 1 comes out at ${w}×${h} pixels${capped ? ", the most this browser allows" : ""}.`;
}

function toBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), type, quality));
}

async function thumbnail(canvas) {
  const k = Math.min(1, THUMB / Math.max(canvas.width, canvas.height));
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.round(canvas.width * k));
  small.height = Math.max(1, Math.round(canvas.height * k));
  const ctx = small.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, small.width, small.height);
  const blob = await toBlob(small, "image/jpeg", 0.8);
  small.width = small.height = 0;
  return blob;
}

async function renderPage(n, dpi, format) {
  const page = await doc.getPage(n);
  try {
    const { scale, capped } = fitScale(page.getViewport({ scale: 1 }), dpi);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext("2d", { alpha: false });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, background: "#ffffff" }).promise;
    const blob = await toBlob(canvas, TYPES[format][0], 0.92);
    const thumb = await thumbnail(canvas);
    const size = { width: canvas.width, height: canvas.height };
    canvas.width = canvas.height = 0;
    return { blob, thumb, capped, ...size };
  } finally {
    page.cleanup();
  }
}

function addCard(n, out, name, digits) {
  const li = template.content.firstElementChild.cloneNode(true);
  const url = URL.createObjectURL(out.blob);
  const thumbUrl = URL.createObjectURL(out.thumb);
  urls.push(url, thumbUrl);
  const img = li.querySelector("img");
  img.src = thumbUrl;
  img.alt = `Page ${n}`;
  li.querySelector(".page-label").textContent = `Page ${String(n).padStart(digits, "0")} · ${formatBytes(out.blob.size)}`;
  const link = li.querySelector("a");
  link.href = url;
  link.download = name;
  link.setAttribute("aria-label", `Download page ${n}`);
  pageGrid.append(li);
  return url;
}

async function convert() {
  if (!doc || working) return;
  const picked = selectedPages();
  if (picked.error) {
    tool.showMsg("error", picked.error);
    return;
  }
  const mine = ++token;
  clearOutputs();
  setBusy(true);
  const format = choice("format");
  const dpi = Number(choice("dpi"));
  const ext = TYPES[format][1];
  const digits = String(doc.numPages).length;
  const pages = picked.pages;
  let capped = 0;
  let lastUrl = null;
  for (let i = 0; i < pages.length; i++) {
    tool.showMsg("info", pages.length > 1 ? `Converting page ${i + 1} of ${pages.length}…` : "Converting the page…", true);
    let out;
    try {
      out = await renderPage(pages[i], dpi, format);
    } catch {
      if (mine !== token) return;
      setBusy(false);
      clearOutputs();
      tool.showMsg("error", `Couldn't convert page ${pages[i]}. The page may be damaged, or the device ran out of memory. Try a lower resolution or fewer pages.`);
      return;
    }
    if (mine !== token) return;
    const name = downloadName(tool.file.name, `_page-${String(pages[i]).padStart(digits, "0")}`, ext);
    lastUrl = addCard(pages[i], out, name, digits);
    outputs.push({ name, blob: out.blob });
    if (out.capped) capped++;
  }
  setBusy(false);
  const total = outputs.reduce((n, o) => n + o.blob.size, 0);
  resultTitle.textContent = outputs.length > 1 ? `${outputs.length} images ready` : "Image ready";
  statPages.textContent = String(outputs.length);
  statSize.textContent = formatBytes(total);
  if (outputs.length === 1) {
    downloadBtn.href = lastUrl;
    downloadBtn.download = outputs[0].name;
    downloadBtn.hidden = false;
  } else {
    zipBtn.hidden = false;
  }
  if (capped) tool.showMsg("info", `${capped === 1 ? "1 page was" : `${capped} pages were`} too large for ${dpi} DPI and came out at a lower resolution.`);
  else tool.hideMsg();
  result.hidden = false;
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

for (const radio of document.querySelectorAll('input[name="pages"]')) {
  radio.addEventListener("change", () => {
    syncPages();
    if (choice("pages") === "some") rangeInput.focus();
  });
}
for (const radio of document.querySelectorAll('input[name="dpi"]')) radio.addEventListener("change", syncDpi);
rangeInput.addEventListener("input", syncPages);
convertBtn.addEventListener("click", convert);
