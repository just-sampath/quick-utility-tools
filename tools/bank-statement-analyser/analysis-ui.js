import { initTheme, downloadName } from "../../assets/js/common.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { openPdf } from "../../assets/js/pdfjs.js";
import { accountName, pageWords, parseStatement, statementNotes, verdict } from "../bank-statement/statement.js";
import { parseCard } from "../credit-card-statement-analyser/card.js";
import { amount, totals, filterRows, csv } from "./analysis.js";

export function start(card) {
  const $=id=>document.getElementById(id);
  initTheme(document.querySelector(".theme-toggle"));
  let accounts=[], token=0, limit=100, currentRows=[], urls=[];
  const form=$("passwordBlock");
  const tool=createPdfFileTool({worker:null,password:{form,input:$("passwordInput"),button:$("unlockBtn")},onFile:load,onReset:reset});
  const revoke=()=>{urls.forEach(URL.revokeObjectURL);urls=[];};
  function reset(){
    token++;accounts=[];currentRows=[];revoke();$("tableBody").replaceChildren();$("noteList").replaceChildren();$("accountSelect").replaceChildren();$("search").value="";$("flagOnly").checked=false;limit=100;
  }
  async function load(){
    const mine=++token,file=tool.file;
    $("unlockBtn").disabled=true;
    tool.showMsg("info","Loading the PDF engine…",true);
    let doc;
    try {doc=await openPdf(new Uint8Array(await file.arrayBuffer()),tool.password);}
    catch(err){if(mine!==token)return;$("unlockBtn").disabled=false;if(err.code==="engine")tool.showMsg("error",ENGINE_FAILED);else tool.fail({[err.code]:true},damaged("read"));return;}
    const pages=[];
    try {
      for(let n=1;n<=doc.numPages&&mine===token;n++){
        tool.showMsg("info","Reading page "+n+" of "+doc.numPages+"…",true);
        const page=await doc.getPage(n);pages.push(pageWords(await page.getTextContent(),page.getViewport({scale:1})));page.cleanup();
      }
    }catch{if(mine===token){$("unlockBtn").disabled=false;tool.showMsg("error","A page could not be read. Nothing was analysed.");}return;}
    finally{doc.loadingTask.destroy().catch(()=>{});}
    if(mine!==token)return;
    $("unlockBtn").disabled=false;form.hidden=true;
    try {
      if(card){
        const parsed=parseCard(pages);
        if(!parsed.ok){tool.showMsg("error","No readable INR card transaction table was found. Check the supported layouts and use a text PDF, not a scan.");return;}
        accounts=[{name:parsed.issuer||"Card statement",rows:parsed.rows,title:"Card transactions extracted",lead:"Review all amounts and credit/debit signs. "+(parsed.compared?"Printed total checks attempted; see notes.":"No running balance or statement total is verified."),notes:parsed.warnings,checks:parsed.compared+" total fields"}];
      }else{
        const parsed=parseStatement(pages);
        if(!parsed.ok){tool.showMsg("error","No readable bank transaction table was found. Use a savings or current account text PDF, not a scan.");return;}
        accounts=parsed.accounts.map((a,i)=>({name:accountName(a,i),rows:a.rows.map(r=>({...r,kind:(r.debit||0)>0?"Debit":(r.credit||0)>0?"Credit":"Unclassified",source:accountName(a,i),parserNote:r.note||""})),title:verdict(a).title,lead:verdict(a).text,notes:[...a.problems,...statementNotes(parsed).map(n=>n.text),...a.notes],checks:a.checked+" of "+a.rows.length+" rows"}));
      }
      accounts.forEach(a=>a.rows.forEach(r=>{r.label="";r.note="";}));
    }catch{tool.showMsg("error","This statement's layout couldn't be read.");return;}
    $("accountSelect").replaceChildren(...accounts.map((a,i)=>new Option(a.name,String(i))));
    $("accountField").hidden=accounts.length<2;
    tool.hideMsg();$("result").hidden=false;showAccount();$("result").scrollIntoView({behavior:"smooth",block:"start"});
  }
  const account=()=>accounts[Number($("accountSelect").value)||0];
  function showAccount(){
    const a=account();if(!a)return;
    $("resultTitle").textContent=a.title;$("resultLead").textContent=a.lead;
    const warn=card||a.notes.length>0||a.rows.some(r=>r.state!=="ok");
    $("iconOk").toggleAttribute("hidden",warn);$("iconWarn").toggleAttribute("hidden",!warn);
    $("noteList").replaceChildren(...a.notes.map(text=>{const li=document.createElement("li");li.className="bs-note";li.textContent=text;return li;}));$("noteList").hidden=!a.notes.length;
    $("statAfter").textContent=a.checks;$("search").value="";$("flagOnly").checked=false;
    setOptions("labels",[],"All labels");setOptions("kinds",[...new Set(a.rows.map(r=>r.kind))],"All types");limit=100;rebuild();
  }
  function setOptions(id,values,placeholder){
    const select=$(id),prev=select.value;
    select.replaceChildren(new Option(placeholder,""),...values.map(v=>new Option(v,v)));
    if(values.includes(prev))select.value=prev;
  }
  function refreshSummary(){
    const rows=account().rows;
    setOptions("labels",[...new Set(rows.map(r=>r.label.trim()).filter(Boolean))].sort(),"All labels");
    currentRows=filterRows(rows,$("search").value,$("labels").value,$("kinds").value,$("flagOnly").checked);
    const s=totals(currentRows);
    $("statBefore").textContent=currentRows.length+" / "+rows.length;
    $("statDebit").textContent=amount(s.debit);$("statCredit").textContent=amount(s.credit);$("statNet").textContent=amount(s.credit-s.debit);
    $("filterStatus").textContent="Showing "+currentRows.length+" matching rows. Unlabelled transactions are included in totals.";
    function list(id,values){
      $(id).replaceChildren(...values.map(v=>{const li=document.createElement("li");li.textContent=v.key+" · "+v.count+" rows · debit "+amount(v.debit)+" · credit "+amount(v.credit);return li;}));
    }
    list("categoryTotals",s.categories);list("monthlyTotals",s.months);
    list("kindTotals",totals(currentRows.map(r=>({...r,label:r.kind}))).categories);
  }
  function cell(tr,cls,label,text){
    const td=document.createElement("td");td.className=cls;if(label)td.dataset.label=label;td.textContent=text;tr.append(td);return td;
  }
  function rowNode(row,index){
    const tr=document.createElement("tr");tr.dataset.state=row.state;
    cell(tr,"bs-date","",row.date||row.dateText||"No date");
    const d=cell(tr,"bs-desc","",row.description||"No description");
    const note=document.createElement("span");note.className="bs-row-note";note.textContent=[row.kind,row.state,row.balance==null?"":"Balance "+amount(row.balance),row.parserNote||row.source].filter(Boolean).join(" · ");d.append(note);
    cell(tr,"bs-num bs-debit","Debit",row.debit==null?"Unknown":amount(row.debit));
    cell(tr,"bs-num bs-credit","Credit",row.credit==null?"Unknown":amount(row.credit));
    for(const key of ["label","note"]){
      const td=cell(tr,"bs-annotation",key==="label"?"Label":"Note", ""),input=document.createElement("input");
      input.type="text";input.className="input";input.value=row[key];input.maxLength=key==="label"?80:1000;
      input.setAttribute("aria-label",(key==="label"?"Label":"Note")+" for transaction "+(index+1));input.placeholder=key==="label"?"Label":"Note";
      input.addEventListener("input",()=>{row[key]=input.value;});
      input.addEventListener("change",()=>{
        const before=currentRows;
        refreshSummary();
        if(before.length!==currentRows.length||before.some((r,i)=>r!==currentRows[i]))rebuild();
      });
      td.append(input);
    }
    return tr;
  }
  function rebuild(){
    if(!accounts.length)return;
    refreshSummary();$("tableBody").replaceChildren(...currentRows.slice(0,limit).map(rowNode));
    $("moreBtn").hidden=currentRows.length<=limit;$("moreBtn").textContent="Show "+Math.min(100,currentRows.length-limit)+" more rows";
  }
  function exportRows(button,rows){
    revoke();const url=URL.createObjectURL(new Blob([csv(rows)],{type:"text/csv;charset=utf-8"}));urls.push(url);button.href=url;button.download=downloadName(tool.file.name,"_analysis","csv");
  }
  $("accountSelect").addEventListener("change",showAccount);
  for(const id of ["search","labels","kinds","flagOnly"])$(id).addEventListener(id==="search"?"input":"change",()=>{limit=100;rebuild();});
  $("moreBtn").addEventListener("click",()=>{limit+=100;rebuild();});
  $("downloadBtn").addEventListener("click",()=>exportRows($("downloadBtn"),accounts.flatMap(a=>a.rows)));
  $("csvBtn").addEventListener("click",()=>exportRows($("csvBtn"),currentRows));
  $("clearNotes").addEventListener("click",()=>{if(!confirm("Clear all labels and notes from this statement?"))return;accounts.forEach(a=>a.rows.forEach(r=>{r.label="";r.note="";}));rebuild();});
}
