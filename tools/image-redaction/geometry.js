export function outputDimensions(width, height) {
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new Error("Invalid image dimensions");
  const scale = Math.min(1, Math.sqrt(16000000 / (width * height)), 16384 / Math.max(width, height));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

export function rectangle(a, b, width, height) {
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) return null;
  const clamp = (v, max) => Math.min(max, Math.max(0, v));
  const left = clamp(Math.floor(Math.min(a.x, b.x)), width);
  const right = clamp(Math.ceil(Math.max(a.x, b.x)), width);
  const top = clamp(Math.floor(Math.min(a.y, b.y)), height);
  const bottom = clamp(Math.ceil(Math.max(a.y, b.y)), height);
  if (left >= right || top >= bottom || a.x === b.x || a.y === b.y) return null;
  return { x: left, y: top, w: right - left, h: bottom - top };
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
