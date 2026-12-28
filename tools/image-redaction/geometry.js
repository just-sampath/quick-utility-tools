export function outputDimensions(width, height) {
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new Error("Invalid image dimensions");
  const scale = Math.min(1, Math.sqrt(16000000 / (width * height)), 16384 / Math.max(width, height));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

export function maskPixels(rect, width, height) {
  const low = (v, max) => Math.min(max, Math.max(0, Math.floor(v * max + 1e-6)));
  const high = (v, max) => Math.min(max, Math.max(0, Math.ceil(v * max - 1e-6)));
  const x = low(rect.x, width);
  const y = low(rect.y, height);
  return { x, y, w: high(rect.right, width) - x, h: high(rect.bottom, height) - y };
}

export function paintMasks(ctx, masks) {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  for (const mask of masks) {
    ctx.fillStyle = mask.color === "white" ? "#fff" : "#000";
    ctx.fillRect(mask.x, mask.y, mask.w, mask.h);
  }
  ctx.restore();
}

export async function isStaticPng(file) {
  let offset = 8;
  while (offset + 12 <= file.size) {
    const bytes = new Uint8Array(await file.slice(offset, offset + 8).arrayBuffer());
    const length = new DataView(bytes.buffer).getUint32(0);
    const type = String.fromCharCode(...bytes.subarray(4));
    if (length > file.size - offset - 12) return false;
    if (type === "acTL" || type === "fcTL" || type === "fdAT") return false;
    if (type === "IEND") return length === 0;
    offset += length + 12;
  }
  return false;
}
