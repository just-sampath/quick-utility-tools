import assert from "node:assert/strict";
import { parseCard } from "../tools/credit-card-statement-analyser/card.js";
import { makeStatement, cardSummary, validateStatement, kindOf } from "../tools/credit-card-statement-analyser/workspace.js";

// Synthetic data only; real customer documents remain outside the repository.
function page(rows,width=600,summary=undefined){
  return {width,height:840,summary,words:rows.flatMap((row,i)=>row.map(([t,x])=>({t,x0:x,x1:x+t.length*4,y:20+i*16,h:9})))};
}
const slice=page([
  [["Credit card statement",18]],[["Statement summary",18]],
  [["Spends",18],["₹",440],["1,000",450],[".25",485]],
  [["Refunds & repayments",18],["₹100.00",450]],
  [["Cashback",18],["₹10.00",450]],
  [["Interest",18],["₹0.00",450]],[["Surcharge",18],["₹0.00",450]],
  [["EMIs",18],["₹50.00",450]],[["Total amount due",18],["₹940.25",450]],
  [["Min amount due",18],["₹20.00",450]],
]);
const sliceRows=page([
  [["Spends",18]],[["SHOP",40],["₹1,000.25",450]],[["01 Dec '26 • UPI",40]],
  [["Refunds & repayments",18]],[["STORE",40],["₹100",450]],[["02 Dec '26",40]],
  [["Cashback",18]],[["STORE",40],["₹10",450]],[["02 Dec '26",40]],
  [["EMIs",18]],[["TRAVEL",40],["₹50",450]],[["03 Dec '26",40]],
]);
let parsed=parseCard([slice,sliceRows]);
assert.equal(parsed.issuer,"Slice");assert.equal(parsed.rows.length,4);
assert.equal(parsed.reconciled,true);
assert.deepEqual(parsed.rows.map(r=>[r.date,r.debit,r.credit,r.kind]),[
 ["2026-12-01",100025,0,"Purchase"],["2026-12-02",0,10000,"Other credit"],
 ["2026-12-02",0,1000,"Refund / credit"],["2026-12-03",5000,0,"EMI installment"],
]);
const saved=makeStatement("a".repeat(64),"synthetic.pdf",parsed);
assert.equal(cardSummary(saved.rows).emi,5000);
assert.equal(cardSummary(saved.rows).otherCredits,10000);
assert.equal(saved.reported["amount due"],94025);
assert.equal(validateStatement(JSON.parse(JSON.stringify(saved))).checks["amount due"],94025);
const missing=parseCard([slice,page([[["Spends",18]],[["SHOP",40],["₹1,000.25",450]]])]);
assert.equal(missing.reconciled,false);
assert.ok(missing.warnings.length);
const scapia=page([[["Scapia Federal Bank",25]],[["Account summary",300]]],600,{"previous balance":20000,"total debits":32501,"total credits":10000,"cash withdrawal":0,"fees and interest":0,"amount due":42501});
const scapiaRows=page([
 [["Your Transactions",20]],
 [["01-12-2026",80],["12:00",145],["STORE",175],["₹300.00",440],["123",530]],
 [["02-12-2026",80],["12:00",145],["STORE",175],["Refund",370],["+₹100.00",430],["-20",530]],
 [["Your EMI transactions",20]],
 [["03-12-2026",80],["00:00",145],["TRAVEL",175],["₹25.00",440],["1/3",530]],
]);
parsed=parseCard([scapia,scapiaRows]);
assert.equal(parsed.rows.length,3);
assert.equal(parsed.rows[1].credit,10000);
assert.equal(parsed.rows[2].kind,"EMI installment");
assert.ok(parsed.warnings.some(w=>w.includes("₹0.01")));
assert.equal(parsed.reconciled,false);
const hdr=[["DATE",160],["&",185],["TIME",195],["TRANSACTION",250],["DESCRIPTION",310],["REWARDS",460],["AMOUNT",530],["PI",575]];
const hdfc=page([
 [["HDFC Bank",20]],[["Domestic Transactions",160]],hdr,
 [["01/12/2026|",160],["00:00",210],["GST",250],["₹10.00",525]],
 [["02/12/2026|",160],["00:00",210],["PAYMENT",250],["+ ₹100.00",515]],
 [["03/12/2026|",160],["00:00",210],["OFFUS EMI,PRIN",250],["₹200.00",525]],
],600,{"previous balance":10000,"total debits":21000,"total credits":10000,"finance charges":0,"amount due":21000});
parsed=parseCard([hdfc]);
assert.equal(parsed.issuer,"HDFC Bank");
assert.equal(parsed.rows.length,3);
assert.equal(parsed.reconciled,true);
assert.equal(parsed.rows[0].kind,"Fees & interest");
assert.equal(parsed.rows[1].kind,"Payment");
assert.equal(parsed.rows[2].kind,"EMI installment");
assert.equal(kindOf(makeStatement("b".repeat(64),"synthetic.pdf",parsed).rows[2]),"EMI installment");
console.log("Issuer layouts, exact paise, signs, summary reconciliation and persisted EMI classification passed");
// A duplicate row or a lost credit sign cannot silently pass reconciliation.
const duplicateRows={...scapiaRows,words:[...scapiaRows.words,...page([[["04-12-2026",80],["12:00",145],["STORE",175],["₹300.00",440]]]).words.map(w=>({...w,y:240}))]};
assert.equal(parseCard([scapia,duplicateRows]).reconciled,false);
const wrongSign={...hdfc,words:hdfc.words.map(w=>w.t==="+ ₹100.00"?{...w,t:"₹100.00"}:w)};
assert.equal(parseCard([wrongSign]).reconciled,false);
const missingSummary={...hdfc,summary:{}};
assert.equal(parseCard([missingSummary]).reconciled,false);
const missingAmount={...hdfc,words:hdfc.words.filter(w=>w.t!=="₹200.00")};
assert.equal(parseCard([missingAmount]).reconciled,false);

// An edited backup cannot retain a prior matching subtotal after a row changes.
const changed = JSON.parse(JSON.stringify(saved));
changed.rows[0].debit += 100;
const restored = validateStatement(changed);
assert.equal(restored.checks.spends,100125);
assert.equal(restored.checks["amount due"],94125);
assert.ok(restored.warnings.some(w=>w.includes("mismatch")));
