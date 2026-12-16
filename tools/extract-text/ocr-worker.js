self.addEventListener("message", (e) => {
  const payload = e.data?.payload;
  if (e.data?.action === "initialize" && Array.isArray(payload?.langs)) {
    payload.langs = payload.langs.map((lang) => (typeof lang === "string" ? lang : lang.code));
  }
});
const checked = new URLSearchParams(self.location.hash.slice(1));
const local = (url) => url && url.startsWith("blob:" + self.location.origin + "/");
if (!local(checked.get("core")) || !local(checked.get("worker"))) throw new Error("text reader files were not checked");
importScripts(checked.get("core"), checked.get("worker"));
