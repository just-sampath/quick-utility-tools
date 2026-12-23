import { makeZip } from "../../assets/js/zip.js";
import { accountName, statementNotes, verdict } from "./statement.js";

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const STATES = { ok: "Matches", bad: "Check this row", unchecked: "Not checked" };
const STYLE = { text: 0, head: 1, date: 2, money: 3, risky: 4, wrap: 5, badText: 6, badDate: 7, badMoney: 8, badRisky: 9, bold: 10 };
const RUPEES = '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;#,##0.00';

const clean = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
const xml = (s) => clean(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const isRisky = (s) => /^\s*[=+\-@\t\r]/.test(s);

function columnName(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const serial = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000 + 25569;
const decimal = (paise) => (paise / 100).toFixed(2);

function columns(acc) {
  const has = acc.has;
  return [
    { name: "Date", width: 12, get: (r) => (r.date ? { date: r.date } : { text: r.dateText || "" }) },
    has.value && { name: "Value date", width: 12, get: (r) => (r.valueDate ? { date: r.valueDate } : { text: "" }) },
    { name: "Description", width: 60, get: (r) => ({ text: r.description }) },
    has.ref && { name: "Reference", width: 24, get: (r) => ({ text: r.ref }) },
    { name: "Debit", width: 16, get: (r) => ({ money: r.debit }) },
    { name: "Credit", width: 16, get: (r) => ({ money: r.credit }) },
    has.balance && { name: "Balance", width: 18, get: (r) => ({ money: r.balance }) },
    { name: "Check", width: 16, get: (r) => ({ text: STATES[r.state] }) },
    { name: "Note", width: 60, get: (r) => ({ text: r.note || "" }) },
    { name: "PDF page", width: 10, get: (r) => ({ number: r.page + 1 }) },
  ].filter(Boolean);
}

function cell(ref, value, bad = false) {
  if (value.date) return `<c r="${ref}" s="${bad ? STYLE.badDate : STYLE.date}"><v>${serial(value.date)}</v></c>`;
  if (value.money !== undefined) {
    const style = bad ? STYLE.badMoney : STYLE.money;
    return value.money === null ? `<c r="${ref}" s="${style}"/>` : `<c r="${ref}" s="${style}"><v>${decimal(value.money)}</v></c>`;
  }
  if (value.number !== undefined) return `<c r="${ref}" s="${bad ? STYLE.badText : STYLE.text}"><v>${value.number}</v></c>`;
  const risky = isRisky(value.text);
  const style = value.style ?? (bad ? (risky ? STYLE.badRisky : STYLE.badText) : risky ? STYLE.risky : STYLE.text);
  return value.text ? `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value.text)}</t></is></c>` : `<c r="${ref}" s="${style}"/>`;
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';

function rowsSheet(acc) {
  const cols = columns(acc);
  const last = columnName(cols.length - 1);
  const lines = [`<row r="1">${cols.map((c, i) => cell(`${columnName(i)}1`, { text: c.name, style: STYLE.head })).join("")}</row>`];
  acc.rows.forEach((row, k) => {
    const n = k + 2;
    lines.push(`<row r="${n}">${cols.map((c, i) => cell(`${columnName(i)}${n}`, c.get(row), row.state === "bad")).join("")}</row>`);
  });
  return `${HEAD}<worksheet ${NS}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join("")}</cols><sheetData>${lines.join("")}</sheetData><autoFilter ref="A1:${last}${acc.rows.length + 1}"/></worksheet>`;
}

function summarySheet(result, fileName) {
  const lines = [];
  const add = (label, value, style) => {
    const n = lines.length + 1;
    lines.push(`<row r="${n}">${label ? cell(`A${n}`, { text: label, style: style ?? STYLE.text }) : ""}${value ? cell(`B${n}`, value.text !== undefined && !isRisky(value.text) ? { ...value, style: STYLE.wrap } : value) : ""}</row>`);
  };
  add("File", { text: fileName });
  if (result.bank) add("Bank", { text: result.bank.name });
  result.accounts.forEach((acc, i) => {
    const said = verdict(acc);
    add("");
    add(accountName(acc, i), null, STYLE.bold);
    if (acc.number) add("Account number", { text: acc.number });
    add("First date", acc.rows[0]?.date ? { date: acc.rows[0].date } : null);
    add("Last date", acc.rows.at(-1)?.date ? { date: acc.rows.at(-1).date } : null);
    add("Rows", { number: acc.rows.length });
    add("Rows that match", { number: acc.checked });
    add("Total debits", { money: acc.debit });
    add("Total credits", { money: acc.credit });
    add("Opening balance printed", acc.opening === null ? { text: "Not printed" } : { money: acc.opening });
    add("Closing balance printed", acc.closing === null ? { text: "Not printed" } : { money: acc.closing });
    add("Result", { text: `${said.title}. ${said.text}` });
    for (const text of [...acc.problems, ...acc.notes]) add("Note", { text });
  });
  const notes = statementNotes(result);
  if (notes.length) add("");
  for (const n of notes) add("Note", { text: n.text });
  return `${HEAD}<worksheet ${NS}><cols><col min="1" max="1" width="26" customWidth="1"/><col min="2" max="2" width="80" customWidth="1"/></cols><sheetData>${lines.join("")}</sheetData></worksheet>`;
}

function stylesXml() {
  const thin = '<border><left/><right/><top/><bottom/><diagonal/></border>';
  const xf = (attrs, inner = "") => `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" ${attrs}${inner ? `>${inner}</xf>` : "/>"}`;
  const top = '<alignment vertical="top"/>';
  const xfs = [
    xf(""),
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>',
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf>',
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    xf('quotePrefix="1"'),
    xf('applyAlignment="1"', '<alignment horizontal="left" vertical="top" wrapText="1"/>'),
    '<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1"/>',
    '<xf numFmtId="164" fontId="0" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFill="1" applyAlignment="1"><alignment horizontal="left"/></xf>',
    '<xf numFmtId="165" fontId="0" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFill="1"/>',
    '<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" quotePrefix="1" applyFill="1"/>',
    xf('applyAlignment="1"', top).replace('fontId="0"', 'fontId="1" applyFont="1"'),
  ];
  const fill = (rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  return `${HEAD}<styleSheet ${NS}><numFmts count="2"><numFmt numFmtId="164" formatCode="dd\\-mm\\-yyyy"/><numFmt numFmtId="165" formatCode="${xml(RUPEES)}"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill("FFE9EAEC")}${fill("FFFBE3B5")}</fills><borders count="1">${thin}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

function sheetNames(accounts) {
  const used = new Set(["summary"]);
  return accounts.map((acc, i) => {
    const base = accounts.length === 1 ? "Transactions" : accountName(acc, i);
    let name = base;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base} (${k})`;
    used.add(name.toLowerCase());
    return name;
  });
}

export function buildXlsx(result, fileName) {
  const names = [...sheetNames(result.accounts), "Summary"];
  const sheets = [...result.accounts.map(rowsSheet), summarySheet(result, fileName)];
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006";
  const main = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const parts = [
    ["[Content_Types].xml", `${HEAD}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${main}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${main}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${main}.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `${HEAD}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${HEAD}<workbook ${NS} xmlns:r="${rel}"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><definedNames>${result.accounts.map((acc, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xml(names[i])}'!$A$1:$${columnName(columns(acc).length - 1)}$${acc.rows.length + 1}</definedName>`).join("")}</definedNames></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${HEAD}<Relationships xmlns="${pkg}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", stylesXml()],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s]),
  ];
  const enc = new TextEncoder();
  return new Blob([makeZip(parts.map(([name, text]) => ({ name, bytes: enc.encode(text) })))], { type: XLSX_TYPE });
}

export function buildCsv(result) {
  const many = result.accounts.length > 1;
  const has = {};
  for (const acc of result.accounts) for (const k of Object.keys(acc.has)) has[k] = true;
  const cols = columns({ has });
  const text = (s) => {
    const safe = clean(isRisky(s) ? `'${s}` : s);
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [[...(many ? ["Account"] : []), ...cols.map((c) => c.name)].join(",")];
  result.accounts.forEach((acc, i) => {
    for (const row of acc.rows) {
      const values = cols.map((c) => {
        const v = c.get(row);
        if (v.date) return v.date;
        if (v.money !== undefined) return v.money === null ? "" : decimal(v.money);
        return v.number !== undefined ? String(v.number) : text(v.text);
      });
      lines.push([...(many ? [text(accountName(acc, i))] : []), ...values].join(","));
    }
  });
  return new Blob([`\uFEFF${lines.join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" });
}
