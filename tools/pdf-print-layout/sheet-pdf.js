import { createPdf } from "../../assets/js/pdf-writer.js";

export function printPdf(width, height) {
  const pdf = createPdf(), catalog = pdf.reserve(), tree = pdf.reserve(), info = pdf.reserve(), ids = [];
  return {
    add(out) {
      const image = pdf.reserve(), contents = pdf.reserve(), id = pdf.reserve();
      pdf.object(image, `/Type /XObject /Subtype /Image /Width ${out.w} /Height ${out.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, out.bytes);
      pdf.object(contents, "", new TextEncoder().encode(`q ${width} 0 0 ${height} 0 0 cm /Im Do Q`));
      pdf.object(id, `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im ${image} 0 R >> >> /Contents ${contents} 0 R >>`);
      ids.push(id);
    },
    finish() {
      pdf.object(tree, `<< /Type /Pages /Count ${ids.length} /Kids [${ids.map(id => id + " 0 R").join(" ")}] >>`);
      pdf.object(catalog, `<< /Type /Catalog /Pages ${tree} 0 R /ViewerPreferences << /PrintScaling /None >> >>`);
      pdf.object(info, "<< /Producer (Quick Utility Tools) >>");
      return pdf.finish(catalog, info);
    },
  };
}
