import { initTheme, formatDecimalBytes, downloadName } from "../../assets/js/common.js";
import { bindTargetSize } from "../../assets/js/target-size.js";
import { createFileList } from "../../core/image/file-list.js";
import { sniffImages } from "../../core/image/files.js";
import { DECODE_ERRORS, ANIM_NOTE, CAP_LIMIT } from "../../core/image/messages.js";

initTheme(document.querySelector(".theme-toggle"));

const compressBtn = document.getElementById("compressBtn");
const formatSelect = document.getElementById("formatSelect");
const bgField = document.getElementById("bgField");
const resizeCheck = document.getElementById("resizeCheck");
const resizeHint = document.getElementById("resizeHint");
const targetHint = document.getElementById("targetHint");
const resultTitle = document.getElementById("resultTitle");
const statTarget = document.getElementById("statTarget");
const resultFlag = document.getElementById("resultFlag");

const MIN_TARGET = 1000;

const ERRORS = {
  ...DECODE_ERRORS,
  engine: "The compression engine failed to load. Check your connection and try again.",
  crashed: "Ran out of memory on this image. Try a smaller image.",
};

const list = createFileList({
  action: compressBtn,
  label: (items) => (items.length > 1 ? `Fit ${items.length} images to size` : "Fit image to size"),
  zipName: "resized-images.zip",
  worker: "./target-worker.js",
  formatSize: formatDecimalBytes,
  needsCanvas: true,
  prepare: sniffImages,
  idleText,
  summarize,
  onChange: () => {
    syncFormat();
    syncHint();
  },
});

const target = bindTargetSize(() => {
  syncHint();
  list.invalidateOutputs();
});

function outputFormat(kind) {
  if (formatSelect.value !== "same") return formatSelect.value;
  return kind === "webp" ? "webp" : "jpeg";
}

function syncFormat() {
  bgField.hidden = !list.items.some((i) => i.kind !== "jpeg" && outputFormat(i.kind) === "jpeg");
}

function syncHint() {
  const bytes = target.bytes();
  targetHint.textContent = bytes > 0 && bytes < MIN_TARGET ? "Enter a target of at least 1 KB." : "";
  targetHint.hidden = !targetHint.textContent;
}

function syncResize() {
  resizeHint.textContent = resizeCheck.checked
    ? "Images get fewer pixels if lowering the quality isn't enough."
    : "Pixel size stays the same. Quality can go very low to reach small targets.";
}

function idleText(item) {
  return item.animated ? `${formatDecimalBytes(item.file.size)} · ${ANIM_NOTE}` : formatDecimalBytes(item.file.size);
}

function finishItem(item, r) {
  if (!r.ok) {
    list.setStatus(item, ERRORS[r.error] || ERRORS.decode, "error");
    return;
  }
  const blob = new Blob([r.bytes], { type: r.type });
  const name = r.kept ? item.file.name : downloadName(item.file.name, "_" + statTarget.textContent.replace(/\s+/g, "").replace(".", "-"), r.ext);
  list.setOutput(item, blob, name, { met: r.met, capped: r.capped });
  if (r.kept) {
    list.setStatus(item, `${formatDecimalBytes(blob.size)} · already under the target, kept as it is`);
    list.setSaving(item, "Already fits", true);
    return;
  }
  const notes = [`${formatDecimalBytes(item.file.size)} → ${formatDecimalBytes(blob.size)}`, `${r.width}×${r.height}`, `${r.quality}% quality`];
  if (item.animated) notes.push(ANIM_NOTE);
  list.setStatus(item, notes.join(" · "));
  list.setSaving(item, r.met ? "Fits" : "Over target", !r.met);
  if (!r.met) {
    list.setFlag(item, resizeCheck.checked
      ? `The smallest this image can get is ${formatDecimalBytes(blob.size)}, still over ${statTarget.textContent}.`
      : `The smallest this image can get at ${r.capped ? `${r.width}×${r.height} (${CAP_LIMIT})` : "its full size"} is ${formatDecimalBytes(blob.size)}, still over ${statTarget.textContent}. Turn on smaller dimensions to go further.`);
  } else if (r.capped) {
    list.setFlag(item, `Scaled down to ${r.width}×${r.height} (${CAP_LIMIT}).`);
  }
}

function summarize(done) {
  const over = done.filter((i) => !i.output.met);
  resultTitle.textContent = done.length > 1 ? `${done.length} images ready` : "Image ready";
  resultFlag.textContent = over.length
    ? `${over.length === 1 ? "1 image is" : `${over.length} images are`} still over ${statTarget.textContent}: ${over.map((i) => i.file.name).join(", ")}.`
    : "";
  resultFlag.hidden = !over.length;
}

formatSelect.addEventListener("change", syncFormat);
resizeCheck.addEventListener("change", syncResize);
syncResize();
syncHint();

compressBtn.addEventListener("click", () => {
  const bytes = target.bytes();
  if (bytes < MIN_TARGET) {
    list.showMsg("error", "Enter a target of at least 1 KB.");
    return;
  }
  statTarget.textContent = target.label();
  list.runWorkers(
    {
      target: bytes,
      format: formatSelect.value,
      resize: resizeCheck.checked,
      background: document.querySelector('input[name="background"]:checked').value,
    },
    finishItem,
    "Some images couldn't be processed. See the list above.",
  );
});
