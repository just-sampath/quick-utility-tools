export const mmToPt = mm => mm * 72 / 25.4;
export const sizes = { a4: [mmToPt(210), mmToPt(297)], letter: [612, 792] };

export function sheetSize(paper, orientation) {
  const size = sizes[paper];
  if (!size || !["portrait", "landscape"].includes(orientation)) throw new Error("Choose a paper size and orientation.");
  return orientation === "landscape" ? [...size].reverse() : [...size];
}

export function arrange(pages, layout) {
  if (layout === "booklet") {
    const padded = pages.slice();
    while (padded.length % 4) padded.push(null);
    const pairs = [];
    let first = 0, last = padded.length - 1;
    while (first < last) {
      pairs.push([padded[last--], padded[first++]]);
      pairs.push([padded[first++], padded[last--]]);
    }
    return pairs;
  }
  const per = Number(layout);
  if (![1, 2, 4, 6, 9].includes(per)) throw new Error("Choose a valid layout.");
  const groups = [];
  for (let i = 0; i < pages.length; i += per) groups.push(pages.slice(i, i + per));
  return groups;
}

export function slots(layout, width, height, margin, gap) {
  const grid = layout === "booklet" ? [2, 1] : ({
    1: [1, 1], 2: width >= height ? [2, 1] : [1, 2],
    4: [2, 2], 6: width >= height ? [3, 2] : [2, 3], 9: [3, 3],
  })[layout];
  if (!grid || ![width, height, margin, gap].every(Number.isFinite) || margin < 0 || gap < 0) throw new Error("Check the margins and gaps.");
  const [cols, rows] = grid;
  const w = (width - 2 * margin - (cols - 1) * gap) / cols;
  const h = (height - 2 * margin - (rows - 1) * gap) / rows;
  if (w <= 0 || h <= 0) throw new Error("Margins and gaps leave no space for pages.");
  return Array.from({ length: cols * rows }, (_, i) => ({
    x: margin + i % cols * (w + gap), y: margin + Math.floor(i / cols) * (h + gap), w, h,
  }));
}

export function fit(pageWidth, pageHeight, slot) {
  if (!(pageWidth > 0 && pageHeight > 0)) throw new Error("Invalid source page dimensions.");
  const scale = Math.min(slot.w / pageWidth, slot.h / pageHeight);
  const w = pageWidth * scale, h = pageHeight * scale;
  return { scale, x: slot.x + (slot.w - w) / 2, y: slot.y + (slot.h - h) / 2, w, h };
}
