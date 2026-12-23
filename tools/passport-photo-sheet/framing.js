export const MAX_ZOOM = 6;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function spread(photo, angle) {
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  return { x: photo.w * c + photo.h * s, y: photo.w * s + photo.h * c };
}

export function pxPerMm(view, image, photo) {
  const need = spread(photo, view.angle);
  return Math.min(image.width / need.x, image.height / need.y) / view.zoom;
}

export function fitView(view, image, photo) {
  const zoom = clamp(view.zoom, 1, MAX_ZOOM);
  const k = pxPerMm({ ...view, zoom }, image, photo);
  const need = spread(photo, view.angle);
  const halfX = Math.min(image.width, need.x * k) / 2;
  const halfY = Math.min(image.height, need.y * k) / 2;
  return {
    ...view,
    zoom,
    cx: clamp(view.cx, halfX, image.width - halfX),
    cy: clamp(view.cy, halfY, image.height - halfY),
  };
}

function toImage(view, dx, dy, k) {
  const c = Math.cos(view.angle);
  const s = Math.sin(view.angle);
  return { x: (dx * c + dy * s) * k, y: (dy * c - dx * s) * k };
}

export function moveView(view, image, photo, dx, dy) {
  const d = toImage(view, dx, dy, pxPerMm(view, image, photo));
  return fitView({ ...view, cx: view.cx - d.x, cy: view.cy - d.y }, image, photo);
}

export function zoomView(view, image, photo, zoom, atX = 0, atY = 0) {
  const next = { ...view, zoom: clamp(zoom, 1, MAX_ZOOM) };
  const before = toImage(view, atX, atY, pxPerMm(view, image, photo));
  const after = toImage(view, atX, atY, pxPerMm(next, image, photo));
  return fitView({ ...next, cx: view.cx + before.x - after.x, cy: view.cy + before.y - after.y }, image, photo);
}
