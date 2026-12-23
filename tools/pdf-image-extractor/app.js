import { initTheme, formatBytes, downloadName } from "../../assets/js/common.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { damaged } from "../../core/pdf/messages.js";
import { MAX_PIXELS } from "../../assets/js/codecs.js";
import { bindZipButton } from "../../assets/js/zip.js";

initTheme(document.querySelector(".theme-toggle"));

const result = document.getElementById("result");
const resultTitle = document.getElementById("resultTitle");
const iconDone = document.getElementById("iconDone");
const statPages = document.getElementById("statBefore");
const statCount = document.getElementById("statAfter");
const statSize = document.getElementById("statSize");
const sizeStat = document.getElementById("sizeStat");
const resultNote = document.getElementById("resultNote");
const resultNoteText = document.getElementById("resultNoteText");
const pageGrid = document.getElementById("pageGrid");
const zipBtn = document.getElementById("zipBtn");
const downloadBtn = document.getElementById("downloadBtn");
const template = document.getElementById("pageTemplate");

const SKIP_WORDS = [
  ["ccitt", "fax picture", "fax pictures"],
  ["jbig2", "JBIG2 picture", "JBIG2 pictures"],
  ["jpx", "JPEG 2000 picture", "JPEG 2000 pictures"],
  ["inline", "picture drawn inside a page", "pictures drawn inside pages"],
  ["other", "picture in another format", "pictures in other formats"],
];

let outputs = [];
let urls = [];
let token = 0;

const tool = createPdfFileTool({
  worker: "./extract-worker.js",
  password: {
    form: document.getElementById("passwordBlock"),
    input: document.getElementById("passwordInput"),
    button: document.getElementById("unlockBtn"),
  },
  onFile: extract,
  onReset: () => {
    token++;
    clearOutputs();
  },
});

const zip = bindZipButton(
  zipBtn,
  () => downloadName(tool.file?.name || "pictures.pdf", "_images", "zip"),
  () => outputs,
  () => tool.showMsg("error", "Couldn't prepare the ZIP. Download the pictures one by one instead."),
);

function listWords(items) {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function pageLabel(pages) {
  if (!pages?.length) return "Not placed on a page";
  if (pages.length === 1) return `Page ${pages[0]}`;
  if (pages.length < 6) return `Pages ${pages.join(", ")}`;
  return `${pages.length} pages, first on ${pages[0]}`;
}

function skipSentence(skipped) {
  const parts = [];
  for (const [key, one, many] of SKIP_WORDS) {
    const n = skipped?.[key] || 0;
    if (n === 1) parts.push(`1 ${one}`);
    else if (n) parts.push(`${n} ${many}`);
  }
  return parts.length ? `${listWords(parts)} couldn't be saved.` : "";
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
  result.classList.remove("is-empty");
  resultNote.hidden = true;
}

function fillNote(count, skipped) {
  const parts = [];
  if (!count) parts.push("Text and drawings aren't stored as pictures.");
  const skippedText = skipSentence(skipped);
  if (skippedText) parts.push(skippedText);
  if (!parts.length) {
    resultNote.hidden = true;
    return;
  }
  resultNoteText.textContent = `${parts.join(" ")} `;
  resultNote.hidden = false;
}

function addCard(image, name, index) {
  const li = template.content.firstElementChild.cloneNode(true);
  const blob = new Blob([image.bytes], { type: image.mime });
  const url = URL.createObjectURL(blob);
  urls.push(url);
  const kind = image.ext === "jpg" ? "JPG" : "PNG";
  const dims = image.width > 0 && image.height > 0 ? `${image.width}×${image.height} · ` : "";
  const where = pageLabel(image.pages);
  const label = `${where} · ${dims}${kind} · ${formatBytes(blob.size)}`;
  li.querySelector(".page-label").textContent = label;
  const img = li.querySelector("img");
  const fallback = li.querySelector(".page-fallback");
  const huge = image.width * image.height > MAX_PIXELS;
  if (huge) {
    fallback.hidden = false;
    fallback.textContent = "Too large to preview";
  } else {
    img.hidden = false;
    img.src = url;
    img.alt = `Picture ${index + 1}, ${where}, ${kind}`;
    img.addEventListener("error", () => {
      img.hidden = true;
      fallback.hidden = false;
      fallback.textContent = "No preview";
    });
  }
  if (image.note === "transparent") {
    const note = li.querySelector(".page-note");
    note.hidden = false;
    note.textContent = "Transparent edges aren't in this file.";
  }
  const link = li.querySelector("a");
  link.href = url;
  link.download = name;
  link.setAttribute("aria-label", `Download picture ${index + 1}`);
  pageGrid.append(li);
  outputs.push({ name, blob });
  return url;
}

function show(reply) {
  const images = reply.images || [];
  iconDone.toggleAttribute("hidden", images.length === 0);
  result.classList.toggle("is-empty", images.length === 0);
  resultTitle.textContent = images.length ? (images.length === 1 ? "Picture ready" : `${images.length} pictures ready`) : "No pictures stored in this PDF";
  statPages.textContent = String(reply.pages || 0);
  statCount.textContent = String(images.length);
  const digits = Math.max(2, String(images.length).length);
  let total = 0;
  let lastUrl = "";
  images.forEach((image, index) => {
    const name = downloadName(tool.file.name, `_image-${String(index + 1).padStart(digits, "0")}`, image.ext);
    lastUrl = addCard(image, name, index);
    total += image.bytes.byteLength;
  });
  sizeStat.hidden = images.length === 0;
  statSize.textContent = formatBytes(total);
  fillNote(images.length, reply.skipped);
  if (images.length === 1) {
    downloadBtn.href = lastUrl;
    downloadBtn.download = outputs[0].name;
    downloadBtn.hidden = false;
  } else if (images.length > 1) {
    zipBtn.hidden = false;
  }
  tool.hideMsg();
  result.hidden = false;
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function extract() {
  const mine = ++token;
  clearOutputs();
  const reply = await tool.run({}, "Reading the PDF…");
  if (mine !== token || !reply) return;
  if (!reply.ok) {
    tool.fail(reply, damaged("read"));
    return;
  }
  show(reply);
}
