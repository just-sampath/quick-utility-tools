import { createPageView } from "./page-view.js";
import { createGestures } from "./gestures.js";
import { startView, zoomAt, panBy, moved } from "./view.js";

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const swap = (list, index, rect) => list.map((r, i) => (i === index ? rect : r));

export function createBoxEditor({ canvas, zoomOutBtn, zoomInBtn, fitBtn, modes, percent, start = startView, nudge = () => 1, dress = (rect) => rect, busy, boxes, preview, commit, picked, changed, tap }) {
  const view = createPageView(canvas, start);
  const coarse = matchMedia("(pointer: coarse)").matches;
  let selected = -1;
  let draft = null;
  let focus = null;
  let frame = 0;
  let following = false;

  const alive = () => !busy() && view.ready;
  const mode = () => modes.find((m) => m.checked).value;

  function paint() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      view.paint({ rects: boxes(), selected, draft, focus });
    });
  }

  function syncZoom(scale) {
    const ready = alive();
    const [least, most] = view.limits;
    fitBtn.textContent = view.view ? percent(scale) : "100%";
    fitBtn.disabled = !ready;
    zoomOutBtn.disabled = !ready || scale <= least * 1.001;
    zoomInBtn.disabled = !ready || scale >= most * 0.999;
  }

  function sync() {
    syncZoom(view.view?.scale ?? 1);
    canvas.dataset.mode = mode();
    paint();
  }

  function look(next) {
    view.look(next);
    syncZoom(next.scale);
    paint();
  }

  function select(index) {
    selected = index;
    if (boxes()[index]) picked(boxes()[index]);
    changed();
  }

  function add(rect) {
    if (!rect || !alive()) return;
    commit([...boxes(), dress(rect)], boxes());
    select(boxes().length - 1);
  }

  function change(index, rect, final, from) {
    const list = swap(boxes(), index, rect);
    if (!final) {
      preview(list);
      paint();
      return;
    }
    commit(list, swap(list, index, from));
    select(index);
  }

  function remove() {
    if (!alive() || !boxes()[selected]) return;
    commit(boxes().filter((_, i) => i !== selected), boxes());
    select(-1);
  }

  const gestures = createGestures({
    state: () => ({ view: view.view, page: view.page, box: view.box, rects: boxes(), selected, mode: mode() }),
    look,
    add,
    change,
    select,
    tap,
    draft(rect) {
      draft = rect && dress(rect);
      paint();
    },
    focus(point) {
      focus = point;
      paint();
    },
    scroll(by) {
      window.scrollBy(0, by);
    },
  });

  function close() {
    gestures.cancel();
    view.close();
    selected = -1;
  }

  function zoom(by) {
    if (alive()) look(zoomAt(view.view, view.page, view.box, by, view.box.width / 2, view.box.height / 2));
  }

  const spot = (e) => {
    const b = canvas.getBoundingClientRect();
    return { id: e.pointerId, type: e.pointerType, x: e.clientX - b.left, y: e.clientY - b.top };
  };

  function follow() {
    if (gestures.step()) requestAnimationFrame(follow);
    else following = false;
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (!alive() || (e.button > 0 && e.button !== 1)) return;
    if (!gestures.down({ ...spot(e), pan: e.button === 1 })) return;
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
  });
  canvas.addEventListener("pointermove", (e) => {
    const list = e.getCoalescedEvents?.() || [];
    gestures.move(spot(list.at(-1) || e));
    if (!following && ["draw", "move", "stretch"].includes(gestures.kind)) {
      following = true;
      requestAnimationFrame(follow);
    }
  });
  canvas.addEventListener("pointerup", (e) => gestures.up(spot(e)));
  for (const type of ["pointercancel", "lostpointercapture"]) canvas.addEventListener(type, (e) => gestures.cancel(e.pointerId));
  canvas.addEventListener("contextmenu", (e) => {
    if (gestures.touches) e.preventDefault();
  });
  canvas.addEventListener("wheel", (e) => {
    if (!alive()) return;
    const step = e.deltaMode ? 24 : 1;
    const { x, y } = spot(e);
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      look(zoomAt(view.view, view.page, view.box, Math.exp((-e.deltaY * step) / 240), x, y));
      return;
    }
    const { view: next, left } = panBy(view.view, view.page, view.box, -(e.shiftKey ? e.deltaY : e.deltaX) * step, e.shiftKey ? 0 : -e.deltaY * step);
    if (next.x === view.view.x && next.y === view.view.y) return;
    e.preventDefault();
    look(next);
    if (Math.abs(left[1]) > 1) window.scrollBy(0, -left[1]);
  }, { passive: false });

  canvas.addEventListener("keydown", (e) => {
    if (!alive() || e.ctrlKey || e.metaKey || e.altKey) return;
    const list = boxes();
    const own = list[selected];
    const arrow = ARROWS[e.key];
    if (arrow && own) {
      const by = nudge(view.view.scale) * (e.shiftKey ? 10 : 1);
      change(selected, moved(own, (arrow[0] * by) / view.page.width, (arrow[1] * by) / view.page.height), true, own);
    } else if (arrow) {
      look(panBy(view.view, view.page, view.box, -arrow[0] * 60, -arrow[1] * 60).view);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      remove();
    } else if (e.key === "Escape") {
      if (gestures.kind) gestures.cancel();
      else select(-1);
    } else if (e.key === "Enter" && list.length) {
      select((selected + (e.shiftKey ? list.length - 1 : 1) + list.length) % list.length);
    } else if (e.key === "+" || e.key === "=") {
      zoom(1.4);
    } else if (e.key === "-") {
      zoom(1 / 1.4);
    } else {
      return;
    }
    e.preventDefault();
  });

  new ResizeObserver(() => {
    if (!view.fitTo()) return;
    gestures.cancel();
    changed();
  }).observe(canvas);

  zoomInBtn.addEventListener("click", () => zoom(1.5));
  zoomOutBtn.addEventListener("click", () => zoom(1 / 1.5));
  fitBtn.addEventListener("click", () => zoom(0));
  for (const m of modes) m.addEventListener("change", changed);
  if (coarse) for (const m of modes) m.checked = m.value === "move";
  view.onSharp(paint);

  return {
    sync,
    select,
    add,
    change,
    remove,
    close,
    open: view.open,
    stopSharp: view.stopSharp,
    coarse,
    get mode() {
      return mode();
    },
    get ready() {
      return alive();
    },
    get drawn() {
      return view.ready;
    },
    get selected() {
      return selected;
    },
    get page() {
      return view.page;
    },
    get scale() {
      return view.view?.scale ?? 1;
    },
  };
}
