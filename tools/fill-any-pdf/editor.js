import { initTheme } from "../../assets/js/common.js";
import { openPdf, drawPdfPage } from "../../assets/js/pdfjs.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { stampMatrix } from "../pdf-sign/placement.js";

const clamp = (v,lo,hi) => Math.max(lo,Math.min(hi,v));
export const bounded = (mark,page) => {
  const w=clamp(mark.w,Math.min(8,page.width),page.width);
  const h=clamp(mark.h,Math.min(8,page.height),page.height);
  return {...mark,w,h,x:clamp(mark.x,0,page.width-w),y:clamp(mark.y,0,page.height-h)};
};
function picture(value,w,h) {
  const canvas=document.createElement("canvas");
  const scale=Math.min(4,Math.sqrt(2e6/(w*h)));
  canvas.width=Math.max(1,Math.ceil(w*scale)); canvas.height=Math.max(1,Math.ceil(h*scale));
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  ctx.fillStyle="#111"; ctx.textBaseline="middle";
  let size=canvas.height*.86;
  ctx.font=size+"px Arial, sans-serif";
  const measure=ctx.measureText(value).width;
  if (measure>canvas.width*.96) size*=canvas.width*.96/measure;
  ctx.font=size+"px Arial, sans-serif";
  ctx.fillText(value,canvas.width*.02, canvas.height*.52);
  return canvas;
}

export function startEditor(creator) {
  const $=id=>document.getElementById(id);
  initTheme(document.querySelector(".theme-toggle"));
  const sheet=$("sheet"), view=$("view"), editor=$("editor");
  let doc=null,page=1,info=null,items=[],selected=null,session=0,renderToken=0,inspection=null;
  const tool=createPdfFileTool({
    worker:creator?"./creator-worker.js":"../pdf-sign/sign-worker.js",
    password:{form:$("passwordBlock"),input:$("passwordInput"),button:$("unlockBtn")},
    onFile:load,
    onReset(){
      session++;renderToken++;
      doc?.loadingTask.destroy().catch(()=>{});
      doc=null;info=null;items=[];selected=null;editor.hidden=true;$("certNote").hidden=true;sheet.replaceChildren();
    },
    onBusy(on){editor.inert=on;}
  });
  async function load(){
    const token=session;
    const r=await tool.run({op:"inspect"},"Reading your PDF…");
    if(!r||token!==session)return;
    if(!r.ok){tool.fail(r);return;}
    inspection=r;
    if(r.xfa){tool.showMsg("error","This PDF uses XFA, which this tool cannot edit.");return;}
    if(r.certified){tool.hideMsg();$("certNote").hidden=false;return;}
    await open();
  }
  async function open(){
    const token=session;
    $("certNote").hidden=true;
    try{
      tool.showMsg("info","Opening the pages…",true);
      const opened=await openPdf(new Uint8Array(await tool.file.arrayBuffer()),tool.password);
      if(token!==session){opened.loadingTask.destroy().catch(()=>{});return;}
      doc=opened;
      $("pageCount").textContent="of "+doc.numPages;
      $("pageInput").max=doc.numPages;
      editor.hidden=false;
      tool.hideMsg();
      await showPage(1);
    }catch(e){if(token===session)tool.showMsg("error","Could not display this PDF.");}
  }
  function size(){
    if(!info)return;
    const width=Math.max(100,Math.min(840,view.clientWidth-44));
    sheet.style.width=width+"px";
    sheet.style.height=width*info.height/info.width+"px";
  }
  async function showPage(number){
    if(!doc)return;
    const token=++renderToken;page=clamp(Math.round(number)||1,1,doc.numPages);
    selected=null;info=null;sheet.replaceChildren();
    $("pageInput").value=page;$("prevBtn").disabled=page<=1;$("nextBtn").disabled=page>=doc.numPages;
    refresh();$("previewMsg").textContent="Loading page…";
    try{
      const p=await doc.getPage(page);
      if(token!==renderToken)return;
      const vp=p.getViewport({scale:1});
      info={width:vp.width,height:vp.height,transform:vp.transform,rotation:vp.rotation};
      size();
      const scale=Math.min(2.5,sheet.clientWidth*2/info.width,Math.sqrt(16e6/(info.width*info.height)),8192/info.width,8192/info.height);
      const canvas=await drawPdfPage(p,p.getViewport({scale}));
      p.cleanup();
      if(token!==renderToken){canvas.width=canvas.height=0;return;}
      canvas.className="sg-paper";sheet.replaceChildren(canvas);
      for(const m of items.filter(m=>m.page===page))sheet.append(makeMark(m));
      $("previewMsg").textContent="";refresh();
    }catch{if(token===renderToken){info=null;$("previewMsg").textContent="This page couldn't be drawn.";refresh();}}
  }
  function layout(m){
    if(!m.el||m.page!==page||!info)return;
    Object.assign(m.el.style,{left:m.x/info.width*100+"%",top:m.y/info.height*100+"%",width:m.w/info.width*100+"%",height:m.h/info.height*100+"%"});
    if(!creator){
      const canvas=picture(m.value,m.w,m.h);
      m.el.querySelector("img").src=canvas.toDataURL();
      canvas.width=canvas.height=0;
    }
  }
  function changed(m,delta){Object.assign(m,bounded({...m,...delta},info));layout(m);tool.clearResult();refresh();}
  function makeMark(m){
    const el=document.createElement("button");
    el.type="button";el.className="ff-placement"+(creator?"":" ff-overlay");el.setAttribute("aria-label",m.value+" on page "+m.page);
    if(creator)el.textContent=m.type==="checkbox"?"☐ "+m.value:m.value;
    else {const img=document.createElement("img");img.alt=m.value;img.draggable=false;el.append(img);}
    m.el=el;layout(m);
    let drag;
    el.addEventListener("pointerdown",e=>{
      if(e.button!==0)return;
      selected=m;refresh();
      const rect=sheet.getBoundingClientRect();
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,startX:m.x,startY:m.y,sx:info.width/rect.width,sy:info.height/rect.height};
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove",e=>{if(drag&&e.pointerId===drag.id)changed(m,{x:drag.startX+(e.clientX-drag.x)*drag.sx,y:drag.startY+(e.clientY-drag.y)*drag.sy});});
    el.addEventListener("pointerup",()=>{drag=null;});el.addEventListener("pointercancel",()=>{drag=null;});
    el.addEventListener("focus",()=>{selected=m;refresh();});
    el.addEventListener("keydown",e=>{
      const diff={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
      if(diff){e.preventDefault();changed(m,{x:m.x+diff[0]*(e.shiftKey?10:1),y:m.y+diff[1]*(e.shiftKey?10:1)});}
      else if(e.key==="Delete"){e.preventDefault();remove();}
    });
    return el;
  }
  function refresh(){
    for(const m of items)m.el?.classList.toggle("is-selected",m===selected);
    $("selection").hidden=!selected;
    if(selected&&info){$("widthInput").value=selected.w/info.width*100;$("heightInput").value=selected.h/info.height*100;}
    $("itemCount").textContent=items.length+" item"+(items.length===1?"":"s")+" across "+new Set(items.map(m=>m.page)).size+" page(s).";
    $("addBtn").disabled=!info;$("saveBtn").disabled=!items.length||!info;$("clearMarksBtn").disabled=!items.length;
  }
  function remove(){if(!selected)return;selected.el?.remove();items=items.filter(m=>m!==selected);selected=null;tool.clearResult();refresh();}
  $("addBtn").onclick=()=>{
    if(!info)return;
    const type=$("typeInput").value;
    let value=$("valueInput").value.trim();
    if(!creator&&type==="check")value="✓";
    if(!value){$("valueInput").focus();return;}
    if(creator&&(/[.\u0000-\u001f]/.test(value)||items.some(m=>m.value===value)||inspection?.names?.includes(value))){
      $("previewMsg").textContent="Choose a unique field name without periods or control characters.";return;
    }
    const w=type==="checkbox"||type==="check"?Math.min(28,info.width/4):info.width*.30;
    const h=type==="checkbox"||type==="check"?w:Math.min(25,info.height*.12);
    const m=bounded({page,type,value,x:(info.width-w)/2,y:(info.height-h)/2,w,h,required:$("requiredInput").checked,transform:info.transform,rotation:info.rotation},info);
    items.push(m);selected=m;sheet.append(makeMark(m));tool.clearResult();$("previewMsg").textContent="";refresh();
  };
  $("typeInput").onchange=()=>{
    const type=$("typeInput").value;
    if(!creator){$("valueInput").disabled=type==="check";$("valueInput").type=type==="date"?"date":"text";}
  };
  $("widthInput").oninput=()=>selected&&changed(selected,{w:info.width*Number($("widthInput").value)/100});
  $("heightInput").oninput=()=>selected&&changed(selected,{h:info.height*Number($("heightInput").value)/100});
  $("removeBtn").onclick=remove;
  $("clearMarksBtn").onclick=()=>{for(const m of items)m.el?.remove();items=[];selected=null;tool.clearResult();refresh();};
  $("prevBtn").onclick=()=>showPage(page-1);$("nextBtn").onclick=()=>showPage(page+1);
  $("pageInput").onchange=()=>showPage(Number($("pageInput").value));
  $("certBtn").onclick=open;
  new ResizeObserver(size).observe(view);
  $("saveBtn").onclick=async()=>{
    const token=session;
    const placements=items.map(m=>({page:m.page,matrix:stampMatrix(m.transform,m),rotation:m.rotation,type:m.type,name:m.value,required:m.required}));
    let payload={op:"create",fields:placements};
    if(!creator){
      const signatures=items.map(m=>{
        const c=picture(m.value,m.w,m.h),d=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
        const rgb=new Uint8Array(c.width*c.height*3),alpha=new Uint8Array(c.width*c.height);
        for(let i=0;i<alpha.length;i++){rgb.set(d.subarray(i*4,i*4+3),i*3);alpha[i]=d[i*4+3];}
        const result={kind:"image",width:c.width,height:c.height,rgb,alpha};
        c.width=c.height=0;
        return result;
      });
      payload={op:"sign",signatures,stamps:placements.map((p,i)=>({...p,sig:i}))};
    }
    const r=await tool.run(payload,"Saving your PDF…");
    if(!r||token!==session)return;
    if(!r.ok){tool.showMsg("error",r.message||"The PDF could not be saved safely.");return;}
    $("statMarks").textContent=items.length;
    $("resultNote").hidden=!r.covered?.length;
    $("resultNote").textContent=r.covered?.length?"Existing form fields or comments may cover marks on pages "+r.covered.join(", ")+".":"";
    tool.showResult(r.bytes,creator?"fillable":"filled");
  };
}
