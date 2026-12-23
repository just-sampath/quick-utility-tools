importScripts("../../assets/js/qpdf.js", "../../assets/js/pdf-json.js", "../../assets/js/pdf-extract-images.js");

self.onmessage = async (e) => {
  const { id, password } = e.data;
  try {
    const input = await qpdfInput(e.data);
    const q = await loadQpdf();
    qpdfClearJob(q);
    q.FS.writeFile("/job/in.pdf", input);
    const pw = password ? ["--password=" + password] : [];
    const result = await pdfExtractImages(q, pw, "/job/in.pdf", (progress) => self.postMessage({ id, progress }));
    qpdfClearJob(q);
    if (!result.ok) {
      self.postMessage({
        id,
        ok: false,
        needsPassword: !password && result.passwordProblem,
        wrongPassword: !!password && result.passwordProblem,
      });
      return;
    }
    self.postMessage({ id, ok: true, pages: result.pages, images: result.images, skipped: result.skipped }, result.images.map((img) => img.bytes.buffer));
  } catch (err) {
    self.postMessage({ id, ok: false, fatal: String((err && err.message) || err) });
  }
};
