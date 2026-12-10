export async function fitQuality(encode, maxQuality, target, minQuality = 1, minimum = null) {
  const size = (data) => data.size ?? data.byteLength;
  const top = await encode(maxQuality);
  if (!target || size(top) <= target || top.type === "image/png" || maxQuality === minQuality) {
    return { data: top, quality: maxQuality };
  }
  const low = minimum ?? await encode(minQuality);
  if (size(low) > target) {
    return size(top) < size(low) ? { data: top, quality: maxQuality } : { data: low, quality: minQuality };
  }
  let best = { data: low, quality: minQuality };
  let hi = maxQuality;
  while (hi - best.quality > 1) {
    const quality = Math.floor((hi + best.quality) / 2);
    const data = await encode(quality);
    if (size(data) <= target) best = { data, quality };
    else hi = quality;
  }
  return best;
}
