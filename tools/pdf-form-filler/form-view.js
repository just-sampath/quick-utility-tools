import { drawPdfPage } from "../../assets/js/pdfjs.js";
import { planLook } from "./form-text.js";

const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3];
const MAX_PIXELS = 9e6;
const TAP_REACH = 24;
const COMPACT = matchMedia("(pointer: coarse), (max-width: 639px)");

const css = (rgb) => `rgb(${rgb.map((c) => Math.round(c * 255)).join(" ")})`;

export function toView({ transform: [a, b, c, d, e, f] }, [x1, y1, x2, y2]) {
  const point = (x, y) => [a * x + c * y + e, b * x + d * y + f];
  return [...point(x1, y1), ...point(x2, y2)];
}

export const isEmpty = (state) => (state.checked ? !state.checked.includes(true) : !state.value.length);

export function displayText(field, value) {
  if (field.kind === "list") return value.map((v) => field.options.find((o) => o.value === v)?.text ?? v).join(", ");
  if (field.kind === "combo") return field.options.find((o) => o.value === value)?.text ?? value;
  return value;
}

function fillSelect(select, field, value) {
  const chosen = Array.isArray(value) ? value : [value];
  const options = field.options.map((o) => new Option(o.text, o.value, false, chosen.includes(o.value)));
  if (!select.multiple) {
    const now = chosen[0] || "";
    if (!field.options.some((o) => o.value === "")) options.unshift(new Option(field.kind === "list" ? "None" : "", "", false, !now));
    if (now && !field.options.some((o) => o.value === now)) options.push(new Option(now, now, false, true));
  }
  select.replaceChildren(...options);
}

export function makeControl(field, value, onInput) {
  let el;
  if (field.kind === "list" || (field.kind === "combo" && !field.editable)) {
    el = document.createElement("select");
    el.multiple = field.multi;
    if (field.kind === "list") el.size = Math.max(2, field.options.length);
    el.addEventListener("change", () => {
      const picked = [...el.selectedOptions].map((o) => o.value);
      onInput(field.kind === "list" ? picked.filter((v) => v !== "" || field.options.some((o) => o.value === "")) : picked[0] || "");
    });
  } else {
    el = document.createElement(field.multiline ? "textarea" : "input");
    if (!field.multiline) el.type = "text";
    el.dir = "auto";
    el.autocomplete = "off";
    if (field.maxLen) el.maxLength = field.maxLen;
    if (field.hint) el.placeholder = field.hint;
    if (field.comb && /pin|zip|phone|mobile|account|aadha/i.test(field.label)) el.inputMode = "numeric";
    el.addEventListener("input", () => onInput(el.value));
  }
  setControl(el, field, value);
  return el;
}

export function setControl(el, field, value) {
  if (el instanceof HTMLSelectElement) {
    fillSelect(el, field, value);
    return;
  }
  const text = displayText(field, value);
  if (el.value !== text) el.value = text;
}

export function createFormView({ root, zoomIn, zoomOut, zoomLabel, onValue, onCheck, onOpen }) {
  let doc = null;
  let pages = [];
  let boxes = [];
  let values = null;
  let observer = null;
  let zoom = 0;
  let resizeTimer = 0;
  let lists = 0;

  function place(box) {
    const { el, w, page, field } = box;
    const [ax, ay, bx, by] = toView(page.view, w.rect);
    const [x, y] = [(ax + bx) / 2, (ay + by) / 2];
    const unit = Math.sqrt((Math.abs(bx - ax) * Math.abs(by - ay)) / ((w.rect[2] - w.rect[0]) * (w.rect[3] - w.rect[1])));
    const turn = (((page.view.rotation - w.turn) % 360) + 360) % 360;
    box.unit = unit;
    box.at = [x, y, Math.abs(bx - ax) / 2, Math.abs(by - ay) / 2];
    const set = (name, value) => el.style.setProperty(name, `calc(var(--pff-scale) * ${value}px)`);
    set("left", x);
    set("top", y);
    set("width", w.width * unit);
    set("height", w.height * unit);
    set("border-width", Math.max(w.borderWidth, 0.75) * unit);
    if (w.border) el.style.borderColor = css(w.border);
    if (field.kind === "text" || field.kind === "combo" || field.kind === "list") {
      el.style.color = css(w.style.color);
      el.style.textAlign = ["left", "center", "right"][w.align];
      el.style.justifyContent = ["flex-start", "center", "flex-end"][w.align];
      el.dataset.font = field.comb ? "Courier" : w.style.family;
      if (w.style.bold) el.style.fontWeight = "700";
    }
    if (turn) el.style.transform = `translate(-50%, -50%) rotate(${turn}deg)`;
  }

  function refreshSize(box, value) {
    if (box.field.kind === "check" || box.field.kind === "radio") return;
    const plan = planLook(box.field, box.w, value);
    box.el.style.setProperty("font-size", `calc(var(--pff-scale) * ${plan.size * box.unit}px)`);
    if (box.field.comb) {
      const wide = (box.w.width / box.field.maxLen) * box.unit;
      box.el.style.setProperty("letter-spacing", `calc(var(--pff-scale) * ${wide - plan.size * box.unit * 0.6}px)`);
      box.el.style.setProperty("padding-left", `calc(var(--pff-scale) * ${Math.max(0, (wide - plan.size * box.unit * 0.6) / 2)}px)`);
    }
    box.overflow = plan.overflow;
    box.el.classList.toggle("is-over", plan.overflow);
  }

  function makeBox(field, w, index, page) {
    const label = `${field.label || "Unnamed box"}${field.required ? ", required" : ""}`;
    const state = values.get(field.key);
    let el;
    if (field.kind === "check" || field.kind === "radio") {
      el = document.createElement("input");
      el.type = field.kind === "check" ? "checkbox" : "radio";
      if (field.kind === "radio") el.name = "pff-" + field.key;
      el.checked = state.checked[index];
      el.addEventListener("click", () => onCheck(field, index));
    } else if (COMPACT.matches || field.locked) {
      el = document.createElement(field.locked ? "div" : "button");
      if (!field.locked) {
        el.type = "button";
        el.addEventListener("click", () => onOpen(field, index));
      }
      el.classList.add("pff-static");
      if (field.multiline || field.kind === "list") el.classList.add("pff-multiline");
    } else {
      el = makeControl(field, state.value, (value) => onValue(field, value));
      if (field.kind === "combo" && field.editable && field.options.length) {
        const list = document.createElement("datalist");
        list.id = `pff-list-${++lists}`;
        list.append(...field.options.map((o) => new Option(o.text, o.text)));
        page.el.append(list);
        el.setAttribute("list", list.id);
      }
    }
    el.classList.add("pff-box");
    if (field.locked) {
      el.classList.add("is-locked");
      if ("disabled" in el) el.disabled = true;
    } else {
      el.setAttribute("aria-label", field.kind === "radio" && w.on ? `${label}: ${w.on}` : label);
      if (field.required) el.setAttribute("aria-required", "true");
      if (field.label) el.title = field.label;
    }
    const box = { el, field, w, index, page, overflow: false, unit: 1, label: field.locked ? "" : label };
    place(box);
    page.el.append(el);
    boxes.push(box);
    sync(box);
  }

  function sync(box) {
    const { el, field, index } = box;
    const state = values.get(field.key);
    el.classList.toggle("is-missing", field.required && !field.locked && isEmpty(state));
    if (state.checked) {
      el.checked = state.checked[index];
      return;
    }
    if (el.classList.contains("pff-static")) {
      el.textContent = displayText(field, state.value);
      if (box.label) el.setAttribute("aria-label", `${box.label}: ${el.textContent || "empty"}`);
    } else if (el !== document.activeElement) setControl(el, field, state.value);
    refreshSize(box, state.value);
  }

  function buildBoxes(fields) {
    for (const box of boxes) box.el.remove();
    for (const list of root.querySelectorAll("datalist")) list.remove();
    boxes = [];
    const all = fields.flatMap((field) => field.widgets.map((w, index) => ({ field, w, index }))).filter(({ w }) => w.shown);
    for (const { field, w, index } of all) if (pages[w.page]) makeBox(field, w, index, pages[w.page]);
  }

  async function draw(page) {
    if (!page.near || page.busy || !doc) return;
    const width = page.el.clientWidth;
    if (!width || page.drawn === width) return;
    page.busy = true;
    const mine = doc;
    try {
      const pdfPage = await mine.getPage(page.number);
      const ratio = Math.min((width / page.view.width) * Math.min(3, devicePixelRatio || 1), Math.sqrt(MAX_PIXELS / (page.view.width * page.view.height)));
      const canvas = await drawPdfPage(pdfPage, pdfPage.getViewport({ scale: ratio }));
      if (mine === doc && page.near) {
        dropCanvas(page);
        canvas.className = "pff-canvas";
        canvas.setAttribute("aria-hidden", "true");
        page.el.prepend(canvas);
        page.canvas = canvas;
        page.drawn = width;
        page.el.classList.remove("is-blank");
      } else {
        canvas.width = canvas.height = 0;
      }
    } catch {
      page.drawn = width;
    } finally {
      page.busy = false;
    }
    if (mine === doc && page.near && page.drawn !== page.el.clientWidth) draw(page);
  }

  function dropCanvas(page) {
    if (page.canvas) {
      page.canvas.width = page.canvas.height = 0;
      page.canvas.remove();
    }
    page.canvas = null;
    page.drawn = 0;
  }

  function resize() {
    if (!pages.length || !root.clientWidth) return;
    for (const page of pages) {
      const fit = Math.min(root.clientWidth, 1100, page.view.width * 1.9);
      const width = Math.floor(fit * ZOOMS[zoom]);
      page.el.style.width = `${width}px`;
      page.el.style.aspectRatio = `${page.view.width} / ${page.view.height}`;
      page.el.style.setProperty("--pff-scale", String(width / page.view.width));
    }
    zoomLabel.textContent = `${Math.round(ZOOMS[zoom] * 100)}%`;
    zoomOut.disabled = zoom === 0;
    zoomIn.disabled = zoom === ZOOMS.length - 1;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => pages.forEach(draw), 120);
  }

  function setZoom(step) {
    const next = Math.min(ZOOMS.length - 1, Math.max(0, zoom + step));
    if (next === zoom) return;
    const middle = (root.scrollLeft + root.clientWidth / 2) / Math.max(1, root.scrollWidth);
    const top = root.getBoundingClientRect().top;
    const depth = Math.max(0, -top) / Math.max(1, root.offsetHeight);
    zoom = next;
    resize();
    root.scrollLeft = middle * root.scrollWidth - root.clientWidth / 2;
    if (top < 0) window.scrollBy(0, depth * root.offsetHeight + top);
  }

  zoomIn.addEventListener("click", () => setZoom(1));
  zoomOut.addEventListener("click", () => setZoom(-1));
  new ResizeObserver(() => requestAnimationFrame(resize)).observe(root);

  root.addEventListener("click", (e) => {
    const page = pages.find((p) => p.el === e.target || p.canvas === e.target);
    if (!page) return;
    const rect = page.el.getBoundingClientRect();
    const scale = rect.width / page.view.width;
    const [x, y] = [(e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale];
    let best = null;
    for (const box of boxes) {
      if (box.page !== page || box.field.locked) continue;
      const far = Math.hypot(Math.max(0, Math.abs(x - box.at[0]) - box.at[2]), Math.max(0, Math.abs(y - box.at[1]) - box.at[3])) * scale;
      if (far <= TAP_REACH && (!best || far < best.far)) best = { box, far };
    }
    if (!best) return;
    best.box.el.focus({ preventScroll: true });
    if (best.box.el.matches("button, input[type='checkbox'], input[type='radio']")) best.box.el.click();
  });

  let current = [];
  COMPACT.addEventListener("change", () => {
    if (current.length) buildBoxes(current);
  });

  return {
    async open(opened, fields, state) {
      doc = opened;
      values = state;
      current = fields;
      zoom = 0;
      pages = [];
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const page = pages.find((p) => p.el === entry.target);
          if (!page) continue;
          page.near = entry.isIntersecting;
          if (page.near) draw(page);
          else dropCanvas(page);
        }
      }, { rootMargin: "800px 0px" });
      const made = [];
      for (let number = 1; number <= opened.numPages; number++) {
        const view = (await opened.getPage(number)).getViewport({ scale: 1 });
        if (doc !== opened) return false;
        const el = document.createElement("div");
        el.className = "pff-page is-blank";
        el.setAttribute("role", "group");
        el.setAttribute("aria-label", `Page ${number} of ${opened.numPages}`);
        made.push({ el, view, number, near: false, busy: false, drawn: 0, canvas: null });
      }
      pages = made;
      root.replaceChildren(...pages.map((p) => p.el));
      buildBoxes(fields);
      return true;
    },
    start() {
      resize();
      for (const page of pages) observer.observe(page.el);
    },
    close() {
      observer?.disconnect();
      observer = null;
      for (const page of pages) dropCanvas(page);
      doc?.loadingTask.destroy().catch(() => {});
      doc = null;
      pages = [];
      boxes = [];
      current = [];
      root.replaceChildren();
    },
    sync(field) {
      for (const box of boxes) if (box.field === field) sync(box);
    },
    mark(field, index) {
      for (const box of boxes) box.el.classList.toggle("is-active", Boolean(field) && box.field === field && box.index === index);
    },
    show(field, index = 0, focus = false) {
      const box = boxes.find((b) => b.field === field && b.index >= index) || boxes.find((b) => b.field === field);
      if (!box) return;
      box.el.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
      if (focus) box.el.focus({ preventScroll: true });
    },
    get compact() {
      return COMPACT.matches;
    },
    order: () => boxes.filter((b) => !b.field.locked && !values.get(b.field.key).checked).map((b) => ({ field: b.field, index: b.index })),
    overflowing: () => [...new Set(boxes.filter((b) => b.overflow && !b.field.locked).map((b) => b.field))],
  };
}
