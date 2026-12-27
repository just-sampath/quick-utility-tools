import { parseDate, parseMoney } from "../bank-statement/statement.js";

// The parser deliberately accepts only recognizable INR transaction tables.
// An unsigned figure is a debit only in an explicitly headed card transaction table.
const amountPattern = /(?:₹|INR|Rs\.?\s*)?\s*[(+\-−]?\d[\d,]*\.\d{2}\)?\s*(?:CR|DR)?\.?$/i;
function lines(page) {
  const result = [];
  for (const w of [...page.words].sort((a,b) => a.y-b.y || a.x0-b.x0)) {
    const line = result.findLast(l => Math.abs(l.y-w.y) <= Math.max(1.2, Math.min(l.h,w.h)*0.28));
    if (line) line.words.push(w);
    else result.push({ y:w.y,h:w.h,words:[w] });
  }
  return result.map(l => ({ ...l, text:l.words.sort((a,b)=>a.x0-b.x0).map(w=>w.t).join(" ") }));
}
function header(text) {
  return /\b(?:transaction\s+)?date\b/i.test(text) &&
    /\b(description|particulars|merchant|transaction details|transaction description)\b/i.test(text) &&
    /\b(?:amount|amt)\b/i.test(text) && !/\b(?:usd|eur|gbp|foreign currency)\b/i.test(text) &&
    !(/\bdebit\b/i.test(text) && /\bcredit\b/i.test(text));
}
function kind(desc, credit) {
  if (!credit) return /\b(?:interest|fees?|late payment charge|gst|finance charge)\b/i.test(desc) ? "Fees & interest" : "Purchase";
  if (/\b(?:payment received|payment thank you|payment thanks|payment credited|autopay|payment via|payment through|payment - thank you)\b/i.test(desc)) return "Payment";
  if (/\b(?:refund|reversal|reversed|return|cashback)\b/i.test(desc)) return "Refund / credit";
  return "Other credit";
}
export function parseCard(pages) {
  const rows=[], warnings=[], reported={};
  let issuer="", table=false, previous=null, sawTable=false;
  for (let i=0;i<pages.length;i++) {
    const ps=lines(pages[i]);
    if (!ps.length) warnings.push("Page "+(i+1)+" has no readable text. Rows may be missing.");
    for (const l of ps) {
      const t=l.text.trim();
      if (!issuer) issuer= /\bhdfc bank\b/i.test(t) ? "HDFC Bank" : /\b(?:sbi card|state bank of india)\b/i.test(t) ? "SBI Card" : /\bicici bank\b/i.test(t) ? "ICICI Bank" : "";
      if (header(t)) { sawTable=true; table=true; previous=null; continue; }
      const total=/^(total debits|total credits|total purchases|total payments|total refunds)\s*[:\-]?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+\.\d{2})(?:\s*[A-Z]{2})?$/i.exec(t);
      if (total) {
        const value=parseMoney(total[2]);
        if (value) reported[total[1].toLowerCase()]=value.paise;
        continue;
      }
      if (/^(?:important information|payment options|reward points|summary|statement summary|total amount due|minimum amount due|credit limit|page\s+\d)/i.test(t)) { table=false; previous=null; continue; }
      if (!table) { if (sawTable && parseDate(t) && amountPattern.test(t)) warnings.push("Dated amount outside a recognized table on page "+(i+1)+": "+t); continue; }
      const d=parseDate(t);
      if (!d) {
        if (amountPattern.test(t) || /\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(t)) {
          warnings.push("Unparsed line on page "+(i+1)+": "+t);
        } else if (previous && t && !/^(?:transaction|domestic|international|card number|card ending|subtotal|continued|total)\b/i.test(t)) {
          previous.description+=" "+t;
        }
        continue;
      }
      const m=amountPattern.exec(d.rest);
      if (!m) { warnings.push("Missing or unreadable amount on page "+(i+1)+": "+t); previous=null; continue; }
      const currency=d.rest.match(/\b(?:USD|EUR|GBP|AUD|CAD|AED)\b/i);
      const secondNumber=d.rest.slice(0,m.index).match(/(?:₹|INR|Rs\.?|USD|EUR)\s*\d[\d,]*\.\d{2}|\d[\d,]*\.\d{2}\s*$/i);
      const parsed=parseMoney(m[0]);
      let desc=d.rest.slice(0,m.index).trim();
      if (!parsed || !desc || currency || secondNumber || (parsed.mark==="dr" && parsed.paise<0)) {
        warnings.push("Ambiguous amount/currency on page "+(i+1)+": "+t); previous=null; continue;
      }
      const credit=parsed.mark==="cr" || parsed.paise<0;
      previous={date:d.iso,description:desc,debit:credit?0:Math.abs(parsed.paise),credit:credit?Math.abs(parsed.paise):0,kind:kind(desc,credit),state:"unchecked",source:"Page "+(i+1)};
      rows.push(previous);
    }
  }
  const debit=rows.reduce((n,r)=>n+r.debit,0),credit=rows.reduce((n,r)=>n+r.credit,0);
  const actual={"total debits":debit,"total credits":credit};
  for (const [key,value] of Object.entries(reported)) {
    if (!(key in actual)) continue;
    if (value!==actual[key]) warnings.push(key+" mismatch: printed and extracted amounts differ.");
  }
  const compared=Object.keys(actual).filter(k=>k in reported);
  if (!issuer) warnings.push("Unknown issuer. Check dates, amounts, and credit/debit signs against the original PDF.");
  if (rows.length && !compared.length) warnings.push("No separately printed total debits/credits found. Rows have not been reconciled.");
  return {ok:rows.length>0,issuer,rows,warnings,compared:compared.length,reported,debit,credit};
}
