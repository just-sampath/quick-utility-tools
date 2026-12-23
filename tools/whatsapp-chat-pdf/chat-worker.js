import { isZip, readZip, readEntry, ZipError } from "./zip-reader.js";
import { parseChat, readHeader, dateOrder, dayOf, chatTitle, fileKey } from "./chat-parser.js";
import { buildChatPdf } from "./chat-pdf.js";
import { createDrawer } from "./glyphs.js";

const MAX_TEXT = 60 * 1024 * 1024;
const MAX_PHOTO = 60 * 1024 * 1024;
const PHOTO_SIDE = { normal: 1000, large: 2000 };

let open = null;

const fail = (code) => new ZipError(code);

async function listSources(files) {
  const sources = [];
  for (const file of files) {
    if (await isZip(file)) {
      for (const entry of await readZip(file)) sources.push({ name: entry.name, size: entry.size, read: (limit) => readEntry(file, entry, limit) });
      continue;
    }
    sources.push({
      name: file.name,
      size: file.size,
      read: async (limit) => {
        if (file.size > limit) throw fail("textTooBig");
        return new Uint8Array(await file.arrayBuffer());
      },
    });
  }
  return sources;
}

const rank = (name) => (/^_chat/i.test(name) ? 0 : /whatsapp/i.test(name) ? 1 : 2);

async function findChat(sources) {
  const texts = sources.filter((s) => /\.txt$/i.test(s.name)).sort((a, b) => rank(a.name) - rank(b.name) || b.size - a.size);
  if (!texts.length) throw fail("noText");
  for (const source of texts.slice(0, 10)) {
    if (source.size > MAX_TEXT) throw fail("textTooBig");
    const text = new TextDecoder("utf-8").decode(await source.read(MAX_TEXT));
    let from = 0;
    for (let i = 0; i < 200 && from < text.length; i++) {
      const end = text.indexOf("\n", from) < 0 ? text.length : text.indexOf("\n", from);
      if (readHeader(text.slice(from, end))) return { name: source.name, text };
      from = end + 1;
    }
  }
  throw fail("notChat");
}

function daysIn(messages, order) {
  let from = Infinity;
  let to = 0;
  for (const m of messages) {
    const day = dayOf(m, order);
    if (day < from) from = day;
    if (day > to) to = day;
  }
  return [from, to];
}

async function openChat({ files, key, today }) {
  if (open?.key === key) return open;
  open = null;
  const sources = await listSources(files);
  const found = await findChat(sources);
  const byName = new Map();
  for (const s of sources) if (s.name !== found.name && !byName.has(fileKey(s.name))) byName.set(fileKey(s.name), s);
  const title = chatTitle([found.name, ...files.map((f) => f.name)]);
  const chat = parseChat(found.text, { title, fileNames: byName.keys() });
  if (!chat.messages.length) throw fail("notChat");
  open = { key, title, chat, byName, dates: dateOrder(chat.messages, today) };
  return open;
}

function describe({ title, chat, byName, dates }) {
  const files = chat.messages.flatMap((m) => m.items.filter((i) => i.kind === "file"));
  const photos = files.filter((f) => (f.type === "photo" || f.type === "sticker") && byName.has(fileKey(f.name))).length;
  const odd = chat.messages.find((m) => !m.yearFirst && m.first !== m.second && m.first <= 12 && m.second <= 12);
  const orders = dates.why === "year" ? ["ymd"] : ["dmy", "mdy"];
  return {
    title,
    messages: chat.messages.filter((m) => m.sender).length,
    people: chat.people.size,
    photos,
    order: dates.order,
    why: dates.why,
    days: Object.fromEntries(orders.map((o) => [o, daysIn(chat.messages, o)])),
    example: odd ? { first: odd.first, second: odd.second, year: odd.year } : null,
  };
}

async function openPhoto(source, side) {
  const bytes = await source.read(MAX_PHOTO);
  const bitmap = await createImageBitmap(new Blob([bytes]), { imageOrientation: "from-image" });
  const k = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * k));
  const height = Math.max(1, Math.round(bitmap.height * k));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
  canvas.width = canvas.height = 0;
  if (blob.type !== "image/jpeg") return null;
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), width, height };
}

async function makePdf(data, chat, report) {
  const { settings } = data;
  const side = PHOTO_SIDE[settings.photos] || PHOTO_SIDE.normal;
  return buildChatPdf({
    title: chat.title,
    messages: chat.chat.messages,
    order: settings.order,
    settings,
    drawer: createDrawer((w, h) => new OffscreenCanvas(w, h)),
    hasFile: (name) => chat.byName.has(fileKey(name)),
    loadPhoto: async (name) => {
      try {
        return await openPhoto(chat.byName.get(fileKey(name)), side);
      } catch {
        return null;
      }
    },
    onProgress: (done, total) => report(`Writing messages: ${done.toLocaleString("en")} of ${total.toLocaleString("en")}…`),
  });
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  const report = (progress) => self.postMessage({ id, progress });
  try {
    const chat = await openChat(e.data);
    if (type === "read") self.postMessage({ id, ok: true, ...describe(chat) });
    else self.postMessage({ id, ok: true, ...(await makePdf(e.data, chat, report)) });
  } catch (err) {
    self.postMessage({ id, error: err instanceof ZipError ? err.code : "crashed" });
  }
};
