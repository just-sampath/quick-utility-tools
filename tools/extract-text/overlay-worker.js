importScripts("../../assets/js/qpdf.js");

self.onmessage = async (e) => {
  const { id, original, overlay, pages } = e.data;
  try {
    const q = await loadQpdf();
    qpdfClearJob(q);
    q.FS.writeFile("/job/in.pdf", new Uint8Array(original));
    q.FS.writeFile("/job/text.pdf", new Uint8Array(overlay));
    const code = qpdfExec(q, ["/job/in.pdf", "--overlay", "/job/text.pdf", "--to=" + pages.join(","), "--from=1-z", "--", "/job/out.pdf"]);
    const out = code === 0 || code === 3 ? q.FS.readFile("/job/out.pdf") : null;
    qpdfClearJob(q);
    if (out) self.postMessage({ id, ok: true, pdf: out }, [out.buffer]);
    else self.postMessage({ id, ok: false });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
