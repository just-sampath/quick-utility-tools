export const PREFIX = "qut-card-statement-v1:";
import { CHECK_LABELS } from "./issuer-layouts.js";
export const ACTIVE_KEY = "qut-card-active-v1";
export const DEBIT_KINDS = ["Purchase", "Fees & interest", "EMI installment"];
export const CREDIT_KINDS = ["Payment", "Refund / credit", "Other credit"];
export const KINDS = [...DEBIT_KINDS, ...CREDIT_KINDS];
const MAX_ROWS = 20000;
const string = (v, max) => typeof v === "string" ? v.slice(0, max) : "";
const validAmount = value => Number.isSafeInteger(value) && value >= 0;
const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const validId = id => typeof id === "string" && /^(?:[a-f0-9]{64}|temporary-[a-z0-9-]+)$/.test(id);
const labels = r => string(r.label, 80).trim();
const notes = r => string(r.note, 2000);
export function validateStatement(value) {
  if (!value || value.version !== 1 || !validId(value.id) || !Array.isArray(value.rows) || !value.rows.length || value.rows.length > MAX_ROWS) return null;
  const seen = new Set();
  const rows = [];
  let debit = 0, credit = 0;
  for (const row of value.rows) {
    if (!row || typeof row.id !== "string" || seen.has(row.id) || !/^\d+$/.test(row.id) ||
        !validDate(row.date) || typeof row.description !== "string" ||
        !validAmount(row.debit) || !validAmount(row.credit) || (row.debit > 0 && row.credit > 0) || !KINDS.includes(row.kind)) return null;
    debit += row.debit; credit += row.credit;
    if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit)) return null;
    seen.add(row.id);
    const allowed = row.credit > 0 ? CREDIT_KINDS : DEBIT_KINDS;
    rows.push({
      id: row.id, date: row.date, description: string(row.description, 4000), debit: row.debit, credit: row.credit,
      kind: allowed.includes(row.kind) ? row.kind : allowed[0],
      source: string(row.source, 100), label: labels(row), note: notes(row), reviewed: row.reviewed === true, flagged: row.flagged === true,
      override: allowed.includes(row.override) ? row.override : "", bucket: string(row.bucket, 50),
    });
  }
  const reported = {};
  for (const key of Object.keys(CHECK_LABELS)) {
    if (validAmount(value.reported?.[key])) reported[key] = value.reported[key];
  }
  // Backup/import records are not authoritative calculations. Recompute
  // printed-total checks from immutable monetary rows, never trust saved sums.
  const layout = string(value.metadata?.layout, 20);
  let checks = {};
  if (layout === "slice") {
    checks = {spends:0,"combined credits":0,cashback:0,emi:0,interest:0,surcharge:0};
    for (const row of rows) {
      const creditBucket = ["combined credits","cashback"].includes(row.bucket);
      if (!Object.hasOwn(checks,row.bucket) || (creditBucket ? row.debit!==0 : row.credit!==0)) return null;
      checks[row.bucket] += creditBucket ? row.credit : row.debit;
    }
    if (Object.keys(checks).every(k=>Object.hasOwn(reported,k))) checks["amount due"] = debit-credit;
  } else if (layout === "scapia" || layout === "hdfc") {
    checks = {"total debits":debit,"total credits":credit};
    const keys = layout === "scapia" ? ["previous balance","cash withdrawal","fees and interest"] : ["previous balance","finance charges"];
    if (keys.every(k=>Object.hasOwn(reported,k))) checks["amount due"] = keys.reduce((n,k)=>n+reported[k],0)+debit-credit;
  }
  if (!Object.values(checks).every(Number.isSafeInteger)) return null;
  const warnings = Array.isArray(value.warnings) ? value.warnings.filter(x => typeof x === "string").map(x => x.slice(0, 4000)).slice(0, MAX_ROWS) : [];
  for (const [k,n] of Object.entries(checks)) {
    if (Object.hasOwn(reported,k) && reported[k]!==n && !warnings.some(w=>w.startsWith(CHECK_LABELS[k]+" mismatch"))) warnings.push(CHECK_LABELS[k]+" mismatch: saved rows and printed amount differ.");
    if (!Object.hasOwn(reported,k) && !warnings.some(w=>w.startsWith("Missing printed "+CHECK_LABELS[k]))) warnings.push("Missing printed "+CHECK_LABELS[k]+"; cannot reconcile.");
  }
  return {
    version: 1, id: value.id, fileName: string(value.fileName, 255), name: string(value.name, 100),
    issuer: string(value.issuer, 100), budget: validAmount(value.budget) ? value.budget : 0, imported: Number.isFinite(value.imported) ? value.imported : 0,
    rows, warnings,
    reported,
    checks,
    metadata: {layout, ocr: value.metadata?.ocr===true},
  };
}
export function makeStatement(id, fileName, parsed, imported = Date.now()) {
  return validateStatement({
    version: 1, id, fileName, name: parsed.issuer || fileName.replace(/\.pdf$/i, ""), issuer: parsed.issuer || "",
    imported, warnings: parsed.warnings, reported: parsed.reported, checks: parsed.checks, metadata: parsed.metadata,
    rows: parsed.rows.map((r, i) => ({ ...r, id: String(i), label: "", note: "", reviewed: false, override: "" })),
  });
}
export async function fileId(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
export function readLibrary(storage) {
  const records = new Map();
  let invalid = 0;
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    try {
      const value = validateStatement(JSON.parse(storage.getItem(key)));
      if (value && key === PREFIX + value.id) records.set(value.id, value);
      else invalid++;
    } catch { invalid++; }
  }
  return { records, invalid };
}
export function readStatement(storage, id) {
  const text = storage.getItem(PREFIX + id);
  if (text === null) return null;
  const value = validateStatement(JSON.parse(text));
  if (!value || value.id !== id) throw new Error("Saved statement cannot be read.");
  return value;
}
export function writeStatement(storage, record, expected) {
  const value = validateStatement(record);
  if (!value || !/^[a-f0-9]{64}$/.test(value.id)) throw new Error("Statement cannot be saved.");
  // Never replace a saved record that has changed since it was read.
  // Passing null means a new import; undefined is only for unconditional callers.
  if (expected !== undefined) {
    const current = readStatement(storage, value.id);
    if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error("Saved statement changed in another tab.");
  }
  storage.setItem(PREFIX + value.id, JSON.stringify(value));
  return value;
}
export function removeStatement(storage, id) {
  storage.removeItem(PREFIX + id);
}
export function clearLibrary(storage) {
  const keys = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
  storage.removeItem(ACTIVE_KEY);
}
export const kindOf = row => row.override || row.kind;
export function patchRows(record, ids, patch) {
  const chosen = new Set(ids);
  return validateStatement({
    ...record,
    rows: record.rows.map(row => chosen.has(row.id) ? { ...row, ...patch, id: row.id } : row),
  });
}
// A dialog edits a snapshot, not the entire current transaction.
export const EDIT_FIELDS = ["label", "note", "reviewed", "flagged", "override"];
export function mergeEdit(base, draft, current) {
  const patch = {}, conflicts = [];
  for (const key of EDIT_FIELDS) {
    if (draft[key] === base[key]) continue;
    if (current[key] !== base[key] && current[key] !== draft[key]) conflicts.push(key);
    else if (current[key] !== draft[key]) patch[key] = draft[key];
  }
  return { patch, conflicts };
}
export function parseBudget(value) {
  const text = String(value).trim();
  if (!text) return 0;
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return validAmount(paise) ? paise : null;
}
export function spendingInsights(rows) {
  const dates = new Map(), merchants = new Map(), repeat = new Map();
  const debits = rows.filter(row => row.debit > 0);
  for (const row of debits) {
    dates.set(row.date, (dates.get(row.date) || 0) + row.debit);
    // Do not guess merchant identity by removing digits or separators.
    const key = row.description.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");
    if (!key) continue;
    const group = merchants.get(key) || { name: row.description, debit: 0, count: 0 };
    group.debit += row.debit; group.count++; merchants.set(key, group);
    if (kindOf(row) !== "Purchase") continue;
    const repeatKey = JSON.stringify([key, row.debit]);
    const repeated = repeat.get(repeatKey) || { name: row.description, amount: row.debit, count: 0, dates: new Set() };
    repeated.count++; repeated.dates.add(row.date); repeat.set(repeatKey, repeated);
  }
  const total = debits.reduce((sum, r) => sum + r.debit, 0);
  const dayTotals = [...dates].sort((a, b) => a[0].localeCompare(b[0]));
  return {
    total, activeDays: dates.size, averageDebit: debits.length ? Math.round(total / debits.length) : 0,
    largest: [...debits].sort((a, b) => b.debit - a.debit || a.date.localeCompare(b.date)).slice(0, 5),
    merchants: [...merchants.values()].sort((a,b) => b.debit - a.debit || a.name.localeCompare(b.name)).slice(0, 8),
    dayTotals, repeated: [...repeat.values()].filter(r => r.dates.size > 1).sort((a,b) => b.count - a.count || b.amount - a.amount).slice(0, 8),
    flagged: rows.filter(r => r.flagged).length, unlabelled: rows.filter(r => !r.label).length,
  };
}
export function cardSummary(rows) {
  let purchases = 0, fees = 0, emi = 0, payments = 0, refunds = 0, otherCredits = 0, reviewed = 0;
  const categories = new Map();
  const months = new Map();
  for (const row of rows) {
    const kind = kindOf(row);
    if (kind === "Purchase") purchases += row.debit;
    if (kind === "Fees & interest") fees += row.debit;
    if (kind === "EMI installment") emi += row.debit;
    if (kind === "Payment") payments += row.credit;
    if (kind === "Refund / credit") refunds += row.credit;
    if (kind === "Other credit") otherCredits += row.credit;
    if (row.reviewed) reviewed++;
    const label = row.label || "Unlabelled";
    if (row.debit > 0) categories.set(label, (categories.get(label) || 0) + row.debit);
    const month = row.date.slice(0, 7);
    const entry = months.get(month) || { debit: 0, refunds: 0, payments: 0 };
    entry.debit += row.debit;
    if (kind === "Refund / credit") entry.refunds += row.credit;
    if (kind === "Payment") entry.payments += row.credit;
    months.set(month, entry);
  }
  const debit = purchases + fees + emi, credit = payments + refunds + otherCredits;
  return { purchases, fees, emi, payments, refunds, otherCredits, debit, credit, netSpend: debit - refunds,
    reviewed, count: rows.length, categories: [...categories].sort((a, b) => b[1] - a[1]),
    months: [...months].sort((a, b) => a[0].localeCompare(b[0])),
  };
}
export function dateRange(rows) {
  const dates = rows.map(r => r.date).sort();
  return { from: dates[0] || "", to: dates.at(-1) || "" };
}
export function selectRows(rows, { query = "", label = "", kind = "", review = "", sort = "date-desc", flag = "", from = "", to = "", min = "", max = "", merchant = "" } = {}) {
  const q = query.trim().toLocaleLowerCase();
  const result = rows.filter(r =>
    (!q || [r.date, r.description, r.label, r.note, kindOf(r)].join(" ").toLocaleLowerCase().includes(q)) &&
    (!label || (label === "unlabelled" ? !r.label : r.label === label.slice(2))) &&
    (!merchant || r.description.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN") === merchant) &&
    (!flag || (flag === "flagged" ? r.flagged : !r.flagged)) &&
    (!from || r.date >= from) && (!to || r.date <= to) &&
    (!min || (parseBudget(min) !== null && (r.debit || r.credit) >= parseBudget(min))) &&
    (!max || (parseBudget(max) !== null && (r.debit || r.credit) <= parseBudget(max))) &&
    (!kind || kindOf(r) === kind) &&
    (!review || (review === "reviewed" ? r.reviewed : !r.reviewed)));
  const abs = r => r.debit || r.credit;
  const date = (a, b) => a.date.localeCompare(b.date) || Number(a.id) - Number(b.id);
  return result.sort((a, b) => sort === "date-asc" ? date(a, b) : sort === "amount-desc" ? abs(b) - abs(a) || date(b, a) :
    sort === "amount-asc" ? abs(a) - abs(b) || date(b, a) : date(b, a));
}
export function cardCsv(rows) {
  const text = v => {
    const s = String(v ?? "");
    return '"' + (/^[\s\u0000-\u001f]*[=+@-]/.test(s) ? "'" : "") + s.replace(/"/g, '""') + '"';
  };
  return "\uFEFF" + ["Date,Description,Debit (INR),Credit (INR),Type,Label,Note,Reviewed,Source,Flagged",
    ...rows.map(r => [text(r.date), text(r.description), (r.debit / 100).toFixed(2), (r.credit / 100).toFixed(2),
      text(kindOf(r)), text(r.label), text(r.note), r.reviewed ? "Yes" : "No", text(r.source), r.flagged ? "Yes" : "No"].join(","))].join("\r\n") + "\r\n";
}
