const CHAR_WIDTHS = [
  [/[ijl.,:;'|!]/, 0.25],
  [/[ frt()\[\]/\\-]/, 0.31],
  [/[mwMW@%]/, 0.86],
  [/[A-Z&]/, 0.69],
];

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const BANKS = [
  { id: "sbi", name: "State Bank of India", ifsc: "SBIN", match: /state bank of india/i },
  { id: "hdfc", name: "HDFC Bank", ifsc: "HDFC", match: /hdfc bank/i },
  { id: "axis", name: "Axis Bank", ifsc: "UTIB", match: /axis bank|statement of axis account/i },
  { id: "kotak", name: "Kotak Mahindra Bank", ifsc: "KKBK", match: /kotak mahindra/i },
  { id: "pnb", name: "Punjab National Bank", ifsc: "PUNB", match: /punjab national bank/i },
  { id: "bob", name: "Bank of Baroda", ifsc: "BARB", match: /bank of baroda/i },
  { id: "canara", name: "Canara Bank", ifsc: "CNRB", match: /canara bank/i },
  { id: "union", name: "Union Bank of India", ifsc: "UBIN", match: /union bank of india/i },
  { id: "idfc", name: "IDFC FIRST Bank", ifsc: "IDFB", match: /idfc first/i },
  { id: "indusind", name: "IndusInd Bank", ifsc: "INDB", match: /indusind bank/i },
  { id: "yes", name: "Yes Bank", ifsc: "YESB", match: /yes bank/i },
  { id: "federal", name: "Federal Bank", ifsc: "FDRL", match: /federal bank/i },
  { id: "idbi", name: "IDBI Bank", ifsc: "IBKL", match: /idbi bank/i },
  { id: "indian", name: "Indian Bank", ifsc: "IDIB", match: /\bindian bank\b/i },
  { id: "boi", name: "Bank of India", ifsc: "BKID", match: /\bbank of india\b/i },
  { id: "central", name: "Central Bank of India", ifsc: "CBIN", match: /central bank of india/i },
  { id: "icici", name: "ICICI Bank", ifsc: "ICIC", match: /icici bank/i },
];

const LAYOUTS = {
  sbi: ["date value desc ref debit credit balance"],
  hdfc: ["date desc ref value debit credit balance"],
  icici: [
    "value date ref desc debit credit balance",
    "date ref desc debit credit balance",
    "date mode desc credit debit balance",
    "date desc ref debit credit balance",
  ],
  axis: ["date ref desc debit credit balance"],
  kotak: ["date desc ref debit credit balance", "date desc ref amount balance"],
  pnb: ["date ref debit credit balance desc", "date debit credit balance ref desc", "date ref amount mark balance desc"],
};

const WRAP_DEFAULT = { axis: "up", icici: "around" };

const KINDS = [
  ["date", /^(txn|tran|trans|transaction|post|posting|posted|booking)?(date|dt)((and)?time)?$/],
  ["value", /^(value|val|effective|entry)(date|dt)$/],
  ["desc", /^(narrations?|descriptions?|particulars|details|remarks|transactions?|(txn|tran|trans|transaction|account)(remarks|details?|descriptions?|particulars|narration)|paymenttypeanddetails|detailsoftransactions?|particularsnarration|descriptionnarration|narrationdescription)$/],
  ["mark", /^(drcr|crdr|type|(txn|tran|transaction)type|(drcr|crdr)indicator)$/],
  ["amount", /^((txn|tran|transaction)?(amount|amt)(drcr|crdr)?|(withdrawa?ls?|debits?)(dr)?(or)?(deposits?|credits?)(cr)?(amount|amt)?|drcramount)$/],
  ["debit", /^(debits?|withdrawa?ls?|dr|moneyout|paidout)(dr|debit)?(amount|amt)?(dr)?$/],
  ["credit", /^(credits?|deposits?|cr|moneyin|paidin)(cr|credit)?(amount|amt)?(cr)?$/],
  ["balance", /^(closing|running|available|avail|ledger|book)?(balance|bal)(amount|amt)?(cr|dr|crdr|drcr)?$/],
  ["ref", /^((chq|chqs|cheque|cheq|check|instruments?|inst|ref|reference|voucher|utr)(nos?|number|num|id|details)?|(tran|trans|txn|transaction)(nos?|number|num|id|ref|refno))+$/],
  ["mode", /^mode$/],
  ["sweep", /^(auto)?sweep$/],
  ["unsweep", /^reverse(sweep)?$/],
  ["other", /^(#|s|si|sl|sr|serial|no|(s|si|sl|sr|serial)(no|number)|init(iating)?br(anch)?|br|branch(code|name)?|code|alpha|sol(id)?|channel|location|currency)$/],
];

const SUMMARY = [
  ["opening", /^(opening(balance|bal)|balancebf)$/],
  ["closing", /^(closing(balance|bal)|balancecf)$/],
  ["debits", /^(debits|total(debits?|withdrawals?)(amount|amt)?|(debits?|withdrawals?)total)$/],
  ["credits", /^(credits|total(credits?|deposits?)(amount|amt)?|(credits?|deposits?)total)$/],
  ["debitCount", /^(dr|debit|withdrawal)count$/],
  ["creditCount", /^(cr|credit|deposit)count$/],
];

const NUMERIC = new Set(["debit", "credit", "amount", "balance", "sweep", "unsweep"]);
const TEXT = new Set(["desc", "ref", "mode"]);

const OPENING_ROW = /^(opening bal(ance)?|balance b\/?f|b\/f|balance brought forward|brought forward|balance forward)\b/i;
const CLOSING_ROW = /^(closing bal(ance)?|balance c\/?f|c\/f|balance carried forward|carried forward|carry forward)\b/i;
const TOTAL_ROW = /^((page|sub|grand|transactions?|statement|period|cumulative)[ -]*)?totals?\b/i;
const END_LINE = /^(\W*statement summary|\W*end of (the )?statement|\W*account summary|legends?\b)/i;
const STOP_LINE = /^(statement (summary|generated)|this is a |computer generated|\*|end of |legends?\b|unless the |disclaimer|generated (on|by)|registered office|regd|contents of this|for any (further|query)|https?:|toll free|customer care)/i;
const FOOTER_WORD = /^(page\b|statement of|notes?\b|important|please |www\.)/i;
const MARK_WORD = /^[([]?(cr|dr)\.?[)\]]?$/i;
const CURRENCY = /^(₹|rs\.?|inr)$/i;
const ACCOUNT = /(?:account|a\/c|acct)\.?\s*(?:number|no|num)\b\.?\s*(?:\(inr\))?\s*[:-]*\s*((?:[xX*\d]{2,}[ -]?){1,6})/i;

const squash = (s) => s.toLowerCase().replace(/\b(inr|rupees|rs)\b/g, "").replace(/[^a-z#]/g, "");

function median(list) {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  return s[s.length >> 1];
}

function charWidth(ch) {
  for (const [re, w] of CHAR_WIDTHS) if (re.test(ch)) return w;
  return 0.55;
}

export function pageWords(content, viewport) {
  const vt = viewport.transform;
  const words = [];
  content.items.forEach((item, index) => {
    if (!item.str || !item.str.trim() || !item.transform) return;
    const t = item.transform;
    const a = vt[0] * t[0] + vt[2] * t[1];
    const b = vt[1] * t[0] + vt[3] * t[1];
    if (a <= 0 || Math.abs(b) > Math.abs(a) * 0.05) return;
    const h = Math.hypot(vt[0] * t[2] + vt[2] * t[3], vt[1] * t[2] + vt[3] * t[3]) || item.height || 8;
    const x = vt[0] * t[4] + vt[2] * t[5] + vt[4];
    const y = vt[1] * t[4] + vt[3] * t[5] + vt[5];
    words.push(...splitWords(item.str, x, y, item.width * (viewport.scale || 1), h, index));
  });
  return { width: viewport.width, height: viewport.height, words };
}

export function splitWords(str, x, y, width, h, item = 0) {
  const uniform = /(^|\S)\s{3,}\S/.test(str);
  const sizes = [...str].map((ch) => (uniform ? 1 : charWidth(ch)));
  const total = sizes.reduce((n, w) => n + w, 0) || 1;
  const words = [];
  let at = 0;
  let word = null;
  [...str].forEach((ch, i) => {
    const x0 = x + (width * at) / total;
    at += sizes[i];
    const x1 = x + (width * at) / total;
    if (/\s/.test(ch)) {
      word = null;
      return;
    }
    if (!word) {
      word = { t: "", x0, x1, y, h, item };
      words.push(word);
    }
    word.t += ch;
    word.x1 = x1;
  });
  return words;
}

function dropPageMark(line) {
  const { words } = line;
  const at = words.findIndex((w, i) => /^page$/i.test(w.t) && (!i || w.item !== words[i - 1].item || w.x0 - words[i - 1].x1 > w.h));
  if (at < 0) return;
  const m = /^page\s*(no\s*\.?)?\s*[:.]*\s*\d+(\s*(of|\/)\s*\d+)?(?=\s|$)/i.exec(words.slice(at).map((w) => w.t).join(" "));
  if (m) words.splice(at, m[0].split(" ").length);
}

function toLines(page, index) {
  const words = [...page.words].sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const lines = [];
  for (const w of words) {
    const line = lines.findLast((l) => Math.abs(l.y - w.y) <= Math.max(1.2, 0.28 * Math.min(l.h, w.h)));
    if (line) line.words.push(w);
    else lines.push({ page: index, y: w.y, h: w.h, words: [w] });
  }
  for (const line of lines) {
    line.words.sort((a, b) => a.x0 - b.x0);
    line.words = line.words.filter((w, i, all) => !all.slice(Math.max(0, i - 4), i).some((p) => p.t === w.t && Math.abs(p.x0 - w.x0) < 1.5));
    dropPageMark(line);
    line.text = line.words.map((w) => w.t).join(" ");
  }
  return lines.filter((l) => l.words.length).sort((a, b) => a.y - b.y);
}

export function parseMoney(text) {
  let s = text.trim().replace(/^(₹|rs\.?|inr)\s*/i, "");
  let mark = null;
  const m = /[([]?\s*(cr|dr)\.?\s*[)\]]?$/i.exec(s);
  if (m && /\d/.test(s.slice(0, m.index))) {
    mark = m[1].toLowerCase();
    s = s.slice(0, m.index).trim();
  }
  let sign = 1;
  if (/^\(.*\)$/.test(s)) {
    sign = -1;
    s = s.slice(1, -1);
  }
  if (/^[-−–+]/.test(s)) {
    if (s[0] !== "+") sign = -1;
    s = s.slice(1).trim();
  } else if (/\d[-−]$/.test(s)) {
    sign = -1;
    s = s.slice(0, -1);
  }
  s = s.replace(/^(₹|rs\.?|inr)\s*/i, "");
  const p = /^(\d+|\d{1,3}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+)?(?:\.(\d{1,2}))?$/.exec(s);
  if (!p || (!p[1] && !p[2])) return null;
  const whole = (p[1] || "0").replace(/,/g, "");
  if (whole.length > 13) return null;
  return {
    paise: sign * (Number(whole) * 100 + Number((p[2] || "0").padEnd(2, "0"))),
    mark,
    strong: Boolean(p[2]) && p[2].length === 2,
  };
}

function makeDate(y, m, d) {
  if (y < 100) y += 2000;
  if (y < 1990 || y > 2099) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}

const monthNumber = (s) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;

export function parseDate(text) {
  const s = text.trim();
  let m = /^(\d{1,2})\s?([-/.])\s?(\d{1,2})\s?\2\s?(\d{4}|\d{2})(?!\d)/.exec(s);
  if (m) {
    const iso = makeDate(+m[4], +m[3], +m[1]);
    return iso && { iso, rest: s.slice(m[0].length).trim() };
  }
  m = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/.exec(s);
  if (m) {
    const iso = makeDate(+m[1], +m[3], +m[4]);
    return iso && { iso, rest: s.slice(m[0].length).trim() };
  }
  m = /^(\d{1,2})(?:st|nd|rd|th)?[-/. ]*([a-z]{3,9})\.?[-/. ,']*(\d{4}|\d{2})(?!\d)/i.exec(s);
  if (m && monthNumber(m[2])) {
    const iso = makeDate(+m[3], monthNumber(m[2]), +m[1]);
    return iso && { iso, rest: s.slice(m[0].length).trim() };
  }
  m = /^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?!\d)/i.exec(s);
  if (m && monthNumber(m[1])) {
    const iso = makeDate(+m[3], monthNumber(m[1]), +m[2]);
    return iso && { iso, rest: s.slice(m[0].length).trim() };
  }
  return null;
}

function partialDate(text) {
  const s = text.trim();
  const short = /^(\d{1,2})[-/.](\d{1,2})[-/.]?$/.exec(s);
  if (short) return Boolean(makeDate(2000, +short[2], +short[1]));
  const m = /^\d{1,2}[-/. ]?([a-z]{3,9})[-/.,]?$/i.exec(s);
  return Boolean(m && monthNumber(m[1]));
}

const stripTime = (s) => s.replace(/\b\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*([ap]\.?m\.?)?/gi, "").trim();

function kindOf(text, table = KINDS) {
  const key = text.trim() === "#" ? "#" : squash(text);
  if (!key) return null;
  for (const [kind, re] of table) if (re.test(key)) return kind;
  return null;
}

function segmentLabels(words, table = KINDS) {
  const n = words.length;
  const best = [{ cost: 0, cells: [] }];
  for (let end = 1; end <= n; end++) {
    for (let start = Math.max(0, end - 6); start < end; start++) {
      if (!best[start]) continue;
      const part = words.slice(start, end);
      if (part.some((w, i) => i && w.x0 - part[i - 1].x1 > 0.95 * w.h)) continue;
      const text = part.map((w) => w.t).join(" ");
      const kind = kindOf(text, table);
      if (!kind && part.length > 1) continue;
      const cost = best[start].cost + (kind ? 1 : 3.5);
      if (!best[end] || cost < best[end].cost) {
        best[end] = { cost, cells: [...best[start].cells, { x0: part[0].x0, x1: part.at(-1).x1, text, kind }] };
      }
    }
  }
  return best[n].cells;
}

function headerCells(lines) {
  const cells = [];
  lines.forEach((line, row) => {
    const parts = [];
    for (const w of line.words) {
      const last = parts.at(-1);
      if (last && w.x0 - last.x1 < 0.55 * w.h) {
        last.words.push(w);
        last.x1 = w.x1;
      } else {
        parts.push({ words: [w], x0: w.x0, x1: w.x1, row });
      }
    }
    for (const part of parts) {
      let host = null;
      let most = 0;
      for (const c of cells) {
        const overlap = Math.min(c.x1, part.x1) - Math.max(c.x0, part.x0);
        if (c.row !== row && overlap > most) {
          most = overlap;
          host = c;
        }
      }
      if (host) {
        host.words.push(...part.words);
        host.x0 = Math.min(host.x0, part.x0);
        host.x1 = Math.max(host.x1, part.x1);
      } else {
        cells.push(part);
      }
    }
  });
  const out = [];
  for (const c of cells) {
    const text = c.words.map((w) => w.t).join(" ");
    const kind = kindOf(text);
    if (!kind && lines.length === 1 && c.words.length > 1) out.push(...segmentLabels(c.words));
    else out.push({ x0: c.x0, x1: c.x1, text, kind });
  }
  return out.sort((a, b) => a.x0 - b.x0);
}

function scoreHeader(cells) {
  const kinds = new Set(cells.map((c) => c.kind).filter(Boolean));
  const dated = kinds.has("date") || kinds.has("value");
  const money = (kinds.has("debit") && kinds.has("credit")) || kinds.has("amount");
  if (!dated || !money || !(kinds.has("balance") || kinds.has("desc"))) return -1;
  const unknown = cells.filter((c) => !c.kind).length;
  if (unknown > 2 || kinds.size < 3) return -1;
  return kinds.size * 2 - unknown * 3;
}

function findHeader(lines, at) {
  let best = null;
  for (let span = 1; span <= 4 && at + span <= lines.length; span++) {
    const group = lines.slice(at, at + span);
    const last = group.at(-1);
    if (span > 1 && last.y - group.at(-2).y > 2 * Math.max(last.h, group[0].h)) break;
    if (last.words.some((w) => parseMoney(w.t)?.strong) || parseDate(last.text)) break;
    const options = [headerCells(group)];
    if (span === 1) options.push(segmentLabels(group[0].words));
    for (const cells of options) {
      const score = scoreHeader(cells);
      if (score >= 0 && (!best || score > best.score || (score === best.score && span > best.span))) best = { score, span, cells };
    }
  }
  if (!best) return null;
  const seen = new Set();
  const cols = best.cells.map((c) => {
    let kind = c.kind || "other";
    if (kind === "date" && seen.has("date")) kind = seen.has("value") ? "other" : "value";
    if (kind !== "other" && seen.has(kind)) kind = "other";
    seen.add(kind);
    return { kind, x0: c.x0, x1: c.x1, text: c.text };
  });
  if (!seen.has("date")) cols.find((c) => c.kind === "value").kind = "date";
  if (seen.has("amount") && seen.has("debit") && seen.has("credit")) cols.find((c) => c.kind === "amount").kind = "other";
  return { cols, span: best.span };
}

function lineTokens(line) {
  if (line.tokens) return line.tokens;
  const words = line.words;
  const tokens = [];
  const used = new Set();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const money = parseMoney(w.t);
    if (!money) continue;
    const token = { ...money, x0: w.x0, x1: w.x1, words: [i], text: w.t };
    const prev = words[i - 1];
    if (prev && CURRENCY.test(prev.t) && w.x0 - prev.x1 < 0.7 * w.h) {
      token.x0 = prev.x0;
      token.words.unshift(i - 1);
    }
    const next = words[i + 1];
    if (next && !money.mark && MARK_WORD.test(next.t) && next.x0 - w.x1 < 0.7 * w.h) {
      token.mark = /cr/i.test(next.t) ? "cr" : "dr";
      token.x1 = next.x1;
      token.words.push(i + 1);
    }
    const before = words[token.words[0] - 1];
    const after = words[token.words.at(-1) + 1];
    token.embedded =
      Boolean(before && token.x0 - before.x1 < 0.45 * w.h && !parseMoney(before.t)?.strong) ||
      Boolean(after && after.x0 - token.x1 < 0.45 * w.h && /[a-z]/i.test(after.t) && !MARK_WORD.test(after.t));
    if (token.words.some((k) => used.has(k))) continue;
    token.words.forEach((k) => used.add(k));
    tokens.push(token);
  }
  line.tokens = tokens;
  return tokens;
}

function clusterBy(tokens, edge, tolerance) {
  const sorted = [...tokens].sort((a, b) => edge(a) - edge(b));
  const clusters = [];
  for (const t of sorted) {
    const last = clusters.at(-1);
    if (last && edge(t) - last.max <= tolerance) {
      last.max = edge(t);
      last.tokens.push(t);
    } else {
      clusters.push({ min: edge(t), max: edge(t), tokens: [t] });
    }
  }
  for (const c of clusters) {
    c.x0 = Math.min(...c.tokens.map((t) => t.x0));
    c.x1 = Math.max(...c.tokens.map((t) => t.x1));
  }
  return clusters;
}

const EDGES = [(t) => t.x1, (t) => t.x0, (t) => (t.x0 + t.x1) / 2];

function overlapOf(a, b) {
  return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
}

function injections(count, total) {
  const out = [];
  const walk = (start, picked) => {
    if (picked.length === count) {
      out.push(picked);
      return;
    }
    for (let i = start; i < total; i++) walk(i + 1, [...picked, i]);
  };
  walk(0, []);
  return out;
}

function moneyColumns(table) {
  const cols = table.cols.filter((c) => NUMERIC.has(c.kind));
  const left = Math.min(...cols.map((c) => c.x0)) - 45;
  const right = Math.max(...cols.map((c) => c.x1)) + 45;
  const dateCol = table.cols.find((c) => c.kind === "date");
  const nextCol = table.cols[table.cols.indexOf(dateCol) + 1];
  const dated = (line) => line.words.some((w, i) => w.x0 < (nextCol ? nextCol.x1 : right) && w.x0 > dateCol.x0 - 60 && w.x0 < dateCol.x1 + 20 && parseDate(line.words.slice(i, i + 3).map((v) => v.t).join(" ")));
  const pick = (lines, test) => lines.flatMap((l) => lineTokens(l).filter((t) => t.x1 > left && t.x0 < right && test(t)));
  let source = table.lines.filter(dated);
  let tokens = pick(source, (t) => t.strong && !t.embedded);
  if (!tokens.length) {
    source = table.lines.filter((l) => !TOTAL_ROW.test(l.text) && !END_LINE.test(l.text));
    tokens = pick(source, (t) => t.strong && !t.embedded);
  }
  if (!tokens.length) tokens = pick(table.lines.filter(dated), (t) => !t.embedded && t.x1 > left + 40);
  if (!tokens.length) return null;
  const tolerance = Math.max(2.2, table.h * 0.3);
  let best = null;
  for (const edge of EDGES) {
    const clusters = clusterBy(tokens, edge, tolerance);
    if (!best || clusters.length < best.clusters.length) best = { edge, clusters };
  }
  const { edge } = best;
  let { clusters } = best;
  if (clusters.length > cols.length) {
    const most = Math.max(...clusters.map((c) => c.tokens.length));
    clusters = clusters.filter((c) => c.tokens.length >= most * 0.08 || cols.some((col) => overlapOf(c, col) > 0));
  }
  const nearest = (c) => cols.reduce((n, col, i) => (overlapOf(c, col) > overlapOf(c, cols[n]) ? i : n), 0);
  let maps;
  if (clusters.length === cols.length) {
    maps = [clusters.map((_, i) => i)];
  } else if (clusters.length > cols.length) {
    maps = [clusters.map(nearest)];
  } else {
    const near = clusters.map(nearest);
    const all = injections(clusters.length, cols.length);
    const distance = (map) => map.reduce((n, col, i) => n - Math.min(0, overlapOf(clusters[i], cols[col])), 0) - map.reduce((n, col, i) => n + Math.max(0, overlapOf(clusters[i], cols[col])), 0) / 1000;
    all.sort((a, b) => distance(a) - distance(b));
    const solid = clusters.every((c, i) => {
      const hits = cols.filter((col) => overlapOf(c, col) > 0);
      return hits.length === 1 && hits[0] === cols[near[i]];
    }) && new Set(near).size === near.length;
    maps = solid ? [near] : all;
  }
  return { cols, clusters, edge, tolerance, maps };
}

function textStart(table, from, to) {
  const starts = [];
  for (const line of table.lines) {
    line.words.forEach((w, i) => {
      const prev = line.words[i - 1];
      const gap = prev ? w.x0 - prev.x1 : Infinity;
      if (w.x0 > from && w.x0 <= to + 0.5 && gap >= (prev && prev.item !== w.item ? 0.32 : 0.6) * w.h) starts.push({ x0: w.x0, x1: w.x0 });
    });
  }
  const clusters = clusterBy(starts, (s) => s.x0, 1.6);
  if (!clusters.length) return null;
  const most = Math.max(...clusters.map((c) => c.tokens.length));
  const pick = clusters.find((c) => c.tokens.length === most);
  return most >= Math.max(1, table.rows * 0.3) ? pick.min : null;
}

function gutter(table, from, to, target) {
  const spans = table.lines.flatMap((l) => l.words).filter((w) => w.x1 > from && w.x0 < to).map((w) => [w.x0, w.x1]).sort((a, b) => a[0] - b[0]);
  const gaps = [];
  let at = from;
  for (const [x0, x1] of spans) {
    if (x0 > at) gaps.push([at, x0]);
    at = Math.max(at, x1);
  }
  if (at < to) gaps.push([at, to]);
  if (!gaps.length) return target;
  const pick = gaps.reduce((n, g) => (Math.abs(g[1] - target) < Math.abs(n[1] - target) ? g : n));
  return Math.max((pick[0] + pick[1]) / 2, pick[1] - 3);
}

function columnBounds(table, money, map) {
  const { cols } = table;
  const core = new Map();
  if (money) {
    money.clusters.forEach((c, i) => {
      const col = money.cols[map[i]];
      const old = core.get(col);
      core.set(col, old ? { x0: Math.min(old.x0, c.x0), x1: Math.max(old.x1, c.x1) } : { x0: c.x0, x1: c.x1 });
    });
  }
  const starts = [-Infinity];
  const edges = [null];
  for (let i = 1; i < cols.length; i++) {
    const a = cols[i - 1];
    const b = cols[i];
    const ca = core.get(a);
    const cb = core.get(b);
    const mid = (c) => (c.x0 + c.x1) / 2;
    if (NUMERIC.has(b.kind)) {
      const lo = ca ? ca.x1 : NUMERIC.has(a.kind) ? a.x1 : mid(a);
      const hi = cb ? cb.x0 : b.x0;
      starts.push(NUMERIC.has(a.kind) ? (lo + hi) / 2 : hi - 0.5);
      edges.push(null);
      continue;
    }
    const lo = ca ? ca.x1 : mid(a);
    const L = textStart(table, lo, Math.max(b.x1, lo + 1));
    edges.push(L);
    starts.push(L === null ? gutter(table, lo, Math.max(b.x1, lo + 1), b.x0) : L - 1);
  }
  for (let i = 1; i < starts.length; i++) starts[i] = Math.max(starts[i], starts[i - 1]);
  return { starts, edges, core };
}

function readLine(line, table, money, map, bounds) {
  const out = { line, page: line.page, y: line.y, figures: {}, bad: [], cells: {}, extra: [] };
  const tokens = lineTokens(line);
  const taken = new Set();
  if (money) {
    const candidates = [];
    for (const t of tokens) {
      const e = money.edge(t);
      let hit = null;
      money.clusters.forEach((c, i) => {
        const off = e < c.min ? c.min - e : e > c.max ? e - c.max : 0;
        if (off <= money.tolerance && (!hit || off < hit.off)) hit = { i, off };
      });
      if (!hit) {
        if (!t.strong || t.embedded) continue;
        money.clusters.forEach((c, i) => {
          const over = overlapOf(t, c);
          if (over > 0 && (!hit || over > hit.over)) hit = { i, off: money.tolerance + 1, over };
        });
        if (!hit) {
          const spare = money.cols.findIndex((c, i) => !map.includes(i) && overlapOf(t, c) > 0);
          if (spare >= 0) hit = { col: spare, off: money.tolerance + 2 };
        }
        if (!hit) continue;
      }
      candidates.push({ t, col: hit.col ?? map[hit.i], off: hit.off + (t.embedded ? 100 : 0) });
    }
    for (const c of candidates.sort((a, b) => a.off - b.off)) {
      const kind = money.cols[c.col].kind;
      if (out.figures[kind]) {
        if (c.off < 100) out.bad.push(c.t.text);
        else continue;
      } else {
        out.figures[kind] = c.t;
      }
      c.t.words.forEach((k) => taken.add(k));
    }
  }
  const { cols } = table;
  let prev = null;
  line.words.forEach((w, i) => {
    if (taken.has(i)) {
      prev = null;
      return;
    }
    let at = 0;
    while (at + 1 < cols.length && w.x0 >= bounds.starts[at + 1]) at++;
    const near = bounds.edges[at] !== null && Math.abs(w.x0 - bounds.edges[at]) < 2.2;
    if (prev && w.x0 - prev.w.x1 < 0.45 * w.h && !near && at !== prev.at && TEXT.has(cols[prev.at].kind)) at = prev.at;
    prev = { w, at };
    const kind = cols[at].kind;
    if (NUMERIC.has(kind)) {
      if (MARK_WORD.test(w.t) && !out.mark) out.mark = /cr/i.test(w.t) ? "cr" : "dr";
      else if (/^[-–—.*]+$/.test(w.t) || CURRENCY.test(w.t) || /^(nil|na|n\/a)$/i.test(w.t)) return;
      else out.extra.push({ w, kind });
      return;
    }
    if (kind === "mark") {
      if (/^(cr|credit|c)\.?$/i.test(w.t)) out.mark = "cr";
      else if (/^(dr|debit|d)\.?$/i.test(w.t)) out.mark = "dr";
      else out.extra.push({ w, kind });
      return;
    }
    (out.cells[kind] ||= []).push(w);
  });
  const text = (kind) => (out.cells[kind] || []).map((w) => w.t).join(" ");
  out.text = { desc: text("desc"), ref: text("ref"), mode: text("mode"), other: text("other") };
  for (const [key, kind] of [["date", "date"], ["valueDate", "value"]]) {
    const raw = text(kind);
    if (!raw) continue;
    const d = parseDate(raw);
    if (d) {
      out[key] = d.iso;
      const rest = stripTime(d.rest);
      if (rest && key === "date") out.text.desc = `${rest} ${out.text.desc}`.trim();
    } else {
      out[key + "Raw"] = raw;
      out[key + "Partial"] = partialDate(raw);
    }
  }
  const figures = Object.keys(out.figures);
  out.isMoney = figures.length > 0;
  out.isDate = Boolean(out.date || out.datePartial);
  out.free = [out.text.mode, out.text.desc, out.text.ref].filter(Boolean).join(" ");
  out.label = line.words.filter((w, i) => !taken.has(i)).map((w) => w.t).join(" ");
  return out;
}

function sumFigures(entry) {
  const v = (k) => entry.figures[k]?.paise;
  return { debit: v("debit"), credit: v("credit"), amount: v("amount"), balance: v("balance") };
}

function isContinuation(entry, table) {
  if (entry.isMoney || entry.date || entry.extra.length || entry.text.other) return false;
  if (entry.dateRaw && !/^(\d{4}|\d{2})$/.test(entry.dateRaw) && stripTime(entry.dateRaw)) return false;
  if (entry.valueDateRaw && !/^(\d{4}|\d{2})$/.test(entry.valueDateRaw) && stripTime(entry.valueDateRaw)) return false;
  if (!entry.free) return Boolean(entry.dateRaw || entry.valueDateRaw);
  const { text } = entry.line;
  if (STOP_LINE.test(text) || END_LINE.test(text)) return false;
  return !FOOTER_WORD.test(text) || isDescription(entry, table);
}

function isDescription(entry, table) {
  const [first] = entry.cells.desc || [];
  return Boolean(first) && first === entry.line.words[0] && (table.textEdge === null || first.x0 >= table.textEdge - 2);
}

function isLetterhead(entry, table) {
  const first = entry.cells.desc?.[0];
  return table.furniture.has(entry.line) && !(first && table.textEdge !== null && Math.abs(first.x0 - table.textEdge) < 2);
}

function pairAnchors(entries) {
  const anchors = [];
  const only = { date: [], money: [] };
  for (const e of entries) {
    if (e.isDate && e.isMoney) anchors.push({ parts: [e] });
    else if (e.isMoney) only.money.push(e);
    else if (e.isDate) only.date.push(e);
  }
  const free = new Set(only.date);
  const options = [];
  const plain = (m) => !(OPENING_ROW.test(m.label) || CLOSING_ROW.test(m.label) || TOTAL_ROW.test(m.label));
  for (const m of only.money) if (plain(m)) for (const d of only.date) options.push({ m, d, gap: Math.abs(m.y - d.y) });
  options.sort((a, b) => a.gap - b.gap);
  const matched = new Set();
  for (const { m, d, gap } of options) {
    if (matched.has(m) || !free.has(d) || gap > 2.6 * m.line.h) continue;
    const lo = Math.min(m.y, d.y);
    const hi = Math.max(m.y, d.y);
    if (anchors.some((a) => a.parts.some((p) => p.y > lo && p.y < hi))) continue;
    matched.add(m);
    free.delete(d);
    anchors.push({ parts: [m, d].sort((a, b) => a.y - b.y) });
  }
  for (const m of only.money) if (!matched.has(m)) anchors.push({ parts: [m], undated: true });
  for (const d of free) anchors.push({ parts: [d], unpriced: true });
  for (const a of anchors) {
    a.top = a.parts[0].y;
    a.bottom = a.parts.at(-1).y;
    a.above = [];
    a.below = [];
  }
  return anchors.sort((a, b) => a.top - b.top);
}

function splitGaps(before, lines, after) {
  const ys = [before, ...lines.map((l) => l.y), after];
  const gaps = ys.slice(1).map((y, i) => y - ys[i]);
  const order = gaps.map((g, i) => ({ g, i })).sort((a, b) => b.g - a.g);
  const clear = order[0].g > order[1].g * 1.18 && order[0].g - order[1].g > 0.8;
  return { split: order[0].i, clear, gaps };
}

function attachText(pages, table) {
  const votes = { down: 0, up: 0, around: 0 };
  let unclear = 0;
  for (const p of pages) {
    const { anchors, entries } = p;
    if (!anchors.length) continue;
    const reach = 1.9 * table.pitch;
    const free = entries.filter((e) => !anchors.some((a) => a.parts.includes(e)));
    p.between = [];
    for (let i = 0; i + 1 < anchors.length; i++) {
      const a = anchors[i];
      const b = anchors[i + 1];
      const lines = free.filter((e) => e.y > a.bottom && e.y < b.top && isContinuation(e, table));
      if (!lines.length) continue;
      const gap = splitGaps(a.bottom, lines, b.top);
      p.between.push({ a, b, lines, ...gap });
      if (!gap.clear) unclear++;
      else if (gap.split === lines.length) votes.down++;
      else if (gap.split === 0) votes.up++;
      else votes.around++;
    }
    for (const a of anchors) {
      const inside = free.filter((e) => e.y > a.top && e.y < a.bottom && isContinuation(e, table));
      a.inside = inside;
    }
    p.head = [];
    let y = anchors[0].top;
    for (const e of free.filter((v) => v.y < anchors[0].top).reverse()) {
      if (y - e.y > reach || !isContinuation(e, table) || isLetterhead(e, table)) break;
      p.head.unshift(e);
      y = e.y;
    }
    p.tail = [];
    y = anchors.at(-1).bottom;
    for (const e of free.filter((v) => v.y > anchors.at(-1).bottom)) {
      if (e.y - y > reach || !isContinuation(e, table) || isLetterhead(e, table)) break;
      p.tail.push(e);
      y = e.y;
    }
  }
  const used = pages.filter((p) => p.anchors.length);
  if (!used.length) return { unclear: false };
  if (used[0].head.length) votes.up += 2;
  if (used.at(-1).tail.length) votes.down += 2;
  let wrap = WRAP_DEFAULT[table.bank] || "down";
  const guessed = !votes.up && !votes.down && !votes.around;
  if (!guessed) {
    if (votes.around > Math.max(votes.up, votes.down) || (votes.up && votes.down && Math.min(votes.up, votes.down) * 3 >= Math.max(votes.up, votes.down))) wrap = "around";
    else wrap = votes.up > votes.down ? "up" : "down";
  }
  used.forEach((p, i) => {
    for (const { a, b, lines, split, clear } of p.between) {
      let cut = split;
      if (!clear) {
        if (wrap === "down") cut = lines.length;
        else if (wrap === "up") cut = 0;
        else cut = lines.filter((l) => l.y - a.bottom <= b.top - l.y).length;
      }
      a.below.push(...lines.slice(0, cut));
      b.above.push(...lines.slice(cut));
    }
    const first = p.anchors[0];
    const last = p.anchors.at(-1);
    const before = used[i - 1]?.anchors.at(-1);
    const after = used[i + 1]?.anchors[0];
    if (wrap === "down" && before) before.below.push(...p.head);
    else first.above.unshift(...p.head);
    if (wrap === "up" && after) after.above.unshift(...p.tail);
    else last.below.push(...p.tail);
  });
  return { unclear: unclear > 0 && guessed && !table.known };
}

function joinText(parts, bank) {
  let out = "";
  let last = "";
  for (const part of parts.filter(Boolean)) {
    out += !out || (bank === "hdfc" && last.length >= 40) ? part : ` ${part}`;
    last = part;
  }
  return out.replace(/\s+/g, " ").trim();
}

function buildEntry(anchor, table) {
  const parts = [...anchor.above, ...[...anchor.parts, ...(anchor.inside || [])].sort((a, b) => a.y - b.y), ...anchor.below];
  const main = anchor.parts.find((p) => p.isMoney) || anchor.parts[0];
  const dated = anchor.parts.find((p) => p.isDate);
  const label = main.label;
  const v = sumFigures(main);
  const page = main.page;
  const moved = v.debit || v.credit || v.amount;
  if (!dated || !moved) {
    const text = [main.text.mode, main.text.desc].filter(Boolean).join(" ") || label;
    const kind = [text, label].some((t) => OPENING_ROW.test(t)) ? "opening" : [text, label].some((t) => CLOSING_ROW.test(t)) ? "closing" : null;
    if (kind && v.balance !== undefined) return { type: "mark", kind, balance: signed(main.figures.balance), page };
    if (kind && v.amount !== undefined && !dated) return { type: "mark", kind, balance: signed(main.figures.amount), page };
    if (kind) return null;
  }
  if (!dated && TOTAL_ROW.test(label)) {
    return { type: "total", scope: /^page|^sub/i.test(label) ? "page" : "all", debit: Math.abs(v.debit ?? NaN), credit: Math.abs(v.credit ?? NaN), balance: v.balance === undefined ? null : signed(main.figures.balance), page };
  }
  const row = { type: "row", page, issues: [], date: "", valueDate: "", debit: null, credit: null, balance: null };
  row.date = dated?.date || "";
  if (dated && !row.date) {
    const tail = parts.filter((p) => p !== dated && p.dateRaw && /^(\d{4}|\d{2})$/.test(p.dateRaw)).map((p) => p.dateRaw)[0];
    const whole = tail && parseDate(`${dated.dateRaw}${/[-/.]$/.test(dated.dateRaw) ? "" : " "}${tail}`);
    if (whole) row.date = whole.iso;
    else row.dateText = [dated.dateRaw, tail].filter(Boolean).join(" ");
  }
  const valued = parts.find((p) => p.valueDate || p.valueDatePartial);
  if (valued) {
    row.valueDate = valued.valueDate || "";
    if (!row.valueDate) {
      const tail = parts.filter((p) => p !== valued && p.valueDateRaw && /^(\d{4}|\d{2})$/.test(p.valueDateRaw)).map((p) => p.valueDateRaw)[0];
      const whole = tail && parseDate(`${valued.valueDateRaw}${/[-/.]$/.test(valued.valueDateRaw) ? "" : " "}${tail}`);
      if (whole) row.valueDate = whole.iso;
    }
  }
  row.undated = !dated;
  row.mode = joinText(parts.map((p) => p.text.mode));
  row.description = joinText([row.mode, joinText(parts.map((p) => p.text.desc), table.bank)].filter(Boolean));
  row.ref = joinText(parts.map((p) => p.text.ref)).replace(/^(-+|na|n\/a|nil)$/i, "");
  const fig = main.figures;
  row.balance = fig.balance ? signed(fig.balance) : null;
  row.raw = { debit: fig.debit, credit: fig.credit, amount: fig.amount, mark: fig.amount?.mark || main.mark || null };
  for (const text of main.bad) row.issues.push(`There is a second figure in the same column (${text}).`);
  const odd = main.extra.filter((e) => /\d/.test(e.w.t)).map((e) => e.w.t);
  if (odd.length) row.issues.push(`"${odd.join(" ")}" is in an amount column but couldn't be read as a figure.`);
  const swept = [fig.sweep, fig.unsweep].filter((t) => t?.paise);
  if (swept.length) row.issues.push(`This row also has a sweep amount (${swept.map((t) => rupees(t.paise)).join(", ")}), which isn't in the download.`);
  return row;
}

function signed(token) {
  return token.mark === "dr" ? -Math.abs(token.paise) : token.paise;
}

function settleAmounts(rows, table) {
  const all = (kind) => rows.map((r) => r.raw[kind]?.paise).filter(Boolean);
  const debits = all("debit");
  const flip = debits.length > 0 && debits.every((p) => p < 0);
  const amounts = all("amount");
  const signs = amounts.some((p) => p < 0);
  for (const row of rows) {
    const { debit, credit, amount, mark } = row.raw;
    if (table.has.amount) {
      if (!amount) {
        row.issues.push("No amount was found on this row.");
      } else if (mark || signs) {
        const out = mark ? mark === "dr" : amount.paise < 0;
        row[out ? "debit" : "credit"] = Math.abs(amount.paise);
      } else {
        row.loose = Math.abs(amount.paise);
      }
      continue;
    }
    const d = debit ? (flip ? Math.abs(debit.paise) : debit.paise) : null;
    const c = credit ? credit.paise : null;
    if (d && c) row.issues.push("Both a debit and a credit are printed on this row.");
    if (d === null && c === null) row.issues.push("No amount was found on this row.");
    row.debit = d || (c ? null : d);
    row.credit = c || (d ? null : c);
    if (row.debit === 0 && row.credit === 0) row.credit = null;
  }
}

const moveOf = (row) => (row.credit || 0) - (row.debit || 0);

function ties(rows, backwards) {
  let hits = 0;
  for (let i = 1; i < rows.length; i++) {
    const [a, b] = backwards ? [rows[i], rows[i - 1]] : [rows[i - 1], rows[i]];
    if (a.balance === null || b.balance === null) continue;
    const step = b.balance - a.balance;
    if (b.loose !== undefined ? Math.abs(step) === b.loose : step === moveOf(b)) hits++;
  }
  return hits;
}

function newestFirst(rows) {
  let up = 0;
  let down = 0;
  const dated = rows.filter((r) => r.date);
  for (let i = 1; i < dated.length; i++) {
    if (dated[i].date > dated[i - 1].date) up++;
    if (dated[i].date < dated[i - 1].date) down++;
  }
  if (up && !down) return false;
  if (down && !up) return true;
  const forward = ties(rows, false);
  const backward = ties(rows, true);
  if (forward !== backward) return backward > forward;
  return down > up;
}

export function rupees(paise) {
  const n = Math.abs(paise);
  const whole = String(Math.floor(n / 100));
  const head = whole.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ",");
  return `${paise < 0 ? "-" : ""}${head ? `${head},` : ""}${whole.slice(-3)}.${String(n % 100).padStart(2, "0")}`;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function checkAccount(acc) {
  const rows = acc.entries.filter((e) => e.type === "row");
  settleAmounts(rows, acc);
  let last = "";
  for (const row of rows) {
    if (row.date) last = row.date;
    else if (row.undated && last) {
      row.date = last;
      row.dateFrom = "above";
    }
  }
  acc.reversed = newestFirst(rows);
  const order = acc.reversed ? [...acc.entries].reverse() : acc.entries;
  const problems = [];
  const notes = [];
  const facts = acc.facts;
  const list = order.filter((e) => e.type === "row");
  const firstRow = list[0];
  const lastRow = list.at(-1);

  const firstMark = order.slice(0, order.indexOf(firstRow)).findLast((e) => e.type === "mark");
  const lastMark = lastRow && order.slice(order.lastIndexOf(lastRow) + 1).find((e) => e.type === "mark");
  let opening = firstMark ? firstMark.balance : facts.opening ?? null;
  const finalTotal = acc.entries.at(-1)?.type === "total" && acc.entries.at(-1).scope === "all" && !acc.reversed ? acc.entries.at(-1).balance : null;
  let closing = lastMark ? lastMark.balance : facts.closing ?? finalTotal;
  if (facts.asOn && firstRow) {
    const implied = firstRow.balance === null || firstRow.loose !== undefined ? null : firstRow.balance - moveOf(firstRow);
    const { balance, date } = facts.asOn;
    if (opening === null && (balance === implied || (date && firstRow.date && date <= firstRow.date && balance !== lastRow.balance))) opening = balance;
    else if (closing === null && (balance === lastRow.balance || (date && lastRow.date && date >= lastRow.date))) closing = balance;
  }

  let prev = opening;
  let waiting = [];
  let derived = 0;
  for (const e of order) {
    if (e.type === "mark") {
      if (e === firstMark || e === lastMark || prev === null) continue;
      if (waiting.length === 0 && e.balance !== prev) {
        problems.push(`A ${e.kind} balance of ${rupees(e.balance)} on page ${e.page + 1} doesn't match the row before it (${rupees(prev)}). A row may be missing there.`);
      }
      continue;
    }
    if (e.type !== "row") continue;
    if (e.loose !== undefined) {
      const step = prev !== null && e.balance !== null && !waiting.length ? e.balance - prev : null;
      if (step !== null && Math.abs(step) === e.loose) {
        e[step < 0 ? "debit" : "credit"] = e.loose;
        derived++;
      } else {
        e.issues.push(`${rupees(e.loose)} is printed without Dr or Cr, and the balance doesn't show which it is.`);
      }
    }
    if (!acc.has.balance) {
      e.state = e.issues.length ? "bad" : "unchecked";
      e.note = e.issues.join(" ") || "No running balance to check against.";
      continue;
    }
    if (e.balance === null) {
      e.state = "unchecked";
      e.note = "No balance is printed on this row.";
      waiting.push(e);
      continue;
    }
    const expected = prev === null ? null : prev + waiting.reduce((n, r) => n + moveOf(r), 0) + moveOf(e);
    if (expected === null) {
      e.state = "unchecked";
      e.note = waiting.length ? "No balance is printed on the rows before this one." : "First row: there is no earlier balance to check it against.";
      e.first = !waiting.length;
    } else if (expected === e.balance) {
      e.state = "ok";
      e.note = "";
      for (const r of waiting) {
        r.state = "ok";
        r.note = "";
      }
    } else {
      e.state = "bad";
      e.off = e.balance - expected;
      const group = waiting.length ? ` This covers the ${waiting.length === 1 ? "row above, which has" : `${waiting.length} rows above, which have`} no balance printed.` : "";
      e.issues.push(`The balance should be ${rupees(expected)}, but the statement prints ${rupees(e.balance)}. That is ${rupees(Math.abs(e.off))} ${e.off > 0 ? "more" : "less"}.${group}`);
      for (const r of waiting) {
        r.state = "bad";
        r.issues.push("The next printed balance doesn't match, so this row or one near it is wrong.");
      }
    }
    if (e.issues.length) e.state = "bad";
    waiting = [];
    prev = e.balance;
  }
  for (const row of list) {
    if (row.dateText !== undefined || !row.date) {
      row.state = "bad";
      row.issues.push(row.dateText ? `The date "${row.dateText}" couldn't be read.` : "No date was found on this row.");
    }
    if (row.issues.length) {
      row.state = "bad";
      row.note = row.issues.join(" ");
    } else if (row.dateFrom && !row.note) {
      row.note = "No date is printed on this row, so it has the date of the row above.";
    }
  }

  const debit = list.reduce((n, r) => n + (r.debit || 0), 0);
  const credit = list.reduce((n, r) => n + (r.credit || 0), 0);
  const cleanSum = list.every((r) => r.debit !== null || r.credit !== null);
  let totalsMatch = false;
  let totalsFail = false;
  const compareTotals = (d, c, where) => {
    if (d === undefined && c === undefined) return;
    if ((d === undefined || d === debit) && (c === undefined || c === credit)) {
      if (d !== undefined && c !== undefined) totalsMatch = true;
      return;
    }
    totalsFail = true;
    problems.push(`${where} ${d === undefined ? "" : `${rupees(d)} in debits`}${d !== undefined && c !== undefined ? " and " : ""}${c === undefined ? "" : `${rupees(c)} in credits`}, but the rows add up to ${rupees(debit)} and ${rupees(credit)}.`);
  };
  compareTotals(facts.debits, facts.credits, "The statement's own totals are");
  for (const t of acc.entries.filter((e) => e.type === "total")) {
    const d = Number.isNaN(t.debit) ? undefined : t.debit;
    const c = Number.isNaN(t.credit) ? undefined : t.credit;
    if (d === undefined && c === undefined) continue;
    const upTo = acc.entries.slice(0, acc.entries.indexOf(t)).filter((e) => e.type === "row");
    const here = upTo.filter((e) => e.page === t.page);
    const fits = [upTo, here].some((set) => (d === undefined || set.reduce((n, r) => n + (r.debit || 0), 0) === d) && (c === undefined || set.reduce((n, r) => n + (r.credit || 0), 0) === c));
    if (t.scope === "all" && t === acc.entries.filter((e) => e.type === "total").at(-1) && upTo.length === rows.length) compareTotals(d, c, "The statement's own totals are");
    else if (!fits) problems.push(`The total printed on page ${t.page + 1} doesn't match the rows read up to there.`);
  }
  if (facts.debitCount !== undefined && facts.creditCount !== undefined) {
    const d = list.filter((r) => r.debit).length;
    const c = list.filter((r) => r.credit).length;
    if (d !== facts.debitCount || c !== facts.creditCount) problems.push(`The statement counts ${plural(facts.debitCount, "debit")} and ${plural(facts.creditCount, "credit")}, but ${plural(d, "debit")} and ${plural(c, "credit")} were read.`);
  }
  if (closing !== null && acc.has.balance && lastRow && lastRow.balance !== null && closing !== lastRow.balance) {
    problems.push(`The statement's closing balance is ${rupees(closing)}, but the last row ends at ${rupees(lastRow.balance)}. Rows may be missing at the end.`);
  }
  if (opening !== null && closing !== null && !acc.has.balance && cleanSum && opening + credit - debit === closing) totalsMatch = !totalsFail;
  else if (opening !== null && closing !== null && !acc.has.balance && list.length) {
    problems.push(`The opening balance plus the rows comes to ${rupees(opening + credit - debit)}, but the closing balance is ${rupees(closing)}.`);
  }

  const bad = list.filter((r) => r.state === "bad").length;
  const ok = list.filter((r) => r.state === "ok").length;
  if (firstRow?.first && totalsMatch && !bad && ok === list.length - 1) {
    firstRow.state = "ok";
    firstRow.note = "";
    firstRow.first = false;
  }
  const checked = list.filter((r) => r.state === "ok").length;
  if (bad > 3 && acc.has.balance && !acc.has.amount) {
    const mirrored = list.filter((r, i) => i && r.balance !== null && list[i - 1].balance !== null && r.balance - list[i - 1].balance === -moveOf(r)).length;
    if (mirrored > list.length * 0.8) notes.push("Every balance moves the opposite way to its row. This can be a loan or card account that prints the amount owed. If it isn't, the debit and credit columns were read the wrong way round.");
  }
  if (acc.reversed) notes.push("The statement lists the newest row first. The rows here are turned round, so the oldest comes first.");
  if (derived) notes.push("Amounts are printed without Dr or Cr, so the change in the balance decided which ones are debits.");

  let status = "partial";
  if (!list.length) status = problems.length ? "bad" : "empty";
  else if (bad || problems.length) status = "bad";
  else if (!acc.has.balance) status = totalsMatch ? "totals" : "unchecked";
  else if (checked === list.length) status = "ok";
  return { ...acc, rows: list, opening, closing, debit, credit, checked, bad, status, problems, notes, endChecked: closing !== null || totalsMatch };
}

function sameAccount(a, b) {
  const clean = (s) => s.replace(/[^xX*\d]/g, "");
  const p = clean(a);
  const q = clean(b);
  const n = Math.min(4, /\d*$/.exec(p)[0].length, /\d*$/.exec(q)[0].length);
  if (p.slice(-n) !== q.slice(-n)) return false;
  return /[xX*]/.test(p + q) || p.replace(/^0+/, "") === q.replace(/^0+/, "");
}

function readFacts(line, next, facts) {
  const money = "((?:rs\\.?|inr|₹)?\\s*-?[\\d,]*\\.\\d{2}(?:\\s*\\(?(?:cr|dr)\\b\\.?\\)?)?)";
  const grab = (re) => {
    const m = re.exec(line.text);
    const v = m && parseMoney(m.at(-1));
    return v ? { balance: signed(v), m } : null;
  };
  let found = false;
  const asOn = grab(new RegExp(`\\bbalance as (?:on|of) (.{6,14}?)\\s*[:=-]?\\s*${money}`, "i"));
  if (asOn) {
    facts.asOn = { balance: asOn.balance, date: parseDate(asOn.m[1])?.iso || "" };
    found = true;
  }
  for (const [key, name] of [["opening", "opening bal(?:ance)?"], ["closing", "closing bal(?:ance)?"]]) {
    const hit = grab(new RegExp(`\\b${name}\\s*(?:\\((?:inr|rs\\.?)\\))?\\s*[:=-]?\\s*${money}`, "i"));
    if (hit) {
      facts[key] = hit.balance;
      found = true;
    }
  }
  if (found || !next) return;
  const cells = segmentLabels(line.words, SUMMARY);
  const known = cells.filter((c) => c.kind);
  if (known.length < 2 || cells.length !== known.length) return;
  const values = next.words.map((w) => w.t).filter((t) => !CURRENCY.test(t) && !MARK_WORD.test(t)).map(parseMoney);
  if (values.length !== cells.length || values.some((v) => !v)) return;
  cells.forEach((c, i) => {
    facts[c.kind] = c.kind.endsWith("Count") ? values[i].paise / 100 : signed(values[i]);
  });
}

function findBank(text) {
  const code = /IFSC?\s*(?:code)?\s*[:-]?\s*([A-Z]{4})0[A-Z0-9]{6}\b/i.exec(text) || /\b([A-Z]{4})0[A-Z0-9]{6}\b/.exec(text);
  if (code) {
    const bank = BANKS.find((b) => b.ifsc === code[1].toUpperCase());
    if (bank) return bank;
  }
  return BANKS.find((b) => b.match.test(text)) || null;
}

function findFurniture(pageLines) {
  const seen = new Map();
  for (const lines of pageLines) {
    for (const line of lines) {
      const key = line.text;
      if (key.length < 4) continue;
      if (!seen.has(key)) seen.set(key, []);
      seen.get(key).push(line);
    }
  }
  const out = new Set();
  const total = pageLines.filter((l) => l.length).length;
  for (const lines of seen.values()) {
    if (new Set(lines.map((l) => l.page)).size < lines.length) continue;
    for (const line of lines) {
      const pages = new Set(lines.filter((l) => Math.abs(l.y - line.y) < 1.5).map((l) => l.page));
      if (pages.size >= 2 && pages.size >= total * 0.6) out.add(line);
    }
  }
  return out;
}

function sameColumns(a, b) {
  return a.length === b.length && a.every((c, i) => c.kind === b[i].kind && Math.abs(c.x0 - b[i].x0) < 4 && Math.abs(c.x1 - b[i].x1) < 6);
}

function buildTable(table, money, map) {
  const bounds = columnBounds(table, money, map);
  table.textEdge = bounds.edges[table.cols.findIndex((c) => c.kind === "desc")] ?? null;
  const byPage = new Map();
  for (const line of table.lines) {
    const entry = readLine(line, table, money, map, bounds);
    const key = line.block;
    if (!byPage.has(key)) byPage.set(key, []);
    byPage.get(key).push(entry);
  }
  const blocks = [];
  const strays = [];
  const dateXs = [];
  for (const entries of byPage.values()) for (const e of entries) if (e.date && e.isMoney) dateXs.push(e.cells.date[0].x0);
  const dateX = median(dateXs);
  for (const [block, entries] of byPage) {
    let ended = false;
    const live = [];
    for (const e of entries) {
      if (e.isDate && !e.isMoney && dateXs.length && Math.abs(e.cells.date[0].x0 - dateX) > 12) {
        e.isDate = false;
        e.date = "";
      }
      if (END_LINE.test(e.line.text)) ended = true;
      const special = OPENING_ROW.test(e.label) || CLOSING_ROW.test(e.label) || TOTAL_ROW.test(e.label);
      const dated = e.date || (e.isDate && !parseMoney(e.dateRaw));
      if (ended && !(dated && e.isMoney) && !special) continue;
      live.push(e);
    }
    blocks.push({ block, entries: live, anchors: pairAnchors(live), ended });
  }
  const text = attachText(blocks, table);
  const entries = [];
  for (const b of blocks) {
    for (const a of b.anchors) {
      const main = a.parts.find((p) => p.isMoney) || a.parts[0];
      if (a.undated && !a.above.length && !a.below.length && !main.free && !OPENING_ROW.test(main.label) && !CLOSING_ROW.test(main.label) && !TOTAL_ROW.test(main.label)) {
        strays.push({ type: "stray", page: main.page, block: b.block, v: sumFigures(main), text: main.line.text });
        entries.push(strays.at(-1));
        continue;
      }
      const entry = buildEntry(a, table);
      if (entry) entries.push({ ...entry, block: b.block });
    }
  }
  return { entries, text };
}

function quality(entries, table) {
  const rows = structuredClone(entries.filter((e) => e.type === "row"));
  settleAmounts(rows, table);
  return ties(rows, newestFirst(rows));
}

export function parseStatement(pages) {
  const emptyPages = pages.map((p, i) => [p.words.length, i + 1]).filter(([n]) => n === 0).map(([, i]) => i);
  const chars = pages.reduce((n, p) => n + p.words.reduce((m, w) => m + w.t.length, 0), 0);
  if (chars < 40) return { ok: false, reason: "scan", accounts: [], emptyPages };
  const pageLines = pages.map(toLines);
  const furniture = findFurniture(pageLines);

  const tables = [];
  const blocks = [];
  let table = null;
  for (const lines of pageLines) {
    let i = 0;
    let block = { table, meta: [], id: blocks.length };
    blocks.push(block);
    while (i < lines.length) {
      const header = findHeader(lines, i);
      if (header) {
        table = tables.find((t) => sameColumns(t.cols, header.cols));
        if (!table) {
          table = { cols: header.cols, lines: [], furniture, has: {} };
          for (const c of header.cols) table.has[c.kind] = true;
          tables.push(table);
        }
        block = { table, meta: [], id: blocks.length, header: true };
        blocks.push(block);
        i += header.span;
        continue;
      }
      const line = lines[i];
      line.next = lines[i + 1];
      line.block = block.id;
      if (block.table) block.table.lines.push(line);
      block.meta.push(line);
      i++;
    }
  }
  const bankFrom = (list) => findBank(list.map((l) => l.text).join("\n"));
  if (!tables.length) {
    const odd = pages.reduce((n, p) => n + p.words.reduce((m, w) => m + [...w.t].filter((c) => /[\uE000-\uF8FF\uFFFD\u0000-\u001F]/.test(c)).length, 0), 0);
    return { ok: false, reason: odd > chars * 0.3 ? "garbled" : "layout", bank: bankFrom(pageLines.flat()), accounts: [], emptyPages };
  }

  const outside = blocks.filter((b) => !b.table).flatMap((b) => b.meta);
  let bank = findBank(outside.map((l) => l.text).join("\n"));
  if (!bank) {
    const plain = tables.flatMap((t) => t.lines).filter((l) => !lineTokens(l).length && !/upi|neft|imps|rtgs/i.test(l.text) && !parseDate(l.text));
    bank = findBank(plain.filter((l) => furniture.has(l) || /ifsc?\b|bank (ltd|limited)|statement of/i.test(l.text)).map((l) => l.text).join("\n"));
  }

  const all = [];
  let unclear = false;
  for (const t of tables) {
    t.h = median(t.lines.flatMap((l) => l.words.map((w) => w.h))) || 8;
    t.bank = bank?.id;
    t.known = Boolean(bank && LAYOUTS[bank.id]?.includes(t.cols.map((c) => c.kind).filter((k) => !["other", "sweep", "unsweep"].includes(k)).join(" ")));
    const steps = [];
    t.lines.forEach((l, i) => {
      const p = t.lines[i - 1];
      if (p && p.block === l.block && l.y - p.y > 0.5 * t.h) steps.push(l.y - p.y);
    });
    t.pitch = Math.min(median(steps) || 1.4 * t.h, 2.2 * t.h);
    const money = moneyColumns(t);
    if (!money) continue;
    t.rows = Math.max(...money.clusters.map((c) => c.tokens.length));
    let best = null;
    for (const map of money.maps) {
      const built = buildTable(t, money, map);
      const score = money.maps.length > 1 ? quality(built.entries, t) : 0;
      if (!best || score > best.score) best = { ...built, score };
    }
    unclear ||= best.text.unclear;
    for (const e of best.entries) all.push({ ...e, table: t });
  }
  all.sort((a, b) => a.block - b.block);

  const accounts = [];
  let number = "";
  let current = null;
  let facts = {};
  const byBlock = new Map();
  for (const e of all) {
    if (!byBlock.has(e.block)) byBlock.set(e.block, []);
    byBlock.get(e.block).push(e);
  }
  const start = (t) => {
    current = { number, facts, entries: [], table: t, has: t.has, known: t.known };
    accounts.push(current);
    facts = {};
  };
  for (const block of blocks) {
    const entries = byBlock.get(block.id) || [];
    const rowsHere = entries.length > 0;
    const tableText = new Set();
    if (rowsHere) for (const l of block.meta) if (lineTokens(l).length && parseDate(l.text)) tableText.add(l);
    const ended = block.meta.findIndex((l) => END_LINE.test(l.text));
    const scan = (lines, target) => {
      for (const line of lines) {
        if (tableText.has(line) || /upi[/-]|neft|imps|rtgs/i.test(line.text)) continue;
        const m = ACCOUNT.exec(line.text);
        const id = m && m[1].trim().replace(/[ -]+$/, "");
        if (id && id.replace(/[ -]/g, "").length >= 6 && /\d{3}/.test(id)) {
          if (!number || !sameAccount(number, id)) {
            number = id;
            facts = {};
            target = facts;
          } else if (/[xX*]/.test(number) && !/[xX*]/.test(id)) {
            number = id;
          }
        }
        readFacts(line, line.next, target);
      }
    };
    if (!block.header) {
      if (!rowsHere) scan(block.meta, facts);
      if (current && !rowsHere && current.number && sameAccount(current.number, number || current.number) && Object.keys(facts).length && !blocks.some((b) => b.id > block.id && b.header)) {
        for (const [k, v] of Object.entries(facts)) current.facts[k] ??= v;
      }
    }
    if (!rowsHere && !block.header) continue;
    if (!block.table) continue;
    const fresh = !current || (number && current.number && !sameAccount(current.number, number)) || current.has.balance !== block.table.has.balance || current.has.amount !== block.table.has.amount;
    if (fresh) start(block.table);
    else if (number && !current.number) current.number = number;
    if (!fresh && Object.keys(facts).length) {
      for (const [k, v] of Object.entries(facts)) current.facts[k] ??= v;
      facts = {};
    }
    for (const e of entries) {
      if (e.type === "mark" && e.kind === "opening") {
        const known = current.entries.filter((v) => v.type === "row" && v.balance !== null);
        const closed = current.entries.at(-1)?.type === "mark" || current.entries.at(-1)?.type === "total";
        if (known.length && closed && known.at(-1).balance !== e.balance && known[0].balance !== e.balance) start(block.table);
      }
      current.entries.push(e);
    }
    if (ended >= 0) scan(block.meta.slice(ended), current.facts);
    else if (rowsHere) {
      scan(block.meta, current.facts);
    }
  }

  const strays = [];
  const done = [];
  for (const acc of accounts) {
    for (const s of acc.entries.filter((e) => e.type === "stray")) {
      const before = acc.entries.slice(0, acc.entries.indexOf(s)).filter((e) => e.type === "row");
      const sum = (set, k) => set.reduce((n, r) => n + Math.abs(r.raw[k]?.paise || 0), 0);
      const fits = [before, before.filter((r) => r.page === s.page)].some((set) => set.length && (s.v.debit === undefined || sum(set, "debit") === s.v.debit) && (s.v.credit === undefined || sum(set, "credit") === s.v.credit) && (s.v.debit !== undefined || s.v.credit !== undefined));
      if (!fits) strays.push({ page: s.page + 1, text: s.text });
    }
    const result = checkAccount({ ...acc, entries: acc.entries.filter((e) => e.type !== "stray") });
    if (result.rows.length || result.status === "bad") done.push(result);
  }
  if (!done.length) return { ok: false, reason: "empty", bank, accounts: [], emptyPages };
  const skipped = [...new Set(tables.flatMap((t) => t.cols.filter((c) => c.kind === "other" && kindOf(c.text) !== "other").map((c) => c.text)))];
  return { ok: true, bank, known: done.every((a) => a.known), accounts: done, emptyPages, strays, unclear, skipped };
}

export function accountName(acc, index = 0) {
  const digits = /\d{3,4}$/.exec(acc.number.replace(/[ -]/g, ""));
  return digits ? `Account ending ${digits[0].slice(-4)}` : `Account ${index + 1}`;
}

export function verdict(acc) {
  const n = acc.rows.length;
  const all = n === 1 ? "The row matches" : `All ${n} rows match`;
  const end = acc.endChecked ? "" : " No closing balance is printed, so check that the last row here is also the last one in the PDF.";
  if (acc.status === "ok") {
    return {
      tone: "ok",
      title: `${all} the balance`,
      text: `Every balance follows from the row before it${acc.endChecked ? ", and the ends match what the statement prints" : ""}.${end}`,
    };
  }
  if (acc.status === "bad") {
    return {
      tone: "warn",
      title: acc.bad ? `${plural(acc.bad, "row")} ${acc.bad === 1 ? "needs" : "need"} checking` : "The totals don't match",
      text: `${acc.bad ? "Compare the marked rows with the PDF." : "Some rows may be missing. Compare the download with the PDF."} Nothing was corrected.`,
    };
  }
  if (acc.status === "totals") {
    return { tone: "warn", title: "The totals match", text: "This statement prints no running balance, so the rows couldn't be checked one by one. They do add up to the totals it prints." };
  }
  if (acc.status === "unchecked") {
    return { tone: "warn", title: "These rows couldn't be checked", text: "This statement prints no running balance to check against. Compare the rows with the PDF before you rely on them." };
  }
  const first = acc.rows.some((r) => r.first);
  const rest = n - acc.checked - (first ? 1 : 0);
  return {
    tone: "warn",
    title: `${acc.checked} of ${plural(n, "row")} checked`,
    text: `${first ? "No opening balance is printed, so compare the first row with the PDF yourself." : ""}${rest ? ` ${plural(rest, "row")} had no balance to check against.` : ""}${end}`.trim(),
  };
}

export function statementNotes(result) {
  const notes = [];
  if (result.emptyPages.length) {
    const one = result.emptyPages.length === 1;
    notes.push({ tone: "warn", text: `${one ? "Page" : "Pages"} ${result.emptyPages.join(", ")} ${one ? "has" : "have"} no text to read. If ${one ? "it is a scan, its" : "they are scans, their"} rows are missing here.` });
  }
  for (const s of result.strays) notes.push({ tone: "warn", text: `Figures on page ${s.page} didn't belong to any row and were left out: ${s.text}` });
  if (!result.known) notes.push({ tone: "warn", text: `${result.bank ? `This ${result.bank.name} layout` : "This statement's layout"} isn't on the list below, so the columns were worked out from their headings. Check a few descriptions and dates against the PDF.` });
  if (result.unclear) notes.push({ tone: "info", text: "The PDF has no clear gap between rows, so a line of a long description may sit with the row above or below. Amounts aren't affected." });
  if (result.skipped.length) notes.push({ tone: "info", text: `Not in the download: ${result.skipped.map((s) => `"${s}"`).join(", ")}.` });
  return notes;
}
