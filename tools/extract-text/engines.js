import { hasSimd } from "../../assets/js/codecs.js";

const CDN = "https://cdn.jsdelivr.net/npm/";
const TESSERACT = CDN + "tesseract.js@7.0.0/dist/";
const TESSERACT_CORE = CDN + "tesseract.js-core@7.0.0/";
const TESSERACT_DATA = (code) => `${CDN}@tesseract.js-data/${code}@1.0.0/4.0.0_best_int/${code}.traineddata.gz`;
const ORT = CDN + "onnxruntime-web@1.31.1/dist/";
const MODELS = new URL("./models/", import.meta.url).href;

export const CACHE_NAME = "qut-ocr-v1";
export const MAX_LANGUAGES = 3;
const CACHE_PREFIX = "qut-ocr-";

function file(url, size, transfer, sha256) {
  return { url, size, transfer, sha256 };
}

export const FILES = {
  tessLib: file(TESSERACT + "tesseract.esm.min.js", 63220, 10595, "64871d76c75609fd5413b88a8171e2ef40deedd77d5875ba23df104b2d05eb29"),
  tessWorker: file(TESSERACT + "worker.min.js", 111307, 33569, "576b7df7e3393e137e51849357c9adb53fe7ac1bb69bfa06cf3d61520f182c6d"),
  tessCoreSimd: file(TESSERACT_CORE + "tesseract-core-simd-lstm.wasm.js", 3899472, 1462450, "c58b46a4c796c0b8afccf77591d5b875b6896b45d402bbce8caa6f5362447b38"),
  tessCore: file(TESSERACT_CORE + "tesseract-core-lstm.wasm.js", 3896484, 1461034, "eef5f8b2f8e20e150680b20adaec4a60babafee3adbe8a94583c81fee46e8680"),
  ortLib: file(ORT + "ort.wasm.bundle.min.mjs", 77024, 25680, "51bd7168175767324ab0acfcfc4ca94a096a3826e3ebac9ccc4f195eb865f8dd"),
  ortWasm: file(ORT + "ort-wasm-simd-threaded.wasm", 14848852, 3799585, "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d"),
  det: file(MODELS + "PP-OCRv6_tiny_det.onnx", 1780590, 1780590, "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8"),
  recEn: file(MODELS + "en_PP-OCRv5_mobile_rec.onnx", 7848423, 7848423, "b5f833dfc5d0eb71da397b4efa06ebeee9b431b690a47d6af40d77d8eabc557f"),
  dictEn: file(MODELS + "en_PP-OCRv5_mobile_rec.txt", 1416, 1416, "e025a66d31f327ba0c232e03f407ae8d105e1e709e7ccb3f408aa778c24e70d6"),
  recTe: file(MODELS + "te_PP-OCRv5_mobile_rec.onnx", 7898759, 7898759, "8238bfc46d4cffe720ed6706e3842802467343497428693ff2bfb4e6b3caa36b"),
  dictTe: file(MODELS + "te_PP-OCRv5_mobile_rec.txt", 1831, 1831, "42f83f5d3fdb50778e4fa5b66c58d99a59ab7792151c5e74f34b8ffd7b61c9d6"),
  recDeva: file(MODELS + "devanagari_PP-OCRv5_mobile_rec.onnx", 7912311, 7912311, "cb789212ce96c69d3e74728ae4309d179281d68cb3945d0616b67cafab41c986"),
  dictDeva: file(MODELS + "devanagari_PP-OCRv5_mobile_rec.txt", 1943, 1943, "09c7440bfc5477e5c41052304b6b185aff8c4a5e8b2b4c23c1c706f6fe1ee9fc"),
};

function lang(code, name, size, sha256, photo = null) {
  return { code, name, photo, data: file(TESSERACT_DATA(code), size, size, sha256) };
}

export const LANGUAGES = [
  lang("eng", "English", 2952873, "45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91", "en"),
  lang("tel", "Telugu", 1735518, "8b478895dfc1f5d6baee6f8e6cf84a873793dd8948124315437ff2dc38d49fe4", "te"),
  lang("hin", "Hindi", 1389692, "f3b6a0d320df38d886178cdd727b90dbf9df3db053adb32bd9cf73f0463cda07", "deva"),
  lang("tam", "Tamil", 1446167, "2c4b255ede87931cb56c20a5b2b8e2cda4913e34fb3e4957f9b9e04ea069ff21"),
  lang("kan", "Kannada", 1914250, "3ce2f873f3a8371e82a85c204fcfae1635e01b5796be26df0610e6916cb54cf0"),
  lang("mal", "Malayalam", 2794667, "a4a5b24474889dbbe9943bb3cb7b24819c1cd594f2f371340bba83c30fd81bf0"),
  lang("mar", "Marathi", 1966154, "e4c20d649ab646e1d46da35f45d357eea25b7f28af4b0a7af3e205abaf6be788"),
  lang("ben", "Bengali", 1373429, "a7c1fd170b796d6b8d01b401d4bfcc54409f47b313a200e9e3756ce20d742725"),
  lang("guj", "Gujarati", 1219824, "f23bec3f02feca371fb37fe1733fca94881af376dc06ede6168ca54068f20efc"),
  lang("pan", "Punjabi", 1396216, "10624ae040eb967316fcb1a1843421786a48542b22ef2fdd50afc00de58d27b5"),
  lang("ori", "Odia", 1058704, "b42f60e0460daf814952ed1b239723f9a4c4c694a29ab016d772a02c68ef5ddc"),
  lang("urd", "Urdu", 1023740, "9e1860440339543c935fca7cee2ce5ac742b1d1249c4ba5982385ce19d23096f"),
  lang("fra", "French", 707406, "d611139672b3752c7097e671e4a1d9209dfd37f2aeb081ef6487fba3351e9255"),
  lang("deu", "German", 1333102, "306c4280d0cbed46fbff727486bd43b92730181bae80f56941a091f363bdf28b"),
  lang("spa", "Spanish", 2100190, "40be52f97b5d4eb7460073dc1f94cd546b27150333c0bf854ed7e7132db6bceb"),
];

const RECOGNIZERS = {
  en: { model: FILES.recEn, dict: FILES.dictEn },
  te: { model: FILES.recTe, dict: FILES.dictTe },
  deva: { model: FILES.recDeva, dict: FILES.dictDeva },
};

const byCode = new Map(LANGUAGES.map((l) => [l.code, l]));

export function photoRecognizer(codes) {
  const scripts = new Set();
  for (const code of codes) {
    const photo = byCode.get(code)?.photo;
    if (!photo) return { ok: false, reason: "language" };
    if (photo !== "en") scripts.add(photo);
  }
  if (!codes.length) return { ok: false, reason: "language" };
  if (scripts.size > 1) return { ok: false, reason: "mixed" };
  const key = scripts.size ? [...scripts][0] : "en";
  return { ok: true, key, ...RECOGNIZERS[key] };
}

export function tesseractFiles(codes) {
  return [FILES.tessLib, FILES.tessWorker, hasSimd() ? FILES.tessCoreSimd : FILES.tessCore, ...codes.map((c) => byCode.get(c).data)];
}

export function photoFiles(codes) {
  const rec = photoRecognizer(codes);
  if (!rec.ok) return [];
  return [FILES.ortLib, FILES.ortWasm, FILES.det, rec.model, rec.dict];
}

export function tesseractCore() {
  return hasSimd() ? FILES.tessCoreSimd : FILES.tessCore;
}

export function languageData(code) {
  return byCode.get(code).data;
}

const known = new Map([...Object.values(FILES), ...LANGUAGES.map((l) => l.data)].map((f) => [f.url, f]));

function storageApi() {
  return typeof caches !== "undefined" ? caches : null;
}

export async function missingFiles(files) {
  const api = storageApi();
  if (!api) return files;
  try {
    if (!(await api.has(CACHE_NAME))) return files;
    const cache = await api.open(CACHE_NAME);
    const out = [];
    for (const f of files) {
      if (!(await cache.match(f.url))) out.push(f);
    }
    return out;
  } catch {
    throw new DownloadError("storage");
  }
}

export async function savedBytes() {
  const api = storageApi();
  if (!api) return 0;
  if (!(await api.has(CACHE_NAME))) return 0;
  const cache = await api.open(CACHE_NAME);
  let total = 0;
  for (const req of await cache.keys()) total += known.get(req.url)?.size || 0;
  return total;
}

export async function removeSaved() {
  await storageApi()?.delete(CACHE_NAME);
}

export async function removeOldCaches() {
  const api = storageApi();
  if (!api) return [];
  const old = (await api.keys()).filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME);
  for (const name of old) await api.delete(name);
  return old;
}

async function keepSaved() {
  try {
    if (!navigator.storage?.persist) return;
    if ((await navigator.permissions?.query({ name: "persistent-storage" }))?.state !== "granted") return;
    await navigator.storage.persist();
  } catch {}
}

export class DownloadError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function contentType(url) {
  if (/\.m?js$/.test(url)) return "text/javascript";
  if (url.endsWith(".wasm")) return "application/wasm";
  if (url.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

async function fetchVerified(f, onBytes, signal) {
  let res;
  try {
    res = await fetch(f.url, { signal, cache: "no-store", credentials: "omit" });
  } catch (err) {
    if (signal?.aborted) throw new DownloadError("cancelled");
    throw new DownloadError("network");
  }
  if (!res.ok || !res.body) throw new DownloadError("network");
  const bytes = new Uint8Array(f.size);
  let at = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > f.size) throw new DownloadError("mismatch");
      bytes.set(value, at);
      at += value.length;
      onBytes(value.length);
    }
  } catch (err) {
    if (err instanceof DownloadError) throw err;
    throw new DownloadError(signal?.aborted ? "cancelled" : "network");
  }
  if (at !== f.size || (await sha256Hex(bytes)) !== f.sha256) throw new DownloadError("mismatch");
  return bytes;
}

export async function downloadFiles(files, onProgress, signal) {
  const api = storageApi();
  if (!api) throw new DownloadError("storage");
  const total = files.reduce((n, f) => n + f.size, 0);
  let done = 0;
  onProgress(0, total);
  const cache = await api.open(CACHE_NAME);
  for (const f of files) {
    if (await cache.match(f.url)) {
      done += f.size;
      onProgress(done, total);
      continue;
    }
    const bytes = await fetchVerified(
      f,
      (n) => {
        done += n;
        onProgress(done, total);
      },
      signal,
    );
    try {
      await cache.put(f.url, new Response(bytes, { headers: { "content-type": contentType(f.url), "content-length": String(f.size) } }));
    } catch {
      throw new DownloadError("storage");
    }
  }
  await keepSaved();
}

export async function readSaved(f) {
  const api = storageApi();
  let cache = null;
  let bytes = null;
  try {
    cache = api && (await api.has(CACHE_NAME)) ? await api.open(CACHE_NAME) : null;
    const res = cache ? await cache.match(f.url) : null;
    if (res) bytes = new Uint8Array(await res.arrayBuffer());
  } catch {
    throw new DownloadError("storage");
  }
  if (!bytes) throw new DownloadError("evicted");
  if (bytes.length !== f.size || (await sha256Hex(bytes)) !== f.sha256) {
    await cache.delete(f.url).catch(() => {});
    throw new DownloadError("evicted");
  }
  return bytes;
}

export async function savedUrl(f) {
  return URL.createObjectURL(new Blob([await readSaved(f)], { type: contentType(f.url) }));
}

export function transferSize(files) {
  return files.reduce((n, f) => n + f.transfer, 0);
}

export function storedSize(files) {
  return files.reduce((n, f) => n + f.size, 0);
}

export async function checkDevice() {
  const threads = navigator.hardwareConcurrency || 0;
  const memory = typeof navigator.deviceMemory === "number" ? navigator.deviceMemory : null;
  const saveData = navigator.connection?.saveData === true;
  let free = null;
  try {
    const est = await navigator.storage.estimate();
    if (est.quota) free = est.quota - (est.usage || 0);
  } catch {}
  const simd = hasSimd();
  const reasons = [];
  if (!simd) reasons.push("simd");
  if (threads && threads < 6) reasons.push("threads");
  if (memory !== null && memory < 4) reasons.push("memory");
  if (saveData) reasons.push("saveData");
  if (free !== null && free < 500e6) reasons.push("storage");
  return { threads, memory, saveData, free, simd, photo: reasons.length === 0, reasons };
}
