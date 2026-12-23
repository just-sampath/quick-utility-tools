const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];

export const textWidth = (s, size) => ([...s].reduce((n, ch) => n + (WIDTHS[ch.charCodeAt(0) - 32] ?? 556), 0) * size) / 1000;

export function money(n, { indian = true, plain = false } = {}) {
  const [whole, dec] = Math.abs(n).toFixed(2).split(".");
  const sign = n < 0 ? "-" : "";
  if (plain) return `${sign}${whole}.${dec}`;
  const head = whole.slice(0, -3).replace(indian ? /\B(?=(\d{2})+$)/g : /\B(?=(\d{3})+$)/g, ",");
  return `${sign}${head ? `${head},` : ""}${whole.slice(-3)}.${dec}`;
}

function book(width = 595, height = 842) {
  const pages = [];
  const api = {
    pages,
    size: 8,
    page() {
      pages.push({ width, height, items: [] });
      return api;
    },
    put(text, x, y, align = "l", size = api.size) {
      if (text === "" || text === null || text === undefined) return api;
      const w = textWidth(text, size);
      pages.at(-1).items.push({ str: text, x: align === "r" ? x - w : align === "c" ? x - w / 2 : x, y, width: w, size });
      return api;
    },
  };
  return api;
}

export function toPages(doc, pageWords) {
  return doc.pages.map((p) => pageWords(
    { items: p.items.map((i) => ({ str: i.str, transform: [i.size, 0, 0, i.size, i.x, p.height - i.y], width: i.width, height: i.size })) },
    { width: p.width, height: p.height, scale: 1, transform: [1, 0, 0, -1, 0, p.height] },
  ));
}

export function toPdf(doc) {
  const esc = (s) => s.replace(/[\\()]/g, "\\$&");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"];
  const kids = [];
  for (const p of doc.pages) {
    const body = p.items.map((i) => `BT /F1 ${i.size} Tf 1 0 0 1 ${i.x.toFixed(2)} ${(p.height - i.y).toFixed(2)} Tm (${esc(i.str)}) Tj ET`).join("\n");
    objects.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.width} ${p.height}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(" ")}] >>`;
  let out = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0));
}

const NAMES = ["ANANYA STORES", "RIVERBANK CAFE", "MANGO MOBILES", "SUNRISE TRAVELS", "KITE BOOKS", "TEAL PHARMACY", "NORTH GYM"];

export function sampleRows(count, { opening = 25000, start = "2026-04-01", perDay = 2, onlyDebits = false } = {}) {
  let balance = Math.round(opening * 100);
  const rows = [];
  const t0 = Date.parse(`${start}T00:00:00Z`);
  for (let i = 0; i < count; i++) {
    const credit = !onlyDebits && i % 4 === 2;
    const paise = credit ? 1250000 + i * 1037 : 4500 + ((i * 7919) % 230000);
    balance += credit ? paise : -paise;
    const date = new Date(t0 + Math.floor(i / perDay) * 86400000).toISOString().slice(0, 10);
    const who = NAMES[i % NAMES.length];
    const ref = String(612300000000 + i * 3571);
    const long = i % 3 !== 1;
    rows.push({
      date,
      credit: credit ? paise / 100 : 0,
      debit: credit ? 0 : paise / 100,
      balance: balance / 100,
      who,
      ref,
      lines: long ? [`UPI/${credit ? "CR" : "DR"}/${ref}/${who}`, `/TEST/sample${i}@okbank/Payment`, "for order"].slice(0, 2 + (i % 2)) : [`NEFT ${who} ${i}`],
    });
  }
  return { opening, rows, closing: balance / 100 };
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const parts = (iso) => iso.split("-").map(Number);
const p2 = (n) => String(n).padStart(2, "0");
export const DATES = {
  spaced: (iso) => { const [y, m, d] = parts(iso); return `${d} ${MON[m - 1]} ${y}`; },
  slash2: (iso) => { const [y, m, d] = parts(iso); return `${p2(d)}/${p2(m)}/${String(y).slice(2)}`; },
  slash: (iso) => { const [y, m, d] = parts(iso); return `${p2(d)}/${p2(m)}/${y}`; },
  dash: (iso) => { const [y, m, d] = parts(iso); return `${p2(d)}-${p2(m)}-${y}`; },
  dot: (iso) => { const [y, m, d] = parts(iso); return `${p2(d)}.${p2(m)}.${y}`; },
  mon: (iso) => { const [y, m, d] = parts(iso); return `${p2(d)}-${MON[m - 1]}-${y}`; },
};

export function sbi({ count = 40, account = "00000011122233344", data = sampleRows(count), doc = book(), tamper = (s) => s } = {}) {
  let y = 0;
  const X = { date: 32, value: 82, desc: 134, ref: 270, debit: 420, credit: 490, balance: 562 };
  const head = () => {
    doc.put("Txn Date", X.date, y).put("Value", X.value, y).put("Description", X.desc, y).put("Ref No./Cheque", X.ref, y).put("Debit", X.debit, y, "r").put("Credit", X.credit, y, "r").put("Balance", X.balance, y, "r");
    doc.put("Date", X.value, y + 10).put("No.", X.ref, y + 10);
    y += 26;
  };
  doc.page();
  y = 60;
  for (const [k, v] of [["Account Name", "Mr. SAMPLE PERSON"], ["Account Number", account], ["Branch", "SAMPLE TOWN"], ["CIF No.", "90000000001"], ["IFS Code", "SBIN0000000"], [`Balance as on ${DATES.spaced(data.rows[0]?.date || "2026-04-01")}`, money(data.opening)]]) {
    doc.put(k, 32, y).put(`: ${v}`, 180, y);
    y += 13;
  }
  doc.put(`Account Statement from ${DATES.spaced("2026-04-01")} to ${DATES.spaced("2026-06-30")}`, 32, y + 8);
  y += 34;
  head();
  data.rows.forEach((r, i) => {
    const lines = [r.credit ? "BY TRANSFER-" : "TO TRANSFER-", ...r.lines];
    if (y + lines.length * 9.5 > 800) {
      doc.page();
      y = 40;
      head();
    }
    doc.put(DATES.spaced(r.date), X.date, y).put(DATES.spaced(r.date), X.value, y).put(`TRANSFER ${r.credit ? "FROM" : "TO"}`, X.ref, y).put(`48976${r.ref.slice(-8)}`, X.ref, y + 9.5);
    lines.forEach((l, k) => doc.put(l, X.desc, y + k * 9.5));
    doc.put(tamper(r.debit ? money(r.debit) : "", i, "debit"), X.debit, y, "r").put(tamper(r.credit ? money(r.credit) : "", i, "credit"), X.credit, y, "r").put(tamper(money(r.balance), i, "balance"), X.balance, y, "r");
    y += Math.max(2, lines.length) * 9.5 + 5;
  });
  doc.put("**This is a computer generated statement and does not require a signature.", 32, y + 12);
  return { doc, data };
}

export function hdfc({ count = 70, data = sampleRows(count), skip = -1 } = {}) {
  const doc = book();
  const X = { date: 28, desc: 66, ref: 282, value: 366, debit: 460, credit: 520, balance: 580 };
  doc.size = 7.5;
  let y = 0;
  let n = 0;
  const top = () => {
    doc.page();
    n++;
    doc.put(`Page No .: ${n}`, 500, 24).put("MR. SAMPLE PERSON", 28, 60).put("Account Branch : SAMPLE ROAD", 320, 60).put("12 EXAMPLE STREET", 28, 70).put("RTGS/NEFT IFSC : HDFC0000000 MICR : 000000000", 320, 80).put("Account No : 50100000012345 SAVINGS", 320, 90);
    doc.put("From : 01/04/2026 To : 30/06/2026", 28, 120).put("Statement of account", 440, 120);
    y = 150;
    doc.put("Date", 38, y, "c").put("Narration", 170, y, "c").put("Chq./Ref.No.", 320, y, "c").put("Value Dt", 382, y, "c").put("Withdrawal Amt.", X.debit, y, "r").put("Deposit Amt.", X.credit, y, "r").put("Closing Balance", X.balance, y, "r");
    y += 16;
  };
  const foot = () => doc.put("HDFC BANK LIMITED", 28, 790).put("*Closing balance includes funds earmarked for hold and uncleared funds", 28, 800).put("Contents of this statement will be considered correct if no error is reported within 30 days of receipt of statement.", 28, 809);
  top();
  data.rows.forEach((r, i) => {
    if (i === skip) return;
    const text = `UPI-${r.who}-SAMPLE${i}@OKBANK-TEST0000001-${r.ref}-PAYMENT FOR ORDER ${i}`;
    const lines = text.match(/.{1,40}/g).map((s) => s.trim());
    if (y + lines.length * 9 > 770) {
      foot();
      top();
    }
    doc.put(DATES.slash2(r.date), X.date, y).put(r.ref.padStart(16, "0"), X.ref, y).put(DATES.slash2(r.date), X.value, y);
    lines.forEach((l, k) => doc.put(l, X.desc, y + k * 9));
    doc.put(r.debit ? money(r.debit, { indian: false }) : "", X.debit, y, "r").put(r.credit ? money(r.credit, { indian: false }) : "", X.credit, y, "r").put(money(r.balance, { indian: false }), X.balance, y, "r");
    y += lines.length * 9;
  });
  if (y > 720) {
    foot();
    doc.page();
    y = 60;
  }
  y += 20;
  doc.put("STATEMENT SUMMARY :-", 28, y);
  y += 12;
  const xs = [60, 170, 230, 330, 430, 540];
  ["Opening Balance", "Dr Count", "Cr Count", "Debits", "Credits", "Closing Bal"].forEach((t, k) => doc.put(t, xs[k], y, "c"));
  const sum = (k) => data.rows.reduce((s, r) => s + r[k], 0);
  [money(data.opening, { indian: false }), String(data.rows.filter((r) => r.debit).length), String(data.rows.filter((r) => r.credit).length), money(sum("debit"), { indian: false }), money(sum("credit"), { indian: false }), money(data.closing, { indian: false })].forEach((t, k) => doc.put(t, xs[k], y + 11, "c"));
  doc.put("Generated On: 01-Jul-2026 10:00", 28, y + 34).put("This is a computer generated statement and does", 28, y + 46).put("not require signature.", 28, y + 55);
  foot();
  return { doc, data };
}

export function iciciDetailed({ count = 45, data = sampleRows(count), date = DATES.dot } = {}) {
  const doc = book();
  doc.size = 7;
  const X = { no: 34, value: 50, date: 96, chq: 146, desc: 196, debit: 420, credit: 490, balance: 560 };
  let y = 0;
  const top = () => {
    doc.page();
    y = 60;
    doc.put("DETAILED STATEMENT", 34, 30).put("Account Number: 000000123456 ( INR ) - SAMPLE PERSON", 34, 42).put("ICICI Bank  IFSC Code: ICIC0000000", 330, 42);
    doc.put("S No.", X.no - 6, y).put("Value Date", X.value, y).put("Transaction", X.date, y).put("Cheque", X.chq, y).put("Transaction Remarks", X.desc, y).put("Withdrawal", X.debit, y, "r").put("Deposit", X.credit, y, "r").put("Balance", X.balance, y, "r");
    doc.put("Date", X.date, y + 9).put("Number", X.chq, y + 9).put("Amount (INR )", X.debit, y + 9, "r").put("Amount (INR )", X.credit, y + 9, "r").put("(INR )", X.balance, y + 9, "r");
    y += 26;
  };
  top();
  data.rows.forEach((r, i) => {
    const lines = [`UPI/${r.who}/`, `sample${i}@okbank/Payment`, `from phone/${r.ref}`].slice(0, 1 + (i % 3));
    if (y + lines.length * 8.5 > 800) top();
    const mid = y + ((lines.length - 1) * 8.5) / 2;
    doc.put(String(i + 1), X.no, mid, "r").put(date(r.date), X.value, mid).put(date(r.date), X.date, mid).put("-", X.chq, mid);
    lines.forEach((l, k) => doc.put(l, X.desc, y + k * 8.5));
    doc.put(money(r.debit), X.debit, mid, "r").put(money(r.credit), X.credit, mid, "r").put(money(r.balance), X.balance, mid, "r");
    y += lines.length * 8.5 + 5;
  });
  doc.put(`Page ${doc.pages.length} of ${doc.pages.length}`, 500, 830);
  return { doc, data };
}

export function iciciMonthly({ count = 22, data = sampleRows(count) } = {}) {
  const doc = book();
  const X = { date: 34, mode: 92, desc: 150, credit: 420, debit: 490, balance: 560 };
  doc.page();
  let y = 100;
  doc.put("Statement of Transactions in Savings Account Number: 000000123456 in INR", 34, 60).put("ICICI Bank IFSC ICIC0000000", 34, 72);
  doc.put("DATE", X.date, y).put("MODE**", X.mode, y).put("PARTICULARS", X.desc, y).put("DEPOSITS", X.credit, y, "r").put("WITHDRAWALS", X.debit, y, "r").put("BALANCE", X.balance, y, "r");
  y += 16;
  doc.put(DATES.dash(data.rows[0].date), X.date, y).put("B/F", X.desc, y).put(money(data.opening), X.balance, y, "r");
  y += 14;
  data.rows.forEach((r) => {
    doc.put(DATES.dash(r.date), X.date, y).put("UPI", X.mode, y).put(r.lines[0], X.desc, y);
    doc.put(r.credit ? money(r.credit) : "", X.credit, y, "r").put(r.debit ? money(r.debit) : "", X.debit, y, "r").put(money(r.balance), X.balance, y, "r");
    r.lines.slice(1).forEach((l, k) => doc.put(l, X.desc, y + (k + 1) * 9));
    y += r.lines.length * 9 + 6;
  });
  const sum = (k) => data.rows.reduce((s, r) => s + r[k], 0);
  doc.put("Total:", X.desc, y).put(money(sum("credit")), X.credit, y, "r").put(money(sum("debit")), X.debit, y, "r").put(money(data.closing), X.balance, y, "r");
  return { doc, data };
}

export function axis({ count = 48, data = sampleRows(count) } = {}) {
  const doc = book();
  doc.size = 7.5;
  const X = { date: 32, chq: 84, desc: 126, debit: 395, credit: 465, balance: 535, br: 562 };
  const zero = (n) => (n ? money(n, { plain: true }) : "");
  doc.page();
  let y = 130;
  doc.put("SAMPLE PERSON", 32, 50).put("Customer No :900000001", 380, 60).put("IFSC Code :UTIB0000000", 380, 70).put("Statement of Axis Account No :910000000012345 for the period (From : 01-04-2026 To : 30-06-2026)", 60, 100);
  doc.put("Tran Date", X.date, y).put("Chq No", X.chq, y).put("Particulars", X.desc, y).put("Debit", X.debit, y, "r").put("Credit", X.credit, y, "r").put("Balance", X.balance, y, "r").put("Init. Br", X.br - 14, y);
  y += 14;
  doc.put("OPENING BALANCE", X.desc, y).put(money(data.opening, { plain: true }), X.balance, y, "r");
  y += 14;
  data.rows.forEach((r) => {
    if (y + r.lines.length * 9 > 800) {
      doc.page();
      y = 40;
    }
    r.lines.forEach((l, k) => doc.put(l, X.desc, y + k * 9));
    const at = y + (r.lines.length - 1) * 9;
    doc.put(DATES.dash(r.date), X.date, at).put(zero(r.debit), X.debit, at, "r").put(zero(r.credit), X.credit, at, "r").put(money(r.balance, { plain: true }), X.balance, at, "r").put("248", X.br, at, "r");
    y = at + 14;
  });
  const sum = (k) => data.rows.reduce((s, r) => s + r[k], 0);
  doc.put("TRANSACTION TOTAL", X.desc, y).put(money(sum("debit"), { plain: true }), X.debit, y, "r").put(money(sum("credit"), { plain: true }), X.credit, y, "r");
  doc.put("CLOSING BALANCE", X.desc, y + 12).put(money(data.closing, { plain: true }), X.balance, y + 12, "r");
  doc.put("Unless the constituent notifies the bank immediately of any discrepancy found by him/her in this statement", 32, y + 40).put("Legends :", 32, y + 60).put("ICONN - Transaction trough Internet Banking", 32, y + 70);
  return { doc, data };
}

export function kotak({ count = 44, data = sampleRows(count), newest = false, single = false } = {}) {
  const doc = book();
  const X = { no: 40, date: 52, desc: 108, ref: 270, debit: 425, credit: 495, balance: 565 };
  let y = 0;
  const top = () => {
    doc.page();
    y = 110;
    doc.put("Account No. 1234567890", 40, 50).put("IFSC Code KKBK0000000", 40, 62).put("Account Statement 01 Apr 2026 - 30 Jun 2026", 300, 50);
    doc.put("#", X.no, y, "r").put("Date", X.date, y).put("Description", X.desc, y).put("Chq/Ref. No.", X.ref, y);
    if (single) doc.put("Withdrawal (Dr)/ Deposit (Cr)", X.credit, y, "r");
    else doc.put("Withdrawal (Dr.)", X.debit, y, "r").put("Deposit (Cr.)", X.credit, y, "r");
    doc.put("Balance", X.balance, y, "r");
    y += 16;
  };
  top();
  const rows = newest ? [...data.rows].reverse() : data.rows;
  const open = () => {
    doc.put("Opening Balance", X.desc, y).put("-", X.ref, y).put("-", X.credit, y, "r").put(money(data.opening) + (single ? "(Cr)" : ""), X.balance, y, "r");
    y += 14;
  };
  if (!newest) open();
  rows.forEach((r, i) => {
    if (y + r.lines.length * 9.5 > 800) top();
    doc.put(String(i + 1), X.no, y, "r").put(DATES[single ? "dash" : "mon"](r.date).replace(/-/g, single ? "-" : " "), X.date, y).put(`UPI-${r.ref}`, X.ref, y);
    r.lines.forEach((l, k) => doc.put(l, X.desc, y + k * 9.5));
    if (single) doc.put(r.debit ? `${money(r.debit)}(Dr)` : `${money(r.credit)}(Cr)`, X.credit, y, "r");
    else doc.put(r.debit ? money(r.debit) : "", X.debit, y, "r").put(r.credit ? money(r.credit) : "", X.credit, y, "r");
    doc.put(money(r.balance) + (single ? "(Cr)" : ""), X.balance, y, "r");
    y += r.lines.length * 9.5 + 6;
  });
  if (newest) open();
  return { doc, data };
}

export function pnbBranch({ count = 40, data = sampleRows(count) } = {}) {
  const doc = book(842, 595);
  const X = { date: 40, chq: 110, debit: 260, credit: 340, balance: 440, desc: 470 };
  let y = 0;
  const top = () => {
    doc.page();
    y = 90;
    doc.put("Punjab National Bank", 40, 40).put("Account Number: 0123000100012345", 40, 54).put("IFSC Code: PUNB0000000", 300, 54);
    doc.put("Transaction Date", X.date, y).put("Cheque Number", X.chq, y).put("Withdrawal", X.debit, y, "r").put("Deposit", X.credit, y, "r").put("Balance", X.balance, y, "r").put("Narration", X.desc, y);
    y += 16;
  };
  top();
  data.rows.forEach((r) => {
    if (y + r.lines.length * 9.5 > 560) top();
    doc.put(DATES.slash(r.date), X.date, y).put(r.debit ? money(r.debit) : "", X.debit, y, "r").put(r.credit ? money(r.credit) : "", X.credit, y, "r").put(`${money(Math.abs(r.balance))} ${r.balance < 0 ? "Dr." : "Cr."}`, X.balance, y, "r");
    r.lines.forEach((l, k) => doc.put(l, X.desc, y + k * 9.5));
    y += r.lines.length * 9.5 + 6;
  });
  return { doc, data };
}

export function pnbOnline({ count = 40, data = sampleRows(count, { perDay: 3 }) } = {}) {
  const doc = book();
  const X = { date: 40, ref: 110, amount: 260, type: 285, balance: 400, desc: 420 };
  let y = 90;
  doc.page();
  doc.put("Punjab National Bank", 40, 40).put("Account Number: 0123000100012345", 40, 54).put("IFSC: PUNB0000000", 300, 54);
  doc.put("Date", X.date, y).put("Instrument ID", X.ref, y).put("Amount(INR)", X.amount, y, "r").put("Type", X.type - 8, y).put("Balance(INR)", X.balance, y, "r").put("Remarks", X.desc, y);
  y += 16;
  for (const r of [...data.rows].reverse()) {
    if (y > 800) {
      doc.page();
      y = 50;
    }
    doc.put(DATES.dash(r.date), X.date, y).put(money(r.debit || r.credit), X.amount, y, "r").put(r.debit ? "DR" : "CR", X.type, y, "c").put(money(r.balance), X.balance, y, "r").put(r.lines[0], X.desc, y);
    if (r.lines[1]) doc.put(r.lines[1], X.desc, y + 9);
    y += r.lines.length > 1 ? 24 : 15;
  }
  return { doc, data };
}

export function plainAmount({ count = 20, data = sampleRows(count), marks = false, balance = true } = {}) {
  const doc = book();
  const X = { date: 40, desc: 120, amount: 420, type: 445, balance: 550 };
  doc.page();
  let y = 90;
  doc.put("Example Co-operative Bank", 40, 40).put("Account No: 77001234567", 40, 54);
  doc.put("Date", X.date, y).put("Description", X.desc, y).put("Amount", X.amount, y, "r").put(marks ? "Type" : "", X.type - 8, y).put(balance ? "Balance" : "", X.balance, y, "r");
  y += 16;
  for (const r of data.rows) {
    doc.put(DATES.mon(r.date), X.date, y).put(r.lines[0], X.desc, y).put(money(r.debit || r.credit), X.amount, y, "r").put(marks ? (r.debit ? "Dr" : "Cr") : "", X.type, y, "c").put(balance ? money(r.balance) : "", X.balance, y, "r");
    y += 15;
  }
  return { doc, data };
}
