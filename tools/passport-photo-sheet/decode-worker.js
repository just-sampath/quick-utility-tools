import { decodeImage, sniffFile, capSize, JobError } from "../../assets/js/codecs.js";

async function open(file, progress) {
  const { kind } = await sniffFile(file);
  if (!kind) throw new JobError("decode");
  const bitmap = await decodeImage(file, kind, progress);
  const { width, height, capped } = capSize(bitmap.width, bitmap.height);
  if (!capped) return bitmap;
  const smaller = await createImageBitmap(bitmap, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
  bitmap.close();
  return smaller;
}

self.onmessage = async (e) => {
  const { id, file } = e.data;
  try {
    const bitmap = await open(file, (progress) => self.postMessage({ id, progress }));
    self.postMessage({ id, bitmap }, [bitmap]);
  } catch (err) {
    self.postMessage({ id, error: err instanceof JobError ? err.code : "decode" });
  }
};
