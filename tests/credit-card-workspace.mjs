import assert from "node:assert/strict";
import { PREFIX, ACTIVE_KEY, makeStatement, validateStatement, readLibrary, readStatement, writeStatement, removeStatement, clearLibrary, patchRows, cardSummary, selectRows, cardCsv, fileId, mergeEdit, parseBudget, spendingInsights } from "../tools/credit-card-statement-analyser/workspace.js";

const fake = new Map();
const storage = {
  get length() { return fake.size; },
  key: i => [...fake.keys()][i] ?? null,
  getItem: key => fake.get(key) ?? null,
  setItem: (k, v) => fake.set(k, String(v)),
  removeItem: k => fake.delete(k),
};
const id = "a".repeat(64), second = "b".repeat(64);
const rows = [
  { date:"2026-12-01",description:"Store",debit:100000,credit:0,kind:"Purchase",source:"Page 1" },
  { date:"2026-12-02",description:"GST",debit:2000,credit:0,kind:"Fees & interest",source:"Page 1" },
  { date:"2026-12-03",description:"Payment",debit:0,credit:100000,kind:"Payment",source:"Page 1" },
  { date:"2026-12-04",description:"Refund",debit:0,credit:10000,kind:"Refund / credit",source:"Page 1" },
  { date:"2026-12-05",description:"Credit",debit:0,credit:1000,kind:"Other credit",source:"Page 1" },
];
const parsed={rows,issuer:"HDFC Bank",warnings:["Unknown line"],reported:{"total debits":102000,"total credits":111000}};
const r=makeStatement(id,"sample.pdf",parsed,1);
assert.equal(r.version,1);
assert.equal(r.rows.length,5);
assert.equal(r.rows[0].reviewed,false);
const s=cardSummary(r.rows);
assert.equal(s.netSpend,92000);
assert.equal(s.payments,100000);
assert.equal(s.refunds,10000);
assert.equal(s.otherCredits,1000);
assert.equal(s.credit,111000);
assert.equal(s.debit,102000);
assert.equal(makeStatement(id,"bad.pdf",{...parsed,rows:[{...rows[0],date:"2026-02-30"}]}),null);
assert.equal(makeStatement(id,"bad.pdf",{...parsed,rows:[{...rows[0],debit:-1}]}),null);
assert.equal(validateStatement({...r,rows:[r.rows[0],r.rows[0]]}),null);
const edited=patchRows(r,["0","1"],{label:"Family",note:"=SUM(1+2)",reviewed:true});
assert.equal(edited.rows[0].label,"Family");
assert.equal(edited.rows[1].reviewed,true);
assert.equal(edited.rows[2].label,"");
assert.equal(r.rows[0].label,"");
assert.equal(cardSummary(edited.rows).reviewed,2);
assert.deepEqual(selectRows(edited.rows,{label:"l:Family",review:"reviewed",sort:"amount-desc"}).map(r=>r.id),["0","1"]);
assert.equal(selectRows(edited.rows,{query:"sum"}).length,2);
assert.equal(selectRows(edited.rows,{label:"unlabelled"}).length,3);
assert.equal(selectRows(edited.rows,{kind:"Payment"}).length,1);
const override=patchRows(edited,["4"],{override:"Refund / credit"});
assert.equal(cardSummary(override.rows).refunds,11000);
assert.equal(cardSummary(override.rows).netSpend,91000);
assert.equal(patchRows(edited,["0"],{override:"Payment"}).rows[0].override,"");
assert.ok(cardCsv(edited.rows).includes("Reviewed,Source"));
assert.ok(cardCsv(edited.rows).includes(String.fromCharCode(34) + "'=SUM(1+2)" + String.fromCharCode(34)));
assert.ok(cardCsv(edited.rows).includes("Family"));
const firstStored=writeStatement(storage,{...edited,password:"must-not-store",pdfBytes:"must-not-store"});
assert.equal(firstStored.rows[0].note,"=SUM(1+2)");
assert.ok(!storage.getItem(PREFIX+id).includes("must-not-store"));
assert.equal(readStatement(storage,id).rows[1].reviewed,true);
writeStatement(storage,makeStatement(second,"second.pdf",parsed,2));
storage.setItem(PREFIX+"broken","{malformed");
storage.setItem("unrelated","untouched");
storage.setItem(ACTIVE_KEY,id);
assert.equal(readLibrary(storage).records.size,2);
assert.equal(readLibrary(storage).invalid,1);
removeStatement(storage,second);
assert.equal(readStatement(storage,second),null);
assert.equal(readStatement(storage,id).rows[0].label,"Family");
assert.throws(()=>writeStatement(storage,makeStatement("temporary-123","temp.pdf",parsed)));
assert.throws(()=>writeStatement({...storage,setItem:()=>{throw Error("quota");}},r));
clearLibrary(storage);
assert.equal(readLibrary(storage).records.size,0);
assert.equal(storage.getItem("unrelated"),"untouched");
assert.equal(storage.getItem(ACTIVE_KEY),null);
const hash=await fileId(new TextEncoder().encode("abc"));
assert.equal(hash,"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
const base = r.rows[0], fromA = { ...base, label: "A label" };
assert.deepEqual(mergeEdit(base,{...base,note:"B note"},fromA),{patch:{note:"B note"},conflicts:[]});
assert.deepEqual(mergeEdit(base,{...base,label:"B label"},fromA),{patch:{},conflicts:["label"]});
assert.deepEqual(mergeEdit(base,{...base,label:"A label"},fromA),{patch:{},conflicts:[]});
assert.deepEqual(mergeEdit(base,{...base,flagged:true},{...base,reviewed:true}),{patch:{flagged:true},conflicts:[]});
assert.equal(parseBudget("12500.09"),1250009);
assert.equal(parseBudget("0"),0);
for (const bad of ["-1","12.345","1e3","oops","1,000"]) assert.equal(parseBudget(bad),null);
const flagged = patchRows({...r,budget:200000},["1"],{flagged:true});
assert.equal(flagged.budget,200000);
assert.equal(flagged.rows[1].flagged,true);
assert.equal(cardSummary(flagged.rows).netSpend,s.netSpend);
assert.deepEqual(selectRows(flagged.rows,{flag:"flagged"}).map(r=>r.id),["1"]);
assert.deepEqual(selectRows(flagged.rows,{from:"2026-12-02",to:"2026-12-04",min:"20",max:"100"}).map(r=>r.id),["3","1"]);
assert.deepEqual(selectRows(flagged.rows,{merchant:"gst"}).map(r=>r.id),["1"]);
const ins = spendingInsights([...flagged.rows,{...base,id:"5",date:"2026-12-05",description:"STORE"},{...base,id:"6",date:"2026-12-05",description:"Store"}]);
assert.equal(ins.flagged,1);
assert.equal(ins.activeDays,3);
assert.equal(ins.total,302000);
assert.equal(ins.averageDebit,75500);
assert.equal(ins.merchants[0].debit,300000);
assert.equal(ins.repeated[0].dates.size,2);
assert.equal(ins.repeated[0].count,3);
assert.equal(ins.largest.length,4);
assert.ok(cardCsv(flagged.rows).includes("Reviewed,Source,Flagged"));
assert.equal(validateStatement(JSON.parse(JSON.stringify(flagged))).budget,200000);
console.log("Credit card workspace tests passed");

// Concurrent imports and recovery must not overwrite another tab's annotations.
const original = writeStatement(storage, r, null);
const remote = writeStatement(storage, patchRows(original, ["0"], { note:"another tab" }), original);
assert.throws(() => writeStatement(storage, r, null), /changed in another tab/);
assert.throws(() => writeStatement(storage, edited, original), /changed in another tab/);
assert.equal(readStatement(storage, id).rows[0].note, "another tab");
const recovered = writeStatement(storage, patchRows(remote, ["1"], { label:"recovered" }), remote);
assert.equal(recovered.rows[0].note, "another tab");
assert.equal(recovered.rows[1].label, "recovered");
clearLibrary(storage);
