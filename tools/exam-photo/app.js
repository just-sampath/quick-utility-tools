import { initTheme, formatBytes, createStatus, downloadName, bindDropzone, bindWorkspaceDrop, createJobRunner } from "../../assets/js/common.js";
import { sniffImages } from "../../core/image/files.js";
import { DECODE_ERRORS } from "../../core/image/messages.js";
import { RULES_READ, PRESETS, presetFor, byteLimits } from "./presets.js";
import { setJpegDpi } from "../../assets/js/jpeg-dpi.js";
import { fitRange, checkFile } from "./jpeg.js";
import { radians, coverScale, wholeScale, zoomRange, place, zoomAt, hasWhiteEdges, sliderToScale, scaleToSlider } from "./frame.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const dz = $("dropzone");
const fileInput = $("fileInput");
const stage = $("stage");
const view = $("view");
const canvas = $("canvas");
const ctx = canvas.getContext("2d");
const options = $("options");
const zoomInput = $("zoomInput");
const angleInput = $("angleInput");
const angleReset = $("angleReset");
const makeBtn = $("makeBtn");
const result = $("result");
const downloadBtn = $("downloadBtn");
const frameFlag = $("frameFlag");
const custom = { width: $("customWidth"), height: $("customHeight"), minKB: $("customMin"), maxKB: $("customMax") };
const forms = [...document.querySelectorAll('input[name="form"]')];
const kinds = [...document.querySelectorAll('input[name="kind"]')];
const { showMsg, hideMsg } = createStatus($("msg"));
const heic = createJobRunner(new URL("./heic-worker.js", import.meta.url), "module");

const PREVIEW_MAX = 2048;
const MARGIN = 28;
const LOW_QUALITY = 50;
const CHECK_ICONS = { true: "M20 6 9 17l-5-5", false: "M18 6 6 18M6 6l12 12" };

let file = null;
let img = null;
let preview = null;
let pos = { x: 0, y: 0, scale: 1, quarter: 0, fine: 0 };
let shown = 1;
let frame = 0;
let loadToken = 0;
let version = 0;
let outputUrl = null;
let lastWidth = 0;
let rule = presetFor("upsc", "photo");
const pointers = new Map();

const picked = (radios) => radios.find((r) => r.checked).value;
const isCustom = () => picked(forms) === "custom";
const isLiveOnly = () => picked(forms) === "ssc" && picked(kinds) === "photo";
const range = (a, b) => (a ? `${a} to ${b}` : `up to ${b}`);

function customRule() {
  const n = Object.fromEntries(Object.entries(custom).map(([k, el]) => [k, el.value === "" ? 0 : Number(el.value)]));
  const sides = [n.width, n.height];
  if (!sides.every((v) => Number.isInteger(v) && v >= 20 && v <= 4000)) return { error: "Enter a width and height from 20 to 4,000 pixels." };
  if (!(n.maxKB >= 1 && n.maxKB <= 10000)) return { error: "Enter a maximum size from 1 to 10,000 KB." };
  if (!(n.minKB >= 0)) return { error: "Enter a minimum size of 0 KB or more." };
  const { min, max } = byteLimits(n);
  if (min >= max) return { error: "The maximum has to be at least 3% above the minimum, because some forms count 1 KB as 1,000 bytes and others as 1,024." };
  return { ...n, title: picked(kinds) === "photo" ? "Photo" : "Signature" };
}

function link({ title, url }) {
  const a = document.createElement("a");
  a.setAttribute("href", url);
  a.setAttribute("target", "_blank");
  a.setAttribute("rel", "noopener noreferrer");
  a.textContent = title;
  return a;
}

function showSources(el, sources) {
  const links = sources.flatMap((s, i) => (i ? [", ", link(s)] : [link(s)]));
  el.replaceChildren(sources.length > 1 ? "Sources: " : "Source: ", ...links, `, read on ${RULES_READ}. If your notice has different numbers, use Custom.`);
}

function showRule() {
  const live = isLiveOnly();
  $("customFields").hidden = !isCustom();
  $("rules").hidden = live || isCustom();
  $("liveNote").hidden = !live;
  dz.hidden = live || !!img;
  stage.hidden = options.hidden = live || !img;
  $("dropTitle").textContent = picked(kinds) === "photo" ? "Choose your photo or drop it here" : "Choose a photo of your signature or drop it here";
  if (live) {
    showSources($("liveSources"), PRESETS["ssc-signature"].sources);
    return;
  }
  if (isCustom()) return;
  $("ruleSize").textContent = `${range(rule.minKB, rule.maxKB)} KB`;
  $("rulePixels").textContent = `${rule.width} × ${rule.height} px`;
  $("ruleTips").replaceChildren(
    ...[...rule.tips, rule.sizeNote].map((text) => {
      const li = document.createElement("li");
      li.textContent = text;
      return li;
    }),
  );
  showSources($("ruleSources"), rule.sources);
}

function clearResult() {
  version++;
  hideMsg();
  result.hidden = true;
  if (outputUrl) URL.revokeObjectURL(outputUrl);
  outputUrl = null;
  downloadBtn.removeAttribute("href");
  $("outputImg").removeAttribute("src");
}

function ruleChanged() {
  clearResult();
  if (isCustom()) {
    const next = customRule();
    if (next.error) {
      if (img) showMsg("error", next.error);
      showRule();
      return;
    }
    const sameShape = rule.width === next.width && rule.height === next.height;
    rule = next;
    showRule();
    if (img && !sameShape) fill();
    else if (img) layout();
    return;
  }
  const next = presetFor(picked(forms), picked(kinds));
  if (next) rule = next;
  showRule();
  if (next && img) fill();
}

for (const radio of forms) {
  radio.addEventListener("change", () => {
    if (isCustom()) for (const [key, el] of Object.entries(custom)) el.value = String(rule[key] || "");
    ruleChanged();
  });
}
for (const radio of kinds) radio.addEventListener("change", ruleChanged);
for (const el of Object.values(custom)) el.addEventListener("input", ruleChanged);
$("toSignatureBtn").addEventListener("click", () => {
  for (const r of kinds) r.checked = r.value === "signature";
  ruleChanged();
});

function shrink(source, width, height) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(width));
  c.height = Math.max(1, Math.round(height));
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

function sharpSource(scale) {
  let source = img;
  let w = img.width;
  let h = img.height;
  while (scale * (img.width / w) < 0.5) {
    w = Math.max(1, w / 2);
    h = Math.max(1, h / 2);
    const next = shrink(source, w, h);
    if (source !== img) source.width = source.height = 0;
    source = next;
  }
  return source;
}

function paint(g, k, cx, cy, source) {
  g.setTransform(1, 0, 0, 1, cx + pos.x * k, cy + pos.y * k);
  g.rotate(radians(pos));
  g.scale(pos.scale * k, pos.scale * k);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.drawImage(source, -img.width / 2, -img.height / 2, img.width, img.height);
  g.setTransform(1, 0, 0, 1, 0, 0);
}

function layout() {
  if (!img || stage.hidden) return;
  lastWidth = view.clientWidth;
  const width = Math.max(200, lastWidth);
  const tallest = Math.max(180, Math.min(460, innerHeight * 0.55));
  shown = Math.min((width - MARGIN * 2) / rule.width, tallest / rule.height);
  const height = Math.round(rule.height * shown + MARGIN * 2);
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.height = `${height}px`;
  draw();
}

function draw() {
  frame = 0;
  if (!img || stage.hidden) return;
  const dpr = canvas.width / Math.max(200, lastWidth);
  const k = shown * dpr;
  const cx = canvas.width / 2;
  const cy = canvas.height / 2;
  const w = rule.width * k;
  const h = rule.height * k;
  const css = getComputedStyle(document.documentElement);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  paint(ctx, k, cx, cy, preview);
  ctx.fillStyle = css.getPropertyValue("--surface-2").trim() || "#f5f6f7";
  ctx.globalAlpha = 0.78;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = 1;
  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - w / 2, cy - h / 2, w, h);
  ctx.clip();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
  paint(ctx, k, cx, cy, preview);
  ctx.restore();
  ctx.lineWidth = 2 * dpr;
  ctx.strokeStyle = css.getPropertyValue("--accent").trim() || "#2453d6";
  ctx.strokeRect(cx - w / 2 - dpr, cy - h / 2 - dpr, w + 2 * dpr, h + 2 * dpr);
}

function move(next) {
  clearResult();
  pos = place(next, img, rule);
  zoomInput.value = String(scaleToSlider(pos.scale, zoomRange(img, rule, radians(pos))));
  angleInput.value = String(pos.fine);
  $("angleValue").textContent = `${pos.fine}°`;
  angleReset.disabled = pos.fine === 0;
  const flags = [];
  if (hasWhiteEdges(pos, img, rule)) flags.push("Part of the frame is empty and will be white.");
  if (pos.scale > 1.5) flags.push("There isn't much detail in this part of the picture, so it may look soft. Zoom out or use a larger photo.");
  frameFlag.textContent = flags.join(" ");
  frameFlag.hidden = !flags.length;
  if (!frame) frame = requestAnimationFrame(draw);
}

function fill() {
  layout();
  move({ ...pos, x: 0, y: 0, scale: coverScale(img, rule, radians(pos)) });
}

function turn(quarter) {
  pos = { ...pos, quarter: (pos.quarter + quarter + 4) % 4 };
  fill();
}

function straighten(fine) {
  const covered = !hasWhiteEdges(pos, img, rule);
  const next = { ...pos, fine };
  if (covered) next.scale = Math.max(pos.scale, coverScale(img, rule, radians(next)));
  move(next);
}

$("rotateLeftBtn").addEventListener("click", () => turn(-1));
$("rotateRightBtn").addEventListener("click", () => turn(1));
$("fillBtn").addEventListener("click", fill);
$("wholeBtn").addEventListener("click", () => move({ ...pos, x: 0, y: 0, scale: wholeScale(img, rule, radians(pos)) }));
zoomInput.addEventListener("input", () => move(zoomAt(pos, sliderToScale(Number(zoomInput.value), zoomRange(img, rule, radians(pos))))));
angleInput.addEventListener("input", () => straighten(Number(angleInput.value)));
angleReset.addEventListener("click", () => straighten(0));

function toFrame(e) {
  const box = canvas.getBoundingClientRect();
  return { x: (e.clientX - box.left - box.width / 2) / shown, y: (e.clientY - box.top - box.height / 2) / shown };
}

const spread = ([a, b]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) });

canvas.addEventListener("pointerdown", (e) => {
  if (!img || pointers.size > 1 || e.button > 0) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, toFrame(e));
});
canvas.addEventListener("pointermove", (e) => {
  const from = pointers.get(e.pointerId);
  if (!from) return;
  const to = toFrame(e);
  if (pointers.size === 1) {
    pointers.set(e.pointerId, to);
    move({ ...pos, x: pos.x + to.x - from.x, y: pos.y + to.y - from.y });
    return;
  }
  const before = spread([...pointers.values()]);
  pointers.set(e.pointerId, to);
  const after = spread([...pointers.values()]);
  const next = zoomAt(pos, (pos.scale * after.d) / before.d, before.x, before.y);
  move({ ...next, x: next.x + after.x - before.x, y: next.y + after.y - before.y });
});
for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, (e) => pointers.delete(e.pointerId));
canvas.addEventListener("wheel", (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  const at = toFrame(e);
  move(zoomAt(pos, pos.scale * Math.exp(-e.deltaY / 200), at.x, at.y));
}, { passive: false });

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
canvas.addEventListener("keydown", (e) => {
  const step = (e.shiftKey ? 0.1 : 0.01) * Math.max(rule.width, rule.height);
  if (ARROWS[e.key]) move({ ...pos, x: pos.x + ARROWS[e.key][0] * step, y: pos.y + ARROWS[e.key][1] * step });
  else if (e.key === "+" || e.key === "=") move(zoomAt(pos, pos.scale * 1.05));
  else if (e.key === "-") move(zoomAt(pos, pos.scale / 1.05));
  else return;
  e.preventDefault();
});

async function decode(f, kind, token) {
  try {
    return await createImageBitmap(f, { imageOrientation: "from-image" });
  } catch {
    if (kind !== "heic") throw new Error(kind === "avif" ? "avif" : "decode");
  }
  const reply = await heic.run({ file: f }, [], (text) => token === loadToken && showMsg("info", text, true));
  if (!reply.ok) throw new Error(reply.error);
  return reply.bitmap;
}

async function open(files) {
  const token = ++loadToken;
  clearResult();
  showMsg("info", "Opening picture…", true);
  try {
    const { entries, message } = await sniffImages(files.slice(0, 1));
    if (token !== loadToken) return;
    if (!entries.length) {
      showMsg("error", message);
      return;
    }
    const bitmap = await decode(files[0], entries[0].kind, token);
    if (token !== loadToken) {
      bitmap.close();
      return;
    }
    clearResult();
    img?.close();
    img = bitmap;
    file = files[0];
  } catch (err) {
    if (token === loadToken) showMsg("error", DECODE_ERRORS[err.message] || DECODE_ERRORS.decode);
    return;
  }
  const side = Math.max(img.width, img.height);
  preview = side > PREVIEW_MAX ? shrink(img, (img.width * PREVIEW_MAX) / side, (img.height * PREVIEW_MAX) / side) : img;
  pos = { x: 0, y: 0, scale: 1, quarter: 0, fine: 0 };
  $("imageName").textContent = `${file.name} · ${img.width} × ${img.height} · ${formatBytes(file.size)}`;
  showRule();
  fill();
  stage.scrollIntoView({ block: "nearest", behavior: "smooth" });
  if (files.length > 1) showMsg("info", "Only the first picture was opened. This tool makes one file at a time.");
}

bindDropzone(dz, fileInput, open);
bindWorkspaceDrop(dz.closest(".panel"), open, () => !!img && !isLiveOnly());
$("newBtn").addEventListener("click", () => fileInput.click());

new ResizeObserver(() => {
  if (img && view.clientWidth !== lastWidth) layout();
}).observe(view);
new MutationObserver(() => draw()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

function render() {
  const out = document.createElement("canvas");
  out.width = rule.width;
  out.height = rule.height;
  const g = out.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, out.width, out.height);
  const source = sharpSource(pos.scale);
  paint(g, 1, out.width / 2, out.height / 2, source);
  if (source !== img) source.width = source.height = 0;
  return out;
}

function checkRow(ok, label, text) {
  const li = document.createElement("li");
  li.dataset.ok = String(ok);
  li.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${CHECK_ICONS[ok]}"/></svg><span></span>`;
  li.lastElementChild.textContent = `${label}: ${text}${ok ? "" : " (doesn't match)"}`;
  return li;
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

function showResult(made, name) {
  const limits = byteLimits(rule);
  const checked = checkFile(made.data, rule, limits);
  const passed = checked.format && checked.size && checked.dimensions;
  const rows = [
    checkRow(checked.format, "Format", "JPG"),
    checkRow(checked.size, "File size", `${kb(made.data.length)} (${made.data.length.toLocaleString("en-US")} bytes), limit ${range(rule.minKB, rule.maxKB)} KB`),
    checkRow(checked.dimensions, "Dimensions", `${checked.info.width} × ${checked.info.height} px${rule.minSide ? `, limit ${rule.minSide} to ${rule.maxSide} px` : ""}`),
  ];
  if (rule.fileName) rows.push(checkRow(name === rule.fileName, "File name", `${name}, as the form requires`));
  $("checks").replaceChildren(...rows);
  $("resultTitle").textContent = passed ? `${rule.title} ready` : `${rule.title} doesn't fit yet`;
  result.classList.toggle("is-warn", !passed);
  const note = $("resultNote");
  note.textContent = made.filler
    ? `At full quality this picture is only ${kb(made.plain)}, under the ${rule.minKB} KB minimum. ${kb(made.filler)} of blank filler was added inside the file to reach it. The picture itself is unchanged.`
    : "";
  note.hidden = !made.filler;
  const flags = [];
  if (!made.met) flags.push("Even at the lowest quality this picture is over the maximum size. Use smaller dimensions.");
  else if (made.quality < LOW_QUALITY) flags.push("Quality had to drop a lot to fit the maximum. Check that the picture is still clear.");
  $("resultFlag").textContent = flags.join(" ");
  $("resultFlag").hidden = !flags.length;
  outputUrl = URL.createObjectURL(new Blob([made.data], { type: "image/jpeg" }));
  $("outputImg").setAttribute("src", outputUrl);
  downloadBtn.setAttribute("href", outputUrl);
  downloadBtn.setAttribute("download", name);
  downloadBtn.textContent = `Download ${name}`;
  result.hidden = false;
  result.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

makeBtn.addEventListener("click", async () => {
  if (!img) return;
  clearResult();
  if (isCustom()) {
    const now = customRule();
    if (now.error) {
      showMsg("error", now.error);
      return;
    }
  }
  const mine = version;
  makeBtn.disabled = true;
  showMsg("info", "Making the file…", true);
  let out = null;
  try {
    out = render();
    const encode = (quality) =>
      new Promise((resolve, reject) => out.toBlob((blob) => (blob?.type === "image/jpeg" ? resolve(blob.arrayBuffer()) : reject(new Error("encode"))), "image/jpeg", quality / 100)).then((buffer) =>
        rule.dpi ? setJpegDpi(new Uint8Array(buffer), rule.dpi) : new Uint8Array(buffer),
      );
    const made = await fitRange(encode, byteLimits(rule));
    if (mine !== version) return;
    hideMsg();
    showResult(made, rule.fileName || downloadName(file.name, picked(kinds) === "photo" ? "_photo" : "_signature", "jpg"));
  } catch {
    if (mine === version) showMsg("error", "Couldn't make the file. The picture may be too large for this device. Try a smaller one.");
  } finally {
    if (out) out.width = out.height = 0;
    makeBtn.disabled = false;
  }
});

showRule();
