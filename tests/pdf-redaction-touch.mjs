import assert from "node:assert/strict";
import { PAD, startView, zoomLimits, zoomAt, panBy, resized, toPage, onScreen, handlesOf, handleAt, boxAt, moved, stretched, edgePush } from "../core/redaction/view.js";
import { createGestures } from "../core/redaction/gestures.js";
import { wordAt } from "../tools/pdf-redaction/word-at.js";
import { tipText, pagesOf, resultNotes } from "../tools/pdf-redaction/messages.js";
import { searchWords, wordFinder } from "../tools/pdf-redaction/words.js";

const near = (a, b, by = 1e-6) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
const A4 = { width: 595, height: 842 };
const phone = { width: 380, height: 550 };
const tablet = { width: 760, height: 780 };
const wide = { width: 740, height: 640 };

for (const box of [phone, tablet, wide]) {
  const view = startView(A4, box);
  const [least, most] = zoomLimits(A4, box);
  assert.ok(view.scale >= least && view.scale <= most && most >= least * 10);
  assert.ok(A4.width * view.scale <= box.width - 2 * PAD + 0.01, "the page starts no wider than the screen");
}

{
  const start = startView(A4, phone);
  const before = toPage(start, A4, 200, 260);
  const zoomed = zoomAt(start, A4, phone, 6, 200, 260);
  const after = toPage(zoomed, A4, 200, 260);
  near(after[0], before[0]);
  near(after[1], before[1]);
  const far = panBy(zoomed, A4, phone, 1e5, 1e5);
  near(far.view.x, PAD);
  near(far.view.y, PAD);
  assert.ok(far.left[0] > 0 && far.left[1] > 0, "what the page can't move is handed back for scrolling");
  assert.equal(zoomAt(start, A4, phone, 0, 0, 0).scale, zoomLimits(A4, phone)[0]);
}

{
  const upright = zoomAt(startView(A4, phone), A4, phone, 4, 190, 275);
  const middle = toPage(upright, A4, phone.width / 2, phone.height / 2);
  const sideways = { width: 860, height: 320 };
  const turned = resized(upright, A4, phone, sideways);
  const now = toPage(turned, A4, sideways.width / 2, sideways.height / 2);
  near(now[0], middle[0], 0.2);
  near(now[1], middle[1], 0.01);
  near(turned.scale, upright.scale);
  const fitted = resized({ ...startView(A4, phone), scale: zoomLimits(A4, phone)[0] }, A4, phone, sideways);
  near(fitted.scale, zoomLimits(A4, sideways)[0]);
}

function stage({ box = phone, mode = "draw", rects = [] } = {}) {
  const s = { view: startView(A4, box), page: A4, box, rects: [...rects], selected: -1, mode, draft: null, focus: null, taps: [], scrolled: 0, saved: 0 };
  const g = createGestures({
    state: () => s,
    look: (view) => (s.view = view),
    draft: (rect) => (s.draft = rect),
    focus: (point) => (s.focus = point),
    add(rect) {
      s.rects.push(rect);
      s.selected = s.rects.length - 1;
    },
    change(index, rect, final) {
      s.rects[index] = rect;
      if (final) s.saved++;
    },
    select: (index) => (s.selected = index),
    tap: (point, type) => s.taps.push([...point, type]),
    scroll: (by) => (s.scrolled += by),
  });
  const send = (kind) => (id, x, y, type = "touch") => g[kind]({ id, x, y, type });
  return { s, g, down: send("down"), move: send("move"), up: send("up") };
}

const same = (a, b, by = 1e-6) => ["x", "y", "right", "bottom"].forEach((k) => near(a[k], b[k], by));

{
  const target = { x: 0.31, y: 0.42, right: 0.52, bottom: 0.436 };
  for (const [box, zoom] of [[phone, 1], [phone, 3], [phone, 8], [tablet, 1], [tablet, 5], [wide, 2]]) {
    const t = stage({ box });
    t.s.view = zoomAt(t.s.view, A4, box, zoom, 0, 0);
    const at = onScreen(t.s.view, A4, target);
    t.s.view = panBy(t.s.view, A4, box, box.width / 2 - (at.x + at.right) / 2, box.height / 2 - at.y).view;
    const r = onScreen(t.s.view, A4, target);
    t.down(1, r.x, r.y);
    t.move(1, (r.x + r.right) / 2, r.bottom);
    t.move(1, r.right, r.bottom);
    assert.ok(t.s.draft && t.s.focus, "a box and the lens show while a finger draws");
    t.up(1, r.right, r.bottom);
    assert.equal(t.s.rects.length, 1);
    same(t.s.rects[0], target);
    assert.ok(!t.s.draft && !t.s.focus);
  }
}

{
  const t = stage();
  t.down(1, 100, 100);
  t.move(1, 160, 140);
  assert.ok(t.s.draft);
  const from = { ...t.s.view };
  const under = toPage(from, A4, 130, 170);
  t.down(2, 100, 200);
  assert.equal(t.s.draft, null, "a second finger drops the half-drawn box");
  t.move(1, 200, 100);
  t.move(2, 60, 240);
  assert.ok(t.s.view.scale > from.scale * 1.4, "two fingers zoom while drawing is on");
  const now = toPage(t.s.view, A4, 130, 170);
  near(now[0], under[0], 0.05);
  near(now[1], under[1], 0.05);
  t.up(2, 60, 240);
  const seen = { ...t.s.view };
  t.move(1, 180, 90);
  assert.ok(t.s.view.x !== seen.x || t.s.view.y !== seen.y, "the finger that stays moves the page");
  t.up(1, 180, 90);
  assert.equal(t.s.rects.length, 0, "a pinch never leaves a box behind");
  assert.equal(t.s.taps.length, 0);
}

{
  const t = stage({ box: { width: 363, height: 544 } });
  const under = toPage(t.s.view, A4, 211, 89);
  t.down(1, 181, 89);
  t.down(2, 241, 89);
  for (let i = 1; i <= 12; i++) {
    t.move(1, 181 - i * 8, 89);
    t.move(2, 241 + i * 8, 89);
  }
  const now = toPage(t.s.view, A4, 211, 89);
  near(now[0], under[0], 0.001);
  near(now[1], under[1], 0.001);
}

{
  const t = stage();
  t.down(1, 100, 100);
  t.move(1, 200, 160);
  t.g.cancel(1);
  assert.ok(!t.s.draft && !t.s.rects.length, "a cancelled touch leaves nothing");
  t.move(1, 210, 170);
  t.up(1, 210, 170);
  assert.equal(t.s.rects.length, 0);
  t.down(5, 100, 100);
  t.move(5, 180, 150);
  t.up(5, 180, 150);
  assert.equal(t.s.rects.length, 1, "the next touch works again");
}

{
  const first = { x: 0.3, y: 0.3, right: 0.5, bottom: 0.34 };
  const t = stage({ rects: [first] });
  t.s.selected = 0;
  const corner = handlesOf(t.s.view, A4, first)[1];
  assert.equal(handleAt(t.s.view, A4, first, corner[0] + 20, corner[1], 24), 1, "a corner takes a touch 22 px away");
  t.down(1, corner[0], corner[1]);
  t.move(1, corner[0] + 30, corner[1] + 20);
  t.up(1, corner[0] + 30, corner[1] + 20);
  same(t.s.rects[0], { ...first, right: first.right + 30 / (A4.width * t.s.view.scale), bottom: first.bottom + 20 / (A4.height * t.s.view.scale) });
  assert.equal(t.s.saved, 1);
  const grown = t.s.rects[0];
  const r = onScreen(t.s.view, A4, grown);
  const [cx, cy] = [(r.x + r.right) / 2, (r.y + r.bottom) / 2];
  t.down(1, cx, cy);
  t.move(1, cx - 40, cy + 60);
  t.down(2, 300, 400);
  same(t.s.rects[0], grown);
  t.up(2, 300, 400);
  t.up(1, 300, 300);
  assert.equal(t.s.rects.length, 1, "a second finger puts a dragged box back");
  t.down(1, cx, cy);
  t.move(1, cx - 40, cy + 60);
  t.up(1, cx - 40, cy + 60);
  same(t.s.rects[0], moved(grown, -40 / (A4.width * t.s.view.scale), 60 / (A4.height * t.s.view.scale)));
}

{
  const t = stage({ mode: "move" });
  t.s.view = zoomAt(t.s.view, A4, phone, 3, 190, 275);
  const from = { ...t.s.view };
  t.down(1, 200, 300);
  t.move(1, 203, 303);
  assert.deepEqual(t.s.view, from, "a shaky tap doesn't move the page");
  t.move(1, 150, 220);
  near(t.s.view.x, from.x - 50);
  near(t.s.view.y, from.y - 80);
  t.move(1, 150, -5000);
  assert.ok(t.s.scrolled > 3000, "past the page's end the finger scrolls the window");
  t.up(1, 150, -5000);
  assert.equal(t.s.rects.length + t.s.taps.length, 0);
  t.down(1, 80, 80, "pen");
  t.move(1, 140, 120, "pen");
  t.up(1, 140, 120, "pen");
  assert.equal(t.s.rects.length, 1, "a pen draws in either mode");
  t.down(7, 100, 300, "touch");
  t.down(8, 200, 200, "pen");
  t.move(8, 260, 260, "pen");
  t.up(8, 260, 260, "pen");
  assert.equal(t.s.rects.length, 2, "a pen wins over a resting palm");
  t.up(7, 100, 300);
  t.down(1, 100, 100);
  t.up(1, 102, 101);
  assert.ok(t.s.selected === 0 && !t.s.taps.length, "a tap on a box picks it");
  t.down(1, 40, 420, "mouse");
  t.up(1, 41, 420, "mouse");
  assert.equal(t.s.taps.at(-1)[2], "mouse");
}

{
  const t = stage();
  t.s.view = zoomAt(t.s.view, A4, phone, 6, 190, 275);
  t.down(1, 200, 300);
  t.move(1, 374, 330);
  const from = t.s.view.x;
  for (let i = 0; i < 10; i++) assert.ok(t.g.step());
  assert.ok(t.s.view.x < from - 20, "a drag held at the edge brings in more of the page");
  t.up(1, 374, 330);
  assert.ok((t.s.rects[0].right - t.s.rects[0].x) * A4.width * t.s.view.scale > 190);
  t.down(1, 6, 300);
  t.move(1, 60, 330);
  const still = t.s.view.x;
  t.g.step();
  assert.equal(t.s.view.x, still, "starting next to the edge doesn't pull the page away");
  t.g.cancel();
  assert.equal(t.g.step(), false);
}

assert.deepEqual(edgePush(190, 275, phone), [0, 0]);
assert.equal(boxAt([{ x: 0, y: 0, right: 1, bottom: 1 }, { x: 0.4, y: 0.4, right: 0.6, bottom: 0.6 }], startView(A4, phone), A4, 190, 275), 1);
assert.deepEqual(moved({ x: 0.1, y: 0.1, right: 0.3, bottom: 0.2 }, -1, 5), { x: 0, y: 0.9, right: 0.19999999999999998, bottom: 1 });
assert.ok(stretched({ x: 0.1, y: 0.1, right: 0.3, bottom: 0.2 }, 1, -1, -1).right > 0.1);

const letters = (text, x, y, size = 10, step = 5.5) => [...text].map((c, i) => ({ text: c, at: [(x + i * step) / 595, (y - size * 0.75) / 842, (x + (i + 1) * step) / 595, (y + size * 0.2) / 842] }));
const line = [...letters("Account 4512 8890 1234 on 12/04", 60, 200), ...letters("Balance 1,204.50", 60, 214), ...letters("9,880.00", 400, 200)];
const wordRect = (x, y, reach = 10) => {
  const r = wordAt(line, A4, x / 595, y / 842, reach);
  return r && [r.x * 595, r.y * 842, r.right * 595, r.bottom * 842];
};
{
  const number = wordRect(60 + 5.5 * 14, 198);
  near(number[0], 104, 1);
  near(number[2], 60 + 5.5 * 22, 1);
  assert.ok(number[1] > 190 && number[3] < 207, "the box stays on its own line");
  const plain = wordRect(62, 198);
  near(plain[2], 60 + 5.5 * 7, 1);
  near(wordRect(402, 198)[0], 400, 1);
  near(wordRect(60, 208)[1], 214 - 7.5 - 1.2, 1.5);
  assert.equal(wordRect(300, 500), null, "empty paper has no word");
  const turned = letters("SECRET", 60, 200).map((g) => ({ text: g.text, turned: true, at: [g.at[1] * 842 / 595, g.at[0] * 595 / 842, g.at[3] * 842 / 595, g.at[2] * 595 / 842] }));
  const r = wordAt(turned, A4, 198 / 595, 80 / 842, 10);
  near(r.y * 842, 60, 1);
  near(r.bottom * 842, 93, 1);
}

assert.ok(/Tap a word/.test(tipText({ mode: "move", coarse: true, selected: false })) && /Two fingers/.test(tipText({ mode: "draw", coarse: true, selected: false })));
{
  assert.deepEqual(searchWords(["the", "HIV", "asthma", "ab"]), ["HIV", "asthma"]);
  const finder = wordFinder(searchWords(["4512 8890 1234", "Ravi Kumar"]));
  assert.ok(finder.has("acct 451288901234") && finder.has("RAVI KUMAR") && !finder.has("Ravishing"));
  assert.equal(finder.find("for ravi kumar")[0], "Ravi Kumar");
  assert.equal(finder.mask("Card 4512 8890 1234 of Ravi Kumar"), "Card [redacted] of [redacted]");
  assert.equal(pagesOf([7]), "page 7");
  assert.equal(pagesOf([3, 1, 2, 9, 8, 5]), "pages 1 to 3, 5, 8 and 9");
  assert.ok(pagesOf(Array.from({ length: 60 }, (_, i) => i * 2 + 1)).endsWith("13, 15 and others"));
  assert.ok(resultNotes({ keep: true, total: 9, pictures: [4, 5, 6] })[0].startsWith("Pages 4 to 6 were saved as pictures"));
  const notes = resultNotes({ keep: true, total: 5, pictures: [3], notes: { details: true, attachments: 1, links: 2 }, mentions: { pages: [{ page: 2, words: ["4512", "4512 8890 1234"] }, { page: 4, words: ["4512 8890 1234"] }, { page: 5, words: ["Ravi"] }], comments: [4], other: true }, locked: true, larger: true }).join("\n");
  for (const part of ["Page 3 was saved as a picture", "“4512 8890 1234” still shows on pages 2 and 4.", "“Ravi” still shows on page 5.", "comment, link or form field on page 4", "hidden part of the file", "file details and attached files", "2 links", "without the password", "larger than the original"]) assert.ok(notes.includes(part), part);
  assert.ok(/Every page is a picture/.test(resultNotes({ keep: false, total: 2 }).join()) && !/Covered words/.test(resultNotes({ keep: true, total: 1 }).join()));
}
console.log("PDF redaction zoom, touch, word picking and message checks passed.");
