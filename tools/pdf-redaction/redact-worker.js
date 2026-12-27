import { compressRedacted } from "./raster.js";

self.onmessage = async ({ data: { id, rgba, width, height, rects } }) => {
  try {
    const data = await compressRedacted(new Uint8ClampedArray(rgba), width, height, rects);
    self.postMessage({ id, data }, [data.buffer]);
  } catch {
    self.postMessage({ id, error: true });
  }
};
