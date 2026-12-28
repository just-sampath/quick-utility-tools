import { initTheme, bindDropzone, createStatus, formatBytes, downloadName, initPasswordToggles } from "../../assets/js/common.js";
import { isPdfFile, looksLikePdf } from "../../core/pdf/files.js";
import { NOT_PDF, BAD_PDF, ENGINE_FAILED, WRONG_PASSWORD, damaged } from "../../core/pdf/messages.js";
import { openPdf } from "../../assets/js/pdfjs.js";
import { pageWords } from "../bank-statement/statement.js";
import { amount } from "../bank-statement-analyser/analysis.js";
import { CHECK_LABELS } from "./issuer-layouts.js";
import { parseCard } from "./card.js";
import { PREFIX, ACTIVE_KEY, KINDS, DEBIT_KINDS, CREDIT_KINDS, makeStatement, fileId, readLibrary, readStatement, writeStatement, removeStatement, clearLibrary, patchRows, cardSummary, dateRange, selectRows, cardCsv, kindOf, validateStatement, mergeEdit, parseBudget, spendingInsights } from "./workspace.js";

const $ = id => document.getElementById(id);
initTheme(document.querySelector(".theme-toggle"));
initPasswordToggles();
const { showMsg, hideMsg } = createStatus($("msg"));
const records = new Map(), saved = new Set(), temporary = new Set(), saveBases = new Map();
let active = null, selection = new Set(), filtered = [], shown = 50, editId = null, editBase = null, merchantFilter = "", settingsOpen = false;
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
    button.append(top, meta, make("span", "cc-library-meta", r.rows.length + " transactions · " + summary.reviewed + " reviewed"), make("strong", "cc-library-amount", amount(Object.hasOwn(r.reported,"amount due")?r.reported["amount due"]:summary.netSpend)), make("span","cc-library-meta",Object.hasOwn(r.reported,"amount due")?"Printed bill · "+(r.warnings.length?"review required":"check individual rows"):"Net spending"));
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
function track(record, wantSave, expected = null) {
  records.set(record.id, record);
  if (wantSave && store && /^[a-f0-9]{64}$/.test(record.id)) {
    try {
      const stored = writeStatement(store, record, expected);
      records.set(record.id, stored); saved.add(record.id); temporary.delete(record.id); saveBases.delete(record.id); status();
      return;
    } catch (error) {
      temporary.add(record.id);
      saveBases.set(record.id, expected);
      status(error.message === "Saved statement changed in another tab." ?
        "Saved data changed in another tab. Your changes were kept here; export a backup instead of overwriting the saved statement." :
        "Could not save the latest changes. They are in this tab only; export before leaving.");
      return;
    }
  }
  temporary.add(record.id); status();
}
function existingImport(id) {
  if (records.has(id)) return true;
  if (!store || !/^[a-f0-9]{64}$/.test(id)) return false;
  try {
    const existing = readStatement(store, id);
    if (!existing) return false;
    records.set(id, existing); saved.add(id); return true;
  } catch { return false; }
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
  track(next, saved.has(record.id) && !temporary.has(record.id), current);
}
function updateRows(ids, patch) {
  const record = activeRecord();
  if (!record) return;
  const current = latest(record);
  const next = patchRows(current, ids, patch);
  if (!next) return;
  const shouldSave = saved.has(record.id) && !temporary.has(record.id);
  track(next, shouldSave, current);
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
    if (existingImport(fingerprint)) {
      const id = fingerprint;
      clearImport(); activate(id); mobileLibrary(true);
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
    if (pages.some(p => !p.words.length)) {
      const {scanCardPages}=await import("./scan.js");
      await scanCardPages(doc, pages, message=>showMsg("info",message,true), ()=>token !== generation);
    }
    if (token !== generation) return;
    const parsed = parseCard(pages);
    if (!parsed.ok) { showMsg("error", "No supported transaction table was found. Check the document layout and try the original statement if available."); return; }
    const record = makeStatement(fingerprint, picked.name, parsed);
    if (!record) { showMsg("error", "This statement has too many rows or unsupported data. No transactions were saved."); return; }
    if (existingImport(record.id)) {
      clearImport(); activate(record.id); mobileLibrary(true);
      showMsg("info", "This statement was imported in another tab. Existing annotations are preserved.");
      return;
    }
    const incomplete = parsed.metadata?.ocr && !parsed.reconciled;
    const wantSave = persistNew && !incomplete;
    track(record, wantSave);
    const savedOkay = saved.has(record.id) && !temporary.has(record.id);
    settingsOpen = false; clearImport(); activate(record.id);
    if (incomplete) showMsg("info", "Statement opened for review. OCR or printed totals need checking; this import has not been saved automatically.");
    else if (wantSave && !savedOkay) { mobileLibrary(true); showMsg("error", "Statement imported, but browser storage could not save it. Export your review before closing the page."); }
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
function showView(view) {
  for (const button of document.querySelectorAll(".cc-jump [data-view]")) button.setAttribute("aria-pressed", String(button.dataset.view === view));
  for (const panel of document.querySelectorAll("#workspace [data-pane]")) panel.hidden = panel.dataset.pane !== view;
}
for (const button of document.querySelectorAll(".cc-jump [data-view]")) button.addEventListener("click", () => showView(button.dataset.view));
$("openInsights").addEventListener("click", () => showView("insights"));
function mobileLibrary(open) {
  document.querySelector(".card-workspace").dataset.libraryOpen = String(open);
  $("mobileLibraryToggle").setAttribute("aria-expanded", String(open));
}
$("mobileLibraryToggle").addEventListener("click", () => mobileLibrary($("mobileLibraryToggle").getAttribute("aria-expanded") !== "true"));
function activate(id) {
  if (!records.has(id)) return;
  active = id; selection.clear(); shown = 50; showView("overview"); mobileLibrary(false);
  if (saved.has(id) && !temporary.has(id)) { try { store.setItem(ACTIVE_KEY, id); } catch {} }
  if ($("editDialog").open) $("editDialog").close();
  $("renamePanel").hidden = true;
  $("workspace").hidden = false;
  for (const key of ["search", "kindFilter", "labelFilter", "reviewFilter", "flagFilter", "fromDate", "toDate", "minAmount", "maxAmount"]) $(key).value = "";
  merchantFilter = ""; $("budgetForm").hidden = true;
  $("sort").value = "date-desc";
  render();
}
function options(select, rows, emptyLabel) {
  const old = select.value;
  select.replaceChildren(new Option(emptyLabel, ""), ...rows.map(([name, value]) => new Option(name, value)));
  if ([...select.options].some(o => o.value === old)) select.value = old;
}
function renderOverview(r, s, i) {
  $("statementTitle").textContent = r.name || "Card statement";
  $("saveLocalBtn").hidden = !store || !temporary.has(r.id) || !/^[a-f0-9]{64}$/.test(r.id);
  $("statementPeriod").textContent = [r.issuer, period(r), r.fileName, saved.has(r.id) && !temporary.has(r.id) ? "Saved locally" : "Temporary · not saved"].filter(Boolean).join(" · ");
  $("spend").textContent = amount(s.debit);
  $("feeDetail").textContent = amount(s.fees) + " fees & interest · " + amount(s.emi) + " EMI installments";
  $("refunds").textContent = amount(s.refunds);
  $("otherCredits").textContent = amount(s.otherCredits) + " other credits" + (r.metadata?.layout==="slice" ? " · refunds/repayments not distinguished" : "");
  $("payments").textContent = amount(s.payments);
  $("netSpend").textContent = amount(s.netSpend);
  $("progressTitle").textContent = s.reviewed + " of " + s.count + " reviewed";
  $("progressDetail").textContent = (s.count - s.reviewed) + " transactions still to review";
  $("reviewProgress").max = s.count || 1;
  $("reviewProgress").value = s.reviewed;
  $("unreviewedCount").textContent = s.count - s.reviewed;
  $("flaggedCount").textContent = i.flagged;
  $("unlabelledCount").textContent = i.unlabelled;
  $("overviewAverage").textContent = amount(i.averageDebit);
  $("overviewLargest").textContent = amount(i.largest[0]?.debit || 0);
  $("overviewMerchant").textContent = i.merchants[0]?.name || "No spending";
  $("overviewMerchantAmount").textContent = i.merchants.length ? amount(i.merchants[0].debit) : "";
  $("budgetProgress").hidden = !r.budget;
  $("editBudgetBtn").textContent = r.budget ? "Edit budget" : "Set budget";
  $("budgetStatus").textContent = r.budget ? amount(r.budget) : "Set a budget";
  if (r.budget) {
    const used = Math.max(0, s.netSpend);
    $("budgetProgress").max = r.budget; $("budgetProgress").value = Math.min(used, r.budget);
    $("budgetDetail").textContent = (used > r.budget ? amount(used - r.budget) + " over budget" : amount(r.budget - used) + " remaining") + " · " + Math.round(used / r.budget * 100) + "% used";
  } else $("budgetDetail").textContent = "Compared with net spending, not the bill amount.";
  const checks = Object.entries(Object.keys(r.checks||{}).length ? r.checks : {"total debits":s.debit,"total credits":s.credit}).filter(([k]) => Object.hasOwn(r.reported, k));
  const mismatches = checks.filter(([k, n]) => r.reported[k] !== n);
  $("verificationTitle").textContent = r.warnings.length || mismatches.length ? "Unreconciled — review required (" + r.warnings.length + ")" :
    checks.length ? "Printed total checks matched" : "No printed totals verified";
  $("verificationLead").textContent = checks.length ? checks.map(([k, n]) => (CHECK_LABELS[k]||k) + ": extracted " + amount(n) + " / printed " + amount(r.reported[k])).join(" · ") :
    "The statement did not provide separately comparable debit and credit totals. Compare the extracted transactions against the original PDF.";
  $("warnings").replaceChildren(...r.warnings.map(w => make("li", "bs-note", w)));
  const verified=checks.length>0&&!mismatches.length&&!r.warnings.length;
  $("importVerification").textContent = verified ? (r.metadata?.ocr ? "Printed totals match. OCR still requires checking individual rows against the PDF." : "Printed totals match. Review individual rows before relying on the analysis.") : "Unverified figures: do not use this extraction as your payable balance or a complete spending record.";
  $("importVerification").classList.toggle("cc-unverified", !verified);
  $("importVerification").setAttribute("data-review",String(!verified));
  $("billSummary").hidden = !Object.hasOwn(r.reported,"amount due");
  $("billDue").textContent = Object.hasOwn(r.reported,"amount due")?amount(r.reported["amount due"]):"—";
  $("billMinimum").textContent = Object.hasOwn(r.reported,"minimum due")?amount(r.reported["minimum due"]):"Not extracted";
}
function renderBars(list, items, total, onClick = null) {
  list.replaceChildren(...(items.length ? items.map(([name, n, extra]) => {
    const li = make("li", "cc-bar-row"), heading = make("div", "cc-bar-title");
    const nameNode = make(onClick ? "button" : "span", onClick ? "cc-drill" : "", name);
    if (onClick) { nameNode.type = "button"; nameNode.addEventListener("click", () => onClick(name)); }
    heading.append(nameNode, make("strong", "", amount(n)));
    const progress = make("progress"); progress.max = Math.max(1, total); progress.value = n;
    progress.setAttribute("aria-label", name + " spending");
    li.append(heading, progress);
    if (extra) li.append(make("small", "hint", extra));
    return li;
  }) : [make("li", "hint", "No debit transactions.")]));
}
function drill(patch) {
  for (const id of ["search", "kindFilter", "labelFilter", "reviewFilter", "flagFilter", "fromDate", "toDate", "minAmount", "maxAmount"]) $(id).value = "";
  merchantFilter = patch.merchant || "";
  for (const [key, v] of Object.entries(patch)) if (key !== "merchant") $(key).value = v;
  selection.clear(); shown = 50; showView("transactions");
  if (Object.keys(patch).some(key => key !== "merchant")) document.querySelector(".workspace-filter-disclosure").open = true;
  if (patch.fromDate || patch.toDate || patch.minAmount || patch.maxAmount) document.querySelector(".cc-advanced").open = true;
  renderTransactions();
  $("transactionsTitle").scrollIntoView({ block: "start", behavior: "smooth" });
}
const merchantKey = name => name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");
function insightList(id, items, emptyText) {
  $(id).replaceChildren(...(items.length ? items.map(({ name, value, detail, action }) => {
    const li = make("li", "cc-insight-row"), text = make("div");
    const title = make(action ? "button" : "strong", action ? "cc-drill" : "", name);
    if (action) { title.type = "button"; title.addEventListener("click", action); }
    text.append(title, make("small", "hint", detail));
    li.append(text, make("strong", "cc-insight-amount", value)); return li;
  }) : [make("li", "hint", emptyText)]));
}
function drawDailyChart(id, days) {
  const target = $(id);
  if (!days.length) { target.replaceChildren(make("p", "hint", "No debit transactions in this statement.")); return; }
  const svgNS = "http://www.w3.org/2000/svg";
  const node = (tag, attrs = {}, text = "") => {
    const el = document.createElementNS(svgNS, tag);
    for (const [key,value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    if (text) el.textContent = text; return el;
  };
  const width = 560, height = 180, left = 66, baseline = 144, top = 18, chartWidth = width - left - 8;
  const peak = Math.max(...days.map(([,value]) => value)), step = chartWidth / days.length;
  const chart = node("svg",{viewBox:"0 0 " + width + " " + height,role:"img","aria-label":"Debit amounts for " + days.length + " spending days. Highest " + amount(peak) + ". Exact amounts are in the insights view."});
  // Scale to the largest amount displayed; a zero baseline keeps the bars honest.
  const shortAmount = value => "₹" + new Intl.NumberFormat("en-IN",{notation:"compact",maximumFractionDigits:1}).format(value / 100);
  for (const fraction of [0, .5, 1]) {
    const y = baseline - (baseline - top)*fraction;
    chart.append(node("line",{x1:left,x2:width-8,y1:y,y2:y,class:"cc-chart-grid"}),node("text",{x:left-8,y:y+4,"text-anchor":"end",class:"cc-chart-axis"},shortAmount(peak*fraction)));
  }
  days.forEach(([date, value], index) => {
    const x = left + step * index + step/2, h = (baseline-top)*value/peak, w = Math.min(34,step*.64);
    const bar = node("rect",{x:x-w/2,y:baseline-h,width:w,height:h,rx:3,class:value===peak?"cc-chart-bar cc-chart-peak":"cc-chart-bar"});
    bar.append(node("title",{},displayDate(date) + ": " + amount(value))); chart.append(bar);
    if (index === 0 || index === days.length-1 || (days.length > 5 && index % 4 === 0)) {
      const label = new Intl.DateTimeFormat("en-IN",{day:"numeric",month:"short",timeZone:"UTC"}).format(new Date(date+"T00:00:00Z"));
      chart.append(node("text",{x,y:164,"text-anchor":"middle",class:"cc-chart-axis"},label));
    }
  });
  target.replaceChildren(chart);
}
function renderInsights(r, s, i) {
  $("averageDebit").textContent = amount(i.averageDebit);
  $("activeDays").textContent = String(i.activeDays);
  $("largestDebit").textContent = amount(i.largest[0]?.debit || 0);
  const days = i.dayTotals.slice(-14);
  drawDailyChart("dailyChart", days); drawDailyChart("overviewChart", days);
  $("overviewChartHint").textContent = days.length ? "Debit amounts on the last " + days.length + " spending days. Payments are excluded." : "No debit transactions.";
  $("dailyHint").textContent = i.dayTotals.length > 14 ? "Most recent 14 spending days (of " + i.activeDays + ")." : "All days with debit transactions.";
  const dayNames = new Map(days.map(([day]) => [displayDate(day), day]));
  renderBars($("dailyTotals"), days.map(([day, n]) => [displayDate(day), n]), Math.max(1, ...days.map(([, n]) => n)), name => drill({ fromDate:dayNames.get(name), toDate:dayNames.get(name) }));
  renderBars($("merchantTotals"), i.merchants.map(m => [m.name, m.debit, m.count + (m.count === 1 ? " debit transaction" : " debit transactions")]), s.debit, name => drill({ merchant:merchantKey(name) }));
  // The unlabelled group and a literal user label named Unlabelled are distinct.
  const cats = new Map();
  for (const row of r.rows) if (row.debit > 0) {
    const key = row.label ? "l:" + row.label : "unlabelled";
    cats.set(key, (cats.get(key) || 0) + row.debit);
  }
  const catItems = [...cats].sort((a,b) => b[1] - a[1]).slice(0, 12);
  const catNames = new Map(catItems.map(([key]) => [key === "unlabelled" ? "No label assigned" : "“" + key.slice(2) + "”", key]));
  renderBars($("categoryTotals"), catItems.map(([key,n]) => [key === "unlabelled" ? "No label assigned" : "“" + key.slice(2) + "”", n]), s.debit, name => drill({ labelFilter:catNames.get(name) }));
  renderBars($("monthlyTotals"), s.months.slice(-12).map(([month, n]) => [month, n.debit, "Refunds " + amount(n.refunds) + " · payments " + amount(n.payments)]), s.debit);
  insightList("largestTransactions", i.largest.map(row => ({name:row.description, value:amount(row.debit), detail:displayDate(row.date), action:() => openEditor(row.id)})), "No debit transactions.");
  insightList("repeatTransactions", i.repeated.map(g => ({name:g.name,value:amount(g.amount),detail:g.count + " matches across " + g.dates.size + " dates",action:() => drill({merchant:merchantKey(g.name),minAmount:(g.amount / 100).toFixed(2),maxAmount:(g.amount / 100).toFixed(2),kindFilter:"Purchase"})})), "No matching repeated purchase amounts found.");
  $("comparePanel").hidden = records.size < 2;
  insightList("statementComparison", [...records.values()].sort((a,b)=>dateRange(b.rows).to.localeCompare(dateRange(a.rows).to)).map(record => ({name:record.name,value:amount(cardSummary(record.rows).netSpend),detail:period(record) + " · net spending",action:() => activate(record.id)})), "Import another statement to compare.");
}
function renderBilling(r,s) {
  const showValue=(value)=>Number.isSafeInteger(value)?amount(value):"Not extracted";
  $("billingVerification").textContent=$("importVerification").textContent;
  $("billingVerification").dataset.review=$("importVerification").dataset.review;
  $("billingDue").textContent=showValue(r.reported["amount due"]);
  $("billingMinimum").textContent=showValue(r.reported["minimum due"]);
  $("billingEmi").textContent=amount(s.emi);
  insightList("billingBreakdown",Object.entries(r.reported).map(([key,value])=>({name:CHECK_LABELS[key]||key,value:amount(value),detail:Object.hasOwn(r.checks||{},key)?(r.checks[key]===value?"Matches extracted rows":"Extracted "+amount(r.checks[key])+" · discrepancy"):"Printed value"})),"No printed billing figures were extracted.");
  insightList("billingEmiRows",r.rows.filter(row=>kindOf(row)==="EMI installment").map(row=>({name:row.description,value:amount(row.debit),detail:displayDate(row.date),action:()=>openEditor(row.id)})),"No instalments were identified in this statement.");
  insightList("billingStatements",[...records.values()].sort((a,b)=>dateRange(b.rows).to.localeCompare(dateRange(a.rows).to)).map(record=>({name:record.name,value:showValue(record.reported["amount due"]),detail:period(record)+" · "+(record.warnings.length?"Review required":"Check individual rows"),action:()=>{activate(record.id);showView("billing");}})),"No statements yet.");
}
function currentFilter() {
  return { query: $("search").value, label: $("labelFilter").value, kind: $("kindFilter").value, review: $("reviewFilter").value, sort: $("sort").value, flag:$("flagFilter").value, from:$("fromDate").value, to:$("toDate").value, min:$("minAmount").value, max:$("maxAmount").value, merchant:merchantFilter };
}
function render() {
  listLibrary();
  const r = activeRecord();
  document.querySelector(".card-workspace").dataset.active = String(Boolean(r));
  if (!r) { $("workspace").hidden = true; return; }
  $("workspace").hidden = false;
  const persisted = saved.has(r.id) && !temporary.has(r.id);
  $("workspacePersistence").textContent = persisted ? "● Saved locally · " + r.name : "◌ Temporary · " + r.name + " · Not saved. Save or export from Overview before closing.";
  $("workspacePersistence").dataset.saved = String(persisted);
  const s = cardSummary(r.rows), i = spendingInsights(r.rows);
  renderOverview(r, s, i);
  const labels = [...new Set(r.rows.map(row => row.label).filter(Boolean))].sort();
  options($("labelFilter"), [...labels.map(label => [label, "l:" + label]), ["Unlabelled", "unlabelled"]], "All labels");
  options($("kindFilter"), KINDS.map(kind => [kind, kind]), "All types");
  $("knownLabels").replaceChildren(...labels.map(l => new Option(l, l)));
  renderTransactions(); renderInsights(r, s, i); renderBilling(r,s);
}
function rowNode(row) {
  const tr = make("tr", "cc-transaction");
  tr.dataset.reviewed = String(row.reviewed);
  tr.dataset.flagged = String(row.flagged);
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
  const flag = make("button", "cc-flag-btn", row.flagged ? "⚑ Flagged" : "⚐ Flag");
  flag.type = "button"; flag.setAttribute("aria-pressed", String(row.flagged));
  flag.setAttribute("aria-label", (row.flagged ? "Clear flag: " : "Flag: ") + row.description);
  flag.addEventListener("click", () => updateRows([row.id], { flagged:!row.flagged }));
  review.append(button, flag); tr.append(review);
  return tr;
}
function renderTransactions() {
  const r = activeRecord(); if (!r) return;
  const filter = currentFilter();
  const invalid = (filter.from && filter.to && filter.from > filter.to) ||
    (filter.min && parseBudget(filter.min) === null) || (filter.max && parseBudget(filter.max) === null) ||
    (filter.min && filter.max && parseBudget(filter.min) > parseBudget(filter.max));
  $("rangeError").hidden = !invalid;
  $("rangeError").textContent = invalid ? "Enter a valid date and amount range." : "";
  $("merchantFilterChip").hidden = !merchantFilter; $("merchantFilterText").textContent = merchantFilter ? "Merchant: " + merchantFilter : "";
  filtered = invalid ? [] : selectRows(r.rows, filter);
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
for (const id of ["search", "kindFilter", "labelFilter", "reviewFilter", "sort", "flagFilter", "fromDate", "toDate", "minAmount", "maxAmount"]) $(id).addEventListener(id === "search" ? "input" : "change", () => {
  selection.clear(); shown = 50; renderTransactions();
});
$("resetFilters").addEventListener("click", () => drill({}));
$("clearMerchant").addEventListener("click", () => { merchantFilter = ""; selection.clear(); shown = 50; renderTransactions(); });
$("showUnreviewed").addEventListener("click", () => drill({ reviewFilter:"unreviewed" }));
$("showFlagged").addEventListener("click", () => drill({ flagFilter:"flagged" }));
$("showUnlabelled").addEventListener("click", () => drill({ labelFilter:"unlabelled" }));
$("editBudgetBtn").addEventListener("click", () => {
  $("budgetInput").value = activeRecord().budget ? (activeRecord().budget / 100).toFixed(2) : "";
  $("budgetError").hidden = true; $("budgetForm").hidden = false; $("budgetInput").focus();
});
$("budgetForm").addEventListener("submit", event => {
  event.preventDefault(); const budget = parseBudget($("budgetInput").value);
  if (!budget) { $("budgetError").textContent = "Enter a positive amount, with up to two decimal places."; $("budgetError").hidden = false; return; }
  updateRecord({ budget }); $("budgetForm").hidden = true; render();
});
$("clearBudget").addEventListener("click", () => { updateRecord({ budget:0 }); $("budgetForm").hidden = true; render(); });
$("cancelBudget").addEventListener("click", () => { $("budgetForm").hidden = true; });
$("flagSelected").addEventListener("click", () => updateRows([...selection], { flagged:true }));
$("unflagSelected").addEventListener("click", () => updateRows([...selection], { flagged:false }));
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
  editId = id; editBase = { ...row, override:row.override === row.kind ? "" : row.override }; $("editConflict").hidden = true; $("editMerchant").textContent = row.description;
  $("editAmount").textContent = displayDate(row.date) + " · " + (row.credit ? "Credit " : "Debit ") + amount(row.credit || row.debit);
  $("editLabel").value = row.label; $("editNote").value = row.note; $("editReviewed").checked = row.reviewed; $("editFlagged").checked = row.flagged;
  const allowed = row.credit > 0 ? CREDIT_KINDS : DEBIT_KINDS;
  $("editKind").replaceChildren(...allowed.map(kind => new Option(kind, kind)));
  $("editKind").value = kindOf(row);
  $("editDialog").showModal(); $("editLabel").focus();
}
const editFields = { label:"label", note:"notes", reviewed:"review status", flagged:"flag", override:"transaction type" };
function editorDraft() {
  return { label:$("editLabel").value.trim(), note:$("editNote").value, reviewed:$("editReviewed").checked, flagged:$("editFlagged").checked,
    override:$("editKind").value === editBase.kind ? "" : $("editKind").value };
}
function currentEdit() {
  const record = activeRecord();
  if (!record) return {};
  const current = latest(record);
  return { current, row:current.rows.find(r => r.id === editId) };
}
$("editForm").addEventListener("submit", event => {
  event.preventDefault();
  const { current, row } = currentEdit();
  if (!row || !editBase) { $("editDialog").close(); return; }
  const { patch, conflicts } = mergeEdit(editBase, editorDraft(), row);
  if (conflicts.length) {
    $("editConflictText").textContent = "Another tab changed " + conflicts.map(k => editFields[k]).join(", ") + ". Nothing was overwritten. Load the saved values for those fields, then review your changes.";
    $("editConflict").hidden = false; return;
  }
  const record = patchRows(current, [editId], patch);
  if (record && Object.keys(patch).length) track(record, saved.has(current.id) && !temporary.has(current.id), current);
  else records.set(current.id, current);
  $("editDialog").close(); editId = null; editBase = null; render();
});
$("useSavedEdit").addEventListener("click", () => {
  const { row } = currentEdit();
  if (!row || !editBase) { $("editDialog").close(); return; }
  const { conflicts } = mergeEdit(editBase, editorDraft(), row);
  for (const key of conflicts) {
    editBase[key] = row[key];
    if (key === "label") $("editLabel").value = row.label;
    else if (key === "note") $("editNote").value = row.note;
    else if (key === "reviewed") $("editReviewed").checked = row.reviewed;
    else if (key === "flagged") $("editFlagged").checked = row.flagged;
    else if (key === "override") $("editKind").value = kindOf(row);
  }
  $("editConflict").hidden = true;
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
  // If a previous save failed, retry only against the unchanged saved base.
  track(r, true, saveBases.get(r.id) ?? null);
  if (temporary.has(r.id)) showMsg("error", "Could not save without overwriting existing work or using unavailable storage. Keep this tab open or download a backup.");
  if (saved.has(r.id) && !temporary.has(r.id)) { try { store.setItem(ACTIVE_KEY, r.id); } catch {} }
  render();
});
$("deleteBtn").addEventListener("click", () => {
  const r = activeRecord(); if (!r || !confirm("Remove this statement and its labels and notes from your workspace?")) return;
  if (saved.has(r.id)) {
    try { removeStatement(store, r.id); } catch { status("Couldn't remove this saved statement. Try again."); return; }
  }
  records.delete(r.id); saved.delete(r.id); temporary.delete(r.id); saveBases.delete(r.id);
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
function downloadLocal(content, type, filename) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = make("a"); a.href = url; a.download = filename;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportRows(rows, suffix) {
  const r = activeRecord(); if (!r) return;
  downloadLocal(cardCsv(rows), "text/csv;charset=utf-8", downloadName(r.fileName || "statement.pdf", suffix, "csv"));
}
$("backupBtn").addEventListener("click", () => {
  const r = activeRecord(); if (!r || !confirm("Download an unencrypted backup containing this statement's extracted transactions, budget, flags, labels and notes?")) return;
  downloadLocal(JSON.stringify({ format:"qut-card-backup", version:1, record:r }), "application/json", downloadName(r.fileName || "statement.pdf", "_backup", "json"));
});
$("restoreBackup").addEventListener("click", () => $("backupInput").click());
$("backupInput").addEventListener("change", async () => {
  const file = $("backupInput").files?.[0]; $("backupInput").value = "";
  if (!file) return;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error("Too large");
    const data = JSON.parse(await file.text());
    if (data.format !== "qut-card-backup" || data.version !== 1) throw new Error("Wrong format");
    const record = validateStatement(data.record);
    if (!record) throw new Error("Invalid statement");
    if (existingImport(record.id)) { activate(record.id); mobileLibrary(true); showMsg("info", "This statement is already present. The backup did not overwrite existing work."); return; }
    const save = $("remember").checked;
    track(record, save); activate(record.id); mobileLibrary(true);
    showMsg("info", saved.has(record.id) && !temporary.has(record.id) ? "Backup restored and saved on this browser." : "Backup restored in this tab only.");
  } catch { showMsg("error", "This is not a supported credit card statement backup. No saved data was changed."); }
});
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
