import { decodeImage, JobError } from "../../assets/js/codecs.js";

self.onmessage = async (e) => {
  const { id, file } = e.data;
  try {
    const bitmap = await decodeImage(file, "heic", (progress) => self.postMessage({ id, progress }));
    self.postMessage({ id, ok: true, bitmap }, [bitmap]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof JobError ? err.code : "decode" });
  }
};
