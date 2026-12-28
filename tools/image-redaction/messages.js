export function tipText({ mode, coarse, selected }) {
  if (selected) return "Drag the mask to move it, or a round corner to resize it." + (coarse ? "" : " Delete removes it.");
  if (mode === "draw") return coarse ? "Drag over what should go. Two fingers move and zoom the photo." : "Drag over what should go. Ctrl and scroll to zoom.";
  return coarse ? "Drag to move the photo, pinch to zoom. Choose Draw to cover something." : "Drag to move the photo. Ctrl and scroll to zoom.";
}
