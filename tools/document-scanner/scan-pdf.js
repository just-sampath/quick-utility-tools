import { createPdf } from "../images-to-pdf/pdf-writer.js";

const PDF_PAGES = { a4: [595.28, 841.89], letter: [612, 792] };
const IMAGE_KINDS = {
  bw1: "/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode",
  grayJpeg: "/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode",
  rgbJpeg: "/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode",
};

export function placeScan(item, pageSize, margin) {
  if (pageSize === "fit") {
    const w = item.width * item.ptPerPx;
    const h = item.height * item.ptPerPx;
    return { pageW: w + margin * 2, pageH: h + margin * 2, x: margin, y: margin, w, h };
  }
  let [pageW, pageH] = PDF_PAGES[pageSize];
  if (item.width > item.height) [pageW, pageH] = [pageH, pageW];
  const scale = Math.min((pageW - margin * 2) / item.width, (pageH - margin * 2) / item.height);
  const w = item.width * scale;
  const h = item.height * scale;
  return { pageW, pageH, x: (pageW - w) / 2, y: (pageH - h) / 2, w, h };
}

export function buildScanPdf(items, pageSize, margin) {
  const pdf = createPdf();
  const catalogId = pdf.reserve();
  const pagesId = pdf.reserve();
  const infoId = pdf.reserve();
  const pageIds = [];
  const num = (n) => n.toFixed(2);

  for (const item of items) {
    const imageId = pdf.reserve();
    const contentId = pdf.reserve();
    const pageId = pdf.reserve();
    const { pageW, pageH, x, y, w, h } = placeScan(item, pageSize, margin);
    pdf.object(
      imageId,
      `/Type /XObject /Subtype /Image /Width ${item.width} /Height ${item.height} ${IMAGE_KINDS[item.pdfKind]}`,
      item.bytes,
    );
    pdf.object(contentId, "", new TextEncoder().encode(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y)} cm /Im0 Do Q`));
    pdf.object(
      pageId,
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(pageW)} ${num(pageH)}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  pdf.object(pagesId, `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((p) => p + " 0 R").join(" ")}] >>`);
  pdf.object(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  pdf.object(infoId, "<< /Producer (Quick Utility Tools) >>");
  return pdf.finish(catalogId, infoId);
}
