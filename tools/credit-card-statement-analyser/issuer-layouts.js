// All monetary values are integer paise. Issuer-specific extraction is kept
// separate from the generic date/description/amount-table reader.
import { parseDate, parseMoney } from "../bank-statement/statement.js";

export function cardLines(page) {
  const result = [];
  for (const w of [...page.words].sort((a,b)=>a.y-b.y || a.x0-b.x0)) {
    const line = result.findLast(l => Math.abs(l.y-w.y) <= Math.max(2, Math.min(l.h,w.h)*0.4));
    if (line) line.words.push(w);
    else result.push({y:w.y,h:w.h,words:[w]});
  }
  return result.map(l=>({...l,words:l.words.sort((a,b)=>a.x0-b.x0),text:l.words.map(w=>w.t).join(" ")}));
}
const sum=(rows,side)=>rows.reduce((n,r)=>n+r[side],0);
function money(s) {
  // OCR commonly substitutes % for the rupee sign. Only allow a symbol
  // in the currency-prefix position; never remove or repair actual digits.
  s=s.replace(/(\d)\s+(\.\d{1,2})(?!\d)/g,"$1$2");
  const m=/^\s*([+\-−])?\s*(?:₹|INR|Rs\.?|[%¥=])?\s*([\d,]+(?:\.\d{1,2})?)\s*$/.exec(s);
  if(!m)return null;
  const p=parseMoney(m[2]);
  return p && Number.isSafeInteger(p.paise) ? {value:p.paise,sign:m[1]||""}:null;
}
function row(date,desc,value,credit,kind,page,extra={}) {
  return {date,description:desc,debit:credit?0:value,credit:credit?value:0,kind,source:"Page "+page,...extra};
}
export const CHECK_LABELS = {
  "total debits":"Debits", "total credits":"Credits", "total purchases":"Purchases",
  "total payments":"Payments", "total refunds":"Refunds", "previous balance":"Previous balance",
  "amount due":"Amount due (printed)", "minimum due":"Minimum due (printed)",
  "spends":"Spends", "combined credits":"Refunds & repayments", "cashback":"Cashback", "emi":"EMIs",
  "finance charges":"Finance charges", "cash withdrawal":"Cash withdrawal", "fees and interest":"Fees and interest",
  "interest":"Interest", "surcharge":"Surcharge"
};
function result(issuer,rows,reported,warnings,checks,metadata={}) {
  const debit=sum(rows,"debit"),credit=sum(rows,"credit");
  const all=Object.entries(checks);
  for(const [key,value] of all) if (!Object.hasOwn(reported,key)) warnings.push("Missing printed "+CHECK_LABELS[key]+"; cannot reconcile.");
  else if(value!==reported[key]) warnings.push(CHECK_LABELS[key]+" mismatch: extracted and printed amounts differ by ₹"+(Math.abs(value-reported[key])/100).toFixed(2)+".");
  if (!rows.length) warnings.push("No transaction rows found.");
  return {ok:rows.length>0,issuer,rows,reported,warnings,checks,metadata,debit,credit,
    compared:all.filter(([key])=>Object.hasOwn(reported,key)).length,
    reconciled:rows.length>0 && warnings.length===0 && all.length>0};
}
const getLineAmount=(t,label)=>{
  const m=new RegExp("^"+label+"\\s+(.+)$","i").exec(t);
  return m ? money(m[1])?.value : undefined;
};
function put(out,k,v,warnings){
  if(v===undefined||v===null)return;
  if(Object.hasOwn(out,k)&&out[k]!==v)warnings.push("Conflicting printed "+CHECK_LABELS[k]+".");
  else out[k]=v;
}
export function parseSlice(pages){
  const all=pages.map(cardLines);
  if(!all[0]?.some(l=>/^statement summary$/i.test(l.text))||!all[0]?.some(l=>/^credit card statement$/i.test(l.text)))return null;
  const reported={},warnings=[],rows=[];
  const summaryLabels={"spends":"Spends","combined credits":"Refunds & repayments","cashback":"Cashback","interest":"Interest","surcharge":"Surcharge","emi":"EMIs","amount due":"Total amount due","minimum due":"Min amount due"};
  for(const l of all[0])for(const [k,label] of Object.entries(summaryLabels))put(reported,k,getLineAmount(l.text,label),warnings);
  const groups={"Spends":"spends","Refunds & repayments":"combined credits","Cashback":"cashback","EMIs":"emi","Interest":"interest","Surcharge":"surcharge"};
  const checks=Object.fromEntries(Object.values(groups).map(k=>[k,0]));
  let group="",pending=null,done=false;
  for(let i=1;i<all.length;i++){
    for(const l of all[i]){
      const t=l.text.trim();
      if (/^(monies|limit details|important information|glossary)$/i.test(t)){done=true;break;}
      if(Object.hasOwn(groups,t)){
        if(pending)warnings.push("Missing date for transaction on page "+(i+1)+".");
        pending=null;group=groups[t];continue;
      }
      if(!group)continue;
      // Native Slice dates sit on a second row below the amount and merchant.
      const dateWord=l.words.findIndex(w=>/^\d{1,2}$/.test(w.t));
      const date=parseDate(dateWord>=0?l.words.slice(dateWord).map(w=>w.t).join(" "):t);
      if(date){
        if(!pending){warnings.push("Date without transaction on page "+(i+1)+".");continue;}
        const c=group==="combined credits"||group==="cashback";
        // The issuer combines refunds and repayments. Do not infer a payment/
        // refund solely from its merchant name.
        const type=group==="combined credits"?"Other credit":group==="cashback"?"Refund / credit":group==="emi"?"EMI installment":group==="interest"||group==="surcharge"?"Fees & interest":"Purchase";
        rows.push(row(date.iso,pending.desc,pending.value,c,type,i+1,{bucket:group}));
        checks[group]+=pending.value;pending=null;continue;
      }
      const m=/(?:₹|INR)\s*[\d,]+(?:\.\d{1,2})?$/.exec(t);
      if(m){
        if(pending)warnings.push("Missing date for transaction on page "+(i+1)+".");
        const v=money(m[0]);const desc=t.slice(0,m.index).trim();
        if(!v||!desc)warnings.push("Unreadable transaction on page "+(i+1)+".");
        else pending={desc,value:v.value};
      }
    }
    if(done)break;
  }
  if(pending)warnings.push("Last transaction has no date.");
  // Only reconcile the explicit categories. Bill arithmetic is separately
  // checked; no previous balance is silently assumed if not shown.
  if(Object.values(checks).every(Number.isSafeInteger) && Object.keys(checks).every(k=>Object.hasOwn(reported,k))){
    checks["amount due"]=checks.spends+checks.emi+checks.interest+checks.surcharge-checks["combined credits"]-checks.cashback;
  }
  return result("Slice",rows,reported,warnings,checks,{layout:"slice"});
}

// OCR words are supplied in PDF coordinate units (same shape as pageWords).
// For known layouts we use the actual header/column positions rather than
// treating the last number on the row as the transaction amount (it may be
// reward points or an instalment number).
const within=(words,x0,x1)=>words.filter(w=>w.x0>=x0&&w.x0<x1).map(w=>w.t).join(" ");
const cleanDate=t=>parseDate(t.replace(/[|\]]/g," ").replace(/\s*[-:·.]\s*(?=\d{1,2}:\d{2})/," "));
const lineDate=(text)=>cleanDate(text.replace(/^(?:VISA|RUPAY\w*)\s*/i,""));
const has=(lines,re)=>lines.some(l=>re.test(l.text));
export function parseScapia(pages){
  const all=pages.map(cardLines);
  if(!has(all[0]||[],/scapia/i)||!has(all[0]||[],/account summary/i)||!all.slice(1).some(l=>has(l,/your transactions/i)))return null;
  const rows=[],reported={},warnings=[];
  for(const [k,v] of Object.entries(pages[0].summary||{}))if(Object.hasOwn(CHECK_LABELS,k))put(reported,k,v,warnings);
  for(const l of all[0]){
    const t=within(l.words,pages[0].width*.40,pages[0].width*.76);
    for(const [k,label] of Object.entries({"previous balance":"Previous balance","total credits":"Payments and refunds","total debits":"Transactions","cash withdrawal":"Cash withdrawal","fees and interest":"Fees and interest","amount due":"New balance"}))put(reported,k,getLineAmount(t,label),warnings);
    if(/^[₹%=]?\s*[\d,]+\.\d{2}\s+[₹%=]?\s*[\d,]+\.\d{2}$/.test(l.text)&&l.words[0]?.x0<pages[0].width*.15&&l.y<pages[0].height*.23){
      const parts=l.text.match(/[\d,]+\.\d{2}/g);put(reported,"minimum due",money(parts[1])?.value,warnings);
    }
  }
  for(let i=1;i<all.length;i++){
    const p=pages[i];let group="";
    for(const l of all[i]){
      if(/your emi transactions/i.test(l.text)){group="emi";continue;}
      if(/your transactions/i.test(l.text)){group="normal";continue;}
      if(!group)continue;
      const d=lineDate(within(l.words,0,p.width*.38));
      if(!d)continue;
      const desc=within(l.words,p.width*.28,p.width*.60).trim();
      const indicator=all[i].filter(a=>Math.abs(a.y-l.y)<=Math.max(3.5,l.h*.8)).map(a=>within(a.words,p.width*.60,p.width*.69)).join(" ");
      const raw=within(l.words,p.width*.69,p.width*.82);
      const m=money(raw);
      if(!desc||!m){warnings.push("Unreadable Scapia amount or description on page "+(i+1)+".");continue;}
      const refund=/refund/i.test(indicator),pay=/payment/i.test(indicator)||/bill payment/i.test(desc);
      const credit=m.sign==="+"||refund||pay;
      if((refund||pay)&&m.sign!=="+" || m.sign==="-" || credit&&group==="emi"){
        warnings.push("Ambiguous Scapia credit indicator on page "+(i+1)+".");continue;
      }
      const kind=group==="emi"?"EMI installment":pay?"Payment":refund?"Refund / credit":credit?"Other credit":"Purchase";
      rows.push(row(d.iso,desc,m.value,credit,kind,i+1,{bucket:group==="emi"?"emi":"transactions"}));
    }
  }
  const checks={"total debits":sum(rows,"debit"),"total credits":sum(rows,"credit")};
  if(Object.hasOwn(reported,"previous balance")&&Object.hasOwn(reported,"cash withdrawal")&&Object.hasOwn(reported,"fees and interest"))checks["amount due"]=reported["previous balance"]+checks["total debits"]-checks["total credits"]+reported["cash withdrawal"]+reported["fees and interest"];
  return result("Scapia / Federal Bank",rows,reported,warnings,checks,{layout:"scapia",ocr:pages.some(p=>p.ocr)});
}

export function parseHdfcLayout(pages){
  const all=pages.map(cardLines);
  if(!all.some(l=>has(l,/hdfc bank|upi rupay credit card statement/i))||!all.some(l=>has(l,/transaction description.*rewards.*amount/i)))return null;
  const rows=[],reported={},warnings=[];
  // The summary reader provides separately extracted fields from the clearly
  // labelled boxes; never use reward points or the available credit limit.
  for(const [k,v] of Object.entries(pages[0].summary||{}))if(Object.hasOwn(CHECK_LABELS,k))put(reported,k,v,warnings);
  for(let i=0;i<all.length;i++){
    const p=pages[i],ls=all[i];
    const h=ls.findIndex(l=>/date.*transaction description.*rewards.*amount/i.test(l.text));
    if(h<0)continue;
    const header=ls[h], xDesc=header.words.find(w=>/^transaction$/i.test(w.t))?.x0,
      xRewards=header.words.find(w=>/^rewards$/i.test(w.t))?.x0,
      xAmount=header.words.find(w=>/^amount$/i.test(w.t))?.x0,
      xPI=header.words.find(w=>/^pi$/i.test(w.t))?.x0||p.width*.98;
    if(![xDesc,xRewards,xAmount].every(Number.isFinite)){warnings.push("Unrecognised HDFC columns.");continue;}
    const xDate=header.words[0].x0;
    let end=ls.findIndex((l,j)=>j>h&&/^(eligible for|reward points|smart emi|emi summary|international transactions|gst summary|page \d)/i.test(l.text));
    if(end<0)end=ls.length;
    const body=ls.slice(h+1,end), dated=body.filter(l=>cleanDate(within(l.words,xDate-p.width*.008,xDesc)));
    for(let j=0;j<dated.length;j++){
      const l=dated[j],d=cleanDate(within(l.words,xDate-p.width*.008,xDesc));
      const low=j? (dated[j-1].y+l.y)/2:l.y-l.h*2.0;
      const high=j+1<dated.length?(l.y+dated[j+1].y)/2:l.y+l.h*1.6;
      const desc=body.filter(a=>a.y>=low&&a.y<high&&!/CKYC/i.test(a.text)).map(a=>within(a.words,xDesc-p.width*.005,xRewards-p.width*.015)).join(" ").trim();
      const raw=within(l.words,xAmount-p.width*.075,xPI-p.width*.003);
      const m=money(raw);
      if(!desc||!m){warnings.push("Unreadable HDFC transaction on page "+(i+1)+".");continue;}
      const credit=m.sign==="+";
      if(m.sign==="-"){warnings.push("Unexpected minus sign in HDFC amount column.");continue;}
      const kind=credit? /\b(?:PYMT|PAYMENT)\b/i.test(desc)?"Payment":/refund|reversal/i.test(desc)?"Refund / credit":"Other credit"
        :/\b(?:GST|IGST|CGST|SGST|(?:EM[IL][, ]*)?INT NBR|interest|fees?)\b/i.test(desc)?"Fees & interest":/\bEMI[, ]*PRIN\b/i.test(desc)?"EMI installment":"Purchase";
      rows.push(row(d.iso,desc,m.value,credit,kind,i+1));
    }
  }
  const checks={"total debits":sum(rows,"debit"),"total credits":sum(rows,"credit")};
  // HDFC can print a whole-rupee payable total. Keep the exact printed amount
  // and expose any rounding difference rather than changing individual rows.
  if(Object.hasOwn(reported,"previous balance")&&Object.hasOwn(reported,"finance charges"))checks["amount due"]=reported["previous balance"]+checks["total debits"]-checks["total credits"]+reported["finance charges"];
  return result("HDFC Bank",rows,reported,warnings,checks,{layout:"hdfc",ocr:pages.some(p=>p.ocr)});
}
