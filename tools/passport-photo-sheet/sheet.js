import { createPdf } from "../../assets/js/pdf-writer.js";

const MM_PER_INCH = 25.4;
export const SHEET_DPI = 300;
export const LINE_MM = 0.17;
export const LINE_GRAY = 0.62;

export const PAPERS = {
  "4x6": { w: 101.6, h: 152.4, gap: 1.5, margin: 3.5, label: "4 × 6 inch" },
  a4: { w: 210, h: 297, gap: 2, margin: 8, label: "A4" },
};

export const mmToPx = (mm, dpi = SHEET_DPI) => Math.round((mm / MM_PER_INCH) * dpi);
export const pxPerMmToDpi = (k) => Math.round(k * MM_PER_INCH);

function arrange(photo, paper, pageW, pageH) {
  const fit = (page, size) => Math.max(0, Math.floor((page - paper.margin * 2 + paper.gap) / (size + paper.gap) + 1e-9));
  const cols = fit(pageW, photo.w);
  const rows = fit(pageH, photo.h);
  const left = (pageW - cols * photo.w - (cols - 1) * paper.gap) / 2;
  const top = (pageH - rows * photo.h - (rows - 1) * paper.gap) / 2;
  const xs = Array.from({ length: cols }, (_, i) => left + i * (photo.w + paper.gap));
  const ys = Array.from({ length: rows }, (_, i) => top + i * (photo.h + paper.gap));
  return { pageW, pageH, photo: { w: photo.w, h: photo.h }, count: cols * rows, xs, ys };
}

export function planSheet(photo, paper) {
  const portrait = arrange(photo, paper, paper.w, paper.h);
  const landscape = arrange(photo, paper, paper.h, paper.w);
  return landscape.count > portrait.count ? landscape : portrait;
}

export function sheetCells(plan) {
  return plan.ys.flatMap((y) => plan.xs.map((x) => ({ x, y })));
}

export function cutLines(plan, thickness = LINE_MM) {
  const { photo, pageW, pageH, xs, ys } = plan;
  return [
    ...xs.flatMap((x) => [x - thickness, x + photo.w]).map((x) => ({ x, y: 0, w: thickness, h: pageH })),
    ...ys.flatMap((y) => [y - thickness, y + photo.h]).map((y) => ({ x: 0, y, w: pageW, h: thickness })),
  ];
}

export function pixelSheet(plan, dpi = SHEET_DPI) {
  const px = {
    photo: { w: mmToPx(plan.photo.w, dpi), h: mmToPx(plan.photo.h, dpi) },
    pageW: mmToPx(plan.pageW, dpi),
    pageH: mmToPx(plan.pageH, dpi),
    xs: plan.xs.map((x) => mmToPx(x, dpi)),
    ys: plan.ys.map((y) => mmToPx(y, dpi)),
  };
  return { ...px, cells: sheetCells(px), lines: cutLines(px, Math.max(1, mmToPx(LINE_MM, dpi))) };
}

const pt = (mm) => ((mm * 72) / MM_PER_INCH).toFixed(3);

export function buildSheetPdf(plan, jpeg, lines) {
  const pdf = createPdf();
  const [catalogId, pagesId, infoId, pageId, imageId, contentId] = Array.from({ length: 6 }, () => pdf.reserve());
  const { photo, pageW, pageH } = plan;
  const ops = lines.map((l) => `${pt(l.x)} ${pt(pageH - l.y - l.h)} ${pt(l.w)} ${pt(l.h)} re`);
  if (ops.length) ops.unshift(`${LINE_GRAY} g`);
  if (ops.length) ops.push("f");
  for (const { x, y } of sheetCells(plan)) {
    ops.push(`q ${pt(photo.w)} 0 0 ${pt(photo.h)} ${pt(x)} ${pt(pageH - y - photo.h)} cm /Im0 Do Q`);
  }
  pdf.object(imageId, `/Type /XObject /Subtype /Image /Width ${jpeg.width} /Height ${jpeg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, jpeg.bytes);
  pdf.object(contentId, "", new TextEncoder().encode(ops.join("\n")));
  pdf.object(
    pageId,
    `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pt(pageW)} ${pt(pageH)}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
  );
  pdf.object(pagesId, `<< /Type /Pages /Count 1 /Kids [${pageId} 0 R] >>`);
  pdf.object(catalogId, `<< /Type /Catalog /Version /1.6 /Pages ${pagesId} 0 R /ViewerPreferences << /PrintScaling /None >> >>`);
  pdf.object(infoId, "<< /Producer (Quick Utility Tools) >>");
  return pdf.finish(catalogId, infoId);
}
