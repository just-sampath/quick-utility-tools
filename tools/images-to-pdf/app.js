import {
  initTheme,
  formatBytes,
  createJobRunner,
  createStatus,
  bindDropzone,
  bindWorkspaceDrop,
  moveItem,
} from "../../assets/js/common.js";
import { DECODE_ERRORS } from "../../core/image/messages.js";

initTheme(document.querySelector(".theme-toggle"));

const dz = document.getElementById("dropzone");
const panel = dz.closest(".panel");
const fileInput = document.getElementById("fileInput");
const fileListBar = document.getElementById("fileListBar");
const fileCount = document.getElementById("fileCount");
const fileList = document.getElementById("fileList");
const options = document.getElementById("options");
const pageSelect = document.getElementById("pageSelect");
const marginSelect = document.getElementById("marginSelect");
const orientationField = document.getElementById("orientationField");
const layoutHint = document.getElementById("layoutHint");
const convertBtn = document.getElementById("convertBtn");
const addBtn = document.getElementById("addBtn");
const clearBtn = document.getElementById("clearBtn");
const result = document.getElementById("result");
const statCount = document.getElementById("statCount");
const statSize = document.getElementById("statSize");
const statBefore = document.getElementById("statBefore");
const resultFlag = document.getElementById("resultFlag");
const pdfBtn = document.getElementById("pdfBtn");
const template = document.getElementById("itemTemplate");

const runner = createJobRunner("./convert-worker.js", "module");
const { showMsg, hideMsg } = createStatus(document.getElementById("msg"));

const ERRORS = {
  ...DECODE_ERRORS,
  none: "None of the images could be read.",
  crashed: "Ran out of memory. Try fewer or smaller images.",
};

const THUMB = 96;

let items = [];
let pdfUrl = null;
let busy = false;
let thumbQueue = Promise.resolve();

function resetResult() {
  result.hidden = true;
  if (pdfUrl) URL.revokeObjectURL(pdfUrl);
  pdfUrl = null;
}

function lock(on) {
  busy = on;
  options.inert = on;
}

function render() {
  fileList.replaceChildren();
  items.forEach((item, i) => {
    const li = template.content.firstElementChild.cloneNode(true);
    li.querySelector(".file-name").textContent = `${i + 1}. ${item.file.name}`;
    if (item.thumb) {
      const img = li.querySelector(".file-thumb");
      img.src = item.thumb;
      img.hidden = false;
      li.querySelector("svg").remove();
    }
    const size = li.querySelector(".file-size");
    size.textContent = formatBytes(item.file.size);
    if (item.error) {
      li.classList.add("is-error");
      size.textContent = ERRORS[item.error] || ERRORS.decode;
    }
    const [up, down] = li.querySelectorAll("[data-move]");
    up.disabled = i === 0 || busy;
    down.disabled = i === items.length - 1 || busy;
    up.addEventListener("click", () => move(item, -1));
    down.addEventListener("click", () => move(item, 1));
    const remove = li.querySelector("[data-remove]");
    remove.disabled = busy;
    remove.addEventListener("click", () => {
      items = items.filter((x) => x !== item);
      dropThumb(item);
      changed();
    });
    fileList.append(li);
  });
  const has = items.length > 0;
  dz.hidden = has;
  fileListBar.hidden = !has;
  fileCount.textContent = `${items.length} ${items.length === 1 ? "image" : "images"}`;
  fileList.hidden = !has;
  options.hidden = !has;
  convertBtn.disabled = busy || !has;
  addBtn.disabled = busy;
  clearBtn.disabled = busy;
  fileInput.disabled = busy;
}

function move(item, delta) {
  if (moveItem(items, item, delta)) changed();
}

function changed() {
  resetResult();
  hideMsg();
  render();
}

function dropThumb(item) {
  item.gone = true;
  if (item.thumb) URL.revokeObjectURL(item.thumb);
  item.thumb = null;
}

async function makeThumb(item) {
  if (item.gone) return;
  let bitmap;
  try {
    bitmap = await createImageBitmap(item.file, { imageOrientation: "from-image" });
  } catch {
    return;
  }
  const k = Math.min(1, THUMB / Math.min(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * k));
  canvas.height = Math.max(1, Math.round(bitmap.height * k));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
  canvas.width = canvas.height = 0;
  if (!blob || item.gone) return;
  item.thumb = URL.createObjectURL(blob);
  render();
}

function syncLayout() {
  const fit = pageSelect.value === "fit";
  orientationField.hidden = fit;
  const orientation = document.querySelector('input[name="orientation"]:checked').value;
  layoutHint.textContent = fit
    ? "Each image gets its own page, the same size as the image."
    : orientation === "auto"
      ? "Each image gets its own page, turned sideways when the image is wider than it is tall."
      : `Each image gets its own ${orientation} page and is scaled to fit.`;
}

function addFiles(files) {
  if (busy) return;
  const images = files.filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(f.name));
  if (images.length < files.length) showMsg("error", "Some files were skipped because they aren't images.");
  else hideMsg();
  if (!images.length) return;
  const added = images.map((file) => ({ file, error: null, thumb: null, gone: false }));
  items.push(...added);
  resetResult();
  render();
  for (const item of added) thumbQueue = thumbQueue.then(() => makeThumb(item));
}

async function convert() {
  lock(true);
  resetResult();
  for (const item of items) item.error = null;
  render();
  showMsg("info", "Creating PDF…", true);
  try {
    const reply = await runner.run(
      {
        files: items.map((i) => i.file),
        settings: {
          page: pageSelect.value,
          orientation: document.querySelector('input[name="orientation"]:checked').value,
          margin: Number(marginSelect.value),
        },
      },
      [],
      (text) => showMsg("info", text, true),
    );
    if (reply.error) {
      showMsg("error", ERRORS[reply.error] || ERRORS.crashed);
      return;
    }
    const failed = new Set(reply.skipped.map((s) => s.index));
    for (const s of reply.skipped) items[s.index].error = s.code;
    hideMsg();
    pdfUrl = URL.createObjectURL(reply.blob);
    pdfBtn.href = pdfUrl;
    pdfBtn.download = "images.pdf";
    statCount.textContent = String(reply.pages);
    statSize.textContent = formatBytes(reply.blob.size);
    const before = items.filter((_, i) => !failed.has(i)).reduce((sum, i) => sum + i.file.size, 0);
    statBefore.textContent = formatBytes(before);
    const flags = [];
    if (failed.size) flags.push(`${failed.size} image${failed.size > 1 ? "s" : ""} couldn't be read and ${failed.size > 1 ? "were" : "was"} left out.`);
    if (reply.notes.includes("scaled")) flags.push("Some images over 16.7 megapixels were scaled down.");
    if (reply.blob.size > before) flags.push("The PDF is larger than the original images combined.");
    resultFlag.textContent = flags.join(" ");
    resultFlag.hidden = !flags.length;
    result.hidden = false;
    result.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch {
    showMsg("error", ERRORS.crashed);
  } finally {
    lock(false);
    render();
  }
}

bindDropzone(dz, fileInput, addFiles);
bindWorkspaceDrop(panel, addFiles, () => !busy && items.length > 0);
addBtn.addEventListener("click", () => fileInput.click());
clearBtn.addEventListener("click", () => {
  for (const item of items) dropThumb(item);
  items = [];
  changed();
});
convertBtn.addEventListener("click", convert);
pageSelect.addEventListener("change", () => {
  syncLayout();
  resetResult();
});
for (const radio of document.querySelectorAll('input[name="orientation"]')) {
  radio.addEventListener("change", () => {
    syncLayout();
    resetResult();
  });
}
marginSelect.addEventListener("change", resetResult);
syncLayout();
render();
