// Reuse the existing integrity-checked, locally executing English OCR engine.
// No statement bytes are sent to the engine CDN; only its static assets load.
import { FILES, tesseractFiles, tesseractCore, languageData, missingFiles, downloadFiles, readSaved, savedUrl } from "../extract-text/engines.js";
import { cardLines } from "./issuer-layouts.js";
import { parseDate, parseMoney } from "../bank-statement/statement.js";

function canvas(w,h){
  const c=document.createElement("canvas");c.width=w;c.height=h;return c;
}
function crop(source,x0,y0,x1,y1,{contrast=false}={}){
  const x=Math.max(0,Math.floor(x0)),y=Math.max(0,Math.floor(y0)),w=Math.min(source.width,Math.ceil(x1))-x,h=Math.min(source.height,Math.ceil(y1))-y;
  if(w<=0||h<=0)throw new Error("empty OCR crop");
  const c=canvas(w+16,h+16),ctx=c.getContext("2d",{willReadFrequently:contrast});
  ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);
  ctx.drawImage(source,x,y,w,h,8,8,w,h);
  if(contrast){
    // The HDFC white-on-blue summary boxes are inverted into dark on white.
    const im=ctx.getImageData(8,8,w,h);
    for(let j=0;j<im.data.length;j+=4){
      const light=(im.data[j]+im.data[j+1]+im.data[j+2])/3>150;
      im.data[j]=im.data[j+1]=im.data[j+2]=light?0:255;
    }
    ctx.putImageData(im,8,8);
  }
  return c;
}
function wordsFrom(data,scale){
  const words=[];
  for(const b of data.blocks||[])for(const p of b.paragraphs||[])for(const l of p.lines||[])for(const w of l.words||[]){
    const {x0,y0,x1,y1}=w.bbox;
    if(w.text.trim())words.push({t:w.text.trim(),x0:x0/scale,x1:x1/scale,y:y1/scale,h:(y1-y0)/scale,confidence:w.confidence});
  }
  return words;
}
function amountCandidate(text){
  const m=/^\s*([+\-−])?\s*(?:₹|%|=|@|€|Rs\.?|INR)?\s*([\d,]+\.\d{2})\s*$/.exec(text.trim());
  if(!m)return null;
  const p=parseMoney(m[2]);
  return p&&Number.isSafeInteger(p.paise)?{paise:p.paise,sign:m[1]||""}:null;
}
async function createRecognizer(progress){
  const files=tesseractFiles(["eng"]),missing=await missingFiles(files);
  if(missing.length)await downloadFiles(missing,(done,total)=>progress("Preparing local OCR engine ("+Math.round(done/total*100)+"%)…"));
  const urls=[await savedUrl(FILES.tessLib),await savedUrl(tesseractCore()),await savedUrl(FILES.tessWorker)];
  let worker;
  try{
    const lib=(await import(urls[0])).default;
    const workerPath=new URL("../extract-text/ocr-worker.js#"+new URLSearchParams({core:urls[1],worker:urls[2]}),import.meta.url).href;
    worker=await lib.createWorker([{code:"eng",data:await readSaved(languageData("eng"))}],1,{workerPath,workerBlobURL:false,corePath:urls[1],cacheMethod:"none",gzip:true});
    return worker;
  }finally{urls.forEach(u=>URL.revokeObjectURL(u));}
}

async function readRegion(source,worker,scale,box,mode="6",contrast=false){
  const [x,y,r,b]=[box[0]*source.width,box[1]*source.height,box[2]*source.width,box[3]*source.height];
  const c=crop(source,x,y,r,b,{contrast});
  try{
    await worker.setParameters({tessedit_pageseg_mode:mode,tessedit_char_whitelist:""});
    const {data}=await worker.recognize(c,{}, {text:true,blocks:true});
    return wordsFrom(data,scale).map(w=>({...w,x0:w.x0+(Math.floor(x)-8)/scale,x1:w.x1+(Math.floor(x)-8)/scale,y:w.y+(Math.floor(y)-8)/scale}));
  }finally{c.width=c.height=0;}
}
async function scapiaSummary(source,worker){
  const w=source.width,h=source.height;
  const cells={"previous balance":[.64,.177,.738,.196],"total credits":[.64,.201,.738,.221],"total debits":[.64,.225,.738,.244],"cash withdrawal":[.64,.249,.738,.268],"fees and interest":[.64,.272,.738,.292],"amount due":[.64,.309,.738,.331],"minimum due":[.15,.169,.275,.19]};
  const out={};
  for(const [k,b] of Object.entries(cells)){
    const c=crop(source,b[0]*w,b[1]*h,b[2]*w,b[3]*h);
    await worker.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:""});
    const prefix=["total credits","total debits","cash withdrawal","fees and interest"].includes(k)?2:1;
    const digits=removeCurrencyGlyph(c,prefix);
    if(!digits)continue;
    await worker.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:"0123456789,."});
    const {data}=await worker.recognize(digits);
    await worker.setParameters({tessedit_char_whitelist:""});
    const v=amountCandidate(data.text);
    if(v)out[k]=v.paise;
  }
  return out;
}
function removeCurrencyGlyph(c,prefix=1){
  const ctx=c.getContext("2d",{willReadFrequently:true}),{width:w,height:h}=c;
  const pixels=ctx.getImageData(0,0,w,h).data,cols=Array(w).fill(0);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const j=(y*w+x)*4;if(Math.min(pixels[j],pixels[j+1],pixels[j+2])<205&&Math.max(pixels[j],pixels[j+1],pixels[j+2])<250)cols[x]++;}
  const runs=[];let a=-1;
  for(let x=0;x<=w;x++){if(cols[x]>0&&a<0)a=x;if((x===w||!cols[x])&&a>=0){runs.push([a,x]);a=-1;}}
  if(runs.length<prefix+3||runs[prefix][0]-runs[prefix-1][1]<1)return null;
  return crop(c,runs[prefix][0]-1,0,w,h);
}
async function hdfcSummary(source,worker){
  const w=source.width,h=source.height;
  // Template signature is checked before this reader runs. Individual labelled
  // cells are read separately, including the printed amount due (not inferred).
  const boxes={
    "previous balance":[.066,.282,.205,.305],
    "total credits":[.245,.282,.38,.305],
    "total debits":[.416,.282,.547,.305],
    "finance charges":[.60,.282,.69,.305],
    "amount due":[.744,.278,.936,.304],
    "minimum due":[.744,.338,.847,.358]
  };
  const out={};
  const labels=await readRegion(source,worker,1,[.045,.245,.96,.277],"6",true);
  const sig=labels.map(w=>w.t).join(" ");
  if(!/previous/i.test(sig)||!/payments/i.test(sig)||!/purchases/i.test(sig)||!/finance/i.test(sig))return out;
  for(const [key,b] of Object.entries(boxes)){
    const c=crop(source,b[0]*w,b[1]*h,b[2]*w,b[3]*h,{contrast:true});
    const digits=removeCurrencyGlyph(c);
    if(!digits)continue;
    await worker.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:"0123456789,."});
    const {data}=await worker.recognize(digits);
    await worker.setParameters({tessedit_char_whitelist:""});
    const v=amountCandidate(data.text);
    if(v)out[key]=v.paise;
  }
  return out;
}
// For a right-aligned HDFC amount cell, remove the separate rupee/plus glyph
// by its pixel gap, not by deleting a leading digit from recognized text.
function amountDigits(source,x0,y0,x1,y1){
  const c=crop(source,x0,y0,x1,y1),ctx=c.getContext("2d",{willReadFrequently:true});
  const {width:w,height:h}=c,im=ctx.getImageData(0,0,w,h),cols=Array(w).fill(0);
  let green=0;
  for(let y=8;y<h-8;y++)for(let x=8;x<w-8;x++){
    const j=(y*w+x)*4,[r,g,b]=[im.data[j],im.data[j+1],im.data[j+2]];
    if(g>r+35&&g>b+25)green++;
    if(Math.min(r,g,b)<145&&Math.max(r,g,b)<248)cols[x]++;
  }
  const runs=[];let a=-1;
  for(let x=0;x<=w;x++){
    if(cols[x]>0&&a<0)a=x;
    if((x===w||!cols[x])&&a>=0){runs.push([a,x]);a=-1;}
  }
  // The numeric run has tight inter-character spacing. HDFC has a space
  // after the currency symbol. Require that separation, otherwise abstain.
  const start=green>10?2:1;
  if(runs.length<start+3||runs[start][0]-runs[start-1][1]<1)return null;
  const num=crop(c,runs[start][0]-1,4,w-5,h-4);
  return {num,green:green>10};
}
async function refineScapiaAmounts(source,page,worker,scale){
  const ls=cardLines(page);
  for(const l of ls){
    const date=l.words.find(w=>w.x0>=page.width*.11&&w.x0<page.width*.22&&parseDate(w.t));
    if(!date)continue;
    // A colored/refund row can be segmented as separate lines by OCR. Read
    // the merchant cell independently if the aligned row has no description.
    if(!l.words.some(w=>w.x0>=page.width*.28&&w.x0<page.width*.60&&/[\p{L}\p{N}]/u.test(w.t))){
      const words=await readRegion(source,worker,scale,[.28,(date.y-date.h*1.4)/page.height,.60,(date.y+date.h*.45)/page.height],"7");
      const desc=words.map(w=>w.t).join(" ").trim();
      if(desc)page.words.push({t:desc,x0:page.width*.30,x1:page.width*.59,y:date.y,h:date.h});
    }
    const cell=amountDigits(source,page.width*.69*scale,(date.y-date.h*1.25)*scale,page.width*.82*scale,(date.y+date.h*.35)*scale);
    if(!cell)continue;
    try{
      await worker.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:"0123456789,."});
      const {data}=await worker.recognize(cell.num);
      const v=amountCandidate(data.text);
      if(!v)continue;
      page.words=page.words.filter(w=>!(Math.abs(w.y-date.y)<=Math.max(3,date.h*.7)&&w.x0>=page.width*.69&&w.x0<page.width*.82));
      page.words.push({t:(cell.green?"+":"")+(v.paise/100).toFixed(2),x0:page.width*.74,x1:page.width*.81,y:date.y,h:date.h,confidence:data.confidence});
    }finally{await worker.setParameters({tessedit_char_whitelist:""});cell.num.width=cell.num.height=0;}
  }
}
async function refineHdfcAmounts(source,page,worker,scale){
  const ls=cardLines(page),header=ls.find(l=>/date.*transaction description.*rewards.*amount/i.test(l.text));
  if(!header)return;
  const xa=header.words.find(w=>/^amount$/i.test(w.t))?.x0,
    xp=header.words.find(w=>/^pi$/i.test(w.t))?.x0||page.width*.98,
    xd=header.words.find(w=>/^transaction$/i.test(w.t))?.x0;
  if(!Number.isFinite(xa)||!Number.isFinite(xd))return;
  const dates=ls.filter(l=>l.y>header.y&&parseDate(l.words.filter(w=>w.x0>=header.words[0].x0-page.width*.008&&w.x0<xd).map(w=>w.t).join(" ")));
  for(const l of dates){
    const cell=amountDigits(source,(xa-page.width*.075)*scale,(l.y-l.h*1.15)*scale,(xp-page.width*.003)*scale,(l.y+l.h*.3)*scale);
    if(!cell)continue;
    await worker.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:"0123456789,."});
    const {data}=await worker.recognize(cell.num);
    const v=amountCandidate(data.text);
    await worker.setParameters({tessedit_char_whitelist:""});
    if(!v)continue;
    page.words=page.words.filter(w=>!(Math.abs(w.y-l.y)<=Math.max(2,Math.min(l.h,w.h)*.45)&&w.x0>=xa-page.width*.075&&w.x0<xp-page.width*.003));
    page.words.push({t:(cell.green?"+":"")+(v.paise/100).toFixed(2),x0:xa,x1:xp-2,y:l.y,h:l.h,confidence:data.confidence});
  }
}
export async function scanCardPages(doc,pages,progress,cancelled){
  let worker;
  try{
    worker=await createRecognizer(progress);
    for(let i=0;i<pages.length;i++){
      if(cancelled())throw new Error("cancelled");
      if(pages[i].words.length)continue;
      progress("Reading scanned page "+(i+1)+" of "+pages.length+" locally…");
      const pdf=await doc.getPage(i+1),initial=pdf.getViewport({scale:1});
      const scale=Math.min(3.5,Math.sqrt(8e6/(initial.width*initial.height)));
      const v=pdf.getViewport({scale}),c=canvas(Math.ceil(v.width),Math.ceil(v.height));
      try{
        await pdf.render({canvas:c,canvasContext:c.getContext("2d",{willReadFrequently:true}),viewport:v}).promise;
        await worker.setParameters({tessedit_pageseg_mode:"11",tessedit_char_whitelist:""});
        const {data}=await worker.recognize(c,{}, {text:true,blocks:true});
        const page={width:initial.width,height:initial.height,words:wordsFrom(data,scale),ocr:true};
        pages[i]=page;
        const lines=cardLines(page);
        const scapia=lines.some(l=>/scapia/i.test(l.text)) && (lines.some(l=>/federal bank|account summary/i.test(l.text))||pages[0]?.scapia);
        if(scapia){
          page.scapia=true;
          if(i===0 && lines.some(l=>/account summary/i.test(l.text)))page.summary=await scapiaSummary(c,worker);
          if(lines.some(l=>/your transactions/i.test(l.text))){
            const words=await readRegion(c,worker,scale,[.04,.14,.96,.80]);
            // Keep the layout crop only, which excludes the name/banner and
            // provides aligned transaction rows instead of scattered OCR.
            page.words=words;
            await refineScapiaAmounts(c,page,worker,scale);
          }
        }
        const hdfc=lines.some(l=>/hdfc bank|upi rupay credit card statement/i.test(l.text))||pages[0]?.hdfc;
        if(hdfc){
          page.hdfc=true;
          if(i===0)page.summary=await hdfcSummary(c,worker);
          await refineHdfcAmounts(c,page,worker,scale);
        }
      }finally{c.width=c.height=0;pdf.cleanup();}
    }
    return pages;
  }finally{await worker?.terminate().catch(()=>{});}
}
