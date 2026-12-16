self.addEventListener("message", (e) => {
  const payload = e.data?.payload;
  if (e.data?.action === "initialize" && Array.isArray(payload?.langs)) {
    payload.langs = payload.langs.map((lang) => (typeof lang === "string" ? lang : lang.code));
  }
});
importScripts("https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/worker.min.js");
