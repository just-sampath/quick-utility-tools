import { createPdf, flate } from "../images-to-pdf/pdf-writer.js";

const FONT =
  "AAEAAAAKAIAAAwAgT1MvMlbeyJQAAAEoAAAAYGNtYXAACgA0AAABkAAAAB5nbHlmFSJBJAAAAbgAAAAYaGVhZAt48WUAAACsAAAANmhoZWEMAgQCAAAA5AAAACRobXR4BAAAAAAAAYgAAAAIbG9jYQAMAAAAAAGwAAAABm1heHAABAAFAAABCAAAACBuYW1l8usW2gAAAdAAAABLcG9zdAABAAEAAAIcAAAAIAABAAAAAQAAsJRxEF8PPPUEBwgAAAAAAM+a/G4AAAAA1MOn8gAAAAAEAAgAAAAAEAACAAAAAAAAAAEAAAgA//8AAAQAAAAAAAQAAAEAAAAAAAAAAAAAAAAAAAACAAEAAAACAAQAAQAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAwAAAZAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAQABAAAAAAAAAAAAAAAAAAAAAAAAAAAAR09PRwBAAAAAAAAB//8AAAABAAGAAAAAAAAAAAAAAAAAAAABAAAAAAAABAAAAAAAAAIAAQAAAAAAFAADAAAAAAAUAAYACgAAAAAAAAAAAAAAAAAMAAAAAQAAAAAEAAgAAAMAADEhESEEAPwACAAAAAADACoAAAADAAAABQAWAAAAAQAAAAAABQALABYAAwABBAkABQAWAAAAVgBlAHIAcwBpAG8AbgAgADEALgAwVmVyc2lvbiAxLjAAAAEAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAA";

const n2 = (v) => (Math.round(v * 100) / 100).toString();

function toUnicodeCmap() {
  let out =
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n";
  for (let first = 0; first < 256; first += 100) {
    const end = Math.min(first + 100, 256);
    out += `${end - first} beginbfrange\n`;
    for (let hi = first; hi < end; hi++) {
      const h = hi.toString(16).toUpperCase().padStart(2, "0");
      out += `<${h}00> <${h}FF> <${h}00>\n`;
    }
    out += "endbfrange\n";
  }
  return out + "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
}

function hex(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  return out;
}

export function textOps(page, ptW, ptH) {
  const sx = ptW / page.width;
  const sy = ptH / page.height;
  const pt = (x, y) => [x * sx, ptH - y * sy];
  let ops = "BT\n3 Tr\n";
  for (const line of page.lines) {
    line.words.forEach((word, wi) => {
      const text = word.text.trim();
      if (!text) return;
      const q = word.quad;
      const [tlx, tly] = pt(q[0], q[1]);
      const [brx, bry] = pt(q[4], q[5]);
      const [blx, bly] = pt(q[6], q[7]);
      const width = Math.hypot(brx - blx, bry - bly);
      const size = Math.hypot(tlx - blx, tly - bly);
      if (width < 0.5 || size < 0.5) return;
      const cos = (brx - blx) / width;
      const sin = (bry - bly) / width;
      const tz = (100 * width) / (size * text.length * 0.5);
      const shown = wi < line.words.length - 1 ? text + " " : text;
      ops += `/F1 ${n2(size)} Tf ${n2(cos)} ${n2(sin)} ${n2(-sin)} ${n2(cos)} ${n2(blx)} ${n2(bly)} Tm ${n2(tz)} Tz <${hex(shown)}> Tj\n`;
    });
  }
  return ops + "ET\n";
}

async function addFont(pdf) {
  const type0 = pdf.reserve();
  const cid = pdf.reserve();
  const map = pdf.reserve();
  const cmap = pdf.reserve();
  const desc = pdf.reserve();
  const fontFile = pdf.reserve();
  const gids = new Uint8Array(131072);
  for (let i = 1; i < gids.length; i += 2) gids[i] = 1;
  const font = Uint8Array.from(atob(FONT), (c) => c.charCodeAt(0));
  pdf.object(type0, `<< /Type /Font /Subtype /Type0 /BaseFont /GlyphLessFont /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${cmap} 0 R >>`);
  pdf.object(cid, `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /GlyphLessFont /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R /CIDToGIDMap ${map} 0 R /DW 500 >>`);
  pdf.object(map, "/Filter /FlateDecode", await flate(gids));
  pdf.object(cmap, "/Filter /FlateDecode", await flate(new TextEncoder().encode(toUnicodeCmap())));
  pdf.object(desc, `<< /Type /FontDescriptor /FontName /GlyphLessFont /Flags 5 /FontBBox [0 0 500 1000] /ItalicAngle 0 /Ascent 1000 /Descent -1 /CapHeight 1000 /StemV 80 /FontFile2 ${fontFile} 0 R >>`);
  pdf.object(fontFile, `/Length1 ${font.length}`, font);
  return type0;
}

export async function buildPdf(pages) {
  const pdf = createPdf();
  const catalog = pdf.reserve();
  const tree = pdf.reserve();
  const info = pdf.reserve();
  const font = await addFont(pdf);
  const kids = [];
  for (const p of pages) {
    const pageId = pdf.reserve();
    const content = pdf.reserve();
    kids.push(pageId);
    let resources = `/Font << /F1 ${font} 0 R >>`;
    let draw = "";
    if (p.jpeg) {
      const img = pdf.reserve();
      pdf.object(img, `/Type /XObject /Subtype /Image /Width ${p.imageWidth} /Height ${p.imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, p.jpeg);
      resources += ` /XObject << /Im1 ${img} 0 R >>`;
      draw = `q ${n2(p.width)} 0 0 ${n2(p.height)} 0 0 cm /Im1 Do Q\n`;
    }
    const ops = draw + (p.ocr ? textOps(p.ocr, p.width, p.height) : "");
    pdf.object(content, "/Filter /FlateDecode", await flate(new TextEncoder().encode(ops)));
    pdf.object(pageId, `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${n2(p.width)} ${n2(p.height)}] /Resources << ${resources} >> /Contents ${content} 0 R >>`);
  }
  pdf.object(tree, `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`);
  pdf.object(catalog, `<< /Type /Catalog /Pages ${tree} 0 R >>`);
  pdf.object(info, "<< /Producer (Quick Utility Tools) >>");
  return pdf.finish(catalog, info);
}
