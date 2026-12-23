importScripts("../../assets/js/qpdf.js", "../../assets/js/pdf-json.js", "../../assets/js/pdf-images.js");

const LEVELS = Array.from({ length: 18 }, (_, i) => ({ unit: "pixels", size: Math.round(3200 * 0.84 ** i), quality: Math.round(85 - i * 3.4) }));

function fileSize(q, path) {
  return q.FS.stat(path).size;
}

async function shrink(q, input, password, target, progress) {
  const pw = password ? ["--password=" + password] : [];
  qpdfClearJob(q);
  q.FS.writeFile("/job/in.pdf", input);
  progress("Cleaning up the file…");
  let code = qpdfExec(q, [...pw, ...PDF_STRUCTURE, "/job/in.pdf", "/job/lossless.pdf"]);
  if (!pdfOk(code)) return { password: qpdfPasswordProblem() };
  const lossless = fileSize(q, "/job/lossless.pdf");
  if (lossless <= target) return { path: "/job/lossless.pdf", met: true, lossless: true };

  progress("Preparing images…");
  code = qpdfExec(q, [...pw, "--optimize-images", "--jpeg-quality=92", "/job/in.pdf", "/job/a.pdf"]);
  if (!pdfOk(code)) return { path: "/job/lossless.pdf", met: false, lossless: true };
  q.FS.unlink("/job/in.pdf");
  const found = pdfFindImages(q, pw, "/job/a.pdf");
  const targets = found && pdfExportImages(q, pw, "/job/a.pdf", found.targets) ? found.targets.filter((t) => t.raw) : [];
  if (targets.length) {
    progress("Loading the image engine…");
    await pdfLoadCodecs();
  }

  let best = { path: "/job/lossless.pdf", size: lossless, level: -1 };
  let fit = null;
  let tries = 0;
  const keep = (path) => path === best.path || path === fit?.path;
  const drop = (path) => {
    if (path && !keep(path)) q.FS.unlink(path);
  };

  async function attempt(i) {
    tries++;
    const level = LEVELS[i];
    const label = `Finding the best quality… try ${tries}`;
    let src = "/job/a.pdf";
    if (targets.length) {
      const r = await pdfShrinkImages(q, pw, found.header, targets, src, "/job/b.pdf", level, (n, total) => progress(`${label} (image ${n + 1} of ${total})`));
      if (r.updated) src = "/job/b.pdf";
    }
    progress(label);
    const path = `/job/t${i}.pdf`;
    const ok = pdfOk(qpdfExec(q, [...pw, ...PDF_STRUCTURE, "--optimize-images", "--jpeg-quality=" + level.quality, src, path]));
    if (src === "/job/b.pdf") q.FS.unlink(src);
    if (!ok) return Infinity;
    const size = fileSize(q, path);
    const old = [best.path, fit?.path];
    if (size < best.size) best = { path, size, level: i };
    if (size <= target && (!fit || i < fit.level)) fit = { path, size, level: i };
    for (const p of old) drop(p);
    drop(path);
    return size;
  }

  let lo = 0;
  let hi = LEVELS.length - 1;
  if ((await attempt(hi)) > target) return { path: best.path, met: false, level: best.level };
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((await attempt(mid)) <= target) hi = mid;
    else lo = mid + 1;
  }
  return { path: fit.path, met: true, level: fit.level };
}

self.onmessage = async (e) => {
  const { id, password } = e.data;
  const target = Math.max(1, Math.floor(Number(e.data.target)) || 0);
  try {
    const input = await qpdfInput(e.data);
    const q = await loadQpdf();
    const r = await shrink(q, input, password, target, (progress) => self.postMessage({ id, progress }));
    if (r.path) {
      const out = q.FS.readFile(r.path);
      const level = LEVELS[r.level];
      qpdfClearJob(q);
      self.postMessage({ id, ok: true, bytes: out, met: r.met, lossless: !!r.lossless, quality: level?.quality ?? 0, side: level?.size ?? 0 }, [out.buffer]);
    } else {
      qpdfClearJob(q);
      self.postMessage({ id, ok: false, needsPassword: r.password && !password, wrongPassword: r.password && !!password });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, fatal: String((err && err.message) || err) });
  }
};
