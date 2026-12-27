export async function testPdfFormCreator({check,loadWorker,engine,buf,longPdf,formPdf,inspectPdf}) {
  const { bounded } = await import("../tools/fill-any-pdf/editor.js");
  const outside = bounded({x:99,y:99,w:1,h:1},{width:100,height:100});
  check("Placement remains inside page after minimum-size clamping", outside.x+outside.w<=100&&outside.y+outside.h<=100);
  const creator=loadWorker("tools/pdf-form-creator/creator-worker.js",engine);
  Object.assign(creator.ctx,{btoa,atob});
  const add=loadWorker("tools/pdf-password-adder/encrypt-worker.js",engine);
  const bytes=buf(await longPdf(2));
  const fields=[
    {name:"Full name",type:"text",required:true,page:1,matrix:[150,0,0,20,40,500],rotation:0},
    {name:"Consent",type:"checkbox",required:false,page:2,matrix:[20,0,0,20,40,400],rotation:0}
  ];
  const opened=await creator.run({op:"inspect",bytes});
  check("Creator opens regular PDF with two pages",opened.ok&&opened.pages===2,JSON.stringify(opened));
  const made=await creator.run({op:"create",bytes,fields});
  check("Creator saves and reopens text and checkbox fields",made.ok,JSON.stringify({message:made.message}));
  if(made.ok){
    const reread=await creator.run({op:"inspect",bytes:buf(made.bytes)});
    check("Creator reports real new field names on reopened output",reread.ok&&reread.names.includes("Full name")&&reread.names.includes("Consent"),JSON.stringify(reread));
    const duplicates=await creator.run({op:"create",bytes:buf(made.bytes),fields});
    check("Creator rejects conflicting field names",!duplicates.ok&&duplicates.message.includes("unique"));
  }
  const existing=await creator.run({op:"create",bytes:buf(await formPdf()),fields:[fields[0]]});
  check("Creator adds to pre-existing forms",existing.ok,existing.message);
  if(existing.ok){
    const after=await creator.run({op:"inspect",bytes:buf(existing.bytes)});
    check("Creator preserves existing field names",after.names.includes("name")&&after.names.includes("Full name"));
  }
  const locked=await add.run({bytes,password:"hello"});
  if(locked.ok){
    const lockedBytes=buf(locked.bytes);
    const failed=await creator.run({op:"inspect",bytes:lockedBytes});
    check("Creator requests password for encrypted file",failed.needsPassword);
    const saved=await creator.run({op:"create",bytes:lockedBytes,password:"hello",fields});
    check("Creator preserves encrypted input on save",saved.ok&&inspectPdf(await creator.qpdf(),new Uint8Array(saved.bytes),"hello")?.encrypted,saved.message);
  }
}
