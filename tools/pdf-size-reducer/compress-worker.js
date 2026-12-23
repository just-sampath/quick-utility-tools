importScripts("../../assets/js/qpdf.js", "../../assets/js/pdf-json.js", "../../assets/js/pdf-images.js");

async function downsample(q, pw, src, dest, opts, progress) {
  const found = pdfFindImages(q, pw, src);
  if (!found) return { updated: 0, resized: 0 };
  const targets = found.targets.filter((t) => opts.quality < 100 || pdfImageScale(opts, t.dict["/Width"], t.dict["/Height"]) < 1);
  if (!targets.length || !pdfExportImages(q, pw, src, targets)) return { updated: 0, resized: 0 };
  progress("Loading the image engine…");
  await pdfLoadCodecs();
  return pdfShrinkImages(q, pw, found.header, targets, src, dest, opts, (i, n) => progress(`Resizing images… ${i + 1} of ${n}`));
}

async function compress(q, input, password, opts, progress) {
  const pw = password ? ["--password=" + password] : [];
  qpdfClearJob(q);
  q.FS.writeFile("/job/in.pdf", input);
  let src = "/job/in.pdf";
  let resized = 0;
  if (opts) {
    progress("Converting images…");
    const code = qpdfExec(q, [...pw, "--optimize-images", "--jpeg-quality=92", src, "/job/a.pdf"]);
    if (!pdfOk(code)) return { code, password: qpdfPasswordProblem() };
    q.FS.unlink(src);
    src = "/job/a.pdf";
    const r = await downsample(q, pw, src, "/job/b.pdf", opts, progress);
    resized = r.resized;
    if (r.updated) {
      q.FS.unlink(src);
      src = "/job/b.pdf";
    }
  }
  progress("Compressing…");
  const args = [...pw, ...PDF_STRUCTURE];
  if (opts) args.push("--optimize-images", "--jpeg-quality=" + opts.quality);
  const code = qpdfExec(q, [...args, src, "/job/out.pdf"]);
  if (!pdfOk(code)) return { code, password: qpdfPasswordProblem() };
  q.FS.unlink(src);
  return { code, out: q.FS.readFile("/job/out.pdf"), resized };
}

self.onmessage = async (e) => {
  const { id, password, preset, unit, size, quality } = e.data;
  const opts = preset === "lossless" ? null : {
    unit: unit === "percent" ? "percent" : "pixels",
    size: Math.max(1, Number(size) || 2000),
    quality: Math.min(100, Math.max(1, Math.round(Number(quality)) || 75)),
  };
  try {
    const input = await qpdfInput(e.data);
    const q = await loadQpdf();
    const r = await compress(q, input, password, opts, (progress) => self.postMessage({ id, progress }));
    qpdfClearJob(q);
    if (r.out) {
      self.postMessage({ id, ok: true, bytes: r.out, resized: r.resized }, [r.out.buffer]);
    } else {
      self.postMessage({ id, ok: false, needsPassword: r.password && !password, wrongPassword: r.password && !!password });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, fatal: String((err && err.message) || err) });
  }
};
