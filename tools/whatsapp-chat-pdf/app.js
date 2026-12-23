import { initTheme, formatBytes, createJobRunner, createStatus, bindDropzone, bindWorkspaceDrop, downloadName } from "../../assets/js/common.js";

initTheme(document.querySelector(".theme-toggle"));

const $ = (id) => document.getElementById(id);
const dz = $("dropzone");
const panel = dz.closest(".panel");
const fileInput = $("fileInput");
const fileRow = $("fileRow");
const fileName = $("fileName");
const fileSize = $("fileSize");
const clearBtn = $("clearBtn");
const summary = $("summary");
const chatName = $("chatName");
const sumMessages = $("sumMessages");
const sumPeople = $("sumPeople");
const sumPhotos = $("sumPhotos");
const sumDates = $("sumDates");
const options = $("options");
const orderField = $("orderField");
const orderQuestion = $("orderQuestion");
const dayFirstLabel = $("dayFirstLabel");
const monthFirstLabel = $("monthFirstLabel");
const orderHint = $("orderHint");
const fromInput = $("fromInput");
const toInput = $("toInput");
const rangeHint = $("rangeHint");
const photoField = $("photoField");
const photoSelect = $("photoSelect");
const pageSelect = $("pageSelect");
const makeBtn = $("makeBtn");
const stopBtn = $("stopBtn");
const result = $("result");
const statPages = $("statPages");
const statMessages = $("statMessages");
const statPhotos = $("statPhotos");
const statSize = $("statSize");
const statBefore = $("statBefore");
const resultFlag = $("resultFlag");
const downloadBtn = $("downloadBtn");
const anotherBtn = $("anotherBtn");
const orderRadios = [...document.querySelectorAll('input[name="order"]')];

const runner = createJobRunner("./chat-worker.js", "module");
const { showMsg, hideMsg } = createStatus($("msg"));

const ERRORS = {
  notChat: "This doesn't look like a WhatsApp chat export. Use the ZIP or TXT file that Export chat makes.",
  noText: "There's no chat text in here. Add the ZIP that Export chat makes, or the TXT file from inside it.",
  textTooBig: "The chat text is over 60 MB, which is more than this page can open.",
  zipDamaged: "This ZIP is damaged or cut off. Export the chat again and try the new file.",
  zipTooBig: "This ZIP is too big for this page. Export the chat without media and try again.",
  zipLocked: "This ZIP has a password. Unzip it first, then add the TXT file from inside it.",
  zipMethod: "This ZIP uses a compression type this page can't open. Unzip it first, then add the TXT file from inside it.",
  crashed: "Ran out of memory. Try a shorter date range, or leave the photos out.",
};
const WHY = {
  files: "Worked out from the dates in the file names. Change it if it looks wrong.",
  future: "Worked out from the dates, because the other way some would be in the future. Change it if it looks wrong.",
  sequence: "Worked out from the order of the messages. Change it if it looks wrong.",
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

class Stopped extends Error {}

let files = [];
let chat = null;
let key = 0;
let busy = false;
let pdfUrl = null;
let stopJob = null;

const pad = (n) => String(n).padStart(2, "0");
const toIso = (day) => `${Math.floor(day / 10000)}-${pad(Math.floor(day / 100) % 100)}-${pad(day % 100)}`;
const fromIso = (text) => Number(text.replaceAll("-", ""));
const longDay = (day) => `${day % 100} ${MONTHS[(Math.floor(day / 100) % 100) - 1]} ${Math.floor(day / 10000)}`;
const many = (n, word) => `${n.toLocaleString("en")} ${n === 1 ? word : `${word}s`}`;

function todayNumber() {
  const now = new Date(Date.now() + 86400000);
  return now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
}

function resetResult() {
  result.hidden = true;
  if (pdfUrl) URL.revokeObjectURL(pdfUrl);
  pdfUrl = null;
}

function lock(on) {
  busy = on;
  options.inert = on;
  clearBtn.disabled = on;
  fileInput.disabled = on;
  stopBtn.hidden = !on;
}

function run(payload, onProgress) {
  const stopped = new Promise((_, reject) => {
    stopJob = () => {
      runner.cancel();
      reject(new Stopped());
    };
  });
  return Promise.race([runner.run({ files, key, today: todayNumber(), ...payload }, [], onProgress), stopped]);
}

const chosenOrder = () => (chat.why === "year" ? "ymd" : orderRadios.find((r) => r.checked)?.value || null);

function syncOrder(resetRange) {
  const order = chosenOrder();
  for (const input of [fromInput, toInput]) input.disabled = !order;
  if (!order) {
    sumDates.textContent = "Choose below";
    fromInput.value = toInput.value = "";
    rangeHint.textContent = "Choose how to read the dates first.";
    makeBtn.disabled = true;
    return;
  }
  const [first, last] = chat.days[order];
  sumDates.textContent = first === last ? longDay(first) : `${longDay(first)} to ${longDay(last)}`;
  if (resetRange) {
    for (const input of [fromInput, toInput]) {
      input.min = toIso(first);
      input.max = toIso(last);
    }
    fromInput.value = toIso(first);
    toInput.value = toIso(last);
  }
  syncRange();
}

function syncRange() {
  const [first, last] = chat.days[chosenOrder()];
  const from = fromInput.value ? fromIso(fromInput.value) : first;
  const to = toInput.value ? fromIso(toInput.value) : last;
  const backwards = from > to;
  makeBtn.disabled = backwards;
  if (backwards) rangeHint.textContent = "The first date is after the last one.";
  else if (from <= first && to >= last) rangeHint.textContent = "The whole chat.";
  else if (from === to) rangeHint.textContent = `Only messages from ${longDay(from)}.`;
  else rangeHint.textContent = `Only messages from ${longDay(from)} to ${longDay(to)}.`;
}

function showChat() {
  chatName.textContent = chat.title;
  sumMessages.textContent = chat.messages.toLocaleString("en");
  sumPeople.textContent = chat.people.toLocaleString("en");
  sumPhotos.textContent = chat.photos.toLocaleString("en");
  sumPhotos.parentElement.hidden = chat.photos === 0;
  summary.hidden = false;
  options.hidden = false;
  photoField.hidden = chat.photos === 0;
  orderField.hidden = !chat.example || chat.why === "days" || chat.why === "same" || chat.why === "year";
  for (const radio of orderRadios) radio.checked = radio.value === chat.order;
  if (chat.example) {
    const { first, second, year } = chat.example;
    orderQuestion.textContent = `Which day is ${pad(first)}/${pad(second)}/${year}?`;
    dayFirstLabel.textContent = `${first} ${MONTHS[second - 1]}`;
    monthFirstLabel.textContent = `${second} ${MONTHS[first - 1]}`;
    orderHint.textContent = WHY[chat.why] || "The export doesn't say, and nothing in this chat settles it. Phones set to US English put the month first.";
  }
  syncOrder(true);
}

function clearAll() {
  files = [];
  chat = null;
  key++;
  resetResult();
  hideMsg();
  dz.hidden = false;
  fileRow.hidden = true;
  summary.hidden = true;
  options.hidden = true;
}

async function open(added) {
  if (busy) return;
  clearAll();
  files = added;
  const main = added.find((f) => /\.zip$/i.test(f.name)) || added.find((f) => /\.txt$/i.test(f.name)) || added[0];
  dz.hidden = true;
  fileRow.hidden = false;
  fileName.textContent = added.length > 1 ? `${main.name} and ${many(added.length - 1, "more file")}` : main.name;
  fileSize.textContent = formatBytes(added.reduce((n, f) => n + f.size, 0));
  lock(true);
  showMsg("info", "Reading the chat…", true);
  try {
    const reply = await run({ type: "read" });
    if (reply.error) {
      const code = reply.error;
      clearAll();
      showMsg("error", ERRORS[code] || ERRORS.crashed);
      return;
    }
    chat = reply;
    hideMsg();
    showChat();
  } catch (err) {
    clearAll();
    if (!(err instanceof Stopped)) showMsg("error", ERRORS.crashed);
  } finally {
    lock(false);
  }
}

async function make() {
  if (busy || !chat) return;
  const order = chosenOrder();
  const [first, last] = chat.days[order];
  resetResult();
  lock(true);
  showMsg("info", "Creating PDF…", true);
  try {
    const reply = await run(
      {
        type: "make",
        settings: {
          order,
          from: fromInput.value ? fromIso(fromInput.value) : first,
          to: toInput.value ? fromIso(toInput.value) : last,
          photos: photoSelect.value,
          page: pageSelect.value,
        },
      },
      (text) => showMsg("info", text, true),
    );
    if (reply.error) {
      showMsg("error", ERRORS[reply.error] || ERRORS.crashed);
      return;
    }
    if (reply.empty) {
      showMsg("error", "No messages were sent between those dates.");
      return;
    }
    hideMsg();
    showResult(reply);
  } catch (err) {
    if (err instanceof Stopped) showMsg("info", "Stopped. Your settings are still here.");
    else showMsg("error", ERRORS.crashed);
  } finally {
    lock(false);
  }
}

function showResult(reply) {
  const before = files.reduce((n, f) => n + f.size, 0);
  const named = files.find((f) => /\.zip$/i.test(f.name)) || files.find((f) => /\.txt$/i.test(f.name)) || files[0];
  pdfUrl = URL.createObjectURL(reply.blob);
  downloadBtn.href = pdfUrl;
  downloadBtn.download = /^_chat/i.test(named.name) ? "chat.pdf" : downloadName(named.name, "", "pdf");
  statPages.textContent = reply.pages.toLocaleString("en");
  statMessages.textContent = reply.messages.toLocaleString("en");
  statPhotos.textContent = reply.photos.toLocaleString("en");
  statPhotos.parentElement.hidden = chat.photos === 0;
  statSize.textContent = formatBytes(reply.blob.size);
  statBefore.textContent = formatBytes(before);
  const flags = [];
  if (reply.failed) flags.push(`${many(reply.failed, "photo")} couldn't be opened, so the PDF has the file name instead.`);
  if (reply.missing) flags.push(`${many(reply.missing, "file")} named in the chat ${reply.missing === 1 ? "isn't" : "aren't"} in the export, so the PDF has the file name only.`);
  if (reply.blob.size > before) flags.push("The PDF is larger than the export.");
  resultFlag.textContent = flags.join(" ");
  resultFlag.hidden = !flags.length;
  result.hidden = false;
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

bindDropzone(dz, fileInput, open);
bindWorkspaceDrop(panel, open, () => !busy && files.length > 0);
clearBtn.addEventListener("click", clearAll);
anotherBtn.addEventListener("click", () => {
  clearAll();
  fileInput.click();
});
makeBtn.addEventListener("click", make);
stopBtn.addEventListener("click", () => stopJob?.());
for (const radio of orderRadios) {
  radio.addEventListener("change", () => {
    resetResult();
    hideMsg();
    syncOrder(true);
  });
}
for (const input of [fromInput, toInput]) {
  input.addEventListener("change", () => {
    resetResult();
    hideMsg();
    syncRange();
  });
}
for (const select of [photoSelect, pageSelect]) select.addEventListener("change", resetResult);
