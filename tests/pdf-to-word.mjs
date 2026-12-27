import assert from "node:assert/strict";
import { textLines, xmlText, buildDocx } from "../tools/pdf-to-word/docx.js";
import { crc32 } from "../assets/js/zip.js";

const item = (str, x, y, width, hasEOL = false) => ({ str, transform: [10,0,0,10,x,y], width, height: 10, hasEOL });
assert.deepEqual(textLines({ items: [item("Hello", 10, 50, 25), item("world", 40, 50, 25, true), item("Next & <line>", 10, 38, 50), item("page", 10, 24, 25)] }), ["Hello world", "Next & <line>", "page"]);
assert.deepEqual(textLines({ items: [{ str: "Telugu తెలుగు", hasEOL: true }, { type: "beginMarkedContent" }] }), ["Telugu తెలుగు"]);
assert.deepEqual(textLines({ items: [{str: "  "}] }), []);
assert.equal(xmlText("₹ & <tag> 😀\u0000\u000b\uD800"), "₹ &amp; &lt;tag&gt; 😀");

function parts(buffer) {
  const bytes = new Uint8Array(buffer);
  const v = new DataView(buffer);
  const decoded = new TextDecoder();
  const entries = new Map();
  let at = 0;
  while (v.getUint32(at, true) === 0x04034b50) {
    const size = v.getUint32(at + 18, true);
    const nameLength = v.getUint16(at + 26, true);
    const extraLength = v.getUint16(at + 28, true);
    const name = decoded.decode(bytes.slice(at + 30, at + 30 + nameLength));
    const start = at + 30 + nameLength + extraLength;
    const data = bytes.slice(start, start + size);
    assert.equal(crc32(data), v.getUint32(at + 14, true), name);
    entries.set(name, data);
    at = start + size;
  }
  assert.equal(v.getUint32(at, true), 0x02014b50);
  return entries;
}

const picture = new Uint8Array([255,216,255,217]);
const blob = await buildDocx([
  { number: 1, lines: ["One & <two>", "తెలుగు 😀"] },
  { number: 3, lines: [] },
  { number: 2, image: new Blob([picture], { type: "image/jpeg" }), width: 200, height: 150 }
]);
assert.equal(blob.type, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
const zip = parts(await blob.arrayBuffer());
assert.deepEqual([...zip.keys()].sort(), ["[Content_Types].xml","_rels/.rels","word/_rels/document.xml.rels","word/document.xml","word/media/page1.jpg"].sort());
assert.deepEqual(zip.get("word/media/page1.jpg"), picture);
const document = new TextDecoder().decode(zip.get("word/document.xml"));
assert.match(document, /One &amp; &lt;two&gt;/);
assert.match(document, /తెలుగు 😀/);
assert.match(document, /PDF page 3: No extractable text/);
assert.equal((document.match(/w:type="page"/g) || []).length, 2);
assert.match(document, /r:embed="rId1"/);
assert.match(new TextDecoder().decode(zip.get("word/_rels/document.xml.rels")), /Target="media\/page1.jpg"/);
assert.match(new TextDecoder().decode(zip.get("[Content_Types].xml")), /wordprocessingml.document.main\+xml/);
await assert.rejects(buildDocx([]));
console.log("PDF to Word tests passed");
