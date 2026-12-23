export function parsePageRanges(text, count) {
  const parts = text.replace(/\s*[-–—]\s*/g, "-").split(/[\s,;]+/).filter(Boolean);
  if (!parts.length) return { error: "Enter the pages to use, for example 1-3, 5, 8-z." };
  const list = [];
  for (const part of parts) {
    const m = /^(\d+|z)?(?:(-)(\d+|z)?)?$/i.exec(part);
    if (!m || (!m[1] && !m[3])) return { error: `"${part}" isn't a page or a range like 2-4.` };
    const page = (s, open) => (s ? (/z/i.test(s) ? count : Number(s)) : open);
    const from = page(m[1], 1);
    const to = m[2] ? page(m[3], count) : from;
    for (const n of [from, to]) {
      if (n < 1 || n > count) return { error: `Page ${n} doesn't exist. This PDF has ${count} ${count === 1 ? "page" : "pages"}.` };
    }
    list.push([from, to]);
  }
  return { list };
}

export function pagesIn(list) {
  const pages = new Set();
  for (const [a, b] of list) for (let p = Math.min(a, b); p <= Math.max(a, b); p++) pages.add(p);
  return [...pages].sort((a, b) => a - b);
}
