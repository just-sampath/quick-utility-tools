import { initTheme } from "../../assets/js/common.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { ENGINE_CRASHED, ENGINE_FAILED, damaged } from "../../core/pdf/messages.js";
import { openPdf } from "../../assets/js/pdfjs.js";
import { makeLook } from "./form-text.js";
import { createFormView, makeControl, setControl, isEmpty } from "./form-view.js";

initTheme(document.querySelector(".theme-toggle"));

const formArea = document.getElementById("formArea");
const options = document.getElementById("options");
const fillCount = document.getElementById("fillCount");
const notes = document.getElementById("notes");
const missing = document.getElementById("missing");
const missingText = document.getElementById("missingText");
const missingBtn = document.getElementById("missingBtn");
const overflowNote = document.getElementById("overflowNote");
const lockAnswers = document.getElementById("lockAnswers");
const saveBtn = document.getElementById("saveBtn");
const clearAnswers = document.getElementById("clearAnswers");
const sizeNote = document.getElementById("sizeNote");
const editor = document.getElementById("editor");
const editorLabel = document.getElementById("editorLabel");
const barRow = document.getElementById("barRow");
const editorSlot = document.getElementById("editorSlot");

const NO_FIELDS = "This PDF has no boxes to fill in. It may be a scan, or a form that was made to be printed and filled by hand.";
const DYNAMIC = "This is an Adobe XFA form, which only opens in Adobe Acrobat or Reader. It can't be filled in here.";
const ALL_LOCKED = "Every box in this form is set to read-only, so there is nothing to fill in.";

let fields = [];
let values = new Map();
let original = new Map();
let undo = null;
let editing = null;
let working = false;
let unsaved = false;
let session = 0;
let jump = 0;

const view = createFormView({
  root: document.getElementById("pages"),
  zoomIn: document.getElementById("zoomIn"),
  zoomOut: document.getElementById("zoomOut"),
  zoomLabel: document.getElementById("zoomLabel"),
  onValue: setValue,
  onCheck: toggle,
  onOpen: openEditor,
});

const tool = createPdfFileTool({
  worker: "./form-worker.js",
  password: {
    form: document.getElementById("passwordBlock"),
    input: document.getElementById("passwordInput"),
    button: document.getElementById("unlockBtn"),
  },
  onFile: load,
  onReset: () => {
    session++;
    closeEditor();
    view.close();
    fields = [];
    values = new Map();
    original = new Map();
    undo = null;
    unsaved = false;
    formArea.hidden = true;
    options.hidden = true;
    lockAnswers.checked = false;
    refresh();
  },
  onBusy: (on) => {
    working = on;
    formArea.inert = on;
    options.inert = on;
    refresh();
  },
});

const copyState = (state) => (state.checked ? { checked: [...state.checked] } : { value: Array.isArray(state.value) ? [...state.value] : state.value });
const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fillable = () => fields.filter((f) => !f.locked);
const isChanged = (f) => !isSame(values.get(f.key), original.get(f.key));

function listNotes(r) {
  const items = [];
  if (r.signed) items.push("This PDF already has a digital signature. Saving any change will make that signature invalid, so keep the original too.");
  if (r.calculated) items.push(r.calculated === 1 ? "One box is normally worked out by a script in the form. Scripts don't run here, so type its value yourself." : `${r.calculated} boxes are normally worked out by scripts in the form. Scripts don't run here, so type their values yourself.`);
  else if (r.scripts) items.push("This form has scripts that format or check what you type. They don't run here, so check dates and amounts yourself.");
  if (r.xfa) items.push("This form also holds a second copy in Adobe's XFA format. The saved PDF leaves that copy out, so Acrobat shows your answers.");
  if (r.skipped) items.push(r.skipped === 1 ? "One box hides what's typed or asks for a file, so it can't be filled in here." : `${r.skipped} boxes hide what's typed or ask for a file, so they can't be filled in here.`);
  notes.replaceChildren(...items.map((text) => Object.assign(document.createElement("li"), { textContent: text })));
  notes.hidden = !items.length;
}

function refresh() {
  const open = fillable();
  const done = open.filter((f) => !isEmpty(values.get(f.key)));
  const empty = open.filter((f) => f.required && isEmpty(values.get(f.key)));
  const over = fields.length ? view.overflowing() : [];
  fillCount.textContent = `${done.length} of ${open.length} filled in`;
  missing.hidden = !empty.length;
  missingText.textContent = empty.length === 1 ? "1 required box is still empty." : `${empty.length} required boxes are still empty.`;
  overflowNote.hidden = !over.length;
  overflowNote.textContent = !over.length ? "" : over.length > 1 ? `${over.length} boxes hold more text than fits, so the ends will be cut off.` : `${over[0].label ? `“${over[0].label}”` : "One box"} holds more text than fits, so the end will be cut off.`;
  saveBtn.disabled = working || !fields.length || !(lockAnswers.checked || fields.some(isChanged));
  clearAnswers.disabled = working || (!undo && !done.length);
  clearAnswers.textContent = undo ? "Undo clear" : "Clear answers";
}

function edited(field) {
  undo = null;
  unsaved = true;
  tool.clearResult();
  view.sync(field);
  refresh();
}

function setValue(field, value) {
  const byText = field.kind === "combo" ? field.options.find((o) => o.text === value) : null;
  values.set(field.key, { value: byText ? byText.value : value });
  edited(field);
}

function toggle(field, index) {
  const now = values.get(field.key).checked;
  const same = (w) => w.on === field.widgets[index].on;
  const together = field.kind === "check" || field.unison;
  const checked = field.widgets.map((w, i) => !now[index] && (i === index || (together && same(w))));
  values.set(field.key, { checked });
  edited(field);
}

function openEditor(field, index) {
  editing = { field, index };
  editorLabel.textContent = `${field.label || "Unnamed box"}${field.required ? " (required)" : ""}`;
  const control = makeControl(field, values.get(field.key).value, (value) => setValue(field, value));
  control.id = "editorInput";
  control.classList.add("input");
  if (field.multiline) control.rows = 2;
  if (field.kind === "list") control.size = Math.min(4, Math.max(2, field.options.length));
  control.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || field.multiline || field.kind === "list") return;
    e.preventDefault();
    step(1);
  });
  editorSlot.replaceChildren(control);
  if (field.kind === "combo" && field.editable && field.options.length) {
    const picks = document.createElement("select");
    picks.className = "input";
    picks.setAttribute("aria-label", "Choices from the form");
    picks.append(new Option("Pick from the list", ""), ...field.options.map((o) => new Option(o.text, o.value)));
    picks.addEventListener("change", () => {
      setValue(field, picks.value);
      setControl(control, field, picks.value);
    });
    editorSlot.append(picks);
  }
  editor.hidden = false;
  barRow.hidden = true;
  view.mark(field, index);
  control.focus({ preventScroll: true });
  view.show(field, index);
}

function closeEditor() {
  editing = null;
  editor.hidden = true;
  barRow.hidden = false;
  editorSlot.replaceChildren();
  view.mark(null);
}

function step(by) {
  const order = view.order();
  const at = order.findIndex((o) => o.field === editing?.field && o.index === editing?.index);
  const next = order[at + by];
  if (next) openEditor(next.field, next.index);
  else closeEditor();
}

async function load() {
  const r = await tool.run({ op: "read" }, tool.password ? "Unlocking…" : "Reading the form…");
  if (!r) return;
  if (!r.ok) {
    tool.fail(r);
    return;
  }
  if (!r.usable) {
    tool.showMsg("error", r.dynamic ? DYNAMIC : r.fields.length ? ALL_LOCKED : NO_FIELDS);
    return;
  }
  const mine = session;
  tool.showMsg("info", "Drawing the pages…", true);
  let doc;
  try {
    doc = await openPdf(r.background);
  } catch (err) {
    if (mine === session) tool.showMsg("error", err.code === "engine" ? ENGINE_FAILED : damaged("shown"));
    return;
  }
  if (mine !== session) {
    doc.loadingTask.destroy().catch(() => {});
    return;
  }
  fields = r.fields;
  values = new Map(fields.map((f) => [f.key, f.kind === "check" || f.kind === "radio" ? { checked: f.widgets.map((w) => w.checked) } : { value: f.value }]));
  original = new Map([...values].map(([key, state]) => [key, copyState(state)]));
  jump = 0;
  try {
    if (!(await view.open(doc, fields, values))) return;
  } catch {
    if (mine === session) tool.showMsg("error", damaged("shown"));
    return;
  }
  listNotes(r);
  tool.hideMsg();
  formArea.hidden = false;
  options.hidden = false;
  view.start();
  refresh();
}

async function collect() {
  const changes = [];
  for (const field of fields) {
    const state = values.get(field.key);
    const changed = isChanged(field);
    if (state.checked) {
      if (changed) changes.push({ key: field.key, checked: state.checked });
      continue;
    }
    if (!changed && !field.stale) continue;
    const looks = [];
    for (const w of field.widgets) looks.push(w.width > 1 && w.height > 1 ? await makeLook(field, w, state.value) : null);
    changes.push(changed ? { key: field.key, value: state.value, looks } : { key: field.key, looks });
  }
  return changes;
}

saveBtn.addEventListener("click", async () => {
  if (saveBtn.disabled) return;
  const mine = session;
  closeEditor();
  tool.clearResult();
  saveBtn.disabled = true;
  let changes;
  try {
    changes = await collect();
  } catch {
    if (mine === session) {
      tool.showMsg("error", ENGINE_CRASHED);
      refresh();
    }
    return;
  }
  if (mine !== session) return;
  const r = await tool.run({ op: "fill", changes, lock: lockAnswers.checked }, "Saving…");
  if (!r) return;
  if (!r.ok) {
    tool.fail(r, damaged("saved"));
    return;
  }
  unsaved = false;
  const grew = r.bytes.byteLength > tool.size;
  sizeNote.hidden = !grew;
  sizeNote.textContent = grew ? "The new file is larger than the original because it holds your answers." : "";
  tool.showResult(r.bytes, "_filled");
});

clearAnswers.addEventListener("click", () => {
  const before = undo;
  const kept = new Map([...values].map(([key, state]) => [key, copyState(state)]));
  closeEditor();
  for (const field of fillable()) {
    const state = values.get(field.key);
    if (before) values.set(field.key, before.get(field.key));
    else values.set(field.key, state.checked ? { checked: state.checked.map(() => false) } : { value: field.kind === "list" ? [] : "" });
    view.sync(field);
  }
  undo = before ? null : kept;
  unsaved = true;
  tool.clearResult();
  refresh();
});

missingBtn.addEventListener("click", () => {
  const empty = fillable().filter((f) => f.required && isEmpty(values.get(f.key)));
  if (!empty.length) return;
  const field = empty[jump++ % empty.length];
  const index = Math.max(0, field.widgets.findIndex((w) => w.shown));
  if (view.compact && !values.get(field.key).checked) openEditor(field, index);
  else view.show(field, index, true);
});

lockAnswers.addEventListener("change", () => {
  tool.clearResult();
  refresh();
});

document.getElementById("prevField").addEventListener("click", () => step(-1));
document.getElementById("nextField").addEventListener("click", () => step(1));
document.getElementById("closeEditor").addEventListener("click", closeEditor);

window.addEventListener("beforeunload", (e) => {
  if (unsaved) e.preventDefault();
});
