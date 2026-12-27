import { createPdf, flate } from "../../assets/js/pdf-writer.js";

const clamp = (n) => Math.max(0, Math.min(1, n));

export function rectangle(x1, y1, x2, y2) {
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const x = clamp(Math.min(x1, x2)), y = clamp(Math.min(y1, y2));
  const right = clamp(Math.max(x1, x2)), bottom = clamp(Math.max(y1, y2));
  if (right <= x || bottom <= y) return null;
  return { x, y, right, bottom };
}

export function pixelBounds(r, w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw new Error("Invalid dimensions");
  const rect = rectangle(r.x, r.y, r.right, r.bottom);
  if (!rect) throw new Error("Invalid rectangle");
  return {
    x: Math.max(0, Math.floor(rect.x * w) - 1),
    y: Math.max(0, Math.floor(rect.y * h) - 1),
    right: Math.min(w, Math.ceil(rect.right * w) + 1),
    bottom: Math.min(h, Math.ceil(rect.bottom * h) + 1),
  };
}

export function fitScale(view, dpi, maxPixels = 16_000_000, maxSide = 16384) {
  const { width, height } = view;
  if (![width, height, dpi].every(v => Number.isFinite(v) && v > 0)) throw new Error("Invalid page size");
  const desired = dpi / 72;
  const scale = Math.min(desired, Math.sqrt(maxPixels / width / height), maxSide / width, maxSide / height);
  return { scale, capped: scale < desired };
}

export function redactRgb(rgba, w, h, rects) {
  if (rgba.length !== w * h * 4) throw new Error("Invalid pixel data");
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3] / 255;
    rgb[j++] = Math.round(rgba[i] * a + 255 * (1 - a));
    rgb[j++] = Math.round(rgba[i + 1] * a + 255 * (1 - a));
    rgb[j++] = Math.round(rgba[i + 2] * a + 255 * (1 - a));
  }
  for (const r of rects) {
    const b = pixelBounds(r, w, h);
    for (let y = b.y; y < b.bottom; y++) rgb.fill(0, (y * w + b.x) * 3, (y * w + b.right) * 3);
  }
  return rgb;
}

export async function compressRedacted(rgba, w, h, rects) {
  return flate(redactRgb(rgba, w, h, rects));
}

export function freshPdf() {
  const pdf = createPdf(), root = pdf.reserve(), pages = pdf.reserve(), info = pdf.reserve();
  const pageIds = [];
  const number = n => Number(n.toFixed(5));
  return {
    add({ width, height, pageWidth, pageHeight, data }) {
      if (![width, height, pageWidth, pageHeight].every(n => Number.isFinite(n) && n > 0)) throw new Error("Invalid page");
      const image = pdf.reserve(), content = pdf.reserve(), page = pdf.reserve();
      const w = number(pageWidth), h = number(pageHeight);
      pdf.object(image, `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`, data);
      pdf.object(content, "", new TextEncoder().encode(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`));
      pdf.object(page, `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${image} 0 R >> >> /Contents ${content} 0 R >>`);
      pageIds.push(page);
    },
    finish() {
      if (!pageIds.length) throw new Error("No pages");
      pdf.object(pages, `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map(id => id + " 0 R").join(" ")}] >>`);
      pdf.object(root, `<< /Type /Catalog /Pages ${pages} 0 R >>`);
      pdf.object(info, "<< /Producer (Quick Utility Tools) >>");
      return pdf.finish(root, info);
    },
  };
}
