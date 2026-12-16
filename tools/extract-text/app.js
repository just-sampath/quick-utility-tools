import {
  initTheme,
  formatBytes,
  createJobRunner,
  createStatus,
  bindDropzone,
  bindWorkspaceDrop,
  downloadName,
} from "../../assets/js/common.js";
import { sniffFile, decodeImage, capSize, MAX_PIXELS } from "../../assets/js/codecs.js";
import { openPdf, drawPdfPage } from "../../assets/js/pdfjs.js";
import { DECODE_ERRORS, OLD_BROWSER } from "../../core/image/messages.js";
import {
  FILES,
  LANGUAGES,
  photoRecognizer,
  tesseractFiles,
  photoFiles,
  tesseractCore,
  languageData,
  missingFiles,
  savedBytes,
  removeSaved,
  DownloadError,
  downloadFiles,
  readSaved,
  transferSize,
  checkDevice,
} from "./engines.js";
import { buildPdf } from "./searchable-pdf.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const dz = $("dropzone");
const panel = dz.closest(".panel");
const fileInput = $("fileInput");
const fileListBar = $("fileListBar");
const fileCount = $("fileCount");
const fileList = $("fileList");
const options = $("options");
const langGrid = $("langGrid");
const langHint = $("langHint");
const photoMode = $("photoMode");
const photoHint = $("photoHint");
const savedRow = $("savedRow");
const savedSize = $("savedSize");
const removeBtn = $("removeBtn");
const runBtn = $("runBtn");
const stopBtn = $("stopBtn");
const addBtn = $("addBtn");
const clearBtn = $("clearBtn");
const consent = $("consent");
const consentTitle = $("consentTitle");
const consentText = $("consentText");
const consentProgress = $("consentProgress");
const dlBar = $("dlBar");
const dlText = $("dlText");
const consentYes = $("consentYes");
const consentNo = $("consentNo");
const consentCancel = $("consentCancel");
const result = $("result");
const statFiles = $("statFiles");
const statPages = $("statPages");
const statWords = $("statWords");
const allActions = $("allActions");
const copyAllBtn = $("copyAllBtn");
const allTxtBtn = $("allTxtBtn");
const outputs = $("outputs");
const itemTemplate = $("itemTemplate");
const outTemplate = $("outTemplate");

const { showMsg, hideMsg } = createStatus($("msg"));
const overlayRunner = createJobRunner("./overlay-worker.js");

const ERRORS = {
  ...DECODE_ERRORS,
  needsPassword: "This PDF has a password. Remove it with PDF Password Remover, then try again.",
  wrongPassword: "This PDF has a password. Remove it with PDF Password Remover, then try again.",
  damaged: "Couldn't read this PDF. It may be damaged.",
  engine: "Couldn't load the PDF reader. Check your connection and try again.",
};

const DOWNLOAD_ERRORS = {
  network: "Couldn't download the text reader. Check your connection and try again.",
  mismatch: "A downloaded file wasn't what was expected, so it wasn't saved. Try again later.",
  storage: "This browser couldn't save the reader files. Free up some storage space, or leave private browsing, then try again.",
  evicted: "The browser removed some downloaded files to free up space. Press Extract text to download them again.",
};

const DEVICE_REASONS = {
  threads: "this device has fewer than 6 processor cores",
  memory: "this device has less than 4 GB of memory",
  saveData: "Data Saver is on",
  storage: "this browser has less than 500 MB of free storage",
};

const PDF_DPI = 300;
const MAX_SIDE = 16384;
const NATIVE_CHARS = 16;
const LOW_CONFIDENCE = 60;
const SLOW_PAGE_MS = 20000;
const LANG_KEY = "ocrLanguages";
const PHOTO_KEY = "ocrPhotoMode";

class Stopped extends Error {}

let items = [];
let busy = false;
let device = { photo: false, simd: true, reasons: [] };
let photoWanted = null;
let tess = null;
let photo = null;
let stopRun = null;
let stopping = false;
let progressNote = () => {};
let urls = [];
let results = [];
let hintToken = 0;

function track(url) {
  urls.push(url);
  return url;
}

function resetResult() {
  result.hidden = true;
  outputs.replaceChildren();
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
  results = [];
}

function storedLanguages() {
  try {
    const codes = JSON.parse(localStorage.getItem(LANG_KEY) || "[]");
    const known = codes.filter((c) => LANGUAGES.some((l) => l.code === c));
    return known.length ? known : ["eng"];
  } catch {
    return ["eng"];
  }
}

function selectedCodes() {
  return [...langGrid.querySelectorAll("input:checked")].map((i) => i.value);
}

function buildLanguages() {
  const picked = new Set(storedLanguages());
  for (const lang of LANGUAGES) {
    const label = document.createElement("label");
    label.className = "check-row";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = lang.code;
    input.checked = picked.has(lang.code);
    input.addEventListener("change", () => {
      try {
        localStorage.setItem(LANG_KEY, JSON.stringify(selectedCodes()));
      } catch {}
      resetResult();
      updateOptions();
    });
    const span = document.createElement("span");
    span.textContent = lang.name;
    label.append(input, span);
    langGrid.append(label);
  }
}

function usePhoto() {
  return !photoMode.disabled && photoMode.checked;
}

function engineFiles(codes, photoOn) {
  return photoOn ? photoFiles(codes) : tesseractFiles(codes);
}

function updatePhoto(codes) {
  const rec = photoRecognizer(codes);
  if (!device.simd) {
    photoMode.disabled = true;
    photoMode.checked = false;
    photoHint.textContent = "Photo mode needs a newer browser.";
    return;
  }
  if (!rec.ok) {
    photoMode.disabled = true;
    photoMode.checked = false;
    photoHint.textContent =
      rec.reason === "mixed"
        ? "Photo mode reads Telugu or Hindi, but not both at once."
        : "Photo mode works with English, Telugu and Hindi only.";
    return;
  }
  photoMode.disabled = busy;
  photoMode.checked = photoWanted ?? device.photo;
  const base = "Better for photos of signs, screens and pages taken at an angle.";
  const why = device.reasons.filter((r) => DEVICE_REASONS[r]).map((r) => DEVICE_REASONS[r]);
  photoHint.textContent =
    photoWanted === null && !device.photo && why.length
      ? `${base} Off by default because ${why[0]}. You can still turn it on.`
      : base;
}

async function updateSizes(codes, photoOn) {
  const token = ++hintToken;
  if (!codes.length) {
    langHint.textContent = "Pick at least one language.";
    return;
  }
  const files = engineFiles(codes, photoOn);
  const [missing, saved] = await Promise.all([missingFiles(files), savedBytes()]);
  if (token !== hintToken) return;
  if (!missing.length) langHint.textContent = "Everything needed is already downloaded.";
  else if (missing.length < files.length) langHint.textContent = `About ${formatBytes(transferSize(missing))} more to download for this choice.`;
  else langHint.textContent = `About ${formatBytes(transferSize(missing))} to download the first time. Saved in this browser for next time.`;
  savedRow.hidden = saved === 0;
  savedSize.textContent = formatBytes(saved);
}

function updateOptions() {
  const codes = selectedCodes();
  updatePhoto(codes);
  updateSizes(codes, usePhoto());
  runBtn.disabled = busy || !items.length || !codes.length;
}

function freeze(on) {
  for (const el of options.children) if (el !== stopBtn.parentElement) el.inert = on;
}

function lock(on) {
  busy = on;
  freeze(on);
  runBtn.hidden = on;
  stopBtn.hidden = !on;
  stopBtn.disabled = false;
  render();
  updateOptions();
}

function render() {
  fileList.replaceChildren();
  for (const item of items) {
    const li = itemTemplate.content.firstElementChild.cloneNode(true);
    li.querySelector(".file-name").textContent = item.file.name;
    const size = li.querySelector(".file-size");
    size.textContent = formatBytes(item.file.size);
    if (item.error) {
      li.classList.add("is-error");
      size.textContent = ERRORS[item.error] || ERRORS.decode;
    }
    const remove = li.querySelector("[data-remove]");
    remove.disabled = busy;
    remove.addEventListener("click", () => {
      items = items.filter((x) => x !== item);
      changed();
    });
    fileList.append(li);
  }
  const has = items.length > 0;
  dz.hidden = has;
  fileListBar.hidden = !has;
  fileList.hidden = !has;
  options.hidden = !has;
  fileCount.textContent = `${items.length} ${items.length === 1 ? "file" : "files"}`;
  addBtn.disabled = busy;
  clearBtn.disabled = busy;
  fileInput.disabled = busy;
}

function changed() {
  resetResult();
  hideMsg();
  render();
  updateOptions();
}

const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

async function addFiles(files) {
  if (busy) return;
  const added = [];
  let skipped = 0;
  for (const file of files) {
    if (isPdf(file)) {
      added.push({ file, pdf: true, kind: null, dpi: 0, error: null });
      continue;
    }
    const info = await sniffFile(file).catch(() => ({ kind: null }));
    if (info.kind) added.push({ file, pdf: false, kind: info.kind, dpi: info.dpi || 0, error: null });
    else skipped++;
  }
  items.push(...added);
  changed();
  if (skipped) showMsg("error", `Skipped ${skipped} file${skipped > 1 ? "s" : ""} that ${skipped > 1 ? "aren't images or PDFs" : "isn't an image or PDF"}.`);
}

function describeDownload(codes, photoOn) {
  if (photoOn) {
    const rec = photoRecognizer(codes);
    const script = { en: "English", te: "Telugu", deva: "Hindi" }[rec.key];
    return `the photo mode reader and its ${script} model`;
  }
  const names = codes.map((c) => LANGUAGES.find((l) => l.code === c).name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return `the text reader and the ${list} language file${names.length > 1 ? "s" : ""}`;
}

function askConsent(missing, all, codes, photoOn) {
  const size = formatBytes(transferSize(missing));
  const partial = missing.length < all.length;
  consentTitle.textContent = photoOn ? "Download photo mode?" : "Download the text reader?";
  consentText.textContent = partial
    ? `Extract Text needs about ${size} more for this choice. The rest is already saved in this browser. Your files stay on this device.`
    : `Extract Text needs to download about ${size} the first time: ${describeDownload(codes, photoOn)}. They come from jsDelivr and this site, and are saved in this browser for next time. Your files stay on this device.`;
  consentProgress.hidden = true;
  consentYes.hidden = false;
  consentNo.hidden = false;
  consentCancel.hidden = true;
  consent.hidden = false;
  hideMsg();
  consent.scrollIntoView({ behavior: "smooth", block: "nearest" });
  consentYes.focus({ preventScroll: true });
  return new Promise((resolve) => {
    const done = (ok) => {
      consentYes.onclick = consentNo.onclick = consentCancel.onclick = null;
      consent.hidden = true;
      resolve(ok);
    };
    consentNo.onclick = () => done(false);
    consentYes.onclick = async () => {
      const abort = new AbortController();
      consentYes.hidden = true;
      consentNo.hidden = true;
      consentCancel.hidden = false;
      consentCancel.focus({ preventScroll: true });
      consentProgress.hidden = false;
      dlBar.value = 0;
      dlText.textContent = "Starting download…";
      consentCancel.onclick = () => abort.abort();
      try {
        await downloadFiles(
          missing,
          (got, total) => {
            dlBar.value = total ? got / total : 0;
            dlText.textContent = `Downloading… ${Math.floor((100 * got) / Math.max(1, total))}%`;
          },
          abort.signal,
        );
        done(true);
      } catch (err) {
        done(false);
        if (err instanceof DownloadError && err.code === "cancelled") showMsg("info", "Download cancelled.");
        else showMsg("error", DOWNLOAD_ERRORS[err?.code] || DOWNLOAD_ERRORS.network);
      } finally {
        updateOptions();
      }
    };
  });
}

function waitForWorker() {
  const sw = navigator.serviceWorker;
  if (!sw || sw.controller) return Promise.resolve();
  return new Promise((resolve) => {
    sw.addEventListener("controllerchange", resolve, { once: true });
    setTimeout(resolve, 3000);
  });
}

function guard(promise) {
  return Promise.race([promise, new Promise((_, reject) => (stopRun = () => reject(new Stopped())))]);
}

async function closeEngines() {
  const old = tess;
  tess = null;
  await old?.worker.terminate().catch(() => {});
  photo?.runner.cancel();
  photo = null;
}

async function startTesseract(codes) {
  const key = codes.join("+");
  if (tess?.key === key) return;
  await closeEngines();
  await readSaved(tesseractCore());
  await readSaved(FILES.tessWorker);
  const langs = [];
  for (const code of codes) langs.push({ code, data: await readSaved(languageData(code)) });
  const lib = (await import(FILES.tessLib.url)).default;
  let fail;
  const failed = new Promise((_, reject) => (fail = reject));
  const worker = await Promise.race([
    lib.createWorker(langs, 1, {
      workerPath: new URL("./ocr-worker.js", import.meta.url).href,
      workerBlobURL: false,
      corePath: tesseractCore().url,
      cacheMethod: "none",
      gzip: true,
      logger: (m) => {
        if (m.status === "recognizing text") progressNote(m.progress);
      },
      errorHandler: (err) => fail(new Error(String(err))),
    }),
    failed,
  ]);
  tess = { key, worker };
}

async function startPhoto(codes) {
  const rec = photoRecognizer(codes);
  if (photo?.key === rec.key) return;
  await closeEngines();
  const [wasm, det, model, dict] = await Promise.all([readSaved(FILES.ortWasm), readSaved(FILES.det), readSaved(rec.model), readSaved(rec.dict)]);
  await readSaved(FILES.ortLib);
  const runner = createJobRunner("./photo-worker.js", "module");
  const reply = await runner.run(
    { type: "init", ortUrl: FILES.ortLib.url, wasm: wasm.buffer, detModel: det.buffer, recModel: model.buffer, dict: new TextDecoder().decode(dict) },
    [wasm.buffer, det.buffer, model.buffer],
  );
  if (!reply.ok) {
    runner.cancel();
    throw new Error(reply.error || "photo mode failed");
  }
  photo = { key: rec.key, runner };
}

function quad(b) {
  return [b.x0, b.y0, b.x1, b.y0, b.x1, b.y1, b.x0, b.y1];
}

function fromTesseract(data, width, height) {
  const lines = [];
  for (const block of data.blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        lines.push({ words: (line.words || []).map((w) => ({ text: w.text, quad: quad(w.bbox) })) });
      }
    }
  }
  return { text: (data.text || "").trim(), lines, conf: data.confidence || 0, width, height };
}

async function readCanvas(canvas, photoOn) {
  if (photoOn) {
    const bitmap = await createImageBitmap(canvas);
    const reply = await guard(photo.runner.run({ type: "run", bitmap }, [bitmap], (p) => progressNote(p)));
    if (!reply.ok) throw new Error(reply.error || "photo mode failed");
    return { ...reply.page, text: reply.page.text.trim() };
  }
  const { data } = await guard(tess.worker.recognize(canvas, {}, { text: true, blocks: true }));
  return fromTesseract(data, canvas.width, canvas.height);
}

function say(text) {
  showMsg("info", text, true);
  progressNote = (p) => showMsg("info", `${text} ${Math.round(100 * Math.min(1, p))}%`, true);
}

function fitScale(viewport) {
  const k = PDF_DPI / 72;
  const w = viewport.width * k;
  const h = viewport.height * k;
  return k * Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)), MAX_SIDE / w, MAX_SIDE / h);
}

function nativeText(content) {
  return content.items
    .filter((i) => "str" in i)
    .map((i) => i.str + (i.hasEOL ? "\n" : ""))
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

async function readImageItem(item, photoOn, label) {
  const bitmap = await decodeImage(item.file, item.kind, (text) => showMsg("info", text, true));
  const dpi = item.dpi || 96;
  const ptW = (bitmap.width * 72) / dpi;
  const ptH = (bitmap.height * 72) / dpi;
  const { width, height, capped } = capSize(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  say(label);
  const started = performance.now();
  try {
    const page = await readCanvas(canvas, photoOn);
    const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    return {
      text: page.text,
      pages: 1,
      ocrPages: [{ page, ptW, ptH, index: 1, jpeg, imageWidth: width, imageHeight: height }],
      nativePages: 0,
      capped,
      slow: performance.now() - started > SLOW_PAGE_MS,
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function readPdfItem(item, photoOn, label) {
  const doc = await openPdf(new Uint8Array(await item.file.arrayBuffer()));
  const texts = [];
  const ocrPages = [];
  let nativePages = 0;
  let slow = false;
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const own = nativeText(await page.getTextContent());
      const viewport = page.getViewport({ scale: 1 });
      if (own.replace(/\s/g, "").length >= NATIVE_CHARS) {
        texts.push(own);
        nativePages++;
        page.cleanup();
        continue;
      }
      say(doc.numPages > 1 ? `${label}, page ${n} of ${doc.numPages}…` : `${label}…`);
      const canvas = await drawPdfPage(page, page.getViewport({ scale: fitScale(viewport) }));
      page.cleanup();
      const started = performance.now();
      try {
        const ocr = await readCanvas(canvas, photoOn);
        texts.push(ocr.text);
        ocrPages.push({ page: ocr, ptW: viewport.width, ptH: viewport.height, index: n });
      } finally {
        canvas.width = canvas.height = 0;
      }
      if (performance.now() - started > SLOW_PAGE_MS) slow = true;
    }
    return { text: texts.filter(Boolean).join("\n\n"), pages: doc.numPages, ocrPages, nativePages, capped: false, slow };
  } finally {
    await doc.loadingTask.destroy().catch(() => {});
  }
}

const wordCount = (text) => (text.match(/\S+/g) || []).length;

function flagsFor(r) {
  const flags = [];
  if (!r.text) flags.push("No text was found.");
  const read = r.ocrPages.filter((p) => p.page.text);
  const low = read.filter((p) => p.page.conf < LOW_CONFIDENCE).map((p) => p.index);
  if (low.length) {
    const where = r.pages > 1 ? ` on ${low.length === 1 ? "page" : "pages"} ${low.join(", ")}` : "";
    flags.push(`Some words${where} may be wrong. Check that the right languages are picked, or try a sharper image.`);
  }
  if (r.capped) flags.push("This image was over 16.7 megapixels, so it was scaled down first.");
  return flags;
}

function metaFor(r) {
  if (!r.item.pdf) return r.photo ? "Read in photo mode" : "Read from the image";
  const parts = [`${r.pages} ${r.pages === 1 ? "page" : "pages"}`];
  if (r.nativePages && r.ocrPages.length) parts.push(`${r.nativePages} with their own text, ${r.ocrPages.length} scanned`);
  else if (r.nativePages) parts.push("text copied from the PDF");
  else parts.push(r.photo ? "read in photo mode" : "scanned pages read");
  return parts.join(" · ");
}

async function copyText(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Couldn't copy";
  }
  setTimeout(() => (button.textContent = label), 1800);
}

function txtUrl(text) {
  return track(URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" })));
}

async function makeSearchable(r) {
  const pages = r.ocrPages;
  if (!r.item.pdf) {
    const p = pages[0];
    return buildPdf([
      { width: p.ptW, height: p.ptH, jpeg: new Uint8Array(await p.jpeg.arrayBuffer()), imageWidth: p.imageWidth, imageHeight: p.imageHeight, ocr: p.page },
    ]);
  }
  const overlay = await (await buildPdf(pages.map((p) => ({ width: p.ptW, height: p.ptH, ocr: p.page })))).arrayBuffer();
  const original = await r.item.file.arrayBuffer();
  const reply = await overlayRunner.run({ original, overlay, pages: pages.map((p) => p.index) }, [original, overlay]);
  if (!reply.ok) throw new Error("overlay failed");
  return new Blob([reply.pdf], { type: "application/pdf" });
}

function renderOutput(r) {
  const card = outTemplate.content.firstElementChild.cloneNode(true);
  card.querySelector(".ocr-name").textContent = r.item.file.name;
  card.querySelector(".ocr-meta").textContent = metaFor(r);
  const flags = flagsFor(r);
  const flag = card.querySelector(".ocr-flag");
  flag.textContent = flags.join(" ");
  flag.hidden = !flags.length;
  const area = card.querySelector(".ocr-text");
  area.value = r.text;
  area.setAttribute("aria-label", `Text from ${r.item.file.name}`);
  const copy = card.querySelector("[data-copy]");
  copy.disabled = !r.text;
  copy.addEventListener("click", () => copyText(r.text, copy));
  const txt = card.querySelector("[data-txt]");
  txt.href = txtUrl(r.text);
  txt.download = downloadName(r.item.file.name, "_text", "txt");
  const pdfBtn = card.querySelector("[data-pdf]");
  pdfBtn.hidden = !r.ocrPages.some((p) => p.page.text);
  pdfBtn.addEventListener("click", async () => {
    pdfBtn.disabled = true;
    pdfBtn.textContent = "Making PDF…";
    try {
      const blob = await makeSearchable(r);
      const link = document.createElement("a");
      link.className = "btn btn-secondary";
      link.href = track(URL.createObjectURL(blob));
      link.download = downloadName(r.item.file.name, "_searchable", "pdf");
      link.textContent = `Download searchable PDF (${formatBytes(blob.size)})`;
      pdfBtn.replaceWith(link);
      link.focus();
    } catch {
      pdfBtn.disabled = false;
      pdfBtn.textContent = "Searchable PDF";
      showMsg("error", "Couldn't make the searchable PDF. Try again, or copy the text instead.");
    }
  });
  outputs.append(card);
}

function showResults(slow) {
  outputs.replaceChildren();
  for (const r of results) renderOutput(r);
  statFiles.textContent = String(results.length);
  statPages.textContent = String(results.reduce((s, r) => s + r.pages, 0));
  const all = results.map((r) => (results.length > 1 ? `${r.item.file.name}\n\n${r.text}` : r.text)).join("\n\n\n");
  statWords.textContent = String(results.reduce((s, r) => s + wordCount(r.text), 0));
  allActions.hidden = results.length < 2;
  allTxtBtn.href = txtUrl(all);
  allTxtBtn.download = "extracted_text.txt";
  copyAllBtn.onclick = () => copyText(all, copyAllBtn);
  result.hidden = false;
  if (slow) showMsg("info", "Photo mode was slow on this device. Turning it off is usually much faster.");
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function run() {
  const codes = selectedCodes();
  const photoOn = usePhoto();
  if (!codes.length || !items.length) return;
  if (typeof caches === "undefined") {
    showMsg("error", "This browser can't save the reader files. Leave private browsing, or try a current version of Chrome, Edge, Firefox or Safari.");
    return;
  }
  resetResult();
  for (const item of items) item.error = null;
  const files = engineFiles(codes, photoOn);
  const missing = await missingFiles(files);
  if (missing.length) {
    busy = true;
    freeze(true);
    runBtn.disabled = true;
    render();
    const ok = await askConsent(missing, files, codes, photoOn);
    busy = false;
    freeze(false);
    render();
    updateOptions();
    if (!ok) return;
  }
  stopping = false;
  lock(true);
  let slow = false;
  try {
    say("Starting the text reader…");
    await waitForWorker();
    if (photoOn) await guard(startPhoto(codes));
    else await guard(startTesseract(codes));
    for (const [i, item] of items.entries()) {
      const label = items.length > 1 ? `Reading ${item.file.name} (${i + 1} of ${items.length})` : `Reading ${item.file.name}`;
      try {
        const r = item.pdf ? await readPdfItem(item, photoOn, label) : await readImageItem(item, photoOn, label);
        if (r.slow && photoOn) slow = true;
        results.push({ ...r, item, photo: photoOn });
      } catch (err) {
        if (stopping || err instanceof Stopped || err instanceof DownloadError) throw err;
        if (err?.code && ERRORS[err.code]) item.error = err.code;
        else throw err;
      }
    }
    hideMsg();
    if (results.length) showResults(slow);
    else showMsg("error", "None of the files could be read.");
  } catch (err) {
    if (stopping || err instanceof Stopped) showMsg("info", "Stopped.");
    else if (err instanceof DownloadError) showMsg("error", DOWNLOAD_ERRORS[err.code] || DOWNLOAD_ERRORS.network);
    else showMsg("error", "Something went wrong while reading. The device may have run out of memory, so try fewer or smaller files.");
    await closeEngines();
  } finally {
    stopRun = null;
    progressNote = () => {};
    lock(false);
  }
}

function stop() {
  stopping = true;
  stopBtn.disabled = true;
  stopRun?.();
  closeEngines();
}

async function removeDownloads() {
  removeBtn.disabled = true;
  await closeEngines();
  try {
    await removeSaved();
    showMsg("info", "Removed the downloaded files from this browser.");
  } catch {
    showMsg("error", "Couldn't remove the downloaded files.");
  }
  removeBtn.disabled = false;
  updateOptions();
}

if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
  showMsg("error", OLD_BROWSER);
  dz.inert = true;
} else {
  buildLanguages();
  try {
    const stored = localStorage.getItem(PHOTO_KEY);
    if (stored !== null) photoWanted = stored === "1";
  } catch {}
  navigator.serviceWorker?.register("./sw.js").catch(() => {});
  checkDevice().then((d) => {
    device = d;
    updateOptions();
  });
  bindDropzone(dz, fileInput, addFiles);
  bindWorkspaceDrop(panel, addFiles, () => !busy && items.length > 0);
  addBtn.addEventListener("click", () => fileInput.click());
  clearBtn.addEventListener("click", () => {
    items = [];
    changed();
  });
  photoMode.addEventListener("change", () => {
    photoWanted = photoMode.checked;
    try {
      localStorage.setItem(PHOTO_KEY, photoWanted ? "1" : "0");
    } catch {}
    resetResult();
    updateOptions();
  });
  runBtn.addEventListener("click", run);
  stopBtn.addEventListener("click", stop);
  removeBtn.addEventListener("click", removeDownloads);
  render();
  updateOptions();
}
