import { initTheme, createStatus, formatBytes, downloadName, bindDropzone } from "../../assets/js/common.js";
import { sniffFile } from "../../assets/js/codecs.js";
import { stripMetadata } from "../../assets/js/image-metadata.js";
import { createBoxEditor } from "../../core/redaction/editor.js";
import { rectangle, startWhole } from "../../core/redaction/view.js";
import { outputDimensions, maskPixels, paintMasks, isStaticPng } from "./geometry.js";
import { tipText } from "./messages.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const { showMsg, hideMsg } = createStatus($("msg"));
const fields = [$("maskX"), $("maskY"), $("maskW"), $("maskH")];
const color = $("color");

let image = null;
let file = null;
let size = null;
let masks = [];
let past = [];
let opening = null;
let busy = false;
let version = 0;
let url = null;

const editor = createBoxEditor({
  canvas: $("canvas"),
  zoomOutBtn: $("zoomOutBtn"),
  zoomInBtn: $("zoomInBtn"),
  fitBtn: $("fitBtn"),
  modes: [...document.querySelectorAll('input[name="viewMode"]')],
  percent: (scale) => Math.max(1, Math.round(scale * 100)) + "%",
  start: startWhole,
  nudge: (scale) => Math.max(1, Math.round(1 / scale)),
  dress: (rect) => ({ ...rect, color: color.value }),
  busy: () => busy,
  boxes: () => masks,
  preview: (list) => (masks = list),
  commit: replaceMasks,
  picked: fillFields,
  changed: sync,
  tap: () => editor.select(-1),
});

function pictureOf(bitmap, seeThrough) {
  const { width, height } = bitmap;
  const square = Math.max(width, height) / 48;
  return {
    width,
    height,
    longest: 8000,
    async draw({ scale, x = 0, y = 0, width: wide = width * scale, height: tall = height * scale }) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(wide));
      canvas.height = Math.max(1, Math.floor(tall));
      const ctx = canvas.getContext("2d");
      ctx.setTransform(scale, 0, 0, scale, x, y);
      if (seeThrough) {
        ctx.fillStyle = "#d2d2d2";
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = "#b4b4b4";
        for (let row = 0; row * square < height; row++) {
          for (let col = row % 2; col * square < width; col += 2) ctx.fillRect(col * square, row * square, square, square);
        }
      }
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0);
      return canvas;
    },
    close() {},
  };
}

function staleResult() {
  version++;
  if (url) URL.revokeObjectURL(url);
  url = null;
  $("downloadBtn").removeAttribute("href");
  $("result").hidden = true;
}

function sync() {
  const { ready, selected, mode, coarse } = editor;
  const own = ready && Boolean(masks[selected]);
  $("undoBtn").disabled = busy || !past.length;
  $("deleteBtn").disabled = $("updateBtn").disabled = !own;
  $("clearBtn").disabled = $("saveBtn").disabled = busy || !masks.length;
  $("addBtn").disabled = !ready;
  $("editor").inert = $("options").inert = busy;
  $("maskCount").textContent = masks.length ? masks.length + (masks.length === 1 ? " mask" : " masks") + " added" : "No masks yet";
  const tip = tipText({ mode, coarse, selected: own });
  if (ready && $("tip").textContent !== tip) $("tip").textContent = tip;
  editor.sync();
}

function fillFields(mask) {
  const { x, y, w, h } = maskPixels(mask, size.width, size.height);
  [x, y, w, h].forEach((value, i) => (fields[i].value = String(value)));
}

function replaceMasks(list, before = masks) {
  past = [...past, before].slice(-60);
  masks = list;
  staleResult();
}

function reset() {
  staleResult();
  opening?.abort();
  editor.close();
  image?.close();
  image = file = size = null;
  masks = [];
  past = [];
  busy = false;
  $("stage").hidden = $("options").hidden = true;
  $("dropzone").hidden = false;
  hideMsg();
  sync();
}

async function open(files) {
  if (!files.length) return;
  reset();
  const token = version;
  const candidate = files[0];
  showMsg("info", "Opening image…", true);
  let decoded;
  try {
    const info = await sniffFile(candidate);
    if (!["jpeg", "png", "webp"].includes(info.kind) || info.animated || (info.kind === "png" && !(await isStaticPng(candidate)))) throw new Error("Choose a static JPG, PNG or WebP image.");
    decoded = await createImageBitmap(candidate, { imageOrientation: "from-image" });
    if (version !== token) return decoded.close();
    const full = { width: decoded.width, height: decoded.height };
    size = outputDimensions(full.width, full.height);
    const smaller = size.width !== full.width || size.height !== full.height;
    if (smaller) {
      const resized = await createImageBitmap(decoded, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "high" });
      decoded.close();
      decoded = resized;
    }
    if (version !== token) return decoded.close();
    image = decoded;
    file = candidate;
    fields.forEach((el, i) => {
      el.value = i < 2 ? "0" : "1";
      el.max = String(i % 2 ? size.height : size.width);
    });
    $("imageName").textContent = file.name;
    $("dims").textContent = `${size.width} × ${size.height} px`;
    $("dropzone").hidden = true;
    $("stage").hidden = $("options").hidden = false;
    opening = new AbortController();
    await editor.open(pictureOf(image, info.kind !== "jpeg"), opening.signal);
    if (version !== token) return;
    sync();
    if (smaller) showMsg("info", "Image scaled down to fit the browser's canvas limits. Coordinates refer to the smaller image.");
    else hideMsg();
  } catch (err) {
    if (decoded && image !== decoded) decoded.close();
    if (version === token) showMsg("error", err.message || "Couldn't open this image.");
  }
}

function typedMask() {
  const [x, y, w, h] = fields.map((el) => el.valueAsNumber);
  if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > size.width || y + h > size.height) {
    showMsg("error", "Enter whole pixel values for a rectangle within the image.");
    $("msg").scrollIntoView({ behavior: "smooth", block: "nearest" });
    return null;
  }
  hideMsg();
  return rectangle(x / size.width, y / size.height, (x + w) / size.width, (y + h) / size.height);
}

$("addBtn").addEventListener("click", () => editor.ready && editor.add(typedMask()));
$("updateBtn").addEventListener("click", () => {
  const own = editor.ready && masks[editor.selected];
  const rect = own && typedMask();
  if (rect) editor.change(editor.selected, { ...own, ...rect }, true, own);
});
$("undoBtn").addEventListener("click", () => {
  if (busy || !past.length) return;
  masks = past.at(-1);
  past = past.slice(0, -1);
  staleResult();
  editor.select(-1);
});
$("deleteBtn").addEventListener("click", editor.remove);
$("clearBtn").addEventListener("click", () => {
  replaceMasks([]);
  editor.select(-1);
});
$("newBtn").addEventListener("click", () => {
  reset();
  $("fileInput").click();
});
bindDropzone($("dropzone"), $("fileInput"), open);

$("saveBtn").addEventListener("click", async () => {
  if (busy || !image || !masks.length) return;
  busy = true;
  editor.select(-1);
  editor.stopSharp();
  staleResult();
  const token = version;
  const input = file;
  const { width, height } = size;
  const output = document.createElement("canvas");
  output.width = width;
  output.height = height;
  showMsg("info", "Creating a fresh PNG…", true);
  $("msg").scrollIntoView({ behavior: "smooth", block: "nearest" });
  try {
    const ctx = output.getContext("2d");
    if (!ctx) throw new Error("Canvas is unavailable.");
    ctx.drawImage(image, 0, 0, width, height);
    paintMasks(ctx, masks.map((mask) => ({ ...maskPixels(mask, width, height), color: mask.color })));
    const blob = await new Promise((resolve, reject) => output.toBlob((b) => (b && b.type === "image/png" ? resolve(b) : reject(new Error("Couldn't encode the PNG."))), "image/png"));
    const clean = stripMetadata(new Uint8Array(await blob.arrayBuffer()), { keepOrientation: false, removeIcc: true });
    if (!clean.ok) throw new Error("Couldn't verify the PNG metadata removal.");
    if (token !== version) return;
    const safe = new Blob([clean.bytes], { type: "image/png" });
    url = URL.createObjectURL(safe);
    $("downloadBtn").href = url;
    $("downloadBtn").download = downloadName(input.name, "_redacted", "png");
    $("statBefore").textContent = formatBytes(input.size);
    $("statAfter").textContent = formatBytes(safe.size);
    $("resultNote").textContent = `${width} × ${height} px. ${safe.size > input.size ? "The new PNG is larger than the input. " : ""}Inspect the downloaded copy before sharing.`;
    hideMsg();
    $("result").hidden = false;
    $("result").scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (err) {
    if (token === version) showMsg("error", err.message || "Couldn't save this image.");
  } finally {
    output.width = output.height = 1;
    if (token === version) {
      busy = false;
      sync();
    }
  }
});
sync();
