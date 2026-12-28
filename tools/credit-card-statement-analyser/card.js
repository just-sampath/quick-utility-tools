import { parseSlice, parseScapia, parseHdfcLayout } from "./issuer-layouts.js";
import { parseDate, parseMoney } from "../bank-statement/statement.js";

// The parser deliberately accepts only recognizable INR transaction tables.
// An unsigned figure is a debit only in an explicitly headed card transaction table.
const amountPattern = /(?<!\S)(?:₹|INR|Rs\.?\s*)?\s*[(+\-−]?\s*\d[\d,]*\.\d{2}\)?\s*(?:INR\s*)?(?:[([]?\s*(?:CR|DR|CREDIT|DEBIT)\.?\s*[)\]]?)?$/i;
function lines(page) {
  const result = [];
  for (const w of [...page.words].sort((a,b) => a.y-b.y || a.x0-b.x0)) {
    const line = result.findLast(l => Math.abs(l.y-w.y) <= Math.max(1.2, Math.min(l.h,w.h)*0.28));
    if (line) line.words.push(w);
    else result.push({ y:w.y,h:w.h,words:[w] });
  }
  return result.map(l => ({ ...l, text:l.words.sort((a,b)=>a.x0-b.x0).map(w=>w.t).join(" ") }));
}
// Currency-qualified foreign tables must not be read as rupee amounts.
const foreignCurrency = /\b(?:USD|EUR|GBP|AUD|CAD|AED|JPY|SGD|HKD|CHF|CNY|RMB|NZD|SAR|QAR|KWD|OMR|BHD|MYR|THB|IDR|PHP|KRW|TWD|VND|BDT|LKR|NPR|PKR|ZAR|BRL|MXN|RUB|TRY|SEK|NOK|DKK|PLN|CZK|HUF|ILS|EGP|KES|NGN|foreign currency)\b|[$€£¥₩]/i;
function header(text) {
  return /\b(?:transaction\s+)?date\b/i.test(text) &&
    /\b(description|particulars|merchant|transaction details|transaction description)\b/i.test(text) &&
    /\b(?:amount|amt)\b/i.test(text);
}
function issuerName(text) {
  const names = [
    [/\bhdfc bank\b/i, "HDFC Bank"], [/\b(?:sbi card|state bank of india)\b/i, "SBI Card"], [/\bicici bank\b/i, "ICICI Bank"],
    [/\baxis bank\b/i, "Axis Bank"], [/\bkotak(?: mahindra)? bank\b/i, "Kotak Mahindra Bank"], [/\bidfc first bank\b/i, "IDFC FIRST Bank"],
    [/\bindusind bank\b/i, "IndusInd Bank"], [/\bamerican express\b/i, "American Express"], [/\brbl bank\b/i, "RBL Bank"],
    [/\bhsbc\b/i, "HSBC"], [/\byes bank\b/i, "YES Bank"], [/\bfederal bank\b/i, "Federal Bank"], [/\bstandard chartered\b/i, "Standard Chartered"],
  ];
  return names.find(([re]) => re.test(text))?.[1] || "";
}
function kind(desc, credit) {
  if (!credit) return /\b(?:interest|fees?|late payment charge|gst|finance charge)\b/i.test(desc) ? "Fees & interest" : "Purchase";
  if (/\b(?:payment received|payment thank you|payment thanks|payment credited|autopay|payment via|payment through|payment - thank you)\b/i.test(desc)) return "Payment";
  if (/\b(?:refund|reversal|reversed|return|cashback)\b/i.test(desc)) return "Refund / credit";
  return "Other credit";
}
export function parseCard(pages) {
  const specialized = parseSlice(pages) || parseScapia(pages) || parseHdfcLayout(pages);
  if (specialized) return specialized;
  const rows=[], warnings=[], reported={};
  let issuer="", table=false, previous=null, previousY=0, sawTable=false, dateMode="single";
  for (let i=0;i<pages.length;i++) {
    const ps=lines(pages[i]);
    previous=null; previousY=0;
    if (!ps.length) warnings.push("Page "+(i+1)+" has no readable text. Rows may be missing.");
    for (const l of ps) {
      const t=l.text.trim();
      if (!issuer) issuer=issuerName(t);
      if (header(t)) {
        sawTable=true; previous=null;
        // A later unsupported header must close the previously accepted table.
        const unsupported = foreignCurrency.test(t) ||
          (/\bdebit\b/i.test(t) && /\bcredit\b/i.test(t)) ||
          /\b(?:amount|amt)\s*\(\s*(?!INR\b|RS\b)[A-Z]{3}\s*\)/i.test(t);
        table=!unsupported;
        if (unsupported) { warnings.push("Unsupported currency or split amount columns on page "+(i+1)+": "+t); continue; }
        const posted=/\b(?:posting|posted|value)\s+date\b/i.exec(t);
        const transaction=/\btransaction\s+date\b/i.exec(t);
        dateMode=posted ? (transaction && posted.index < transaction.index ? "posted-first" : "transaction-first") : "single";
        continue;
      }
      const total=/^(total debits|total credits|total purchases|total payments|total refunds)\s*[:\-]?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+\.\d{2})(?:\s*[A-Z]{2})?$/i.exec(t);
      if (total) {
        const value=parseMoney(total[2]);
        if (value) {
          const key=total[1].toLowerCase();
          if (Object.hasOwn(reported,key) && reported[key]!==value.paise) warnings.push("Multiple different printed "+key+" values; totals may describe separate sections.");
          reported[key]=value.paise;
        }
        continue;
      }
      if (/^(?:important information|payment options|reward points|summary|statement summary|total amount due|minimum amount due|credit limit|page\s+\d)/i.test(t)) { table=false; previous=null; continue; }
      if (!table) { if (sawTable && parseDate(t) && amountPattern.test(t)) warnings.push("Dated amount outside a recognized table on page "+(i+1)+": "+t); continue; }
      const d=parseDate(t);
      if (!d) {
        if (amountPattern.test(t) || /\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(t)) {
          warnings.push("Unparsed line on page "+(i+1)+": "+t);
          previous=null;
        } else if (previous && t && l.y-previousY <= Math.max(24, l.h*2.5) && !/^(?:transaction|domestic|international|card number|card ending|subtotal|continued|total|account|address|customer|statement|payment options|page|interest rate)\b/i.test(t)) {
          previous.description+=" "+t; previousY=l.y;
        }
        continue;
      }
      let rest=d.rest.replace(/^\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AP]M\b)?\s*/i, "");
      let date=d.iso;
      if (dateMode!=="single") {
        const posted=parseDate(rest);
        if (!posted) { warnings.push("Missing posting date on page "+(i+1)+": "+t); previous=null; continue; }
        if (dateMode==="posted-first") date=posted.iso;
        rest=posted.rest;
      }
      const m=amountPattern.exec(rest);
      if (!m) { warnings.push("Missing or unreadable amount on page "+(i+1)+": "+t); previous=null; continue; }
      const currency=foreignCurrency.test(rest);
      const secondNumber=rest.slice(0,m.index).match(/(?:₹|INR|Rs\.?|USD|EUR)\s*\d[\d,]*\.\d{2}|\d[\d,]*\.\d{2}\s*$/i);
      const parsed=parseMoney(m[0].replace(/\bINR\b(?=\s*(?:[([]?\s*(?:CR|DR|CREDIT|DEBIT)|$))/i, "").replace(/\bCREDIT\b/i, "CR").replace(/\bDEBIT\b/i, "DR"));
      let desc=rest.slice(0,m.index).trim();
      if (!parsed || !desc || currency || secondNumber || (parsed.mark==="dr" && parsed.paise<0)) {
        warnings.push("Ambiguous amount/currency on page "+(i+1)+": "+t); previous=null; continue;
      }
      const credit=parsed.mark==="cr" || parsed.paise<0;
      previous={date,description:desc,debit:credit?0:Math.abs(parsed.paise),credit:credit?Math.abs(parsed.paise):0,kind:kind(desc,credit),state:"unchecked",source:"Page "+(i+1)};
      previousY=l.y;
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
