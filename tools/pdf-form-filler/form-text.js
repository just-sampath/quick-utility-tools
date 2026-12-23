const WIDTHS = {
  "Helvetica": "7q7q9vfgfgopij5b9999atg87q997q7qfgfgfgfgfgfgfgfgfgfg7q7qg8g8g8fgs7ijijk2k2ijgzlmk27qdwijfgn5k2lmijlmk2ijgzk2ijq8ijijgz7q7q7qd1fg99fgfgdwfgfg7qfgfg6666dw66n5fgfgfgfg99dw7qfgdwk2dwdwdw9a789ag89qfg9q66fg99rsfgfg99rsij99rs9qgz9q9q666699999qfgrs99rsdw99q89qdwij7q99fgfgfgfg78fg99khaafgg899kh99b4g8999999fgex7q9999a5fgn6n6n6gzijijijijijijrsk2ijijijij7q7q7q7qk2k2lmlmlmlmlmg8lmk2k2k2k2ijijgzfgfgfgfgfgfgopdwfgfgfgfg7q7q7q7qfgfgfgfgfgfgfgg8gzfgfgfgfgdwfgdw",
  "Helvetica-Bold": "7q99d6fgfgopk26m9999atg87q997q7qfgfgfgfgfgfgfgfgfgfg9999g8g8g8gzr3k2k2k2k2ijgzlmk27qfgk2gzn5k2lmijlmk2ijgzk2ijq8ijijgz997q99g8fg99fggzfggzfg99gzgz7q7qfg7qopgzgzgzgzatfg99gzfglmfgfgdwat7satg89qfg9q7qfgdwrsfgfg99rsij99rs9qgz9q9q7q7qdwdw9qfgrs99rsfg99q89qdwij7q99fgfgfgfg7sfg99khaafgg899kh99b4g8999999gzfg7q9999a5fgn6n6n6gzk2k2k2k2k2k2rsk2ijijijij7q7q7q7qk2k2lmlmlmlmlmg8lmk2k2k2k2ijijgzfgfgfgfgfgfgopfgfgfgfgfg7q7q7q7qgzgzgzgzgzgzgzg8gzgzgzgzgzfggzfg",
  "Times-Roman": "6y99bcdwdwn5lm509999dwfo6y996y7qdwdwdwdwdwdwdwdwdwdw7q7qfofofoccplk2ijijk2gzfgk2k299atk2gzopk2k2fgk2ijfggzk2k2q8k2k2gz997q99d1dw99ccdwccdwcc99dwdw7q7qdw7qlmdwdwdwdw99at7qdwdwk2dwdwccdc5kdcf19qdw9q99dwccrsdwdw99rsfg99op9qgz9q9q9999cccc9qdwrs99r8at99k29qcck26y99dwdwdwdw5kdw99l47odwfo99l499b4fo8c8c99dwcl6y998c8mdwkukukucck2k2k2k2k2k2opijgzgzgzgz99999999k2k2k2k2k2k2k2fok2k2k2k2k2k2fgdwccccccccccccijcccccccccc7q7q7q7qdwdwdwdwdwdwdwfodwdwdwdwdwdwdwdw",
  "Times-Bold": "6y99ffdwdwrsn57q9999dwfu6y996y7qdwdwdwdwdwdwdwdwdwdw9999fufufudwpuk2ijk2k2ijgzlmlmatdwlmijq8k2lmgzlmk2fgijk2k2rsk2k2ij997q99g5dw99dwfgccfgcc99dwfg7q99fg7qn5fgdwfgfgccat99fgdwk2dwdwccay64ayeg9qdw9q99dwdwrsdwdw99rsfg99rs9qij9q9q9999dwdw9qdwrs99rsat99k29qcck26y99dwdwdwdw64dw99kr8cdwfu99kr99b4fu8c8c99fgf06y998c96dwkukukudwk2k2k2k2k2k2rsk2ijijijijatatatatk2k2lmlmlmlmlmfulmk2k2k2k2k2gzfgdwdwdwdwdwdwk2cccccccccc7q7q7q7qdwfgdwdwdwdwdwfudwfgfgfgfgdwfgdw",
};
const CP1252 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";
const LEADING = 1.25;
const SMALLEST = 4;
const HIGHLIGHT = "0.6 0.757 0.855 rg";
const RTL = /^[^A-Za-z\u00c0-\u058f\u0900-\u1fff]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

const fixed = (n) => String(Math.round(n * 1000) / 1000);

export function fontName({ family, bold }) {
  if (family === "Courier") return bold ? "Courier-Bold" : "Courier";
  if (family === "Times") return bold ? "Times-Bold" : "Times-Roman";
  return bold ? "Helvetica-Bold" : "Helvetica";
}

export function encodeText(text) {
  const bytes = [];
  for (const ch of text) {
    const code = ch.codePointAt(0);
    const high = CP1252.indexOf(ch);
    if (code >= 0x20 && code <= 0x7e) bytes.push(code);
    else if (code >= 0xa0 && code <= 0xff) bytes.push(code);
    else if (high >= 0 && code > 0xff) bytes.push(0x80 + high);
    else return null;
  }
  return bytes;
}

export function standardMeasure(name) {
  if (name.startsWith("Courier")) return (text) => [...text].length * 0.6;
  const table = WIDTHS[name];
  return (text) => (encodeText(text) || []).reduce((sum, code) => sum + parseInt(table.slice((code - 32) * 2, (code - 31) * 2), 36), 0) / 1000;
}

export function splitChars(text) {
  if (typeof Intl.Segmenter === "function") return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((s) => s.segment);
  return [...text];
}

export function wrapText(text, limit, measure) {
  const lines = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.match(/\s+|\S+/g) || []) {
      if (measure((line + word).trimEnd()) <= limit) {
        line += word;
        continue;
      }
      if (/^\s/.test(word)) continue;
      if (line.trim()) lines.push(line.trimEnd());
      line = "";
      for (const ch of splitChars(word)) {
        if (line && measure(line + ch) > limit) {
          lines.push(line);
          line = "";
        }
        line += ch;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

export function layoutText({ text, width, height, size = 0, align = 0, border = 0, multiline = false, cells = 0, measure }) {
  const pad = Math.max(2, border * 2);
  const inner = { w: Math.max(1, width - pad * 2), h: Math.max(1, height - Math.max(1, border) * 2) };
  const place = (line, fs) => {
    const w = measure(line) * fs;
    return align === 1 ? (width - w) / 2 : align === 2 ? width - pad - w : pad;
  };
  if (multiline) {
    const wrap = (fs) => wrapText(text, inner.w / fs, measure);
    const tall = (lines, fs) => lines.length * fs * LEADING > inner.h + fs * 0.3;
    let fs = size || Math.min(12, Math.max(SMALLEST, inner.h / LEADING));
    let lines = wrap(fs);
    while (!size && fs > SMALLEST && tall(lines, fs)) {
      fs = Math.max(SMALLEST, fs - 0.5);
      lines = wrap(fs);
    }
    const top = height - Math.max(2, border * 2) - fs * 0.9;
    return { size: fs, overflow: tall(lines, fs), lines: lines.map((line, i) => ({ text: line, x: place(line, fs), y: top - i * fs * LEADING })) };
  }
  const single = text.replace(/\n/g, " ");
  if (cells) {
    const chars = splitChars(single);
    const cell = width / cells;
    const widest = Math.max(0.1, ...chars.map(measure));
    const fs = size || Math.max(SMALLEST, Math.min(inner.h / LEADING, (cell * 0.9) / widest));
    const start = align === 1 ? Math.floor((cells - chars.length) / 2) : align === 2 ? cells - chars.length : 0;
    const y = height / 2 - fs * 0.256;
    return { size: fs, overflow: chars.length > cells, lines: chars.map((ch, i) => ({ text: ch, x: (start + i + 0.5) * cell - (measure(ch) * fs) / 2, y })) };
  }
  const wide = measure(single);
  const fs = size || Math.max(SMALLEST, Math.min(inner.h / LEADING, wide ? inner.w / wide : Infinity));
  const overflow = wide * fs > inner.w + 0.5;
  return { size: fs, overflow, lines: single ? [{ text: single, x: overflow ? pad : place(single, fs), y: height / 2 - fs * 0.256 }] : [] };
}

export function layoutList({ options, chosen, width, height, size = 0, border = 0 }) {
  const fs = size || 12;
  const row = fs * LEADING;
  const rows = Math.max(1, Math.floor((height - border * 2) / row));
  const picked = options.map((o, i) => (chosen.includes(o.value) ? i : -1)).filter((i) => i >= 0);
  const top = picked.length && picked[0] >= rows ? Math.min(picked[0], Math.max(0, options.length - rows)) : 0;
  const lines = [];
  let bars = "";
  for (let i = top; i < options.length && i - top <= rows; i++) {
    const bottom = height - border - (i - top + 1) * row;
    if (picked.includes(i)) bars += `${HIGHLIGHT} ${fixed(border)} ${fixed(bottom)} ${fixed(width - border * 2)} ${fixed(row)} re f\n`;
    lines.push({ text: options[i].text, x: Math.max(2, border * 2), y: bottom + fs * 0.32 });
  }
  return { size: fs, overflow: false, lines, bars, top };
}

export function textOps(lines, size, color) {
  const drawn = lines.filter((line) => line.text);
  if (!drawn.length) return "";
  const hex = (text) => encodeText(text).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `BT ${color.map(fixed).join(" ")} rg /QF ${fixed(size)} Tf\n${drawn.map((line) => `1 0 0 1 ${fixed(line.x)} ${fixed(line.y)} Tm <${hex(line.text)}> Tj`).join("\n")}\nET\n`;
}

const STACKS = {
  Helvetica: 'Arial, "Helvetica Neue", Helvetica, "Noto Sans", "Nirmala UI", sans-serif',
  Times: '"Times New Roman", Times, "Noto Serif", "Nirmala UI", serif',
  Courier: '"Courier New", Courier, "Nirmala UI", monospace',
};

function canvasFont(style, size) {
  return `${style.bold ? "bold " : ""}${size}px ${STACKS[style.family]}`;
}

let ruler = null;

function browserMeasure(style) {
  ruler ||= document.createElement("canvas").getContext("2d");
  return (text) => {
    ruler.font = canvasFont(style, 100);
    return ruler.measureText(text).width / 100;
  };
}

export function planLook(field, w, value) {
  const list = field.kind === "list";
  const shown = field.kind === "combo" ? field.options.find((o) => o.value === value)?.text ?? value : value;
  const text = list ? "" : shown.replace(/\t/g, "    ").replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b\ufeff]/g, "").normalize("NFC");
  const plain = encodeText(list ? field.options.map((o) => o.text).join("") : text.replace(/\n/g, "")) !== null;
  const measure = plain ? standardMeasure(fontName(w.style)) : browserMeasure(w.style);
  const box = { width: w.width, height: w.height, size: w.style.size, border: w.borderWidth };
  const plan = list ? layoutList({ ...box, options: field.options, chosen: value }) : layoutText({ ...box, text, align: w.align, multiline: field.multiline, cells: field.comb ? field.maxLen : 0, measure });
  return { ...plan, plain };
}

async function deflate(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
}

async function drawText(w, plan) {
  const scale = Math.min(300 / 72, 4096 / Math.max(w.width, w.height), Math.sqrt(4e6 / (w.width * w.height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(w.width * scale));
  canvas.height = Math.max(1, Math.ceil(w.height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.setTransform(canvas.width / w.width, 0, 0, canvas.height / w.height, 0, 0);
  ctx.font = canvasFont(w.style, plan.size);
  ctx.textAlign = "left";
  for (const line of plan.lines) {
    ctx.direction = RTL.test(line.text) ? "rtl" : "ltr";
    ctx.fillText(line.text, line.x, w.height - line.y);
  }
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const { width, height } = canvas;
  canvas.width = canvas.height = 0;
  const alpha = new Uint8Array(width * height);
  const color = new Uint8Array(width * height * 3);
  const rgb = w.style.color.map((c) => Math.round(c * 255));
  for (let i = 0; i < alpha.length; i++) {
    alpha[i] = pixels[i * 4 + 3];
    color.set(rgb, i * 3);
  }
  return { width, height, alpha: await deflate(alpha), color: await deflate(color) };
}

export async function makeLook(field, w, value) {
  const plan = planLook(field, w, value);
  const look = { ops: plan.bars || "", font: null, image: null, top: plan.top || 0 };
  if (!plan.lines.some((line) => line.text)) return look;
  if (plan.plain) {
    look.ops += textOps(plan.lines, plan.size, w.style.color);
    look.font = fontName(w.style);
  } else {
    look.image = await drawText(w, plan);
  }
  return look;
}
