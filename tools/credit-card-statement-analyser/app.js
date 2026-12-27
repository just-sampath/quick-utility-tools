import { initTheme, bindDropzone, createStatus, formatBytes, downloadName, initPasswordToggles } from "../../assets/js/common.js";
import { isPdfFile, looksLikePdf } from "../../core/pdf/files.js";
import { NOT_PDF, BAD_PDF, ENGINE_FAILED, WRONG_PASSWORD, damaged } from "../../core/pdf/messages.js";
import { openPdf } from "../../assets/js/pdfjs.js";
import { pageWords } from "../bank-statement/statement.js";
import { amount } from "../bank-statement-analyser/analysis.js";
import { parseCard } from "./card.js";
import { PREFIX, ACTIVE_KEY, KINDS, makeStatement, fileId, readLibrary, readStatement, writeStatement, removeStatement, clearLibrary, patchRows, cardSummary, dateRange, selectRows, cardCsv, kindOf } from "./workspace.js";

const $ = id => document.getElementById(id);
initTheme(document.querySelector(".theme-toggle"));
initPasswordToggles();
const { showMsg, hideMsg } = createStatus($("msg"));
const records = new Map(), saved = new Set(), temporary = new Set();
let active = null, selection = new Set(), filtered = [], shown = 50, editId = null, settingsOpen = false;
let picked = null, bytes = null, fingerprint = "", generation = 0, busy = false, persistNew = true, store = null, unreadable = 0;
try {
  store = localStorage;
  const result = readLibrary(store);
  unreadable = result.invalid;
  for (const [id, r] of result.records) { records.set(id, r); saved.add(id); }
} catch { store = null; }

function make(tag, cls = "", content = "") {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.textContent = content;
  return node;
}
const activeRecord = () => records.get(active);
const displayDate = date => date ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(date + "T00:00:00Z")) : "";
function period(record) {
  const { from, to } = dateRange(record.rows);
  return from === to ? displayDate(from) : displayDate(from) + " – " + displayDate(to);
}
function status(message = "") {
  if (message) { $("storageStatus").textContent = message; return; }
  if (!store) { $("storageStatus").textContent = "Browser storage is unavailable; imports will remain in this tab only."; return; }
  $("storageStatus").textContent = saved.size + " saved on this browser" + (temporary.size ? " · " + temporary.size + " temporary" : "") +
    (unreadable ? " · " + unreadable + " saved records could not be read." : ".");
}
function listLibrary() {
  $("library").hidden = !records.size && !unreadable;
  $("clearLibrary").hidden = !saved.size && !unreadable;
  const sorted = [...records.values()].sort((a, b) => b.imported - a.imported || a.name.localeCompare(b.name));
  $("libraryList").replaceChildren(...sorted.map(r => {
    const button = make("button", "cc-library-card"); button.type = "button";
    button.setAttribute("aria-pressed", String(r.id === active));
    const top = make("div", "cc-library-top");
    top.append(make("strong", "", r.name || "Card statement"), make("span", "cc-pill", temporary.has(r.id) ? (saved.has(r.id) ? "Unsaved changes" : "Temporary") : "Saved"));
    const meta = make("span", "cc-library-meta", period(r));
    const summary = cardSummary(r.rows);
    button.append(top, meta, make("span", "cc-library-meta", r.rows.length + " transactions · " + summary.reviewed + " reviewed"), make("strong", "cc-library-amount", amount(summary.netSpend)));
    button.addEventListener("click", () => activate(r.id));
    return button;
  }));
  $("dropzone").classList.toggle("cc-drop-compact", records.size > 0);
  $("importSettingsToggle").hidden = !records.size;
  $("importSettings").hidden = records.size > 0 && !settingsOpen;
  $("importSettingsToggle").setAttribute("aria-expanded", String(!$("importSettings").hidden));
}
function setBusy(on) {
  busy = on; $("importBtn").disabled = on; $("fileInput").disabled = on; $("unlockBtn").disabled = on;
}
function clearImport() {
  generation++; picked = null; bytes = null; fingerprint = "";
  $("fileInput").value = ""; $("passwordInput").value = ""; $("passwordBlock").hidden = true; $("fileRow").hidden = true;
  setBusy(false); hideMsg();
}
function track(record, wantSave) {
  records.set(record.id, record);
  if (wantSave && store && /^[a-f0-9]{64}$/.test(record.id)) {
    try {
      const stored = writeStatement(store, record);
      records.set(record.id, stored); saved.add(record.id); temporary.delete(record.id); status();
      return;
    } catch {
      temporary.add(record.id);
      status("Could not save the latest changes. They are in this tab only; export before leaving.");
      return;
    }
  }
  temporary.add(record.id); status();
}
function latest(record) {
  if (!saved.has(record.id) || temporary.has(record.id)) return record;
  try {
    const remote = readStatement(store, record.id);
    if (remote) return remote;
    saved.delete(record.id); temporary.add(record.id);
    status("This statement was removed in another tab. Your current view is now temporary.");
  } catch {
    temporary.add(record.id);
    status("Saved data could not be read; your current view is temporary.");
  }
  return record;
}
function updateRecord(changes) {
  const record = activeRecord();
  if (!record) return;
  const current = latest(record);
  const next = { ...current, ...changes };
  track(next, saved.has(record.id) && !temporary.has(record.id));
}
function updateRows(ids, patch) {
  const record = activeRecord();
  if (!record) return;
  const current = latest(record);
  const next = patchRows(current, ids, patch);
  if (!next) return;
  const shouldSave = saved.has(record.id) && !temporary.has(record.id);
  track(next, shouldSave);
  render();
}
async function importFile(file) {
  if (!file || busy) return;
  clearImport();
  if (!isPdfFile(file)) { showMsg("error", NOT_PDF); return; }
  const token = ++generation; setBusy(true);
  try {
    if (!looksLikePdf(await file.slice(0, 1024).arrayBuffer())) throw new Error("bad");
    const data = new Uint8Array(await file.arrayBuffer());
    if (token !== generation) return;
    picked = file; bytes = data; persistNew = $("remember").checked;
    $("fileName").textContent = file.name; $("fileSize").textContent = formatBytes(file.size);
    $("fileRow").hidden = false;
    try { fingerprint = await fileId(data); }
    catch { fingerprint = "temporary-" + Date.now() + "-" + Math.random().toString(36).slice(2); persistNew = false; }
    if (token !== generation) return;
    if (records.has(fingerprint)) {
      const id = fingerprint;
      clearImport(); activate(id);
      showMsg("info", "This statement is already in your workspace. Existing labels and notes are preserved.");
      return;
    }
    await readPdf("", token);
  } catch {
    if (token === generation) { clearImport(); showMsg("error", BAD_PDF); }
  } finally { if (token === generation) setBusy(false); }
}
async function readPdf(password, token = generation) {
  if (!picked || !bytes) return;
  setBusy(true); showMsg("info", "Opening statement…", true);
  let doc;
  try {
    doc = await openPdf(bytes, password);
  } catch (err) {
    if (token !== generation) return;
    $("passwordInput").value = "";
    if (err.code === "needsPassword" || err.code === "wrongPassword") {
      $("passwordBlock").hidden = false;
      if (err.code === "wrongPassword") showMsg("error", WRONG_PASSWORD);
      else hideMsg();
      $("passwordInput").focus();
    } else showMsg("error", err.code === "engine" ? ENGINE_FAILED : damaged("read"));
    setBusy(false); return;
  }
  if (token !== generation) { doc.loadingTask.destroy().catch(() => {}); return; }
  $("passwordInput").value = ""; $("passwordBlock").hidden = true;
  const pages = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      if (token !== generation) return;
      showMsg("info", "Reading page " + n + " of " + doc.numPages + "…", true);
      const page = await doc.getPage(n);
      pages.push(pageWords(await page.getTextContent(), page.getViewport({ scale: 1 }))); page.cleanup();
    }
    if (token !== generation) return;
    const parsed = parseCard(pages);
    if (!parsed.ok) { showMsg("error", "No supported transaction table was found. Check that the statement is a readable INR text PDF with date, description and amount columns."); return; }
    const record = makeStatement(fingerprint, picked.name, parsed);
    if (!record) { showMsg("error", "This statement has too many rows or unsupported data. No transactions were saved."); return; }
    const wantSave = persistNew;
    track(record, wantSave);
    const savedOkay = saved.has(record.id) && !temporary.has(record.id);
    settingsOpen = false; clearImport(); activate(record.id);
    if (wantSave && !savedOkay) showMsg("error", "Statement imported, but browser storage could not save it. Export your review before closing the page.");
  } catch {
    if (token === generation) showMsg("error", "The statement could not be read completely. No partial statement was saved.");
  } finally {
    doc.loadingTask.destroy().catch(() => {});
    if (token === generation) setBusy(false);
  }
}
bindDropzone($("dropzone"), $("fileInput"), files => importFile(files[0]));
$("importBtn").addEventListener("click", () => $("fileInput").click());
$("importSettingsToggle").addEventListener("click", () => { settingsOpen = !settingsOpen; listLibrary(); });
$("clearBtn").addEventListener("click", clearImport);
$("passwordBlock").addEventListener("submit", event => {
  event.preventDefault(); if (!busy) readPdf($("passwordInput").value);
});
function activate(id) {
  if (!records.has(id)) return;
  active = id; selection.clear(); shown = 50;
  if (saved.has(id) && !temporary.has(id)) { try { store.setItem(ACTIVE_KEY, id); } catch {} }
  if ($("editDialog").open) $("editDialog").close();
  $("renamePanel").hidden = true;
  $("workspace").hidden = false;
  for (const key of ["search", "kindFilter", "labelFilter", "reviewFilter"]) $(key).value = "";
  $("sort").value = "date-desc";
  render();
}
function options(select, rows, emptyLabel) {
  const old = select.value;
  select.replaceChildren(new Option(emptyLabel, ""), ...rows.map(([name, value]) => new Option(name, value)));
  if ([...select.options].some(o => o.value === old)) select.value = old;
}
function renderOverview(r, s) {
  $("statementTitle").textContent = r.name || "Card statement";
  $("saveLocalBtn").hidden = !store || !temporary.has(r.id) || !/^[a-f0-9]{64}$/.test(r.id);
  $("statementPeriod").textContent = [r.issuer, period(r), r.fileName, saved.has(r.id) && !temporary.has(r.id) ? "Saved locally" : "Temporary · not saved"].filter(Boolean).join(" · ");
  $("spend").textContent = amount(s.debit);
  $("feeDetail").textContent = amount(s.fees) + " in fees & interest";
  $("refunds").textContent = amount(s.refunds);
  $("otherCredits").textContent = amount(s.otherCredits) + " other credits";
  $("payments").textContent = amount(s.payments);
  $("netSpend").textContent = amount(s.netSpend);
  $("progressTitle").textContent = s.reviewed + " of " + s.count + " reviewed";
  $("progressDetail").textContent = (s.count - s.reviewed) + " transactions still to review";
  $("reviewProgress").max = s.count || 1;
  $("reviewProgress").value = s.reviewed;
  const checks = [["total debits", s.debit], ["total credits", s.credit]].filter(([k]) => Object.hasOwn(r.reported, k));
  const mismatches = checks.filter(([k, n]) => r.reported[k] !== n);
  $("verificationTitle").textContent = r.warnings.length || mismatches.length ? "Review extraction warnings (" + r.warnings.length + ")" :
    checks.length ? "Printed total checks matched" : "No printed totals verified";
  $("verificationLead").textContent = checks.length ? checks.map(([k, n]) => k + ": extracted " + amount(n) + " / printed " + amount(r.reported[k])).join(" · ") :
    "The statement did not provide separately comparable debit and credit totals. Compare the extracted transactions against the original PDF.";
  $("warnings").replaceChildren(...r.warnings.map(w => make("li", "bs-note", w)));
}
function renderBars(list, items, total) {
  list.replaceChildren(...(items.length ? items.map(([name, n, extra]) => {
    const li = make("li", "cc-bar-row"), heading = make("div", "cc-bar-title");
    heading.append(make("span", "", name), make("strong", "", amount(n)));
    const progress = make("progress"); progress.max = Math.max(1, total); progress.value = n;
    progress.setAttribute("aria-label", name + " spending");
    li.append(heading, progress);
    if (extra) li.append(make("small", "hint", extra));
    return li;
  }) : [make("li", "hint", "No debit transactions.")]));
}
function renderInsights(s) {
  renderBars($("categoryTotals"), s.categories, s.debit);
  renderBars($("monthlyTotals"), s.months.map(([month, n]) => [month, n.debit, "Refunds " + amount(n.refunds) + " · payments " + amount(n.payments)]), s.debit);
}
function currentFilter() {
  return { query: $("search").value, label: $("labelFilter").value, kind: $("kindFilter").value, review: $("reviewFilter").value, sort: $("sort").value };
}
function render() {
  listLibrary();
  const r = activeRecord();
  document.querySelector(".card-workspace").dataset.active = String(Boolean(r));
  if (!r) { $("workspace").hidden = true; return; }
  $("workspace").hidden = false;
  const s = cardSummary(r.rows);
  renderOverview(r, s);
  const labels = [...new Set(r.rows.map(row => row.label).filter(Boolean))].sort();
  options($("labelFilter"), [...labels.map(label => [label, "l:" + label]), ["Unlabelled", "unlabelled"]], "All labels");
  options($("kindFilter"), KINDS.map(kind => [kind, kind]), "All types");
  $("knownLabels").replaceChildren(...labels.map(l => new Option(l, l)));
  renderTransactions(); renderInsights(s);
}
function rowNode(row) {
  const tr = make("tr", "cc-transaction");
  tr.dataset.reviewed = String(row.reviewed);
  const select = make("td", "cc-select"), checkbox = make("input");
  checkbox.type = "checkbox"; checkbox.checked = selection.has(row.id);
  checkbox.setAttribute("aria-label", "Select " + row.description);
  checkbox.addEventListener("change", () => { if (checkbox.checked) selection.add(row.id); else selection.delete(row.id); updateSelection(); });
  select.append(checkbox); tr.append(select);
  const merchant = make("td", "cc-description");
  merchant.append(make("span", "cc-date", displayDate(row.date)), make("strong", "cc-merchant", row.description), make("span", "cc-source", row.source));
  tr.append(merchant);
  const type = make("td", "cc-kind");
  type.append(make("span", "cc-pill", kindOf(row))); tr.append(type);
  const money = make("td", "cc-money " + (row.credit > 0 ? "cc-credit" : ""));
  money.append(make("strong", "", (row.credit > 0 ? "+" : "−") + amount(row.credit || row.debit)), make("small", "", row.credit > 0 ? "Credit" : "Debit")); tr.append(money);
  const annotation = make("td", "cc-annotation");
  const edit = make("button", "cc-edit", row.label || "Add label / note"); edit.type = "button";
  edit.setAttribute("aria-label", "Edit label and note for " + row.description);
  edit.addEventListener("click", () => openEditor(row.id)); annotation.append(edit);
  if (row.note) annotation.append(make("p", "cc-note-preview", row.note));
  tr.append(annotation);
  const review = make("td", "cc-review");
  const button = make("button", "cc-review-btn", row.reviewed ? "✓ Reviewed" : "Mark reviewed");
  button.type = "button"; button.setAttribute("aria-pressed", String(row.reviewed));
  button.setAttribute("aria-label", (row.reviewed ? "Mark unreviewed: " : "Mark reviewed: ") + row.description);
  button.addEventListener("click", () => updateRows([row.id], { reviewed: !row.reviewed }));
  review.append(button); tr.append(review);
  return tr;
}
function renderTransactions() {
  const r = activeRecord(); if (!r) return;
  filtered = selectRows(r.rows, currentFilter());
  const allowed = new Set(filtered.map(row => row.id));
  for (const id of selection) if (!allowed.has(id)) selection.delete(id);
  const s = cardSummary(filtered);
  $("filterStatus").textContent = filtered.length + " of " + r.rows.length + " transactions";
  $("filteredDebits").textContent = amount(s.debit);
  $("filteredCredits").textContent = amount(s.credit);
  $("filteredSpend").textContent = amount(s.netSpend);
  $("transactionRows").replaceChildren(...filtered.slice(0, shown).map(rowNode));
  $("noRows").hidden = filtered.length > 0;
  $("moreBtn").hidden = filtered.length <= shown;
  $("moreBtn").textContent = "Show " + Math.min(50, Math.max(0, filtered.length - shown)) + " more";
  updateSelection();
}
function updateSelection() {
  const count = selection.size;
  $("selectionCount").textContent = count + " selected";
  $("selectAll").checked = filtered.length > 0 && count === filtered.length;
  $("selectAll").indeterminate = count > 0 && count < filtered.length;
  $("selectAll").disabled = filtered.length === 0;
  $("bulkActions").hidden = !count;
}
for (const id of ["search", "kindFilter", "labelFilter", "reviewFilter", "sort"]) $(id).addEventListener(id === "search" ? "input" : "change", () => {
  selection.clear(); shown = 50; renderTransactions();
});
$("resetFilters").addEventListener("click", () => activate(active));
$("moreBtn").addEventListener("click", () => { shown += 50; renderTransactions(); });
$("selectAll").addEventListener("change", () => {
  selection = $("selectAll").checked ? new Set(filtered.map(r => r.id)) : new Set(); renderTransactions();
});
$("bulkLabel").addEventListener("input", () => { $("applyLabel").disabled = !$("bulkLabel").value.trim(); });
$("applyLabel").addEventListener("click", () => { const label = $("bulkLabel").value.trim(); if (!label) return; updateRows([...selection], { label }); $("bulkLabel").value = ""; $("applyLabel").disabled = true; });
$("clearLabel").addEventListener("click", () => updateRows([...selection], { label: "" }));
$("markReviewed").addEventListener("click", () => updateRows([...selection], { reviewed: true }));
$("markUnreviewed").addEventListener("click", () => updateRows([...selection], { reviewed: false }));
function openEditor(id) {
  const row = activeRecord()?.rows.find(r => r.id === id); if (!row) return;
  editId = id; $("editMerchant").textContent = row.description;
  $("editAmount").textContent = displayDate(row.date) + " · " + (row.credit ? "Credit " : "Debit ") + amount(row.credit || row.debit);
  $("editLabel").value = row.label; $("editNote").value = row.note; $("editReviewed").checked = row.reviewed;
  const allowed = row.credit > 0 ? KINDS.slice(2) : KINDS.slice(0, 2);
  $("editKind").replaceChildren(...allowed.map(kind => new Option(kind, kind)));
  $("editKind").value = kindOf(row);
  $("editDialog").showModal(); $("editLabel").focus();
}
$("editForm").addEventListener("submit", event => {
  event.preventDefault();
  const row = activeRecord()?.rows.find(r => r.id === editId);
  if (!row) { $("editDialog").close(); return; }
  updateRows([editId], { label: $("editLabel").value.trim(), note: $("editNote").value, reviewed: $("editReviewed").checked,
    override: $("editKind").value === row.kind ? "" : $("editKind").value });
  $("editDialog").close(); editId = null;
});
for (const id of ["dialogClose", "cancelEdit"]) $(id).addEventListener("click", () => $("editDialog").close());
$("renameBtn").addEventListener("click", () => { $("statementName").value = activeRecord().name; $("renamePanel").hidden = false; $("statementName").focus(); });
$("cancelName").addEventListener("click", () => { $("renamePanel").hidden = true; });
$("saveName").addEventListener("click", () => {
  const name = $("statementName").value.trim(); if (!name) return;
  updateRecord({ name }); $("renamePanel").hidden = true; render();
});
$("saveLocalBtn").addEventListener("click", () => {
  const r = activeRecord();
  if (!r || !confirm("Save these extracted transactions, labels and notes unencrypted in this browser?")) return;
  track(r, true);
  if (saved.has(r.id) && !temporary.has(r.id)) { try { store.setItem(ACTIVE_KEY, r.id); } catch {} }
  render();
});
$("deleteBtn").addEventListener("click", () => {
  const r = activeRecord(); if (!r || !confirm("Remove this statement and its labels and notes from your workspace?")) return;
  if (saved.has(r.id)) {
    try { removeStatement(store, r.id); } catch { status("Couldn't remove this saved statement. Try again."); return; }
  }
  records.delete(r.id); saved.delete(r.id); temporary.delete(r.id);
  try { if (store?.getItem(ACTIVE_KEY) === r.id) store.removeItem(ACTIVE_KEY); } catch {}
  active = null; selection.clear(); status();
  if (records.size) activate(records.keys().next().value); else render();
});
$("clearLibrary").addEventListener("click", () => {
  if (!confirm("Delete all saved card statements and their annotations from this browser? This cannot be undone.")) return;
  try { clearLibrary(store); }
  catch { status("Couldn't clear browser storage."); return; }
  for (const id of saved) { if (!temporary.has(id)) records.delete(id); }
  saved.clear(); unreadable = 0;
  if (active && !records.has(active)) active = null;
  status(); if (active) render(); else if (records.size) activate(records.keys().next().value); else render();
});
function exportRows(rows, suffix) {
  const r = activeRecord(); if (!r) return;
  const url = URL.createObjectURL(new Blob([cardCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const a = make("a"); a.href = url; a.download = downloadName(r.fileName || "statement.pdf", suffix, "csv");
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("exportAll").addEventListener("click", () => exportRows(activeRecord().rows, "_review"));
$("exportFiltered").addEventListener("click", () => exportRows(filtered, "_filtered"));
window.addEventListener("storage", event => {
  if (event.key !== null && !event.key.startsWith(PREFIX)) return;
  try {
    const result = readLibrary(store);
    for (const id of saved) if (!result.records.has(id) && !temporary.has(id)) records.delete(id);
    saved.clear();
    for (const [id, r] of result.records) { saved.add(id); if (!temporary.has(id)) records.set(id, r); }
    unreadable = result.invalid;
    if (active && !records.has(active)) { active = null; if ($("editDialog").open) $("editDialog").close(); }
    status("Saved statements changed in another tab.");
    if (active) render(); else if (records.size) activate(records.keys().next().value); else render();
  } catch { status("Couldn't refresh saved statements from another tab."); }
});
status();
let lastActive = null; try { lastActive = store?.getItem(ACTIVE_KEY); } catch {}
if (records.has(lastActive)) activate(lastActive);
else if (records.size) activate([...records.values()].sort((a, b) => b.imported - a.imported)[0].id);
else render();
