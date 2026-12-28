import assert from "node:assert/strict";
import { maskPixels, outputDimensions, paintMasks, isStaticPng } from "../tools/image-redaction/geometry.js";
import { tipText } from "../tools/image-redaction/messages.js";
import { PAD, rectangle, startWhole, zoomLimits, onScreen, moved, stretched } from "../core/redaction/view.js";

assert.deepEqual(maskPixels(rectangle(.92,.71,.12,.22),10,10),{x:1,y:2,w:9,h:6});
assert.deepEqual(maskPixels(rectangle(-.1,-.2,.81,2),10,10),{x:0,y:0,w:9,h:10});
assert.equal(rectangle(.2,.1,.2,.5),null);
assert.equal(rectangle(NaN,.1,.2,.5),null);
assert.equal(rectangle(1.1,.1,1.2,.5),null);
for (const [width,height] of [[4000,3000],[4619,3463],[1080,12000],[7,3],[1,1]]) {
  for (let i=0;i<400;i++) {
    const x=i*7919%width, y=i*104729%height;
    const w=1+i*31%(width-x), h=1+i*17%(height-y);
    assert.deepEqual(maskPixels(rectangle(x/width,y/height,(x+w)/width,(y+h)/height),width,height),{x,y,w,h},"typed pixels come back unchanged");
    const step=Math.min(5,width-x-w);
    const shifted=moved(rectangle(x/width,y/height,(x+w)/width,(y+h)/height),step/width,0);
    assert.deepEqual(maskPixels(shifted,width,height),{x:x+step,y,w,h},"a mask moved by whole pixels keeps its size");
    const loose={x:i/401*.7,y:i%13/19,right:i/401*.7+.013,bottom:i%13/19+.21};
    const p=maskPixels(loose,width,height);
    assert.ok(p.x<=loose.x*width+1e-6 && p.y<=loose.y*height+1e-6 && p.x+p.w>=loose.right*width-1e-6 && p.y+p.h>=loose.bottom*height-1e-6,"every pixel the mask touches is covered");
    assert.ok(p.w>=1 && p.h>=1);
  }
}
assert.equal(moved({x:.1,y:.1,right:.2,bottom:.2,color:"white"},.1,.1).color,"white");
assert.equal(stretched({x:.1,y:.1,right:.2,bottom:.2,color:"white"},1,.1,.1).color,"white");

for (const box of [{width:348,height:484},{width:760,height:640},{width:859,height:250}]) {
  for (const photo of [{width:3000,height:4000},{width:4000,height:3000},{width:1440,height:3120},{width:300,height:200}]) {
    const view=startWhole(photo,box);
    assert.equal(view.scale,zoomLimits(photo,box)[0]);
    const all=onScreen(view,photo,{x:0,y:0,right:1,bottom:1});
    assert.ok(all.x>=PAD-.01 && all.y>=PAD-.01 && all.right<=box.width-PAD+.01 && all.bottom<=box.height-PAD+.01,"the whole photo shows at first");
  }
  const long=startWhole({width:1080,height:12000},box);
  assert.ok(Math.abs(1080*long.scale-(box.width-2*PAD))<.01 && long.y===PAD,"a long screenshot starts at its top, as wide as the screen");
}
assert.ok(/Choose Draw/.test(tipText({mode:"move",coarse:true})) && /Two fingers/.test(tipText({mode:"draw",coarse:true})) && /Ctrl/.test(tipText({mode:"draw",coarse:false})));
assert.ok(!/Delete/.test(tipText({mode:"draw",coarse:true,selected:true})) && /Delete/.test(tipText({mode:"draw",coarse:false,selected:true})));

assert.deepEqual(outputDimensions(4000,4000),{width:4000,height:4000});
const big=outputDimensions(40000,20000);
assert(big.width*big.height<=16000000 && big.width<=16384);
let calls=[];
const ctx={save(){calls.push("save")},restore(){calls.push("restore")},fillRect(...args){calls.push([this.fillStyle,...args])}};
paintMasks(ctx,[{x:1,y:2,w:3,h:4,color:"white"},{x:4,y:5,w:2,h:1,color:"untrusted"}]);
assert.deepEqual(calls,["save",["#fff",1,2,3,4],["#000",4,5,2,1],"restore"]);
assert.equal(ctx.globalAlpha,1); assert.equal(ctx.globalCompositeOperation,"source-over");
const chunk = (type, length=0) => {
  const b = Buffer.alloc(12+length);
  b.writeUInt32BE(length);
  b.write(type,4);
  return b;
};
const signature=Buffer.from([137,80,78,71,13,10,26,10]);
const image=(...chunks) => new Blob([signature,...chunks]);
assert.equal(await isStaticPng(image(chunk("IHDR",13),chunk("IDAT",3),chunk("IEND"))),true);
assert.equal(await isStaticPng(image(chunk("IHDR",13),chunk("iTXt",100000),chunk("acTL",8),chunk("IDAT",3),chunk("IEND"))),false);
assert.equal(await isStaticPng(image(chunk("IHDR",13),chunk("IDAT",3))),false);
console.log("Image redaction geometry, first view, opaque painting and PNG animation rejection passed.");
