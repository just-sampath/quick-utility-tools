importScripts("../../assets/js/qpdf.js");

self.onmessage = async (e) => {
  const { id, password } = e.data;
  try {
    const input = await qpdfInput(e.data);
    const q = await loadQpdf();
    qpdfClearJob(q);
    q.FS.writeFile("/job/in.pdf", input);
    const probe = qpdfExec(q, ["--requires-password", "/job/in.pdf"]);
    const plain = probe === 2 && !qpdfStderr.trim();
    qpdfClearJob(q);
    if (plain) {
      self.postMessage({ id, ok: false, notEncrypted: true });
      return;
    }
    const options = ["--decrypt"];
    if (password) options.unshift("--password=" + password);
    const { out, passwordProblem } = await runQpdf(input, options);
    if (out) {
      self.postMessage({ id, ok: true, bytes: out }, [out.buffer]);
    } else {
      self.postMessage({ id, ok: false, needsPassword: !password && passwordProblem, wrongPassword: !!password && passwordProblem });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, fatal: String((err && err.message) || err) });
  }
};
