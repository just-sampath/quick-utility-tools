const PDF_REF = /^\d+ \d+ R$/;
const PDF_DOC = new Map([..."˘ˇˆ˙˝˛˚˜"].map((ch, i) => [0x18 + i, ch]).concat([..."•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž"].map((ch, i) => [0x80 + i, ch]), [[0xa0, "€"]]));
const PDF_DOC_CODES = new Map([...PDF_DOC].map(([code, ch]) => [ch, code]));

function pdfOk(code) {
  return code === 0 || code === 3;
}

function pdfReadJson(q, path) {
  const json = JSON.parse(new TextDecoder().decode(q.FS.readFile(path)));
  q.FS.unlink(path);
  return json;
}

function pdfResolve(objects, value) {
  if (typeof value !== "string" || !PDF_REF.test(value)) return value;
  const o = objects["obj:" + value];
  return o?.value ?? o?.stream?.dict ?? value;
}

function pdfText(raw) {
  if (typeof raw !== "string") return "";
  if (raw.startsWith("u:")) return raw.slice(2);
  if (raw.startsWith("b:")) return raw.slice(2).replace(/../g, (h) => PDF_DOC.get(parseInt(h, 16)) || String.fromCharCode(parseInt(h, 16)));
  return "";
}

function pdfStringBytes(raw) {
  if (typeof raw !== "string") return null;
  if (raw.startsWith("b:")) return Uint8Array.from(raw.slice(2).match(/../g) || [], (h) => parseInt(h, 16));
  if (!raw.startsWith("u:")) return null;
  const codes = [...raw.slice(2)].map((ch) => PDF_DOC_CODES.get(ch) ?? ch.codePointAt(0));
  return codes.every((code) => code < 256) ? Uint8Array.from(codes) : null;
}

function pdfHasObjectStreams(bytes) {
  const word = [47, 79, 98, 106, 83, 116, 109];
  for (let at = bytes.indexOf(47); at >= 0; at = bytes.indexOf(47, at + 1)) {
    if (word.every((code, i) => bytes[at + i] === code)) return true;
  }
  return false;
}

function pdfIsSigned(objects) {
  const look = (v) => {
    const at = typeof v === "string" && PDF_REF.test(v) ? objects["obj:" + v]?.value : v;
    return at && typeof at === "object" && !Array.isArray(at) ? at : null;
  };
  const perms = look(look(look(objects.trailer?.value)?.["/Root"])?.["/Perms"]) || {};
  const rights = [perms["/UR3"], perms["/UR"]].filter(Boolean);
  const seals = (dict) => Boolean(dict && dict["/ByteRange"] && dict["/Contents"]);
  return Object.entries(objects).some(([key, entry]) => {
    const dict = look(entry?.value);
    if (!dict) return false;
    if (seals(dict)) return !rights.includes(key.slice(4));
    const value = dict["/V"];
    return Boolean(value && typeof value === "object" && seals(value));
  });
}
