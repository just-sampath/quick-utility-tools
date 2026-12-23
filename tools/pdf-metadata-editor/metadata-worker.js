importScripts("../../assets/js/qpdf.js");

const KEYS = ["/Title", "/Author", "/Subject", "/Keywords", "/Creator", "/Producer", "/CreationDate", "/ModDate"];
const REF = /^\d+ \d+ R$/;
const PDF_DOC = new Map([..."˘ˇˆ˙˝˛˚˜"].map((ch, i) => [0x18 + i, ch]).concat([..."•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž"].map((ch, i) => [0x80 + i, ch]), [[0xa0, "€"]]));

function decodeText(raw) {
  if (typeof raw !== "string") return "";
  if (raw.startsWith("u:")) return raw.slice(2);
  if (raw.startsWith("b:")) return raw.slice(2).replace(/../g, (h) => PDF_DOC.get(parseInt(h, 16)) || String.fromCharCode(parseInt(h, 16)));
  return "";
}

function withPassword(password, args) {
  return password ? ["--password=" + password, ...args] : args;
}

function exported(q, file, password) {
  const code = qpdfExec(
    q,
    withPassword(password, ["--json=2", "--json-key=qpdf", "--json-stream-data=none", file, "/job/o.json"])
  );
  if (code !== 0 && code !== 3) return { code, passwordProblem: qpdfPasswordProblem() };
  const parts = JSON.parse(new TextDecoder().decode(q.FS.readFile("/job/o.json"))).qpdf;
  return { code, objects: parts[1] || {}, maxId: parts[0].maxobjectid || 0 };
}

function describe(objects) {
  const trailer = (objects.trailer && objects.trailer.value) || {};
  const rootKey = typeof trailer["/Root"] === "string" && REF.test(trailer["/Root"]) ? "obj:" + trailer["/Root"] : null;
  const catalog = rootKey && objects[rootKey] && objects[rootKey].value;
  const infoRaw = trailer["/Info"];
  let info = null;
  if (typeof infoRaw === "string" && REF.test(infoRaw)) {
    const o = objects["obj:" + infoRaw];
    if (o && o.value && typeof o.value === "object" && !Array.isArray(o.value)) info = o.value;
  } else if (infoRaw && typeof infoRaw === "object" && !Array.isArray(infoRaw)) {
    info = infoRaw;
  }
  return { trailer, rootKey, catalog, info };
}

function finish(q, id, saved) {
  if (!saved) {
    qpdfClearJob(q);
    self.postMessage({ id, ok: false, damaged: true });
    return;
  }
  const out = q.FS.readFile("/job/out.pdf");
  qpdfClearJob(q);
  self.postMessage({ id, ok: true, bytes: out }, [out.buffer]);
}

function applyUpdate(q, update, password) {
  q.FS.writeFile("/job/u.json", JSON.stringify({ version: 2, qpdf: [{ jsonversion: 2 }, update] }));
  return qpdfExec(q, withPassword(password, ["--update-from-json=/job/u.json", "/job/in.pdf", "/job/out.pdf"]));
}

function landed(q, info, password) {
  const { objects } = exported(q, "/job/out.pdf", password);
  if (!objects) return false;
  const saved = describe(objects);
  if (!info) return !saved.info && !(saved.catalog && saved.catalog["/Metadata"]);
  return !!saved.info && KEYS.every((k) => decodeText(saved.info[k]) === decodeText(info[k]));
}

self.onmessage = async (e) => {
  const { id, op, password, changes } = e.data;
  try {
    const input = await qpdfInput(e.data);
    const q = await loadQpdf();
    qpdfClearJob(q);
    q.FS.writeFile("/job/in.pdf", input);
    const r = exported(q, "/job/in.pdf", password);
    if (!r.objects) {
      qpdfClearJob(q);
      self.postMessage({
        id,
        ok: false,
        needsPassword: !password && r.passwordProblem,
        wrongPassword: !!password && r.passwordProblem,
      });
      return;
    }
    const { trailer, rootKey, catalog, info } = describe(r.objects);

    if (op === "read") {
      const fields = {};
      for (const k of KEYS) fields[k] = info ? decodeText(info[k]) : "";
      qpdfClearJob(q);
      self.postMessage({ id, ok: true, fields, hasInfo: !!info, hasXmp: !!(catalog && catalog["/Metadata"]) });
      return;
    }

    const update = {};
    let next = null;
    if (op === "strip") {
      const t = { ...trailer };
      delete t["/Info"];
      update.trailer = { value: t };
      if (rootKey && catalog) {
        const c = { ...catalog };
        delete c["/Metadata"];
        update[rootKey] = { value: c };
      }
    } else {
      next = { ...(info || {}) };
      for (const k of KEYS) {
        if (!(k in changes)) continue;
        if (changes[k]) next[k] = "u:" + changes[k];
        else delete next[k];
      }
      const ref = r.maxId + 1 + " 0 R";
      update["obj:" + ref] = { value: next };
      update.trailer = { value: { ...trailer, "/Info": ref } };
    }
    const code = applyUpdate(q, update, password);
    finish(q, id, (code === 0 || code === 3) && landed(q, next, password));
  } catch (err) {
    self.postMessage({ id, ok: false, fatal: String((err && err.message) || err) });
  }
};
