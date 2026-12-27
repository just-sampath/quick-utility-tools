export function tipText({ mode, coarse, selected }) {
  if (selected) return coarse ? "Drag the box to move it, or a round corner to resize it." : "Drag the box to move it, or a round corner to resize it. Delete removes it.";
  if (mode === "draw") return coarse ? "Drag over what should go. Two fingers move and zoom the page." : "Click a word to cover it, or drag a box over it. Ctrl and scroll to zoom.";
  return coarse ? "Tap a word to cover it. Drag to move the page, pinch to zoom." : "Click a word to cover it, or drag to move the page. Ctrl and scroll to zoom.";
}

const listOf = (items) => (items.length < 2 ? items.join("") : items.slice(0, -1).join(", ") + " and " + items.at(-1));

export function pagesOf(list) {
  const runs = [];
  for (const n of [...new Set(list)].sort((a, b) => a - b)) {
    if (runs.length && runs.at(-1)[1] === n - 1) runs.at(-1)[1] = n;
    else runs.push([n, n]);
  }
  const parts = runs.flatMap(([a, b]) => (a === b ? [`${a}`] : b === a + 1 ? [`${a}`, `${b}`] : [`${a} to ${b}`]));
  const shown = parts.length > 9 ? [...parts.slice(0, 8), "others"] : parts;
  return (list.length === 1 ? "page " : "pages ") + listOf(shown);
}

export function resultNotes({ capped, larger, locked }) {
  const out = ["Every page is a picture now, so text can't be selected and links, forms and comments are gone."];
  if (capped) out.push("Very large pages were saved at a lower resolution.");
  if (locked) out.push("The copy opens without the password.");
  if (larger) out.push("The new file is larger than the original.");
  out.push("Look through every page before you share it.");
  return out;
}
