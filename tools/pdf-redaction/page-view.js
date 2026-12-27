import { drawPdfPage } from "../../assets/js/pdfjs.js";
import { startView, resized, zoomLimits, onScreen, handlesOf } from "./view.js";

const MOST_PIXELS = 4e6;
const LENS = 132;
const LENS_ZOOM = 2.2;

export function createPageView(canvas) {
  const ctx = canvas.getContext("2d");
  let pdfPage = null;
  let page = null;
  let view = null;
  let box = { width: 0, height: 0 };
  let ratio = 1;
  let base = null;
  let sharp = null;
  let drawing = null;
  let timer = 0;

  const free = (c) => {
    if (c) c.width = c.height = 0;
  };

  function stopSharp() {
    clearTimeout(timer);
    drawing?.abort();
    drawing = null;
  }

  function measure() {
    box = { width: canvas.clientWidth, height: canvas.clientHeight };
    ratio = Math.min(globalThis.devicePixelRatio || 1, Math.sqrt(MOST_PIXELS / Math.max(1, box.width * box.height)));
    canvas.width = Math.max(1, Math.round(box.width * ratio));
    canvas.height = Math.max(1, Math.round(box.height * ratio));
  }

  function close() {
    stopSharp();
    free(base);
    free(sharp?.canvas);
    base = sharp = page = view = null;
    pdfPage?.cleanup();
    pdfPage = null;
    canvas.width = canvas.height = 1;
  }

  async function open(next, signal) {
    close();
    const size = next.getViewport({ scale: 1 });
    pdfPage = next;
    page = { width: size.width, height: size.height };
    measure();
    view = startView(page, box);
    const longest = Math.max(size.width, size.height);
    const scale = Math.min(Math.max(view.scale * ratio, 1), 2000 / longest, Math.sqrt(MOST_PIXELS / size.width / size.height));
    const drawn = await drawPdfPage(next, next.getViewport({ scale }), { signal });
    if (signal.aborted) return free(drawn);
    base = drawn;
    sharpen();
  }

  async function drawSharp(paint) {
    if (!base || !view || base.width >= page.width * view.scale * ratio * 0.98) return;
    const job = new AbortController();
    drawing = job;
    const at = { ...view };
    const scale = at.scale * ratio;
    try {
      const drawn = await drawPdfPage(pdfPage, pdfPage.getViewport({ scale, offsetX: at.x * ratio, offsetY: at.y * ratio }), { width: canvas.width, height: canvas.height, signal: job.signal });
      if (drawing !== job) return free(drawn);
      free(sharp?.canvas);
      sharp = { canvas: drawn, view: at, box: { ...box } };
      drawing = null;
      paint();
    } catch {
      if (drawing === job) drawing = null;
    }
  }

  let repaint = () => {};
  function sharpen() {
    stopSharp();
    timer = setTimeout(() => drawSharp(repaint), 160);
  }

  function sheet(g, v) {
    const w = page.width * v.scale;
    const h = page.height * v.scale;
    g.save();
    g.fillStyle = "#fff";
    g.shadowColor = "rgba(0, 0, 0, 0.28)";
    g.shadowBlur = 10 * ratio;
    g.fillRect(v.x, v.y, w, h);
    g.restore();
    if (!base) return;
    g.save();
    g.beginPath();
    g.rect(v.x, v.y, w, h);
    g.clip();
    g.imageSmoothingQuality = "high";
    g.drawImage(base, v.x, v.y, w, h);
    if (sharp) {
      const by = v.scale / sharp.view.scale;
      if (by > 0.4) g.drawImage(sharp.canvas, v.x - sharp.view.x * by, v.y - sharp.view.y * by, sharp.box.width * by, sharp.box.height * by);
    }
    g.restore();
  }

  function boxes(g, v, { rects, selected, draft }, accent, line) {
    g.fillStyle = "#000";
    rects.forEach((r, i) => {
      if (i === selected) return;
      const s = onScreen(v, page, r);
      g.fillRect(s.x, s.y, s.right - s.x, s.bottom - s.y);
    });
    const open = draft || rects[selected];
    if (!open) return;
    const s = onScreen(v, page, open);
    g.fillStyle = "rgba(0, 0, 0, 0.42)";
    g.fillRect(s.x, s.y, s.right - s.x, s.bottom - s.y);
    g.strokeStyle = accent;
    g.lineWidth = line;
    g.strokeRect(s.x, s.y, s.right - s.x, s.bottom - s.y);
  }

  function handles(g, r, accent) {
    const s = onScreen(view, page, r);
    const corners = [[s.x, s.y], [s.right, s.bottom]];
    handlesOf(view, page, r).forEach(([x, y], i) => {
      g.strokeStyle = accent;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(...corners[i]);
      g.lineTo(x, y);
      g.stroke();
      g.beginPath();
      g.arc(x, y, 9, 0, 2 * Math.PI);
      g.fillStyle = accent;
      g.fill();
      g.strokeStyle = "#fff";
      g.lineWidth = 2.5;
      g.stroke();
    });
  }

  function lens(g, focus, state, accent) {
    const left = focus.x > box.width / 2;
    const cx = left ? LENS / 2 + 10 : box.width - LENS / 2 - 10;
    const cy = focus.y < LENS + 40 && Math.abs(focus.x - cx) < LENS ? box.height - LENS / 2 - 10 : LENS / 2 + 10;
    const v = { scale: view.scale * LENS_ZOOM, x: cx - (focus.x - view.x) * LENS_ZOOM, y: cy - (focus.y - view.y) * LENS_ZOOM };
    g.save();
    g.beginPath();
    g.arc(cx, cy, LENS / 2, 0, 2 * Math.PI);
    g.fillStyle = "#e7e6e2";
    g.fill();
    g.clip();
    sheet(g, v);
    boxes(g, v, state, accent, 2);
    g.strokeStyle = accent;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(cx - 12, cy);
    g.lineTo(cx + 12, cy);
    g.moveTo(cx, cy - 12);
    g.lineTo(cx, cy + 12);
    g.stroke();
    g.restore();
    g.beginPath();
    g.arc(cx, cy, LENS / 2, 0, 2 * Math.PI);
    g.strokeStyle = "#fff";
    g.lineWidth = 5;
    g.stroke();
    g.strokeStyle = accent;
    g.lineWidth = 2;
    g.stroke();
  }

  function paint(state) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!view) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const accent = getComputedStyle(canvas).getPropertyValue("--paper-pdf-accent").trim() || "#b8235a";
    sheet(ctx, view);
    boxes(ctx, view, state, accent, 1.5);
    const own = state.rects[state.selected];
    if (own && !state.draft) handles(ctx, own, accent);
    if (state.focus) lens(ctx, state.focus, state, accent);
  }

  function fitTo() {
    if (!page) return false;
    const from = box;
    if (canvas.clientWidth === from.width && canvas.clientHeight === from.height) return false;
    if (!canvas.clientWidth || !canvas.clientHeight) return false;
    measure();
    view = from.width && from.height ? resized(view, page, from, box) : startView(page, box);
    sharpen();
    return true;
  }

  return {
    open,
    close,
    paint,
    fitTo,
    stopSharp,
    look(next) {
      view = next;
      sharpen();
    },
    onSharp(fn) {
      repaint = fn;
    },
    get ready() {
      return Boolean(base);
    },
    get view() {
      return view;
    },
    get page() {
      return page;
    },
    get box() {
      return box;
    },
    get limits() {
      return page ? zoomLimits(page, box) : [1, 1];
    },
  };
}
