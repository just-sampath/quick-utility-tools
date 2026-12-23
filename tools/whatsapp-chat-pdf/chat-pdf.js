import { flate } from "../images-to-pdf/pdf-writer.js";
import { clusters, latinCode, trace } from "./glyphs.js";
import { dayOf } from "./chat-parser.js";

export const PAGES = { a4: [595.28, 841.89], letter: [612, 792] };
const MARGIN = 44;
const GUTTER = 50;
const BODY = 10;
const SMALL = 8;
const PHOTO = { photo: [240, 250], sticker: [90, 90] };
const FLUSH = 8 * 1024 * 1024;

const INK = "0.09 0.1 0.12";
const QUIET = "0.37 0.4 0.45";
const RULE = "0.8 0.82 0.85";
const COLORS = ["0.61 0.11 0.29", "0.11 0.26 0.71", "0.08 0.4 0.24", "0.54 0.32 0", "0.42 0.23 0.66", "0.04 0.4 0.44", "0.62 0.22 0.07", "0.29 0.33 0.39"];

const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 350, 556, 350, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350, 350, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 350, 500, 667, 278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611, 667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
];
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 350, 556, 350, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350, 350, 278, 278, 500, 500, 350, 556, 1000, 333, 1000, 556, 333, 944, 350, 500, 667, 278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278, 611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556,
];
const SPACE = 0.278;
const EMOJI_WIDTH = 1.25;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function formatDay(day, weekday = false) {
  const y = Math.floor(day / 10000);
  const m = Math.floor(day / 100) % 100;
  const d = day % 100;
  const text = `${d} ${MONTHS[m - 1]} ${y}`;
  return weekday ? `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${text}` : text;
}

const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const INVISIBLE = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Variation_Selector}]+$/u;

const enc = new TextEncoder();
const num = (v) => String(Math.round(v * 100) / 100);
const hex2 = (code) => code.toString(16).toUpperCase().padStart(2, "0");
const utf16 = (text) => {
  let out = "";
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  return out;
};
const pdfText = (text) => `<FEFF${utf16(text)}>`;

function createWriter() {
  const parts = [];
  const offsets = [];
  let pending = [];
  let held = 0;
  let length = 0;

  function push(part) {
    const bytes = typeof part === "string" ? enc.encode(part) : part;
    pending.push(bytes);
    held += bytes.length;
    length += bytes.length;
    if (held < FLUSH) return;
    parts.push(new Blob(pending));
    pending = [];
    held = 0;
  }

  push("%PDF-1.5\n%\u00e2\u00e3\u00cf\u00d3\n");
  return {
    reserve() {
      offsets.push(0);
      return offsets.length;
    },
    object(id, dict, stream) {
      offsets[id - 1] = length;
      if (!stream) {
        push(`${id} 0 obj\n${dict}\nendobj\n`);
        return;
      }
      push(`${id} 0 obj\n<< ${dict} /Length ${stream.length} >>\nstream\n`);
      push(stream);
      push("\nendstream\nendobj\n");
    },
    finish(root, info) {
      const at = length;
      push(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
      push(`trailer\n<< /Size ${offsets.length + 1} /Root ${root} 0 R /Info ${info} 0 R >>\nstartxref\n${at}\n%%EOF\n`);
      return new Blob([...parts, ...pending], { type: "application/pdf" });
    },
  };
}

function unicodeMap(texts) {
  let out =
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n";
  const rows = [["20", "0020"], ...texts.map((text, i) => [hex2(33 + i), utf16(text)])];
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    out += `${part.length} beginbfchar\n${part.map(([a, b]) => `<${a}> <${b}>`).join("\n")}\nendbfchar\n`;
  }
  return out + "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
}

function createFonts(pdf, drawer) {
  const PER_FONT = 223;
  const fonts = [];
  const cache = new Map();
  const queue = [];
  const open = { shape: null, emoji: null };

  function slot(kind) {
    let font = open[kind];
    if (!font || font.texts.length === PER_FONT) {
      font = { id: pdf.reserve(), name: `G${fonts.length}`, texts: [], widths: [], procs: [], images: [], top: 1, bottom: -0.3 };
      fonts.push(font);
      open[kind] = font;
    }
    return font;
  }

  function add(text, bold, emoji) {
    const font = slot(emoji ? "emoji" : "shape");
    const unit = { font: font.name, code: 33 + font.texts.length, width: EMOJI_WIDTH, top: 0.95, bottom: -0.25 };
    const proc = pdf.reserve();
    if (emoji) {
      const { rgb, alpha, size } = drawer.emoji(text);
      const image = pdf.reserve();
      const mask = pdf.reserve();
      font.images.push(`/E${image} ${image} 0 R`);
      const base = `/Type /XObject /Subtype /Image /Width ${size} /Height ${size} /BitsPerComponent 8`;
      queue.push([mask, `${base} /ColorSpace /DeviceGray`, alpha], [image, `${base} /ColorSpace /DeviceRGB /SMask ${mask} 0 R`, rgb]);
      queue.push([proc, "", enc.encode(`${EMOJI_WIDTH * 1000} 0 d0\nq 1150 0 0 1150 50 -240 cm /E${image} Do Q`)]);
    } else {
      const drawn = drawer.shape(text, bold);
      const { path, box } = trace(drawn);
      const top = box[3] / 1000;
      const bottom = box[1] / 1000;
      const width = Math.round(drawn.advance * 1000);
      unit.width = width / 1000;
      unit.top = top;
      unit.bottom = bottom;
      font.top = Math.max(font.top, top);
      font.bottom = Math.min(font.bottom, bottom);
      queue.push([proc, "", enc.encode(`${width} 0 ${box.join(" ")} d1\n${path}`)]);
    }
    font.texts.push(RTL.test(text) ? [...text].reverse().join("") : text);
    font.widths.push(Math.round(unit.width * 1000));
    font.procs.push(proc);
    return unit;
  }

  function unitsOf(token, bold) {
    const units = [];
    const parts = clusters(token);
    const plain = parts.every(({ text, emoji }) => emoji || (text.length === 1 && latinCode(text)) || INVISIBLE.test(text));
    for (const { text, emoji } of parts) {
      const code = plain && !emoji && text.length === 1 ? latinCode(text) : 0;
      if (code) {
        units.push({ font: bold ? "F2" : "F1", code, width: (bold ? HELVETICA_BOLD : HELVETICA)[code - 32] / 1000, top: 0.75, bottom: -0.22 });
        continue;
      }
      if (INVISIBLE.test(text)) continue;
      const key = (bold && !emoji ? "b" : "r") + text;
      let unit = cache.get(key);
      if (!unit) cache.set(key, (unit = add(text, bold, emoji)));
      units.push(unit);
    }
    return units;
  }

  return {
    unitsOf,
    async flush() {
      for (const [id, dict, bytes] of queue.splice(0)) pdf.object(id, `${dict} /Filter /FlateDecode`, await flate(bytes));
    },
    async finish(dictId) {
      await this.flush();
      const names = [];
      const pair = [];
      for (const base of ["Helvetica", "Helvetica-Bold"]) {
        const id = pdf.reserve();
        pdf.object(id, `<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding >>`);
        pair.push(id);
      }
      names.push(`/F1 ${pair[0]} 0 R /F2 ${pair[1]} 0 R`);
      for (const font of fonts) {
        const map = pdf.reserve();
        const blank = pdf.reserve();
        pdf.object(map, "/Filter /FlateDecode", await flate(enc.encode(unicodeMap(font.texts))));
        pdf.object(blank, "", enc.encode(`${SPACE * 1000} 0 0 0 0 0 d1`));
        const glyphs = font.procs.map((_, i) => `/g${33 + i}`);
        pdf.object(
          font.id,
          `<< /Type /Font /Subtype /Type3 /Name /${font.name} /FontBBox [-200 ${Math.floor(font.bottom * 1000)} 2000 ${Math.ceil(font.top * 1000)}] /FontMatrix [0.001 0 0 0.001 0 0] ` +
            `/FirstChar 32 /LastChar ${32 + font.procs.length} /Widths [${SPACE * 1000} ${font.widths.join(" ")}] ` +
            `/Encoding << /Type /Encoding /Differences [32 /space ${glyphs.join(" ")}] >> ` +
            `/CharProcs << /space ${blank} 0 R ${font.procs.map((id, i) => `/g${33 + i} ${id} 0 R`).join(" ")} >> ` +
            `/Resources << ${font.images.length ? `/XObject << ${font.images.join(" ")} >>` : ""} >> /ToUnicode ${map} 0 R >>`,
        );
        names.push(`/${font.name} ${font.id} 0 R`);
      }
      pdf.object(dictId, `<< ${names.join(" ")} >>`);
    },
  };
}

const LTR = /\p{L}/u;
const BREAKABLE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

const direction = (text) => (RTL.test(text) ? "R" : LTR.test(text) ? "L" : "");

export function visualOrder(words) {
  const dirs = words.map((w) => w.dir);
  if (!dirs.includes("R")) return words;
  const base = dirs.find(Boolean);
  for (let i = 0; i < dirs.length; i++) {
    if (dirs[i]) continue;
    const before = dirs.slice(0, i).reverse().find(Boolean) || base;
    const after = words.slice(i).map((w) => w.dir).find(Boolean) || base;
    dirs[i] = before === after ? before : base;
  }
  const runs = [];
  words.forEach((word, i) => {
    const last = runs[runs.length - 1];
    if (last && last.dir === dirs[i]) last.words.push(word);
    else runs.push({ dir: dirs[i], words: [word] });
  });
  if (base === "R") runs.reverse();
  return runs.flatMap((run) => (run.dir === "R" ? run.words.reverse() : run.words));
}

export function breakLines(text, size, width, unitsOf, bold = false) {
  const lines = [];
  for (const paragraph of text.replace(/\t/g, "    ").split("\n")) {
    let words = [];
    let used = 0;
    let gap = 0;
    const end = () => {
      lines.push({ words, rtl: words.find((w) => w.dir)?.dir === "R" });
      words = [];
      used = 0;
      gap = 0;
    };
    for (const token of paragraph.split(/([ \u00a0\u2000-\u200a\u202f\u3000]+)/)) {
      if (!token) continue;
      if (/^[ \u00a0\u2000-\u200a\u202f\u3000]/.test(token)) {
        gap = Math.min(token.length, 40);
        continue;
      }
      const dir = direction(token);
      const pieces = BREAKABLE.test(token) ? token.split(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}、。，！？])/u) : [token];
      for (const piece of pieces) {
        let units = unitsOf(piece, bold);
        if (!units.length) continue;
        let w = units.reduce((n, u) => n + u.width, 0) * size;
        if (used && used + gap * SPACE * size + w > width) end();
        while (w > width && units.length > 1) {
          let n = 0;
          let sum = 0;
          while (n < units.length && (n === 0 || sum + units[n].width * size <= width)) sum += units[n++].width * size;
          words.push({ units: units.slice(0, n), width: sum, gap: 0, dir });
          end();
          units = units.slice(n);
          w = units.reduce((t, u) => t + u.width, 0) * size;
        }
        if (!units.length) continue;
        words.push({ units, width: w, gap, dir });
        used += gap * SPACE * size + w;
        gap = 0;
      }
    }
    end();
  }
  for (const line of lines) {
    line.width = line.words.reduce((n, w) => n + w.width + w.gap * SPACE * size, 0);
    line.up = 0.95 * size;
    line.down = 0.35 * size;
    for (const w of line.words) {
      for (const u of w.units) {
        line.up = Math.max(line.up, u.top * size + 1);
        line.down = Math.max(line.down, -u.bottom * size + 1);
      }
    }
  }
  return lines;
}

function lineOps(line, x, y, size) {
  let ops = "";
  let font = "";
  let codes = "";
  const show = () => {
    if (codes) ops += `<${codes}> Tj\n`;
    codes = "";
  };
  const put = (unit) => {
    if (unit.font !== font) {
      show();
      font = unit.font;
      ops += `/${font} ${num(size)} Tf\n`;
    }
    codes += hex2(unit.code);
  };
  const words = visualOrder(line.words);
  if (words === line.words) {
    ops += `1 0 0 1 ${num(x)} ${num(y)} Tm\n`;
    for (const word of words) {
      if (!font && word.gap) {
        font = "F1";
        ops += `/F1 ${num(size)} Tf\n`;
      }
      codes += "20".repeat(word.gap);
      word.units.forEach(put);
    }
    show();
    return ops;
  }
  let at = x;
  const placed = new Map();
  words.forEach((word, i) => {
    if (i) at += Math.max(word.gap, words[i - 1].gap, 1) * SPACE * size;
    placed.set(word, at);
    at += word.width;
  });
  for (const word of line.words) {
    ops += `1 0 0 1 ${num(placed.get(word))} ${num(y)} Tm\n`;
    word.units.forEach(put);
    codes += "20";
    show();
  }
  return ops;
}

const FILE_LABELS = { photo: "Photo", sticker: "Sticker", voice: "Voice message", audio: "Audio", video: "Video", gif: "GIF", contact: "Contact card", document: "Document" };

function peopleLine(names) {
  if (names.length <= 1) return names[0] || "";
  if (names.length <= 6) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 5).join(", ")} and ${names.length - 5} others`;
}

function shorten(text, length) {
  let out = "";
  for (const { text: piece } of clusters(text)) {
    if (out && out.length + piece.length > length) break;
    out += piece;
  }
  return `${out.trimEnd()}…`;
}

export async function buildChatPdf({ title, messages, order, settings, drawer, loadPhoto, hasFile = () => true, onProgress = () => {}, now = new Date() }) {
  const [pageW, pageH] = PAGES[settings.page] || PAGES.a4;
  const left = MARGIN + GUTTER;
  const textW = pageW - MARGIN - left;
  const floor = MARGIN + 14;
  const pdf = createWriter();
  const catalog = pdf.reserve();
  const tree = pdf.reserve();
  const info = pdf.reserve();
  const fontDict = pdf.reserve();
  const fonts = createFonts(pdf, drawer);
  const wrap = (text, size, width, bold) => breakLines(text, size, width, fonts.unitsOf, bold);

  const pages = [];
  const marks = [];
  const colors = new Map();
  const counts = { photos: 0, failed: 0, missing: 0 };
  let page = null;
  let y = 0;

  const draw = (line, x, baseline, size, color) => {
    page.ops += `BT ${color} rg\n${lineOps(line, x, baseline, size)}ET\n`;
  };
  const oneLine = (text, size, width, bold) => {
    const [line, ...more] = wrap(text, size, width, bold);
    return more.length ? wrap(shorten(text, Math.max(8, Math.floor(text.length / (more.length + 1)) - 4)), size, width, bold)[0] : line;
  };

  async function closePage() {
    if (!page) return;
    await fonts.flush();
    pdf.object(page.content, "/Filter /FlateDecode", await flate(enc.encode(page.ops)));
    page.ops = "";
  }

  async function openPage(day) {
    await closePage();
    page = { id: pdf.reserve(), content: pdf.reserve(), footer: pdf.reserve(), images: [], ops: "" };
    pages.push(page);
    y = pageH - MARGIN;
    if (pages.length === 1) return;
    const date = wrap(formatDay(day), SMALL, 200)[0];
    draw(date, pageW - MARGIN - date.width, y - SMALL, SMALL, QUIET);
    draw(oneLine(title, SMALL, pageW - 2 * MARGIN - date.width - 20), MARGIN, y - SMALL, SMALL, QUIET);
    y -= 26;
  }

  const rule = () => {
    page.ops += `${RULE} RG 0.6 w ${num(MARGIN)} ${num(y)} m ${num(pageW - MARGIN)} ${num(y)} l S\n`;
  };
  const place = (line, x, size, color) => {
    y -= line.up;
    draw(line, line.rtl ? x + textW - line.width : x, y, size, color);
    y -= line.down;
  };

  const picked = messages.filter((m) => {
    const day = dayOf(m, order);
    return day >= settings.from && day <= settings.to;
  });
  if (!picked.length) return { empty: true };
  const firstDay = dayOf(picked[0], order);
  const lastDay = dayOf(picked[picked.length - 1], order);
  const names = [];
  for (const m of picked) {
    if (!m.sender || colors.has(m.sender)) continue;
    colors.set(m.sender, COLORS[colors.size % COLORS.length]);
    names.push(m.sender);
  }

  await openPage(firstDay);
  for (const line of wrap(title, 18, pageW - 2 * MARGIN, true).slice(0, 3)) {
    y -= line.up;
    draw(line, MARGIN, y, 18, INK);
    y -= line.down;
  }
  y -= 4;
  const written = picked.filter((m) => m.sender).length;
  const facts = [
    firstDay === lastDay ? formatDay(firstDay, true) : `${formatDay(firstDay)} to ${formatDay(lastDay)}`,
    `${written.toLocaleString("en")} ${written === 1 ? "message" : "messages"}${names.length ? ` from ${peopleLine(names)}` : ""}`,
  ];
  for (const fact of facts) {
    for (const line of wrap(fact, 9, pageW - 2 * MARGIN)) {
      y -= line.up;
      draw(line, MARGIN, y, 9, QUIET);
      y -= line.down;
    }
  }
  y -= 10;
  rule();

  const months = Math.floor(firstDay / 100) !== Math.floor(lastDay / 100);
  let day = 0;
  let speaker = null;

  async function room(height, m) {
    if (y - height >= floor) return false;
    await openPage(day);
    if (m && m.sender) heading(m);
    return true;
  }

  function heading(m) {
    speaker = m.sender;
    place(oneLine(m.sender, BODY, textW, true), left, BODY, colors.get(m.sender));
    y -= 1;
  }

  async function lines(text, size, color, m, state, indent = 0) {
    for (const line of wrap(text, size, textW - indent)) {
      await room(line.up + line.down, m);
      if (state.first) stamp(m, line.up);
      state.first = false;
      place(line, left + indent, size, color);
    }
  }

  function stamp(m, up) {
    draw(wrap(m.time, 7.5, GUTTER - 4)[0], MARGIN, y - up, 7.5, QUIET);
  }

  const isPicture = (item) => item?.kind === "file" && (item.type === "photo" || item.type === "sticker") && hasFile(item.name);

  async function openShot(item) {
    if (settings.photos === "none") return null;
    const shot = await loadPhoto(item.name);
    if (!shot) return null;
    const [boxW, boxH] = PHOTO[item.type];
    const k = Math.min(boxW / shot.width, boxH / shot.height, 0.75);
    return { ...shot, w: shot.width * k, h: shot.height * k };
  }

  function photo(shot, m, state) {
    const { w, h } = shot;
    if (state.first) stamp(m, BODY);
    state.first = false;
    const id = pdf.reserve();
    pdf.object(id, `/Type /XObject /Subtype /Image /Width ${shot.width} /Height ${shot.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, shot.jpeg);
    page.images.push(id);
    y -= 3 + h;
    page.ops += `q ${num(w)} 0 0 ${num(h)} ${num(left)} ${num(y)} cm /P${id} Do Q\n`;
    y -= 4;
    counts.photos++;
  }

  for (let i = 0; i < picked.length; i++) {
    const m = picked[i];
    if (i % 250 === 0) onProgress(i, picked.length);
    const today = dayOf(m, order);
    let shot = !m.system && isPicture(m.items[0]) ? await openShot(m.items[0]) : null;
    const opening = 24 + (shot ? shot.h : 0);
    if (today !== day) {
      const previous = day;
      day = today;
      speaker = null;
      if (y - 52 - opening < floor) await openPage(day);
      else y -= 14;
      const line = wrap(formatDay(day, true), 11, textW, true)[0];
      y -= line.up;
      const bookmark = months ? Math.floor(day / 100) !== Math.floor(previous / 100) : true;
      if (bookmark) marks.push({ page: page.id, y: y + line.up + 6, text: months ? `${MONTHS[(Math.floor(day / 100) % 100) - 1]} ${Math.floor(day / 10000)}` : formatDay(day) });
      draw(line, MARGIN, y, 11, INK);
      y -= line.down + 3;
      rule();
      y -= 5;
    }

    if (m.system) {
      speaker = null;
      y -= 4;
      await lines(m.items[0].text, SMALL + 0.5, QUIET, m, { first: true });
      y -= 2;
      continue;
    }

    if (speaker !== m.sender) {
      y -= 7;
      if (y - 14 - opening < floor) await openPage(day);
      heading(m);
    } else y -= 2;

    const state = { first: true };
    for (const [n, item] of m.items.entries()) {
      if (item.kind === "text") {
        await lines(item.text, BODY, m.notice ? QUIET : INK, m, state);
        continue;
      }
      if (item.kind === "file") {
        const picture = item.type === "photo" || item.type === "sticker";
        const there = hasFile(item.name);
        if (n && isPicture(item)) shot = await openShot(item);
        if (picture && there && shot) {
          await room(shot.h + 7, m);
          photo(shot, m, state);
          shot = null;
          continue;
        }
        let note = "";
        if (!there) {
          note = " (not in the export)";
          counts.missing++;
        } else if (picture && settings.photos !== "none") {
          note = " (couldn't be opened)";
          counts.failed++;
        }
        await lines(`[${FILE_LABELS[item.type]}] ${item.name}${note}`, 9, QUIET, m, state);
        continue;
      }
      if (item.kind === "omitted") {
        const what = item.label ? `[${item.label}, left out of the export]${item.name ? ` ${item.name}` : ""}` : `[${item.name}]`;
        await lines(what, 9, QUIET, m, state);
        continue;
      }
      await lines(item.text, 9, QUIET, m, state);
    }
    if (m.edited) await lines("Edited", 7.5, QUIET, m, state);
  }
  onProgress(picked.length, picked.length);
  await closePage();

  for (let i = 0; i < pages.length; i++) {
    const line = wrap(`Page ${i + 1} of ${pages.length}`, SMALL, 200)[0];
    pdf.object(pages[i].footer, "", enc.encode(`BT ${QUIET} rg\n${lineOps(line, (pageW - line.width) / 2, MARGIN - 14, SMALL)}ET`));
    const images = pages[i].images.length ? ` /XObject << ${pages[i].images.map((id) => `/P${id} ${id} 0 R`).join(" ")} >>` : "";
    pdf.object(
      pages[i].id,
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font ${fontDict} 0 R${images} >> /Contents [${pages[i].content} 0 R ${pages[i].footer} 0 R] >>`,
    );
  }
  await fonts.finish(fontDict);

  const outline = pdf.reserve();
  const ids = marks.map(() => pdf.reserve());
  marks.forEach((mark, i) => {
    const links = `${i ? `/Prev ${ids[i - 1]} 0 R ` : ""}${i < ids.length - 1 ? `/Next ${ids[i + 1]} 0 R ` : ""}`;
    pdf.object(ids[i], `<< /Title ${pdfText(mark.text)} /Parent ${outline} 0 R ${links}/Dest [${mark.page} 0 R /XYZ 0 ${num(mark.y)} 0] >>`);
  });
  pdf.object(outline, `<< /Type /Outlines /First ${ids[0]} 0 R /Last ${ids[ids.length - 1]} 0 R /Count ${ids.length} >>`);
  pdf.object(tree, `<< /Type /Pages /Kids [${pages.map((p) => `${p.id} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  pdf.object(catalog, `<< /Type /Catalog /Pages ${tree} 0 R /Outlines ${outline} 0 R >>`);
  const stamped = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  pdf.object(info, `<< /Title ${pdfText(title)} /Producer (Quick Utility Tools) /CreationDate (D:${stamped}Z) >>`);
  return { blob: pdf.finish(catalog, info), pages: pages.length, messages: written, ...counts };
}
