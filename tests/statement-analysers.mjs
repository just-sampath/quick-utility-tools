import assert from "node:assert/strict";
import { parseCard } from "../tools/credit-card-statement-analyser/card.js";
import { totals, filterRows, csv } from "../tools/bank-statement-analyser/analysis.js";
import { splitWords, parseStatement, pageWords } from "../tools/bank-statement/statement.js";
import { sbi, toPages } from "./bank-statements.mjs";

function page(lines) {
  return {width:600,height:840,words:lines.flatMap((t,i)=>splitWords(t,20,20+i*16,t.length*5,10,i))};
}
const fake=page([
  "HDFC Bank Credit Card Statement",
  "Transaction Date Description Amount (INR)",
  "01/12/2026 GROCERIES 1,500.00",
  "02/12/2026 PAYMENT THANK YOU 1,000.00 CR",
  "03/12/2026 REFUND GROCERIES 500.00 CR",
  "04/12/2026 GST 100.00 DR",
  "05/12/2026 UNKNOWN CREDIT 50.00 CR",
  "06/12/2026 UNREADABLE",
  "07/12/2026 FOREIGN USD 150.00",
  "Total Debits 1,600.00",
  "Total Credits 1,550.00",
]);
const parsed=parseCard([fake]);
assert.equal(parsed.ok,true);
assert.equal(parsed.issuer,"HDFC Bank");
assert.equal(parsed.rows.length,5);
assert.deepEqual(parsed.rows.map(x=>x.kind),["Purchase","Payment","Refund / credit","Fees & interest","Other credit"]);
assert.equal(parsed.debit,160000);
assert.equal(parsed.credit,155000);
assert.equal(parsed.compared,2);
assert.equal(parsed.warnings.length,2);
const negative=parseCard([page(["SBI Card","Date Merchant Amount INR","22 Dec 2026 RETURN -100.00","Total Credits 101.00"])]);
assert.equal(negative.rows[0].credit,10000);
assert.ok(negative.warnings.some(x=>x.includes("mismatch")));
assert.equal(parseCard([page(["No table", "01/12/2026 STORE 2.00"])]).ok,false);
assert.equal(parseCard([page(["Date Description Debit Amount Credit Amount","01/12/2026 X 20.00"])]).ok,false);
const icici=parseCard([page(["ICICI Bank","Date Particulars Amount (INR)","12-Dec-2026 ONLINE STORE 12.50 DR","Total Debits 12.50"])]);
assert.equal(icici.issuer,"ICICI Bank");
assert.equal(icici.rows[0].debit,1250);
const bank=parseStatement(toPages(sbi({count:10}).doc,pageWords));
assert.equal(bank.ok,true);
assert.equal(bank.accounts[0].rows.length,10);
const rows=parsed.rows.map((r,i)=>({...r,label:i<2?"Reconciled":"Unpaid",note:i===0?'=SUM(A1:A2) "x"':''}));
assert.equal(totals(rows).debit,160000);
assert.equal(totals(rows).categories.length,2);
assert.equal(filterRows(rows,"GROCERIES","","",false).length,2);
assert.equal(filterRows(rows,"","Reconciled","Payment",false).length,1);
assert.ok(csv(rows).includes("'=SUM(A1:A2) \"\"x\"\""));
console.log("Statement analyser tests passed");

const variants=parseCard([page([
  "Axis Bank Credit Card Statement",
  "Transaction Date Posting Date Description Amount INR",
  "12/12/2026 13/12/2026 SHOP 1,200.00 (DR)",
  "14/12/2026 15/12/2026 REFUND SHOP 300.00 INR (CR)",
  "16/12/2026 16/12/2026 PAYMENT THANK YOU 900.00 CREDIT",
  "Total Debits 1,200.00",
  "Total Credits 1,200.00",
])]);
assert.equal(variants.issuer,"Axis Bank");
assert.equal(variants.rows.length,3);
assert.equal(variants.rows[0].description,"SHOP");
assert.equal(variants.debit,120000);
assert.equal(variants.credit,120000);
assert.equal(variants.warnings.length,0);
const datedTime=parseCard([page(["Kotak Mahindra Bank","Date Description Amount","03/12/2026 14:21:23 MOVIE 100.00 CR"])]);
assert.equal(datedTime.rows[0].description,"MOVIE");

const foreignHeader=parseCard([page(["Date Description Amount (CNY)","01/12/2026 STORE 25.00"])]);
assert.equal(foreignHeader.ok,false);
const mixedTable=parseCard([page(["Date Description Amount INR","01/12/2026 STORE 25.00","Date Description Amount (CHF)","02/12/2026 STORE 99.00"])]);
assert.equal(mixedTable.rows.length,1);
assert.ok(mixedTable.warnings.some(w=>w.includes("Unsupported currency")));
const malformed=parseCard([page(["Date Description Amount INR","01/12/2026 STORE 1.234.56","02/12/2026 STORE NZD 15.00","03/12/2026 STORE 40.00","Total Debits 40.00","Total Debits 41.00"])]);
assert.equal(malformed.rows.length,1);
assert.ok(malformed.warnings.some(w=>w.includes("Multiple different")));
