import { initTheme, formatDecimalBytes } from "../../assets/js/common.js";
import { bindTargetSize } from "../../assets/js/target-size.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { damaged } from "../../core/pdf/messages.js";

initTheme(document.querySelector(".theme-toggle"));

const options = document.getElementById("options");
const compressBtn = document.getElementById("compressBtn");
const targetHint = document.getElementById("targetHint");
const resultTitle = document.getElementById("resultTitle");
const statTarget = document.getElementById("statTarget");
const resultNote = document.getElementById("resultNote");
const resultFlag = document.getElementById("resultFlag");

const MIN_TARGET = 1000;

const sizeText = (n) => formatDecimalBytes(n, target.bytes());

const tool = createPdfFileTool({
  worker: "./target-worker.js",
  formatSize: sizeText,
  password: {
    form: document.getElementById("passwordBlock"),
    input: document.getElementById("passwordInput"),
    button: document.getElementById("unlockBtn"),
  },
  onFile: () => {
    options.hidden = false;
    syncHint();
  },
  onUnlock: shrink,
  onReset: () => {
    options.hidden = true;
  },
  onBusy: (on) => {
    options.inert = on;
    compressBtn.disabled = on;
  },
});

const target = bindTargetSize(() => {
  syncHint();
  tool.clearResult();
});

function syncHint() {
  const bytes = target.bytes();
  if (!tool.file) {
    targetHint.textContent = "";
  } else if (bytes < MIN_TARGET) {
    targetHint.textContent = "Enter a target of at least 1 KB.";
  } else if (tool.size <= bytes) {
    targetHint.textContent = `This PDF is ${sizeText(tool.size)}, already under ${target.label()}.`;
  } else {
    targetHint.textContent = `This PDF is ${sizeText(tool.size)}. The copy will be ${target.label()} or less.`;
  }
  targetHint.hidden = !targetHint.textContent;
}

async function shrink() {
  tool.clearResult();
  const bytes = target.bytes();
  if (bytes < MIN_TARGET) {
    tool.showMsg("error", "Enter a target of at least 1 KB.");
    return;
  }
  if (tool.size <= bytes) {
    tool.showMsg("info", `This PDF is ${sizeText(tool.size)}, already under ${target.label()}. You can upload it as it is.`);
    return;
  }
  const label = target.label();
  const r = await tool.run({ target: bytes }, "Loading the PDF engine…");
  if (!r) return;
  if (!r.ok) {
    tool.fail(r, damaged("processed"));
    return;
  }
  if (!r.met && r.bytes.byteLength >= tool.size) {
    tool.showMsg("error", `This PDF can't get under ${label}. It's mostly text, drawings or fonts, which can't be shrunk further.`);
    return;
  }
  resultTitle.textContent = r.met ? "Smaller copy ready" : "Smallest copy ready";
  statTarget.textContent = label;
  resultNote.hidden = !r.met;
  resultNote.textContent = r.lossless
    ? "Cleaning up the file was enough. Images weren't changed."
    : `Images were saved at up to ${r.side} px and ${r.quality}% quality.`;
  resultFlag.hidden = r.met;
  resultFlag.textContent = `This is the smallest this PDF can get, ${sizeText(r.bytes.byteLength)}, which is still over ${label}. Text, drawings and fonts can't be shrunk further.`;
  tool.showResult(r.bytes, r.met ? "_" + label.replace(/\s+/g, "").replace(".", "-") : "_compressed");
}

compressBtn.addEventListener("click", shrink);
