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

const some = (n, one, many = one + "s") => (n ? [`${n} ${n === 1 ? one : many}`] : []);
const longest = (words) => {
  const [first] = [...words].sort((a, b) => b.length - a.length);
  return first.length > 40 ? first.slice(0, 39) + "…" : first;
};

function mentionNotes({ pages = [], comments = [], other = false }) {
  const out = [];
  const places = new Map();
  for (const { page, words } of pages) {
    const word = longest(words);
    places.set(word, [...(places.get(word) || []), page]);
  }
  const shown = [...places].slice(0, 5);
  for (const [word, list] of shown) out.push(`“${word}” still shows on ${pagesOf(list)}. Cover it there too if it should go.`);
  if (places.size > 5) out.push(`Other covered words still show on ${pagesOf([...places].slice(5).flatMap(([, list]) => list))}.`);
  if (comments.length) out.push(`Covered words are still in a comment, link or form field on ${pagesOf(comments)}. Cover it, or save with every page as a picture.`);
  if (other) out.push("Covered words are still in a hidden part of the file. Save with every page as a picture to remove them.");
  return out;
}

export function resultNotes({ keep, swapped, capped, larger, locked, renamed, total, notes = {}, pictures = [], mentions = {} }) {
  const out = [];
  if (swapped) out.push("The text in this PDF couldn't be edited safely, so every page was saved as a picture.");
  if (keep) {
    if (pictures.length) {
      const rest = pictures.length < total ? ` The other ${total - pictures.length === 1 ? "page keeps its" : "pages keep their"} text.` : "";
      out.push(`${pictures.length === 1 ? `Page ${pictures[0]} was saved as a picture` : `P${pagesOf(pictures).slice(1)} were saved as pictures`}, because what's under a box couldn't be taken out cleanly there.${rest}`);
    }
    out.push(...mentionNotes(mentions));
    if (renamed) out.push("The file's name still has a covered word in it. Rename the copy before you share it.");
    const whole = [notes.details && "file details", notes.attachments && "attached files", notes.scripts && "scripts", notes.xfa && "the XFA form layer"].filter(Boolean);
    if (whole.length) out.push(`Also removed from the file: ${listOf(whole)}.`);
    const under = [...some(notes.fields, "form field"), ...some(notes.comments, "comment"), ...some(notes.links, "link")];
    if (under.length) out.push(`Removed with the boxes: ${listOf(under)}.`);
    if (notes.bookmarks) out.push(`Covered words were replaced with “[redacted]” in ${some(notes.bookmarks, "bookmark")[0]}.`);
    if (notes.signed) out.push("The certificate signature in the original isn't in this copy.");
  } else {
    out.push("Every page is a picture now, so text can't be selected and links, forms and comments are gone.");
    if (capped) out.push("Very large pages were saved at a lower resolution.");
  }
  if (locked) out.push("The copy opens without the password.");
  if (larger) out.push("The new file is larger than the original.");
  out.push("Look through every page before you share it.");
  return out;
}
