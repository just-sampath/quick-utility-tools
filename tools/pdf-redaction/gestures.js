import { zoomAt, panBy, toPage, handleAt, boxAt, moved, stretched, edgePush, onScreen } from "./view.js";
import { rectangle } from "./raster.js";

const SLACK = { touch: 8, pen: 4, mouse: 3 };
const REACH = { touch: 24, pen: 18, mouse: 13 };

export function createGestures(host) {
  const pointers = new Map();
  let act = null;

  const at = (x, y) => {
    const { view, page } = host.state();
    return toPage(view, page, x, y);
  };

  function undoAct() {
    if (act?.kind === "move" || act?.kind === "stretch") host.change(act.index, act.from, false);
    if (act?.kind === "draw") host.draft(null);
    act = null;
    host.focus(null);
  }

  function pinch() {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  function down(e) {
    if (pointers.has(e.id)) return false;
    const [first] = pointers.values();
    if (first && e.type !== "touch") {
      if (e.type !== "pen" || first.type !== "touch") return false;
      cancel();
    } else if (first && (first.type !== "touch" || pointers.size === 2)) {
      return true;
    }
    pointers.set(e.id, { x: e.x, y: e.y, type: e.type });
    if (pointers.size === 2) {
      undoAct();
      act = { kind: "pinch", from: host.state().view, ...pinch() };
      return true;
    }
    const { view, page, rects, selected, mode } = host.state();
    const type = SLACK[e.type] ? e.type : "mouse";
    act = { kind: "wait", id: e.id, type, x: e.x, y: e.y, start: at(e.x, e.y), then: "pan" };
    if (e.pan) return true;
    const own = rects[selected];
    const corner = own ? handleAt(view, page, own, e.x, e.y, REACH[type]) : -1;
    if (corner >= 0) Object.assign(act, { then: "stretch", index: selected, from: own, corner });
    else if (own && boxAt([own], view, page, e.x, e.y, type === "touch" ? 6 : 0) === 0) Object.assign(act, { then: "move", index: selected, from: own });
    else if (mode === "draw" || type === "pen") act.then = "draw";
    return true;
  }

  function apply(x, y) {
    if (!act) return;
    const [px, py] = at(x, y);
    if (act.kind === "draw") host.draft(rectangle(act.start[0], act.start[1], px, py));
    else if (act.kind === "move") host.change(act.index, moved(act.from, px - act.start[0], py - act.start[1]), false);
    else if (act.kind === "stretch") host.change(act.index, stretched(act.from, act.corner, px - act.start[0], py - act.start[1]), false);
    if (act.kind === "draw" || act.kind === "stretch") host.focus(act.type === "touch" ? { x, y } : null);
  }

  function move(e) {
    const p = pointers.get(e.id);
    if (!p) return;
    const before = { ...p };
    p.x = e.x;
    p.y = e.y;
    const { view, page, box } = host.state();
    if (act?.kind === "pinch") {
      const now = pinch();
      const zoomed = zoomAt(act.from, page, box, now.gap / act.gap, act.x, act.y);
      host.look(panBy(zoomed, page, box, now.x - act.x, now.y - act.y).view);
      return;
    }
    if (!act || act.id !== e.id) return;
    if (act.kind === "wait") {
      if (Math.hypot(e.x - act.x, e.y - act.y) < SLACK[act.type]) return;
      act.kind = act.then;
      if (act.kind === "pan") Object.assign(before, { x: act.x, y: act.y });
    }
    if (act.kind === "pan") {
      const { view: next, left } = panBy(view, page, box, e.x - before.x, e.y - before.y);
      host.look(next);
      if (act.type === "touch" && Math.abs(left[1]) > 0.5) host.scroll(-left[1]);
      return;
    }
    apply(e.x, e.y);
  }

  function up(e) {
    if (!pointers.has(e.id)) return;
    pointers.delete(e.id);
    if (act?.kind === "pinch") {
      const [rest] = pointers.entries();
      act = rest ? { kind: "pan", id: rest[0], type: "touch" } : null;
      return;
    }
    if (!act || act.id !== e.id) return;
    const done = act;
    if (done.kind === "wait") {
      act = null;
      const { view, page, rects } = host.state();
      if (done.then === "stretch" || done.then === "move") return;
      const hit = boxAt(rects, view, page, e.x, e.y, done.type === "touch" ? 6 : 0);
      if (hit >= 0) host.select(hit);
      else host.tap(at(e.x, e.y), done.type);
      return;
    }
    if (done.kind !== "pan") apply(e.x, e.y);
    act = null;
    host.focus(null);
    if (done.kind === "draw") {
      const [px, py] = at(e.x, e.y);
      const rect = rectangle(done.start[0], done.start[1], px, py);
      host.draft(null);
      const { view, page } = host.state();
      const s = rect && onScreen(view, page, rect);
      if (s && s.right - s.x >= 3 && s.bottom - s.y >= 3) host.add(rect);
    } else if (done.kind === "move" || done.kind === "stretch") {
      host.change(done.index, host.state().rects[done.index], true, done.from);
    }
  }

  function cancel(id) {
    if (id !== undefined && !pointers.has(id)) return;
    if (id === undefined) pointers.clear();
    else pointers.delete(id);
    undoAct();
    if (pointers.size) act = { kind: "rest" };
  }

  function step() {
    if (!act || !["draw", "move", "stretch"].includes(act.kind)) return false;
    const p = pointers.get(act.id);
    const { view, page, box } = host.state();
    const push = edgePush(p.x, p.y, box);
    const dx = push[0] * (p.x - act.x) < 0 ? push[0] : 0;
    const dy = push[1] * (p.y - act.y) < 0 ? push[1] : 0;
    if (!dx && !dy) return true;
    const { view: next } = panBy(view, page, box, dx, dy);
    if (next.x !== view.x || next.y !== view.y) {
      host.look(next);
      apply(p.x, p.y);
    }
    return true;
  }

  return { down, move, up, cancel, step, get kind() { return act?.kind ?? null; }, get touches() { return pointers.size; } };
}
