const MARK = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const MARKS = new RegExp(MARK.source, "g");
const LRM = "\u200e";
const HEAD =
  /^(\[?)(\d{1,4})([./-]) ?(\d{1,2})\3 ?(\d{1,4})\.?([,،]? ?[^\d[\]]{0,14}?)(\d{1,2})([:.])(\d{2})(?:\8\d{2})?([^\d[\]]{0,16}?)(?:(\]) ?| [-–] )/;
const HEAD_LENGTH = 90;
const LOCALES =
  "en es pt fr de it nl hi te ta kn ml mr bn gu pa or as ur ne si ar fa he tr ru uk pl cs sk hu ro bg el sr hr sl sq fi sv da nb et lv lt id ms fil vi th km lo my ko ja zh zh-TW am sw so ka hy az kk uz mn af ca eu gl".split(" ");
const EXTRA_PERIODS = ["am", "pm", "vorm", "nachm", "da manhã", "da madrugada", "da tarde", "da noite", "म.पू.", "म.उ.", "ص", "م"];

const IMAGE = /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i;
const AUDIO = /\.(opus|ogg|oga|m4a|mp3|aac|amr|wav|flac)$/i;
const VIDEO = /\.(mp4|mov|3gp|3gpp|mkv|webm|avi|m4v)$/i;
const KNOWN_NAME = /^(?:(?:IMG|VID|PTT|AUD|STK|DOC)-\d{8}-WA\d+|\d{8}-[A-Z]+-\d{4}-\d\d-\d\d-)/;

const OMITTED = [
  [/^images?$/, "Photo"],
  [/^videos?$/, "Video"],
  [/^audio$/, "Voice message or audio"],
  [/^sticker$/, "Sticker"],
  [/^gif$/, "GIF"],
  [/^contact card$/, "Contact card"],
  [/^media$/, "Photo, video or other file"],
];
const DELETED = /^(?:this message was deleted(?: by admin .*)?|you deleted this message(?: as admin)?)\.?$/i;
const EDITED = /^<(?:This message was edited|Questo messaggio è stato modificato|Se editó este mensaje\.?|Mensagem editada|Diese Nachricht wurde bearbeitet\.?|Ce message a été modifié)>$/;
const NOTICE = /end-to-end encrypted|^[^:]{0,80} (?:created (?:this )?group|added |removed |left$|joined |changed (?:the|this) (?:group|subject)|turned o(?:n|ff) )/i;

let periods = null;

const periodKey = (text) => text.toLowerCase().replace(/[\s.\u00a0\u202f]/g, "");

function dayPeriods() {
  if (periods) return periods;
  periods = new Set(EXTRA_PERIODS.map(periodKey));
  for (const locale of LOCALES) {
    let format;
    try {
      format = new Intl.DateTimeFormat(locale, { hour: "numeric", hour12: true, timeZone: "UTC" });
    } catch {
      continue;
    }
    for (let hour = 0; hour < 24; hour++) {
      const part = format.formatToParts(new Date(Date.UTC(2026, 0, 1, hour))).find((p) => p.type === "dayPeriod");
      if (part) periods.add(periodKey(part.value));
    }
  }
  periods.delete("");
  return periods;
}

const DIGIT_ZEROS = [0x660, 0x6f0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xe50, 0xed0, 0xf20, 0x1040, 0x17e0];

function asciiDigit(code) {
  for (const zero of DIGIT_ZEROS) if (code >= zero && code <= zero + 9) return String(code - zero);
  return null;
}

function flatten(line) {
  let text = "";
  const at = [];
  for (let i = 0; i < line.length && at.length < HEAD_LENGTH; i++) {
    const ch = line[i];
    if (MARK.test(ch)) continue;
    const code = ch.charCodeAt(0);
    text += code < 128 ? ch : code === 0xa0 || code === 0x202f || code === 0x2009 ? " " : asciiDigit(code) || ch;
    at.push(i);
    if (at.length === 1 && text !== "[" && !(text >= "0" && text <= "9")) return null;
  }
  return { text, at };
}

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function validDay(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > MONTH_DAYS[m - 1]) return false;
  return m !== 2 || d < 29 || (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0));
}

export function readHeader(line) {
  const flat = flatten(line);
  if (!flat) return null;
  const m = HEAD.exec(flat.text);
  if (!m) return null;
  const [all, open, a, sep, b, c, between, hour, , minute, after, close] = m;
  if (Boolean(open) !== Boolean(close)) return null;
  const yearFirst = a.length === 4;
  if (yearFirst ? c.length > 2 : a.length > 2 || (c.length !== 2 && c.length !== 4)) return null;
  const year = yearFirst ? Number(a) : c.length === 2 ? 2000 + Number(c) : Number(c);
  if (year < 2009 || year > 2099) return null;
  const first = yearFirst ? Number(b) : Number(a);
  const second = yearFirst ? Number(c) : Number(b);
  if (!validDay(year, first, second) && (yearFirst || !validDay(year, second, first))) return null;
  if (Number(hour) > 24 || Number(minute) > 59) return null;

  const before = between.replace(/^[,،]/, "").trim();
  const tail = after.trim();
  const beforeIsPeriod = before !== "" && dayPeriods().has(periodKey(before));
  if (before && !beforeIsPeriod && !/^[\p{L}\p{M}'. ]{1,8}$/u.test(before)) return null;
  if (tail && !dayPeriods().has(periodKey(tail))) return null;
  let time = `${hour}:${minute}`;
  if (tail) time += " " + (/^[ap]m$/.test(periodKey(tail)) ? periodKey(tail).toUpperCase() : tail);
  else if (beforeIsPeriod) time = `${before} ${time}`;
  return { style: open ? "bracket" : "dash", sep, yearFirst, year, first, second, time, end: flat.at[all.length - 1] + 1 };
}

export const clean = (text) => text.replace(MARKS, "");

export function fileType(name) {
  if (/(?:^STK-|-STICKER-)/i.test(name) || /\.webp$/i.test(name)) return "sticker";
  if (/-GIF-/i.test(name) && VIDEO.test(name)) return "gif";
  if (IMAGE.test(name)) return "photo";
  if (/\.opus$/i.test(name) || /^PTT-/i.test(name)) return "voice";
  if (AUDIO.test(name)) return "audio";
  if (VIDEO.test(name)) return "video";
  if (/\.vcf$/i.test(name)) return "contact";
  return "document";
}

function splitSender(rest) {
  const m = /^([^\n]*?):(?: |$|\n)/.exec(rest);
  if (!m) return null;
  const name = clean(m[1]).trim();
  if (!name || name.length > 100) return null;
  if ((name.match(/["“”„«»]/g) || []).length % 2 === 1) return null;
  return { name: name.replace(/^~\s*/, ""), text: rest.slice(m[0].length) };
}

function readBody(raw, hasFile) {
  const items = [];
  let edited = false;
  let text = raw.trimEnd();
  if (text.endsWith(">")) {
    const at = text.lastIndexOf("<");
    const note = text.slice(at);
    const before = text.slice(0, Math.max(0, at)).trimEnd();
    const marked = before.endsWith(LRM) && clean(before).trim() !== "" && /^<[^:]+>$/.test(note) && !/\.\w{1,8}\b/.test(note);
    if (at >= 0 && (EDITED.test(clean(note)) || marked)) {
      edited = true;
      text = before;
    }
  }

  const plain = clean(text).trim();
  if (plain.length < 300) {
    if (DELETED.test(plain)) return { items: [{ kind: "deleted", text: plain.replace(/\.$/, "") }], edited: false };
    const wrapped = /^<([^<>:\n]{1,40})>$/.exec(plain);
    const missing = /^(?:(.+?) • .+ |(.+) )?(images?|videos?|audio|sticker|GIF|contact card|document|media) omitted$/i.exec(wrapped ? wrapped[1] : plain);
    if (missing && (wrapped || /\u200e[^\n]* omitted\s*$/.test(text))) {
      const word = missing[3].toLowerCase();
      const label = word === "document" ? "Document" : OMITTED.find(([re]) => re.test(word))[1];
      return { items: [{ kind: "omitted", label, name: missing[1] || missing[2] || "" }], edited };
    }
    if (wrapped && !hasFile(wrapped[1]) && !/\.\w{2,5}\b/.test(wrapped[1])) return { items: [{ kind: "omitted", label: "", name: wrapped[1] }], edited };
  }
  const fromApp = text.trimStart().startsWith(LRM);

  const addText = (part) => {
    const value = clean(part).trimEnd().replace(/^\s*\n/, "").replace(/^[ \t]+/, "");
    if (value.trim()) items.push({ kind: "text", text: value });
  };
  const addFile = (name) => items.push({ kind: "file", name, type: fileType(name) });

  const newline = text.indexOf("\n");
  const firstLine = clean(newline < 0 ? text : text.slice(0, newline)).trim();
  const android = firstLine.length < 300 && /^(.+\.\w{1,8}) \(([^()]+)\)$/.exec(firstLine);
  if (android && (hasFile(android[1]) || android[2] === "file attached" || KNOWN_NAME.test(android[1]))) {
    addFile(android[1]);
    if (newline >= 0) addText(text.slice(newline + 1));
    return { items, edited };
  }

  let from = 0;
  for (const m of text.matchAll(/(\u200e?)<(?:[^<>:\n]{1,30}: ?([^<>\n]+\.\w{1,8})|([^<>:\n]+\.\w{1,8}) [^<>:.\n]{1,20})>/g)) {
    const name = clean(m[2] || m[3]).trim();
    if (!m[1] && !hasFile(name) && !KNOWN_NAME.test(name)) continue;
    addText(text.slice(from, m.index));
    addFile(name);
    from = m.index + m[0].length;
  }
  addText(text.slice(from));
  return { items, edited, fromApp: fromApp && from === 0 };
}

export const fileKey = (name) => clean(name).trim().normalize("NFC").toLowerCase();

const lookup = (names) => {
  const set = new Set([...names].map(fileKey));
  return (name) => set.has(fileKey(name));
};

export function chatTitle(fileNames) {
  for (const name of fileNames) {
    const base = clean(name || "").replace(/\.(txt|zip)$/i, "").replace(/ \(\d+\)$/, "").trim();
    const m = /^WhatsApp[ -]Chat (?:with|mit|-) (.+)$/i.exec(base) || /^(?:Chat de WhatsApp con|Conversa do WhatsApp com|Discussion WhatsApp avec|WhatsApp Chat -) (.+)$/i.exec(base);
    if (m) return m[1].trim();
  }
  for (const name of fileNames) {
    const base = clean(name || "").replace(/\.(txt|zip)$/i, "").trim();
    if (base && !/^_chat(?:[ _-]?\(?\d+\)?)?$/i.test(base)) return base;
  }
  return "Chat";
}

export function parseChat(source, { title = "", fileNames = [] } = {}) {
  const hasFile = lookup(fileNames);
  const messages = [];
  const people = new Map();
  let style = null;
  let current = null;
  let skipped = 0;

  const close = () => {
    if (!current) return;
    const { head, lines } = current;
    const rest = lines.join("\n");
    const sender = splitSender(rest);
    const message = { year: head.year, first: head.first, second: head.second, yearFirst: head.yearFirst, time: head.time, sender: null, system: false, notice: false, edited: false, items: [] };
    if (!sender) {
      message.system = true;
      message.items = [{ kind: "text", text: clean(rest).trim() }];
    } else {
      const body = readBody(sender.text, hasFile);
      message.items = body.items;
      message.edited = body.edited;
      const words = body.items.length === 1 && body.items[0].kind === "text" ? body.items[0].text : "";
      if (body.fromApp && words && (sender.name === title || NOTICE.test(words))) message.system = true;
      else {
        message.notice = Boolean(body.fromApp && words);
        message.sender = sender.name;
        people.set(sender.name, (people.get(sender.name) || 0) + 1);
      }
    }
    if (message.items.some((i) => i.kind !== "text" || i.text)) messages.push(message);
  };

  let at = 0;
  while (at <= source.length) {
    let next = source.indexOf("\n", at);
    if (next < 0) next = source.length;
    const line = source.slice(at, source[next - 1] === "\r" && next > at ? next - 1 : next);
    at = next + 1;
    const head = readHeader(line);
    if (head && (!style || (style.style === head.style && style.sep === head.sep && style.yearFirst === head.yearFirst))) {
      close();
      style = style || { style: head.style, sep: head.sep, yearFirst: head.yearFirst };
      current = { head, lines: [line.slice(head.end)] };
    } else if (current) current.lines.push(line);
    else if (line.trim()) skipped++;
  }
  close();
  return { title, style: style?.style || null, messages, people, skipped };
}

export function dayOf(message, order) {
  const { year, first, second } = message;
  let [m, d] = message.yearFirst || order === "mdy" ? [first, second] : [second, first];
  if (!validDay(year, m, d)) [m, d] = [d, m];
  return year * 10000 + m * 100 + d;
}

function fileDay(name) {
  const m = /^(?:IMG|VID|PTT|AUD|STK|DOC)-(\d{4})(\d\d)(\d\d)-WA/.exec(name) || /^\d{8}-[A-Z]+-(\d{4})-(\d\d)-(\d\d)-/.exec(name);
  return m ? Number(m[1] + m[2] + m[3]) : 0;
}

export function dateOrder(messages, today = 0) {
  if (!messages.length || messages[0].yearFirst) return { order: "ymd", why: "year" };
  let dayFirst = 0;
  let monthFirst = 0;
  let differs = false;
  for (const m of messages) {
    if (m.first > 12) dayFirst++;
    if (m.second > 12) monthFirst++;
    if (m.first !== m.second) differs = true;
  }
  if (dayFirst && !monthFirst) return { order: "dmy", why: "days" };
  if (monthFirst && !dayFirst) return { order: "mdy", why: "days" };
  if (dayFirst && monthFirst) return { order: null, why: "mixed" };
  if (!differs) return { order: "dmy", why: "same" };

  const score = {};
  for (const order of ["dmy", "mdy"]) {
    let back = 0;
    let named = 0;
    let last = 0;
    for (const m of messages) {
      const day = dayOf(m, order);
      if (day < last) back++;
      last = day;
      if (m.first !== m.second) for (const item of m.items) if (item.kind === "file" && fileDay(item.name) === day) named++;
    }
    score[order] = { back, named, future: today > 0 && last > today };
  }
  const { dmy, mdy } = score;
  if (dmy.named !== mdy.named && Math.min(dmy.named, mdy.named) === 0) return { order: dmy.named ? "dmy" : "mdy", why: "files" };
  if (dmy.future !== mdy.future) return { order: dmy.future ? "mdy" : "dmy", why: "future" };
  if ((dmy.back === 0) !== (mdy.back === 0)) return { order: dmy.back === 0 ? "dmy" : "mdy", why: "sequence" };
  return { order: null, why: "unclear" };
}
