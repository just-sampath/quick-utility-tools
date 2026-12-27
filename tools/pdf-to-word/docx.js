import { buildZip } from "../../assets/js/zip.js";

const NS = "http://schemas.openxmlformats.org/";
const MIMETYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const enc = new TextEncoder();

export function xmlText(value) {
  return Array.from(String(value ?? ""), (c) => {
    const code = c.codePointAt(0);
    return (code === 9 || code === 10 || code === 13 || code >= 32 && code <= 0xd7ff || code >= 0xe000 && code <= 0xfffd || code >= 0x10000) ? c : "";
  }).join("").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
}

export function textLines(content) {
  const lines = [];
  let line = "", previous = null;
  const finish = () => {
    if (line.trim()) lines.push(line.trim());
    line = "";
    previous = null;
  };
  for (const item of content?.items || []) {
    if (typeof item.str !== "string") continue;
    const tx = item.transform || [];
    const x = Number(tx[4]), y = Number(tx[5]);
    const height = Math.max(1, Math.abs(item.height || 0), Math.hypot(tx[2] || 0, tx[3] || 0));
    const width = Math.max(0, item.width || 0);
    const vertical = Number.isFinite(x) && Number.isFinite(y) && previous &&
      Math.abs(y - previous.y) > Math.max(2, Math.min(height, previous.height) * 0.4);
    if (vertical) finish();
    if (line && previous && !/\s$/.test(line) && !/^\s/.test(item.str) &&
        Number.isFinite(x) && Number.isFinite(previous.x) &&
        (x - previous.x - previous.width > height * 0.14 || previous.x - x > height * 0.5)) line += " ";
    line += item.str;
    previous = { x, y, width, height };
    if (item.hasEOL) finish();
  }
  finish();
  return lines;
}

function xml(content) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + content;
}

function paragraph(line) {
  const runs = String(line).split(/\r\n|\r|\n/).map(part => '<w:r><w:t xml:space="preserve">' + xmlText(part) + "</w:t></w:r>");
  return '<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>' + runs.join("<w:r><w:br/></w:r>") + "</w:p>";
}

function imageParagraph(id, width, height) {
  const scale = Math.min(6.75 * 914400 / width, 9.2 * 914400 / height);
  const cx = Math.max(1, Math.round(width * scale)), cy = Math.max(1, Math.round(height * scale));
  return '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="' + cx + '" cy="' + cy +
    '"/><wp:docPr id="' + id + '" name="Scanned page ' + id + '"/><a:graphic xmlns:a="' + NS + 'drawingml/2006/main"><a:graphicData uri="' + NS + 'drawingml/2006/picture"><pic:pic xmlns:pic="' + NS + 'drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="' + id + '" name="Page ' + id + '"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId' + id + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}

export async function buildDocx(pages) {
  if (!pages.length) throw new Error("Choose a page");
  const files = [];
  const add = (name, value) => files.push({ name, bytes: enc.encode(xml(value)) });
  const relations = [];
  const parts = [];
  let imageCount = 0;
  for (const [i, page] of pages.entries()) {
    if (i) parts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    if (page.image) {
      const id = ++imageCount;
      files.push({ name: "word/media/page" + id + ".jpg", blob: page.image });
      relations.push('<Relationship Id="rId' + id + '" Type="' + NS + 'officeDocument/2006/relationships/image" Target="media/page' + id + '.jpg"/>');
      parts.push(imageParagraph(id, page.width, page.height));
    } else {
      if (page.lines?.length) {
        for (const line of page.lines) parts.push(paragraph(line));
      } else parts.push(paragraph("[PDF page " + page.number + ": No extractable text]"));
    }
  }
  add("[Content_Types].xml", '<Types xmlns="' + NS + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="' + MIMETYPE + '.main+xml"/></Types>');
  add("_rels/.rels", '<Relationships xmlns="' + NS + 'package/2006/relationships"><Relationship Id="rId1" Type="' + NS + 'officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  add("word/_rels/document.xml.rels", '<Relationships xmlns="' + NS + 'package/2006/relationships">' + relations.join("") + "</Relationships>");
  add("word/document.xml", '<w:document xmlns:w="' + NS + 'wordprocessingml/2006/main" xmlns:r="' + NS + 'officeDocument/2006/relationships" xmlns:wp="' + NS + 'drawingml/2006/wordprocessingDrawing"><w:body>' + parts.join("") + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1080" w:bottom="1440" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>');
  const zip = await buildZip(files);
  return new Blob([zip], { type: MIMETYPE });
}
