import { initTheme, createStatus, bindDropzone, bindWorkspaceDrop, createJobRunner } from "../../assets/js/common.js";
import { DECODE_ERRORS, OLD_BROWSER } from "../../core/image/messages.js";
import { linkText, wifiText, upiText, fileStem, describe, showHidden } from "./qr-content.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const panel = document.querySelector(".panel");
const makeCard = $("makeCard");
const options = $("options");
const dz = $("dropzone");
const readActions = $("readActions");
const cameraBtn = $("cameraBtn");
const pasteBtn = $("pasteBtn");
const cameraView = $("cameraView");
const video = $("video");
const made = $("made");
const found = $("found");
const preview = $("preview");
const madeFlag = $("madeFlag");
const { showMsg, hideMsg } = createStatus($("msg"));
const runner = createJobRunner(new URL("./qr-worker.js", import.meta.url), "module");

const ERRORS = {
  ...DECODE_ERRORS,
  decode: "Couldn't open this file as a picture. Choose a JPG, PNG, WebP or HEIC.",
  engine: "Couldn't download the code reader. Check your connection and try again.",
  long: "That's too much for one QR code. Make it shorter. Standard damage protection has room for the most.",
  unreadable: "The finished code didn't read back correctly, so it isn't offered. Change the damage protection and try again.",
};
const NOT_FOUND = "No QR code found. Try a sharper picture with the whole code in it, including the white edge around it.";
const CAMERA_ERRORS = {
  NotAllowedError: "The camera is blocked for this site. Allow it in your browser's site settings, or choose a photo of the code instead.",
  NotFoundError: "No camera found on this device. Choose a photo of the code instead.",
  NotReadableError: "The camera is busy in another app. Close that app and try again.",
};

let turn = 0;
let urls = [];
let stream = null;

const picked = (name) => document.querySelector(`input[name="${name}"]:checked`).value;

function clearResults() {
  turn++;
  made.hidden = true;
  found.hidden = true;
  found.replaceChildren();
  preview.removeAttribute("src");
  $("madeText").textContent = "";
  $("madeRows").replaceChildren();
  $("madeRows").hidden = true;
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
  hideMsg();
}

function stopCamera() {
  for (const track of stream?.getTracks() || []) track.stop();
  stream = null;
  video.srcObject = null;
  cameraView.hidden = true;
  if (picked("mode") === "read") dz.hidden = readActions.hidden = false;
}

async function work(payload, transfer, text) {
  const mine = turn;
  showMsg("info", text, true);
  try {
    const reply = await runner.run(payload, transfer, (progress) => mine === turn && showMsg("info", progress, true));
    if (mine !== turn) return null;
    if (reply.ok) return reply;
    showMsg("error", ERRORS[reply.error] || ERRORS.decode);
  } catch {
    if (mine === turn) showMsg("error", OLD_BROWSER);
  }
  return null;
}

function content() {
  const kind = picked("kind");
  if (kind === "link") return { kind, ...linkText($("linkInput").value) };
  if (kind === "wifi") {
    return {
      kind,
      ...wifiText({ name: $("wifiName").value, password: $("wifiPassword").value, security: $("wifiSecurity").value, hidden: $("wifiHidden").checked }),
    };
  }
  if (kind === "upi") {
    return { kind, ...upiText({ id: $("upiId").value, name: $("upiName").value, amount: $("upiAmount").value, note: $("upiNote").value }) };
  }
  const text = $("textInput").value;
  return text.trim() ? { kind, text } : { kind, error: "Type some text first." };
}

async function svgPixels(svg, side) {
  preview.src = "data:image/svg+xml," + encodeURIComponent(svg);
  await preview.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, side, side);
  ctx.drawImage(preview, 0, 0, side, side);
  return ctx.getImageData(0, 0, side, side);
}

function offer(link, blob, name) {
  const url = URL.createObjectURL(blob);
  urls.push(url);
  link.href = url;
  link.download = name;
}

async function make() {
  clearResults();
  const { kind, text, error, note, added, hint } = content();
  if (error) {
    showMsg("error", error);
    return;
  }
  const mine = turn;
  const size = Number($("sizeSelect").value);
  const code = await work({ action: "make", text, level: picked("level"), size }, [], "Making the code…");
  if (!code) return;
  const image = await svgPixels(code.svg, (code.modules + 8) * 6).catch(() => null);
  if (mine !== turn) return;
  const again = image && (await work({ action: "readImage", image }, [], "Checking the code…"));
  if (mine !== turn || (image && !again)) return;
  if (again?.codes.length !== 1 || again.codes[0].text !== text) {
    showMsg("error", ERRORS.unreadable);
    return;
  }
  const stem = fileStem(kind, text);
  offer($("pngBtn"), code.png, `${stem}_qr.png`);
  offer($("svgBtn"), new Blob([code.svg], { type: "image/svg+xml" }), `${stem}_qr.svg`);
  $("madeText").textContent = showHidden(text);
  if (kind === "upi") {
    for (const [name, value] of describe(text).rows) $("madeRows").append(el("dt", "", name), el("dd", "", showHidden(value)));
    $("madeRows").hidden = false;
  }
  const smallest = Math.max(2, Math.ceil((code.modules + 8) * 0.05));
  $("madeHint").textContent = `${added ? "https:// was added so phones open it as a link. " : ""}${hint ? hint + " " : ""}The PNG is ${code.width} × ${code.width} px. Print the code at least ${smallest} cm wide, and keep the white edge around it.`;
  const flags = [note, code.version > 24 && "This code is dense, so older phones may struggle with it. Shorter content makes a simpler code."].filter(Boolean);
  madeFlag.textContent = flags.join(" ");
  madeFlag.hidden = !flags.length;
  hideMsg();
  made.hidden = false;
  made.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function copyButton(label, value) {
  const button = el("button", "btn btn-secondary", label);
  button.type = "button";
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Couldn't copy";
    }
    setTimeout(() => (button.textContent = label), 1600);
  });
  return button;
}

function card({ text, part }) {
  const info = describe(text);
  const box = el("article", "qr-card");
  box.append(el("h3", "qr-label", info.label));
  const raw = el("div", "qr-text", showHidden(text) || "This code is empty.");
  raw.dir = "auto";
  box.append(raw);
  if (info.rows.length) {
    const list = el("dl", "meta-grid");
    for (const [name, value] of info.rows) list.append(el("dt", "", name), el("dd", "", showHidden(value)));
    box.append(list);
  }
  if (part) info.flags.push(`This is part ${part[0]} of ${part[1]} of a longer message split over several codes.`);
  for (const flag of info.flags) box.append(el("p", "flag", flag));
  const actions = el("div", "actions");
  actions.append(copyButton("Copy text", text));
  if (info.password) actions.append(copyButton("Copy password", info.password));
  if (info.href) {
    const open = el("a", "btn btn-secondary", "Open link");
    open.href = info.href;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    actions.append(open);
  }
  box.append(actions);
  return box;
}

function showCodes(codes) {
  hideMsg();
  found.replaceChildren(el("h2", "qr-found-title", codes.length === 1 ? "The code holds" : `${codes.length} codes found`), ...codes.map(card));
  found.hidden = false;
  found.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

async function readFile(file) {
  clearResults();
  stopCamera();
  const reply = await work({ action: "readFile", file }, [], "Looking for a code…");
  if (!reply) return;
  if (reply.codes.length) showCodes(reply.codes);
  else showMsg("error", NOT_FOUND);
}

async function startCamera() {
  clearResults();
  const mine = turn;
  showMsg("info", "Starting the camera…", true);
  let opened;
  try {
    opened = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } });
  } catch (err) {
    if (mine === turn) showMsg("error", CAMERA_ERRORS[err.name] || "Couldn't start the camera. Choose a photo of the code instead.");
    return;
  }
  if (mine !== turn) {
    for (const track of opened.getTracks()) track.stop();
    return;
  }
  stream = opened;
  video.srcObject = opened;
  dz.hidden = readActions.hidden = true;
  cameraView.hidden = false;
  await video.play().catch(() => {});
  if (mine === turn) scan(mine);
}

async function scan(mine) {
  const wait = "Point the camera at the code.";
  showMsg("info", wait);
  while (mine === turn && stream) {
    if (video.readyState < 2 || !video.videoWidth) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      continue;
    }
    let reply;
    try {
      const bitmap = await createImageBitmap(video);
      reply = await runner.run({ action: "readFrame", bitmap }, [bitmap], (progress) => mine === turn && showMsg("info", progress, true));
    } catch {
      reply = { ok: false, error: "" };
    }
    if (mine !== turn || !stream) return;
    if (!reply.ok) {
      stopCamera();
      showMsg("error", reply.error ? ERRORS[reply.error] : OLD_BROWSER);
      return;
    }
    if (reply.codes.length) {
      stopCamera();
      showCodes(reply.codes);
      return;
    }
    if ($("msg").textContent !== wait) showMsg("info", wait);
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
}

function setMode() {
  clearResults();
  stopCamera();
  const reading = picked("mode") === "read";
  makeCard.hidden = options.hidden = reading;
  dz.hidden = readActions.hidden = !reading;
}

function setKind() {
  const kind = picked("kind");
  $("linkField").hidden = kind !== "link";
  $("textField").hidden = kind !== "text";
  $("wifiFields").hidden = kind !== "wifi";
  $("upiFields").hidden = kind !== "upi";
  $("wifiPasswordField").hidden = $("wifiSecurity").value === "nopass";
  clearResults();
}

for (const input of document.querySelectorAll('input[name="mode"]')) input.addEventListener("change", setMode);
for (const input of document.querySelectorAll('input[name="kind"]')) input.addEventListener("change", setKind);
const UPI_INPUTS = ["upiId", "upiName", "upiAmount", "upiNote"];
for (const id of ["linkInput", "textInput", "wifiName", "wifiPassword", ...UPI_INPUTS]) $(id).addEventListener("input", clearResults);
for (const id of ["linkInput", "wifiName", "wifiPassword", ...UPI_INPUTS]) $(id).addEventListener("keydown", (e) => e.key === "Enter" && !e.isComposing && make());
for (const input of [...document.querySelectorAll('input[name="level"]'), $("sizeSelect"), $("wifiHidden")]) {
  input.addEventListener("change", () => (made.hidden ? clearResults() : make()));
}
$("wifiSecurity").addEventListener("change", setKind);
$("makeBtn").addEventListener("click", make);
$("stopBtn").addEventListener("click", () => {
  clearResults();
  stopCamera();
});

bindDropzone(dz, $("fileInput"), ([file]) => readFile(file));
bindWorkspaceDrop(panel, ([file]) => readFile(file), () => picked("mode") === "read");

document.addEventListener("paste", (e) => {
  const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
  if (!file || picked("mode") !== "read") return;
  e.preventDefault();
  readFile(file);
});

pasteBtn.hidden = !navigator.clipboard?.read;
pasteBtn.addEventListener("click", async () => {
  clearResults();
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (type) {
        readFile(await item.getType(type));
        return;
      }
    }
    showMsg("error", "There's no picture on the clipboard. Copy a picture or a screenshot first.");
  } catch {
    showMsg("error", "Your browser didn't allow pasting here. Choose the picture as a file instead.");
  }
});

cameraBtn.hidden = !navigator.mediaDevices?.getUserMedia;
cameraBtn.addEventListener("click", startCamera);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden || !stream) return;
  clearResults();
  stopCamera();
});

setMode();
setKind();
