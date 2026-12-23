import { crc32 } from "../../assets/js/zip.js";

export const MAX_ENTRIES = 100000;
const TAIL = 65557;
const MAX_DIRECTORY = 64 * 1024 * 1024;

export class ZipError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function bytesOf(blob, from, to) {
  return new Uint8Array(await blob.slice(from, to).arrayBuffer());
}

const viewOf = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function decodeName(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export async function isZip(blob) {
  const b = await bytesOf(blob, 0, 4);
  return b.length === 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && b[3] === b[2] + 1;
}

export async function readZip(blob) {
  const tailStart = Math.max(0, blob.size - TAIL);
  const tail = await bytesOf(blob, tailStart, blob.size);
  const tv = viewOf(tail);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50 && i + 22 + tv.getUint16(i + 20, true) <= tail.length) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ZipError("zipDamaged");
  const count = tv.getUint16(end + 10, true);
  const size = tv.getUint32(end + 12, true);
  const offset = tv.getUint32(end + 16, true);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new ZipError("zipTooBig");
  if (tv.getUint16(end + 4, true) !== 0 || offset + size > tailStart + end) throw new ZipError("zipDamaged");
  if (count > MAX_ENTRIES || size > MAX_DIRECTORY) throw new ZipError("zipTooBig");

  const dir = await bytesOf(blob, offset, offset + size);
  const dv = viewOf(dir);
  const entries = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > dir.length || dv.getUint32(at, true) !== 0x02014b50) throw new ZipError("zipDamaged");
    const nameLength = dv.getUint16(at + 28, true);
    const next = at + 46 + nameLength + dv.getUint16(at + 30, true) + dv.getUint16(at + 32, true);
    if (next > dir.length) throw new ZipError("zipDamaged");
    const path = decodeName(dir.subarray(at + 46, at + 46 + nameLength));
    const entry = {
      path,
      name: path.split(/[\\/]/).pop(),
      encrypted: (dv.getUint16(at + 8, true) & 1) === 1,
      method: dv.getUint16(at + 10, true),
      crc: dv.getUint32(at + 16, true),
      packed: dv.getUint32(at + 20, true),
      size: dv.getUint32(at + 24, true),
      offset: dv.getUint32(at + 42, true),
    };
    at = next;
    if (!entry.name || /^__MACOSX\//.test(path) || entry.name.startsWith("._")) continue;
    entries.push(entry);
  }
  return entries;
}

export async function readEntry(blob, entry, limit) {
  if (entry.encrypted) throw new ZipError("zipLocked");
  if (entry.method !== 0 && entry.method !== 8) throw new ZipError("zipMethod");
  if (entry.size > limit) throw new ZipError("zipTooBig");
  const head = await bytesOf(blob, entry.offset, entry.offset + 30);
  if (head.length < 30 || viewOf(head).getUint32(0, true) !== 0x04034b50) throw new ZipError("zipDamaged");
  const start = entry.offset + 30 + viewOf(head).getUint16(26, true) + viewOf(head).getUint16(28, true);
  if (start + entry.packed > blob.size) throw new ZipError("zipDamaged");
  const packed = blob.slice(start, start + entry.packed);
  let out;
  if (entry.method === 0) {
    if (entry.packed !== entry.size) throw new ZipError("zipDamaged");
    out = new Uint8Array(await packed.arrayBuffer());
  } else {
    out = new Uint8Array(entry.size);
    let length = 0;
    const reader = packed.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (length + value.length > entry.size) throw new ZipError("zipDamaged");
        out.set(value, length);
        length += value.length;
      }
    } catch (err) {
      reader.cancel().catch(() => {});
      throw err instanceof ZipError ? err : new ZipError("zipDamaged");
    }
    if (length !== entry.size) throw new ZipError("zipDamaged");
  }
  if (crc32(out) !== entry.crc) throw new ZipError("zipDamaged");
  return out;
}
