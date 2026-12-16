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
import { openPdf, drawPdfPage, pdfOps } from "../../assets/js/pdfjs.js";
import { looksLikePdf } from "../../core/pdf/files.js";
import { DECODE_ERRORS, OLD_BROWSER } from "../../core/image/messages.js";
import {
  FILES,
  LANGUAGES,
  MAX_LANGUAGES,
  photoRecognizer,
  tesseractFiles,
  photoFiles,
  tesseractCore,
  languageData,
  missingFiles,
  savedBytes,
  removeSaved,
  removeOldCaches,
  DownloadError,
  downloadFiles,
  readSaved,
  savedUrl,
  transferSize,
  storedSize,
  checkDevice,
} from "./engines.js";
import { buildPdf, createEncoder, textOps, layerMatrix, fontFile, toUnicodeCmap } from "./searchable-pdf.js";
import { imagesOnPage, drawnPaths, unturn, ocrNeed, imageRegions, textBoxes, outsideText } from "./page-scan.js";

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

const msgBox = $("msg");
const { showMsg, hideMsg } = createStatus(msgBox);
const overlayRunner = createJobRunner("./overlay-worker.js");

const ERRORS = {
  ...DECODE_ERRORS,
  needsPassword: "This PDF has a password. Remove it with PDF Password Remover, then try again.",
  wrongPassword: "This PDF has a password. Remove it with PDF Password Remover, then try again.",
  damaged: "Couldn't read this PDF. It may be damaged.",
  engine: "Couldn't load the PDF reader. Check your connection and try again.",
  noReader: "Not read, because the text reader wasn't downloaded.",
  unexpected: "Couldn't read this file. The device may have run out of memory, so try it on its own.",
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
const MAX_PAGE_PT = 14400;
const LOW_CONFIDENCE = 60;
const UNCLEAR_SHARE = 0.1;
const TURNS = [90, 180, 270];
const TURN_GAIN = 15;
const SLOW_PAGE_MS = 20000;
const LANG_KEY = "ocrLanguages";
const PHOTO_KEY = "ocrPhotoMode";

class Stopped extends Error {}
class EngineFailed extends Error {}

let items = [];
let busy = false;
let device = { photo: false, simd: true, reasons: [] };
let photoWanted = null;
let tess = null;
let photo = null;
let stopRun = null;
let stopConsent = null;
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
    const known = codes.filter((c) => LANGUAGES.some((l) => l.code === c)).slice(0, MAX_LANGUAGES);
    return known.length ? known : ["eng"];
  } catch {
    return ["eng"];
  }
}

function selectedCodes() {
  return [...langGrid.querySelectorAll("input:checked")].map((i) => i.value);
}

function limitLanguages() {
  const full = selectedCodes().length >= MAX_LANGUAGES;
  for (const input of langGrid.querySelectorAll("input")) input.disabled = busy || (full && !input.checked);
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
  const [missing, saved] = await Promise.all([missingFiles(files).catch(() => files), savedBytes().catch(() => 0)]);
  if (token !== hintToken) return;
  const full = codes.length >= MAX_LANGUAGES ? ` You can pick up to ${MAX_LANGUAGES} languages at a time.` : "";
  if (!missing.length) langHint.textContent = `Everything needed is already downloaded.${full}`;
  else if (missing.length < files.length) langHint.textContent = `About ${sizeText(missing)} more for this choice.${full}`;
  else langHint.textContent = `About ${sizeText(missing)} the first time, only after you say yes.${full}`;
  savedRow.hidden = saved === 0;
  savedSize.textContent = formatBytes(saved);
}

function sizeText(files) {
  return `${formatBytes(transferSize(files))} to download (${formatBytes(storedSize(files))} once saved in this browser)`;
}

function updateOptions() {
  limitLanguages();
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

async function isPdf(file) {
  try {
    return looksLikePdf(await file.slice(0, 1024).arrayBuffer());
  } catch {
    return false;
  }
}

async function addFiles(files) {
  if (busy) return;
  const added = [];
  let skipped = 0;
  for (const file of files) {
    if (await isPdf(file)) {
      added.push({ file, pdf: true, kind: null, dpi: 0, error: null });
      continue;
    }
    const info = await sniffFile(file).catch(() => ({ kind: null }));
    if (info.kind) added.push({ file, pdf: false, kind: info.kind, dpi: info.dpi || 0, error: null });
    else skipped++;
  }
  if (busy) {
    showMsg("info", "Those files weren't added because text is being read. Add them again when it's done.");
    return;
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
  const partial = missing.length < all.length;
  consentTitle.textContent = photoOn ? "Download photo mode?" : "Download the text reader?";
  consentText.textContent = partial
    ? `Extract Text needs about ${sizeText(missing)} more for this choice. The rest is already saved. Your files stay on this device.`
    : `Extract Text needs about ${sizeText(missing)}: ${describeDownload(codes, photoOn)}. They come from jsDelivr and this site, and are kept for next time. Your files stay on this device.`;
  consentProgress.hidden = true;
  consentYes.hidden = false;
  consentNo.hidden = false;
  consentCancel.hidden = true;
  consent.hidden = false;
  stopBtn.hidden = true;
  hideMsg();
  consent.scrollIntoView({ behavior: "smooth", block: "nearest" });
  consentYes.focus({ preventScroll: true });
  return new Promise((resolve) => {
    let abort = null;
    const done = (answer) => {
      consentYes.onclick = consentNo.onclick = consentCancel.onclick = null;
      stopConsent = null;
      consent.hidden = true;
      stopBtn.hidden = !busy;
      if (busy) stopBtn.focus({ preventScroll: true });
      resolve(answer);
    };
    stopConsent = () => {
      abort?.abort();
      done({ ok: false });
    };
    consentNo.onclick = () => done({ ok: false });
    consentYes.onclick = async () => {
      abort = new AbortController();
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
        done({ ok: true });
      } catch (err) {
        if (stopConsent === null) return;
        if (err instanceof DownloadError && err.code === "cancelled") done({ ok: false, note: ["info", "Download cancelled."] });
        else done({ ok: false, note: ["error", DOWNLOAD_ERRORS[err?.code] || DOWNLOAD_ERRORS.network] });
      } finally {
        updateOptions();
      }
    };
  });
}

function checkStop() {
  if (stopping) throw new Stopped();
}

function guard(promise) {
  return Promise.race([promise, new Promise((_, reject) => (stopRun = () => reject(new Stopped())))]);
}

async function closeEngines() {
  const old = tess;
  tess = null;
  photo?.runner.close();
  photo = null;
  await old?.worker.terminate().catch(() => {});
}

async function startTesseract(codes) {
  const key = codes.join("+");
  if (tess?.key === key) return;
  await closeEngines();
  const langs = [];
  for (const code of codes) langs.push({ code, data: await readSaved(languageData(code)) });
  const urls = [await savedUrl(FILES.tessLib), await savedUrl(tesseractCore()), await savedUrl(FILES.tessWorker)];
  try {
    const lib = (await import(urls[0])).default;
    const workerPath = new URL(`./ocr-worker.js#${new URLSearchParams({ core: urls[1], worker: urls[2] })}`, import.meta.url).href;
    let fail;
    const failed = new Promise((_, reject) => (fail = reject));
    failed.catch(() => {});
    const worker = await Promise.race([
      lib.createWorker(langs, 1, {
        workerPath,
        workerBlobURL: false,
        corePath: urls[1],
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
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}

async function startPhoto(codes) {
  const rec = photoRecognizer(codes);
  if (photo?.key === rec.key) return;
  await closeEngines();
  const [wasm, det, model, dict] = await Promise.all([readSaved(FILES.ortWasm), readSaved(FILES.det), readSaved(rec.model), readSaved(rec.dict)]);
  const ortUrl = await savedUrl(FILES.ortLib);
  const runner = createJobRunner("./photo-worker.js", "module");
  try {
    const reply = await runner.run(
      { type: "init", ortUrl, wasm: wasm.buffer, detModel: det.buffer, recModel: model.buffer, dict: new TextDecoder().decode(dict) },
      [wasm.buffer, det.buffer, model.buffer],
    );
    if (!reply.ok) throw new Error(reply.error || "photo mode failed");
  } catch (err) {
    runner.close();
    throw err;
  } finally {
    URL.revokeObjectURL(ortUrl);
  }
  photo = { key: rec.key, runner };
}

async function ensureEngine(job) {
  checkStop();
  if (job.ready) return true;
  if (job.declined) return false;
  for (let attempt = 0; ; attempt++) {
    const files = engineFiles(job.codes, job.photoOn);
    const missing = await missingFiles(files);
    if (missing.length) {
      const answer = await askConsent(missing, files, job.codes, job.photoOn);
      checkStop();
      if (!answer.ok) {
        job.declined = true;
        job.note = answer.note || null;
        return false;
      }
    }
    say("Starting the text reader…");
    try {
      if (job.photoOn) await guard(startPhoto(job.codes));
      else await guard(startTesseract(job.codes));
      break;
    } catch (err) {
      if (stopping || err instanceof Stopped) throw err;
      if (err instanceof DownloadError && err.code === "evicted" && attempt === 0) continue;
      if (err instanceof DownloadError) throw err;
      throw new EngineFailed(String(err?.message || err));
    }
  }
  job.ready = true;
  return true;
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

function turnCanvas(canvas, deg) {
  const out = document.createElement("canvas");
  const side = deg !== 180;
  out.width = side ? canvas.height : canvas.width;
  out.height = side ? canvas.width : canvas.height;
  const ctx = out.getContext("2d", { alpha: false });
  if (deg === 90) ctx.translate(canvas.height, 0);
  else if (deg === 180) ctx.translate(canvas.width, canvas.height);
  else ctx.translate(0, canvas.width);
  ctx.rotate(deg === 270 ? -Math.PI / 2 : (deg * Math.PI) / 180);
  ctx.drawImage(canvas, 0, 0);
  return out;
}

async function readUpright(canvas, photoOn) {
  const first = await readCanvas(canvas, photoOn);
  if (first.conf >= LOW_CONFIDENCE || (!first.text && !first.unclear)) return first;
  let best = null;
  for (const deg of TURNS) {
    checkStop();
    const turned = turnCanvas(canvas, deg);
    try {
      const page = await readCanvas(turned, photoOn);
      if ([...page.text].length >= 0.2 * [...first.text].length && (!best || page.conf > best.page.conf)) best = { page, deg };
    } finally {
      turned.width = turned.height = 0;
    }
  }
  if (!best || best.page.conf < first.conf + TURN_GAIN) return first;
  const back = unturn(best.deg, canvas.width, canvas.height);
  const mapQuad = (q) => [0, 2, 4, 6].flatMap((i) => back(q[i], q[i + 1]));
  const lines = best.page.lines.map((l) => ({ ...l, words: l.words.map((w) => ({ ...w, quad: mapQuad(w.quad) })) }));
  return { ...best.page, lines, width: canvas.width, height: canvas.height, turned: best.deg };
}

function say(text) {
  showMsg("info", text, true);
  const pct = document.createElement("span");
  pct.setAttribute("aria-hidden", "true");
  msgBox.append(pct);
  let shown = -1;
  progressNote = (p) => {
    const n = Math.round(100 * Math.min(1, p));
    if (n === shown || !pct.isConnected) return;
    shown = n;
    pct.textContent = ` ${n}%`;
  };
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

function imagePageSize(item, width, height) {
  const dpi = item.dpi >= 36 && item.dpi <= 2400 ? item.dpi : 96;
  const ptW = (width * 72) / dpi;
  const ptH = (height * 72) / dpi;
  const k = Math.min(1, MAX_PAGE_PT / Math.max(ptW, ptH));
  return { ptW: ptW * k, ptH: ptH * k };
}

async function drawImage(item) {
  const bitmap = await decodeImage(item.file, item.kind, (text) => showMsg("info", text, true));
  const { ptW, ptH } = imagePageSize(item, bitmap.width, bitmap.height);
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
  return { canvas, ptW, ptH, capped };
}

async function readImageItem(item, job, label) {
  if (!(await ensureEngine(job))) throw Object.assign(new Error("noReader"), { code: "noReader" });
  const { canvas, ptW, ptH, capped } = await drawImage(item);
  if (stopping) canvas.width = canvas.height = 0;
  checkStop();
  say(label);
  const started = performance.now();
  try {
    const page = await readUpright(canvas, job.photoOn);
    return {
      text: page.text,
      pages: 1,
      ocrPages: [{ page, ptW, ptH, index: 1 }],
      nativePages: 0,
      imagePages: 0,
      skipped: [],
      capped,
      slow: performance.now() - started > SLOW_PAGE_MS,
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function joinLines(lines) {
  return lines.map((l) => l.text ?? l.words.map((w) => w.text).join(" ")).join("\n");
}

function cropCanvas(canvas, r) {
  const crop = document.createElement("canvas");
  crop.width = r.x1 - r.x0;
  crop.height = r.y1 - r.y0;
  crop.getContext("2d", { alpha: false }).drawImage(canvas, r.x0, r.y0, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return crop;
}

const shiftQuad = (q, dx, dy) => q.map((v, i) => v + (i % 2 ? dy : dx));

async function readRegions(canvas, regions, photoOn) {
  const lines = [];
  let chars = 0;
  let conf = 0;
  let unclear = 0;
  for (const r of regions) {
    checkStop();
    const crop = cropCanvas(canvas, r);
    try {
      const part = await readCanvas(crop, photoOn);
      for (const line of part.lines) lines.push({ ...line, words: line.words.map((w) => ({ ...w, quad: shiftQuad(w.quad, r.x0, r.y0) })) });
      const n = [...part.text].length;
      chars += n;
      conf += n * part.conf;
      unclear += n * (part.unclear || 0);
    } finally {
      crop.width = crop.height = 0;
    }
  }
  return { text: joinLines(lines), lines, conf: chars ? conf / chars : 0, unclear: chars ? unclear / chars : 0, width: canvas.width, height: canvas.height };
}

async function readPdfItem(item, job, label) {
  const doc = await openPdf(new Uint8Array(await item.file.arrayBuffer()));
  const OPS = await pdfOps();
  const texts = [];
  const ocrPages = [];
  const skipped = [];
  let nativePages = 0;
  let imagePages = 0;
  let slow = false;
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      checkStop();
      say(doc.numPages > 1 ? `${label}, page ${n} of ${doc.numPages}…` : `${label}…`);
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const own = nativeText(content);
      const viewport = page.getViewport({ scale: 1 });
      const chars = own.replace(/\s/g, "").length;
      const ops = await page.getOperatorList();
      const images = imagesOnPage(ops.fnArray, ops.argsArray, OPS, viewport.width * viewport.height);
      const need = ocrNeed(chars, images, drawnPaths(ops.fnArray, OPS));
      if (need === "none" || !(await ensureEngine(job))) {
        if (own) texts.push(own);
        if (need !== "none") skipped.push(n);
        else nativePages++;
        page.cleanup();
        continue;
      }
      const scaled = page.getViewport({ scale: fitScale(viewport) });
      const canvas = await drawPdfPage(page, scaled);
      page.cleanup();
      const started = performance.now();
      try {
        const ocr = need === "scan" ? await readUpright(canvas, job.photoOn) : await readRegions(canvas, imageRegions(images, scaled.transform, canvas.width, canvas.height), job.photoOn);
        const at = { ptW: viewport.width, ptH: viewport.height, index: n, transform: [...viewport.transform] };
        if (need === "images") imagePages++;
        if (!own) {
          texts.push(ocr.text);
          ocrPages.push({ page: ocr, ...at });
        } else {
          const lines = outsideText(ocr.lines, textBoxes(content.items, scaled.transform));
          const extra = joinLines(lines);
          texts.push([own, extra].filter(Boolean).join("\n"));
          if (lines.length) ocrPages.push({ page: { ...ocr, lines, text: extra }, ...at });
          else if (need === "scan") nativePages++;
        }
      } finally {
        canvas.width = canvas.height = 0;
      }
      if (performance.now() - started > SLOW_PAGE_MS) slow = true;
    }
    return { text: texts.filter(Boolean).join("\n\n"), pages: doc.numPages, ocrPages, nativePages, imagePages, skipped, capped: false, slow };
  } finally {
    await doc.loadingTask.destroy().catch(() => {});
  }
}

const wordCount = (text) => (text.match(/\S+/g) || []).length;

const pageList = (pages) => (pages.length > 1 ? `pages ${pages.slice(0, -1).join(", ")} and ${pages.at(-1)}` : `page ${pages[0]}`);

function flagsFor(r) {
  const flags = [];
  if (!r.text) flags.push("No text was found.");
  const read = r.ocrPages.filter((p) => p.page.text);
  const low = read.filter((p) => p.page.conf < LOW_CONFIDENCE).map((p) => p.index);
  if (low.length) {
    const where = r.pages > 1 ? ` on ${pageList(low)}` : "";
    flags.push(`Some words${where} may be wrong. Check that the right languages are picked, or try a sharper image.`);
  }
  const turned = r.ocrPages.filter((p) => p.page.turned).map((p) => p.index);
  if (turned.length) flags.push(r.pages > 1 ? `${pageList(turned)[0].toUpperCase()}${pageList(turned).slice(1)} ${turned.length > 1 ? "were" : "was"} sideways or upside down, so ${turned.length > 1 ? "they were" : "it was"} read turned.` : "This image was sideways or upside down, so it was read turned.");
  if (r.ocrPages.some((p) => p.page.unclear >= UNCLEAR_SHARE)) flags.push("Some text was too unclear to read and was left out.");
  if (r.skipped.length) flags.push(`Text in the scanned parts of ${pageList(r.skipped)} wasn't read, because the text reader wasn't downloaded.`);
  if (r.capped) flags.push("This image was over 16.7 megapixels, so it was scaled down first.");
  return flags;
}

function metaFor(r) {
  if (!r.item.pdf) return r.photo ? "Read in photo mode" : "Read from the image";
  const scans = r.pages - r.nativePages - r.imagePages - r.skipped.length;
  const counts = [];
  if (r.nativePages) counts.push(`${r.nativePages} with their own text`);
  if (r.imagePages) counts.push(`${r.imagePages} with pictures checked for text`);
  if (scans > 0) counts.push(`${scans} scanned`);
  if (r.skipped.length) counts.push(`${r.skipped.length} not read`);
  let detail = counts.join(", ");
  if (counts.length === 1 && r.nativePages) detail = "text copied from the PDF";
  else if (counts.length === 1 && scans > 0) detail = r.photo ? "read in photo mode" : "scanned pages read";
  return `${r.pages} ${r.pages === 1 ? "page" : "pages"} · ${detail}`;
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
  const pages = r.ocrPages.filter((p) => p.page.lines.length);
  if (!r.item.pdf) {
    const p = pages[0];
    const { canvas, ptW, ptH } = await drawImage(r.item);
    try {
      const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      return buildPdf([{ width: ptW, height: ptH, jpeg: new Uint8Array(await jpeg.arrayBuffer()), imageWidth: canvas.width, imageHeight: canvas.height, ocr: p.page }]);
    } finally {
      canvas.width = canvas.height = 0;
    }
  }
  const enc = createEncoder();
  const layers = pages.map((p) => ({
    page: p.index,
    ops: textOps(p.page, p.ptW, p.ptH, enc),
    width: Math.round(p.ptW * 100) / 100,
    height: Math.round(p.ptH * 100) / 100,
    matrix: layerMatrix(p.transform, p.ptH),
  }));
  const original = await r.item.file.arrayBuffer();
  const reply = await overlayRunner.run({ original, layers, font: { file: fontFile(), toUnicode: toUnicodeCmap(enc) } }, [original]);
  if (!reply.ok) throw Object.assign(new Error("overlay failed"), { code: reply.error === "damaged" ? "damaged" : "overlay" });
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
  pdfBtn.hidden = !r.ocrPages.some((p) => p.page.lines.length);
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
    } catch (err) {
      pdfBtn.disabled = false;
      pdfBtn.textContent = "Searchable PDF";
      showMsg(
        "error",
        err?.code === "damaged"
          ? "Couldn't add text to this PDF, because parts of it are damaged or can't be copied. Copy the text or save it as .txt instead."
          : "Couldn't make the searchable PDF. The device may be low on memory. Copy the text or save it as .txt instead.",
      );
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
  hideMsg();
  for (const item of items) item.error = null;
  const job = { codes, photoOn, ready: false, declined: false, note: null };
  stopping = false;
  lock(true);
  let slow = false;
  let failedFiles = 0;
  let unreadFiles = 0;
  try {
    for (const [i, item] of [...items].entries()) {
      checkStop();
      const label = items.length > 1 ? `Reading ${item.file.name} (${i + 1} of ${items.length})` : `Reading ${item.file.name}`;
      say(`${label}…`);
      try {
        const r = item.pdf ? await readPdfItem(item, job, label) : await readImageItem(item, job, label);
        if (r.slow && photoOn) slow = true;
        results.push({ ...r, item, photo: photoOn });
      } catch (err) {
        if (stopping || err instanceof Stopped || err instanceof DownloadError || err instanceof EngineFailed) throw err;
        item.error = err?.code && ERRORS[err.code] ? err.code : "unexpected";
        if (item.error === "unexpected") {
          job.ready = false;
          await closeEngines();
        }
        if (item.error === "noReader") unreadFiles++;
        else failedFiles++;
      }
    }
    hideMsg();
    if (results.length) showResults(slow);
    if (job.note) showMsg(...job.note);
    else if (!results.length) showMsg(job.declined ? "info" : "error", job.declined ? "Nothing was read, because the text reader wasn't downloaded." : "None of the files could be read.");
    else if (failedFiles) showMsg("error", `${failedFiles} ${failedFiles === 1 ? "file" : "files"} couldn't be read. The reason is shown next to ${failedFiles === 1 ? "it" : "each one"}.`);
    else if (unreadFiles) showMsg("info", `${unreadFiles} ${unreadFiles === 1 ? "file wasn't" : "files weren't"} read, because the text reader wasn't downloaded.`);
  } catch (err) {
    if (stopping || err instanceof Stopped) {
      if (results.length) showResults(false);
      showMsg("info", results.length ? "Stopped. The files read before you stopped are shown." : "Stopped.");
    }
    else if (err instanceof DownloadError) showMsg("error", DOWNLOAD_ERRORS[err.code] || DOWNLOAD_ERRORS.network);
    else if (err instanceof EngineFailed) showMsg("error", "Couldn't start the text reader. Reload the page and try again, or remove the downloaded files and download them again.");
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
  stopConsent?.();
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
  removeOldCaches().catch(() => {});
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
