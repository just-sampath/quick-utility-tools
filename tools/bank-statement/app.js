import { initTheme, downloadName } from "../../assets/js/common.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { openPdf } from "../../assets/js/pdfjs.js";
import { accountName, pageWords, parseStatement, rupees, statementNotes, verdict } from "./statement.js";
import { buildCsv, buildXlsx } from "./sheet.js";

initTheme(document.querySelector(".theme-toggle"));

const passwordForm = document.getElementById("passwordBlock");
const result = document.getElementById("result");
const iconOk = document.getElementById("iconOk");
const iconWarn = document.getElementById("iconWarn");
const resultTitle = document.getElementById("resultTitle");
const resultLead = document.getElementById("resultLead");
const noteList = document.getElementById("noteList");
const accountField = document.getElementById("accountField");
const accountSelect = document.getElementById("accountSelect");
const statRows = document.getElementById("statBefore");
const statMatch = document.getElementById("statAfter");
const statDebit = document.getElementById("statDebit");
const statCredit = document.getElementById("statCredit");
const flagRow = document.getElementById("flagRow");
const flagOnly = document.getElementById("flagOnly");
const tableBody = document.getElementById("tableBody");
const moreBtn = document.getElementById("moreBtn");
const downloadBtn = document.getElementById("downloadBtn");
const csvBtn = document.getElementById("csvBtn");

const FIRST_ROWS = 100;
const FAILS = {
  scan: "This PDF is a scan or a photo, so it has no text to read. Download the statement as a PDF from your bank's website or app and use that file.",
  garbled: "The text in this PDF is stored in a way that can't be read. Download the statement again from your bank's website or app.",
  layout: "No transaction table was found. This tool looks for column headings such as Date, Description, Debit, Credit and Balance.",
  empty: "The table headings were found, but there are no transactions under them.",
};

let statement = null;
let showAll = false;
let urls = [];
let token = 0;

const tool = createPdfFileTool({
  worker: null,
  password: {
    form: passwordForm,
    input: document.getElementById("passwordInput"),
    button: document.getElementById("unlockBtn"),
  },
  onFile: load,
  onReset: reset,
});

function reset() {
  token++;
  statement = null;
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
  tableBody.replaceChildren();
  noteList.replaceChildren();
  accountSelect.replaceChildren();
  flagOnly.checked = false;
  showAll = false;
}

async function load() {
  const mine = ++token;
  const { file } = tool;
  const lock = (on) => {
    passwordForm.querySelector("button[type=submit]").disabled = on;
  };
  lock(true);
  tool.showMsg("info", "Loading the PDF engine…", true);
  let doc;
  try {
    doc = await openPdf(new Uint8Array(await file.arrayBuffer()), tool.password);
  } catch (err) {
    if (mine !== token) return;
    lock(false);
    if (err.code === "engine") tool.showMsg("error", ENGINE_FAILED);
    else tool.fail({ [err.code]: true }, damaged("read"));
    return;
  }
  const pages = [];
  try {
    for (let n = 1; n <= doc.numPages && mine === token; n++) {
      tool.showMsg("info", doc.numPages > 1 ? `Reading page ${n} of ${doc.numPages}…` : "Reading the page…", true);
      const page = await doc.getPage(n);
      pages.push(pageWords(await page.getTextContent(), page.getViewport({ scale: 1 })));
      page.cleanup();
    }
  } catch {
    if (mine === token) {
      lock(false);
      tool.showMsg("error", `Page ${pages.length + 1} couldn't be read, so nothing was converted. Download the statement again from your bank and try that file.`);
    }
    return;
  } finally {
    doc.loadingTask.destroy().catch(() => {});
  }
  if (mine !== token) return;
  lock(false);
  passwordForm.hidden = true;
  let parsed;
  try {
    parsed = parseStatement(pages);
  } catch {
    tool.showMsg("error", "This statement's layout couldn't be read.");
    return;
  }
  if (!parsed.ok) {
    tool.showMsg("error", FAILS[parsed.reason]);
    return;
  }
  statement = parsed;
  tool.hideMsg();
  show();
}

function show() {
  const { accounts } = statement;
  accountSelect.replaceChildren(...accounts.map((acc, i) => new Option(`${accountName(acc, i)} (${acc.rows.length} ${acc.rows.length === 1 ? "row" : "rows"})`, String(i))));
  accountField.hidden = accounts.length < 2;
  const link = (el, blob, ext) => {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    el.href = url;
    el.download = downloadName(tool.file.name, "_transactions", ext);
  };
  link(downloadBtn, buildXlsx(statement, tool.file.name), "xlsx");
  link(csvBtn, buildCsv(statement), "csv");
  showAccount();
  result.hidden = false;
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

const current = () => statement.accounts[Number(accountSelect.value) || 0];

function showAccount() {
  const acc = current();
  const said = verdict(acc);
  const shared = statementNotes(statement);
  const others = statement.accounts.filter((a) => a !== acc && a.status !== "ok");
  const warn = said.tone !== "ok" || shared.some((n) => n.tone === "warn");
  result.classList.toggle("is-warn", warn);
  iconOk.toggleAttribute("hidden", warn);
  iconWarn.toggleAttribute("hidden", !warn);
  resultTitle.textContent = said.title;
  resultLead.textContent = said.text;
  const notes = [
    ...acc.problems.map((text) => ({ tone: "warn", text })),
    ...shared,
    ...acc.notes.map((text) => ({ tone: "info", text })),
    ...(others.length ? [{ tone: "warn", text: "Another account in this file needs a look too. Pick it below." }] : []),
  ];
  noteList.replaceChildren(...notes.map((n) => {
    const li = document.createElement("li");
    li.className = "bs-note";
    li.dataset.tone = n.tone;
    li.textContent = n.text;
    return li;
  }));
  noteList.hidden = !notes.length;
  statRows.textContent = String(acc.rows.length);
  statMatch.textContent = String(acc.checked);
  statDebit.textContent = rupees(acc.debit);
  statCredit.textContent = rupees(acc.credit);
  flagOnly.checked = false;
  flagRow.hidden = acc.checked === acc.rows.length || acc.checked === 0;
  showAll = false;
  showRows();
}

function addCell(tr, className, label, text) {
  const td = document.createElement("td");
  td.className = className;
  td.setAttribute("role", "cell");
  if (label) td.dataset.label = label;
  td.textContent = text;
  tr.append(td);
  return td;
}

function showDate(row) {
  if (!row.date) return row.dateText || "No date";
  const [y, m, d] = row.date.split("-");
  return `${d}-${m}-${y}`;
}

function drawRow(row) {
  const tr = document.createElement("tr");
  tr.setAttribute("role", "row");
  tr.dataset.state = row.state;
  const money = (v) => (v === null ? "" : rupees(v));
  addCell(tr, "bs-date", "", showDate(row));
  const desc = addCell(tr, "bs-desc", "", row.description || "No description");
  if (row.ref) {
    const ref = document.createElement("span");
    ref.className = "bs-ref";
    ref.textContent = row.ref;
    desc.append(ref);
  }
  if (row.note) {
    const note = document.createElement("span");
    note.className = "bs-row-note";
    note.textContent = row.note;
    desc.append(note);
  }
  addCell(tr, "bs-num bs-debit", "Debit", money(row.debit));
  addCell(tr, "bs-num bs-credit", "Credit", money(row.credit));
  addCell(tr, "bs-num bs-balance", "Balance", money(row.balance));
  return tr;
}

function showRows() {
  const acc = current();
  const rows = flagOnly.checked ? acc.rows.filter((r) => r.state !== "ok") : acc.rows;
  const shown = showAll ? rows : rows.slice(0, FIRST_ROWS);
  tableBody.replaceChildren(...shown.map(drawRow));
  moreBtn.hidden = shown.length === rows.length;
  moreBtn.textContent = `Show all ${rows.length} rows`;
}

accountSelect.addEventListener("change", showAccount);
flagOnly.addEventListener("change", () => {
  showAll = false;
  showRows();
});
moreBtn.addEventListener("click", () => {
  showAll = true;
  showRows();
});
