import { initTheme, createStatus, formatBytes, downloadName, bindDropzone } from "../../assets/js/common.js";
import { sniffFile } from "../../assets/js/codecs.js";
import { stripMetadata } from "../../assets/js/image-metadata.js";
import { rectangle, outputDimensions, paintMasks, isStaticPng } from "./geometry.js";

initTheme(document.querySelector(".theme-toggle"));
const $ = id => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d");
const { showMsg, hideMsg } = createStatus($("msg"));
let image = null, file = null, size = null, masks = [], drag = null, version = 0, url = null;
const controls = ["maskX","maskY","maskW","maskH"].map($);

function staleResult() {
  version++;
  if (url) URL.revokeObjectURL(url);
  url = null;
  $("downloadBtn").removeAttribute("href");
  $("result").hidden = true;
}

function render() {
  if (!image) return;
  ctx.setTransform(1,0,0,1,0,0);
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  ctx.setTransform(canvas.width / size.width,0,0,canvas.height / size.height,0,0);
  const pending = drag && rectangle(drag.start,drag.end,size.width,size.height);
  paintMasks(ctx,pending ? [...masks,{...pending,color:drag.color}] : masks);
  ctx.setTransform(1,0,0,1,0,0);
  $("maskCount").textContent = masks.length + (masks.length === 1 ? " mask" : " masks") + " added";
  $("undoBtn").disabled = $("clearBtn").disabled = $("saveBtn").disabled = !masks.length;
}
function reset() {
  staleResult();
  if (image) image.close();
  image = file = size = drag = null;
  masks = [];
  canvas.width = canvas.height = 1;
  $("stage").hidden = $("options").hidden = true;
  $("dropzone").hidden = false;
  hideMsg();
}
async function open(files) {
  if (!files.length) return;
  reset();
  const token = version;
  const candidate = files[0];
  showMsg("info","Opening image…",true);
  let decoded;
  try {
    const info = await sniffFile(candidate);
    if (!["jpeg","png","webp"].includes(info.kind) || info.animated || (info.kind === "png" && !await isStaticPng(candidate))) throw new Error("Choose a static JPG, PNG or WebP image.");
    decoded = await createImageBitmap(candidate, { imageOrientation: "from-image" });
    if (version !== token) { decoded.close(); return; }
    const original = { width:decoded.width,height:decoded.height };
    size = outputDimensions(decoded.width,decoded.height);
    if (size.width !== decoded.width || size.height !== decoded.height) {
      const resized = await createImageBitmap(decoded,{resizeWidth:size.width,resizeHeight:size.height,resizeQuality:"high"});
      decoded.close(); decoded = resized;
    }
    if (version !== token) { decoded.close(); return; }
    image = decoded; file = candidate;
    const scale = Math.min(1,1100 / Math.max(size.width,size.height));
    canvas.width = Math.max(1,Math.round(size.width*scale));
    canvas.height = Math.max(1,Math.round(size.height*scale));
    controls.forEach((el,i) => { el.value = i < 2 ? "0" : "1"; el.max = String(i % 2 ? size.height : size.width); });
    $("imageName").textContent = file.name;
    $("dims").textContent = size.width + " × " + size.height + " px (output dimensions)";
    $("dropzone").hidden = true;
    $("stage").hidden = $("options").hidden = false;
    render();
    if (original.width !== size.width || original.height !== size.height) showMsg("info","Image scaled down to fit the browser's canvas limits. Coordinates refer to the smaller image.");
    else hideMsg();
  } catch (err) {
    if (decoded && image !== decoded) decoded.close();
    if (version === token) showMsg("error",err.message || "Couldn't open this image.");
  }
}
function point(e) {
  const box = canvas.getBoundingClientRect();
  return { x:Math.min(size.width,Math.max(0,(e.clientX-box.left)*size.width/box.width)),
    y:Math.min(size.height,Math.max(0,(e.clientY-box.top)*size.height/box.height)) };
}
function add(mask,color) {
  if (!mask) return;
  masks.push({...mask,color});
  staleResult();
  render();
}
canvas.addEventListener("pointerdown",e => {
  if (!image || drag || e.button !== 0) return;
  const p = point(e);
  drag = { id:e.pointerId,start:p,end:p,color:$("color").value };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove",e => {
  if (drag?.id !== e.pointerId) return;
  drag.end = point(e);
  render();
});
canvas.addEventListener("pointerup",e => {
  if (drag?.id !== e.pointerId) return;
  const {start,color}=drag; const end=point(e); drag=null;
  add(rectangle(start,end,size.width,size.height),color); render();
});
for (const event of ["pointercancel","lostpointercapture"]) canvas.addEventListener(event,e => {
  if (drag?.id === e.pointerId) { drag=null; render(); }
});
$("addBtn").addEventListener("click",() => {
  if (!size) return;
  const [x,y,w,h]=controls.map(e=>e.valueAsNumber);
  if (![x,y,w,h].every(Number.isInteger) || x<0 || y<0 || w<1 || h<1 || x+w>size.width || y+h>size.height) {
    showMsg("error","Enter whole pixel values for a rectangle within the image."); return;
  }
  hideMsg();
  add(rectangle({x,y},{x:x+w,y:y+h},size.width,size.height),$("color").value);
});
$("undoBtn").addEventListener("click",()=>{ masks.pop(); staleResult(); render(); });
$("clearBtn").addEventListener("click",()=>{ masks=[]; staleResult(); render(); });
$("newBtn").addEventListener("click",()=>{ reset(); $("fileInput").click(); });
bindDropzone($("dropzone"),$("fileInput"),open);

$("saveBtn").addEventListener("click",async () => {
  if (!image || !masks.length) return;
  staleResult();
  const token=version, input=file, {width,height}=size;
  const output=document.createElement("canvas");
  output.width=width; output.height=height;
  $("saveBtn").disabled=true;
  showMsg("info","Creating a fresh PNG…",true);
  try {
    const g=output.getContext("2d");
    if (!g) throw new Error("Canvas is unavailable.");
    g.drawImage(image,0,0,width,height);
    paintMasks(g,masks);
    const blob=await new Promise((resolve,reject)=>output.toBlob(b=>b&&b.type==="image/png"?resolve(b):reject(new Error("Couldn't encode the PNG.")),"image/png"));
    const clean=stripMetadata(new Uint8Array(await blob.arrayBuffer()),{keepOrientation:false,removeIcc:true});
    if (!clean.ok) throw new Error("Couldn't verify the PNG metadata removal.");
    if (token!==version) return;
    const safe=new Blob([clean.bytes],{type:"image/png"});
    url=URL.createObjectURL(safe);
    $("downloadBtn").href=url;
    $("downloadBtn").download=downloadName(input.name,"_redacted","png");
    $("statBefore").textContent=formatBytes(input.size);
    $("statAfter").textContent=formatBytes(safe.size);
    $("resultNote").textContent=width+" × "+height+" px. "+(safe.size>input.size?"The new PNG is larger than the input. ":"")+"Inspect the downloaded copy before sharing.";
    $("result").hidden=false;
    hideMsg();
  } catch(err) { if (token===version) showMsg("error",err.message || "Couldn't save this image."); }
  finally { output.width=output.height=1; if(token===version) render(); }
});
