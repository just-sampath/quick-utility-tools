importScripts("../../assets/js/qpdf.js","../../assets/js/pdf-json.js");

const dict=(o,v)=>{
  const result=pdfResolve(o,v);
  return result && typeof result==="object" && !Array.isArray(result)?result:{};
};
const arr=(o,v)=>{const a=pdfResolve(o,v);return Array.isArray(a)?a:[];};
const fixed=n=>String(Math.round(n*1000)/1000);
const names=objects=>Object.values(objects).map(e=>pdfText(e?.value?.["/T"])).filter(Boolean);
function read(q,pw,file) {
  const rc=qpdfExec(q,[...pw,"--json=2","--json-key=pages","--json-key=qpdf","--json-stream-data=none",file,"/job/doc.json"]);
  return pdfOk(rc)?pdfReadJson(q,"/job/doc.json"):null;
}
function rectOf([a,b,c,d,e,f]){
  const xs=[e,e+a,e+c,e+a+c],ys=[f,f+b,f+d,f+b+d];
  return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)].map(n=>Number(fixed(n)));
}
function formUpdate(json,fields){
  const [head,objects]=json.qpdf;
  const rootRef=objects.trailer?.value?.["/Root"];
  if(!rootRef)throw new Error("No PDF catalog");
  const rootObj=dict(objects,rootRef),old=dict(objects,rootObj["/AcroForm"]);
  if(old["/XFA"])throw new Error("XFA forms are not supported.");
  const used=new Set(names(objects)),out={},added=[];
  let id=head.maxobjectid;
  const set=(ref,value)=>{out["obj:"+ref]={value};};
  const add=value=>{const ref=(++id)+" 0 R";set(ref,value);return ref;};
  const stream=(value,ops)=>{
    const ref=(++id)+" 0 R";out["obj:"+ref]={stream:{dict:value,data:btoa(ops)}};return ref;
  };
  const resources={...dict(objects,old["/DR"])};
  const fonts={...dict(objects,resources["/Font"])};
  let n=1;while("/QutHelv"+n in fonts)n++;
  const fontName="/QutHelv"+n;
  fonts[fontName]=add({"/Type":"/Font","/Subtype":"/Type1","/BaseFont":"/Helvetica","/Encoding":"/WinAnsiEncoding"});
  resources["/Font"]=fonts;
  const da="u:"+fontName+" 0 Tf 0 g";
  const byPage=new Map();
  for(const f of fields){
    if(!f||!Number.isInteger(f.page)||!json.pages[f.page-1]||!Array.isArray(f.matrix)||f.matrix.length!==6||!f.matrix.every(Number.isFinite))throw new Error("Invalid field position");
    if(typeof f.name!=="string"||!f.name.trim()||f.name.length>80||/[.\x00-\x1f]/.test(f.name)||used.has(f.name))throw new Error("Field names must be unique.");
    if(!["text","checkbox"].includes(f.type))throw new Error("Unknown field type");
    used.add(f.name);
    const ref=json.pages[f.page-1].object,rect=rectOf(f.matrix),w=rect[2]-rect[0],h=rect[3]-rect[1];
    if(w<=0||h<=0)throw new Error("Invalid field size");
    const rotation=[0,90,180,270].includes(f.rotation)?f.rotation:0;
    const apDict={"/Type":"/XObject","/Subtype":"/Form","/BBox":[0,0,w,h],"/Resources":{}};
    const border=`q 0.15 0.25 0.45 RG 0.95 0.97 1 rg 0.7 w 0.35 0.35 ${fixed(Math.max(0,w-.7))} ${fixed(Math.max(0,h-.7))} re B Q\n`;
    const empty=stream(apDict,border);
    const widget={"/Type":"/Annot","/Subtype":"/Widget","/FT":f.type==="checkbox"?"/Btn":"/Tx","/T":"u:"+f.name,"/P":ref,"/Rect":rect,"/F":4,"/Ff":f.required?2:0,"/BS":{"/W":.7,"/S":"/S"},"/MK":{"/BC":[.15,.25,.45],"/BG":[.95,.97,1],"/R":rotation}};
    if(f.type==="checkbox"){
      const check=border+`q 0 g ${fixed(Math.min(w,h)*.10)} w ${fixed(w*.20)} ${fixed(h*.48)} m ${fixed(w*.40)} ${fixed(h*.25)} l ${fixed(w*.82)} ${fixed(h*.76)} l S Q\n`;
      widget["/V"]="/Off";widget["/AS"]="/Off";widget["/AP"]={"/N":{"/Off":empty,"/Yes":stream(apDict,check)}};
    }else{
      widget["/V"]="u:";widget["/DA"]=da;widget["/AP"]={"/N":empty};
    }
    const widgetRef=add(widget);added.push(widgetRef);
    if(!byPage.has(ref))byPage.set(ref,[]);
    byPage.get(ref).push(widgetRef);
  }
  for(const [ref,refs] of byPage){
    const page=dict(objects,ref);set(ref,{...page,"/Annots":[...arr(objects,page["/Annots"]),...refs]});
  }
  const form={...old,"/Fields":[...arr(objects,old["/Fields"]),...added],"/DR":resources,"/DA":old["/DA"]||da};
  const formRef=typeof rootObj["/AcroForm"]==="string"&&PDF_REF.test(rootObj["/AcroForm"])?rootObj["/AcroForm"]:add(form);
  set(formRef,form);set(rootRef,{...rootObj,"/AcroForm":formRef});
  return {qpdf:[head,out]};
}

self.onmessage=async e=>{
  const {id,op,password,fields}=e.data,pw=password?["--password="+password]:[];
  let q;
  try{
    const input=await qpdfInput(e.data);
    q=await loadQpdf();qpdfClearJob(q);q.FS.writeFile("/job/source.pdf",input);
    const code=qpdfExec(q,[...pw,"--object-streams=disable","/job/source.pdf","/job/in.pdf"]);
    const json=pdfOk(code)?read(q,pw,"/job/in.pdf"):null;
    if(!json){const problem=qpdfPasswordProblem();self.postMessage({id,ok:false,needsPassword:!password&&problem,wrongPassword:!!password&&problem});return;}
    const objects=json.qpdf[1],root=dict(objects,objects.trailer.value["/Root"]);
    if(op==="inspect"){
      self.postMessage({id,ok:true,pages:json.pages.length,certified:pdfIsSigned(objects),xfa:!!dict(objects,root["/AcroForm"])["/XFA"],names:names(objects)});return;
    }
    if(op!=="create"||!Array.isArray(fields)||!fields.length)throw new Error("No fields to save.");
    const update=formUpdate(json,fields);
    q.FS.writeFile("/job/update.json",new TextEncoder().encode(JSON.stringify(update)));
    if(!pdfOk(qpdfExec(q,[...pw,"--update-from-json=/job/update.json","/job/in.pdf","/job/out.pdf"])))throw new Error("PDF could not be saved.");
    const checked=read(q,pw,"/job/out.pdf");
    if(!checked)throw new Error("Saved PDF could not be read back.");
    const savedObjects=checked.qpdf[1],savedRoot=dict(savedObjects,savedObjects.trailer.value["/Root"]);
    const actual=arr(savedObjects,dict(savedObjects,savedRoot["/AcroForm"])["/Fields"]);
    for(const field of fields){
      const matching=actual.filter(ref=>{
        const w=dict(savedObjects,ref);
        return pdfText(w["/T"])===field.name&&w["/Subtype"]==="/Widget"&&w["/FT"]===(field.type==="text"?"/Tx":"/Btn")&&!!w["/AP"]&&checked.pages[field.page-1]&&arr(savedObjects,dict(savedObjects,checked.pages[field.page-1].object)["/Annots"]).includes(ref);
      });
      if(matching.length!==1)throw new Error("Could not verify new field "+field.name);
    }
    const bytes=q.FS.readFile("/job/out.pdf");self.postMessage({id,ok:true,bytes},[bytes.buffer]);
  }catch(err){self.postMessage({id,ok:false,message:String(err?.message||err)});}
  finally{if(q)qpdfClearJob(q);}
};
