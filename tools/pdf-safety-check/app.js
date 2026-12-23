import { initTheme, formatBytes } from "../../assets/js/common.js";
import { createPdfFileTool } from "../../core/pdf/single-file.js";
import { damaged } from "../../core/pdf/messages.js";

initTheme(document.querySelector(".theme-toggle"));

const result = document.getElementById("result");
const resultTitle = document.getElementById("resultTitle");
const resultLead = document.getElementById("resultLead");
const iconClean = document.getElementById("iconClean");
const iconFound = document.getElementById("iconFound");
const statBefore = document.getElementById("statBefore");
const statAfter = document.getElementById("statAfter");
const checkList = document.getElementById("checkList");
const template = document.getElementById("checkTemplate");

const MAX_ENTRIES = 100;
const AUTO_RISK = new Set(["script", "launch", "file", "uri", "submit", "unknown"]);
const AUTO_ON = new Set(["open", "docscript", "close", "save", "saved", "print", "printed", "pageopen", "pageclose"]);

const tool = createPdfFileTool({
  worker: "./safety-worker.js",
  password: {
    form: document.getElementById("passwordBlock"),
    input: document.getElementById("passwordInput"),
    button: document.getElementById("unlockBtn"),
  },
  onFile: inspect,
  onReset: () => {
    checkList.replaceChildren();
    result.classList.remove("is-warn");
  },
});

const plural = (n, one, many = one + "s") => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function listWords(items) {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function onPages(pages) {
  if (!pages.length) return "";
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  return sorted.length === 1 ? ` on page ${sorted[0]}` : ` on pages ${listWords(sorted.map(String))}`;
}

const EVENT_WORDS = {
  open: "When the file opens",
  docscript: "When the file opens",
  close: "Before the file closes",
  save: "Before the file is saved",
  saved: "After the file is saved",
  print: "Before the file is printed",
  printed: "After the file is printed",
  bookmark: "When you click a bookmark",
  none: "Not linked to a page, button or event",
};
const PAGE_WORDS = {
  pageopen: "When a page opens",
  pageclose: "When a page closes",
  link: "When you click a link",
  field: "When you use a form field",
  annot: "When you click or point at a note or comment",
};

function when(triggers) {
  const groups = new Map();
  for (const t of triggers) {
    const words = EVENT_WORDS[t.on] || PAGE_WORDS[t.on] || EVENT_WORDS.none;
    if (!groups.has(words)) groups.set(words, { on: t.on, pages: [] });
    if (t.page) groups.get(words).pages.push(t.page);
  }
  return [...groups].map(([words, g]) => {
    if (g.on === "pageopen" || g.on === "pageclose") {
      const pages = [...new Set(g.pages)];
      if (pages.length === 1) return `When page ${pages[0]} ${g.on === "pageopen" ? "opens" : "closes"}`;
    }
    return words + onPages(g.pages);
  }).join("; ");
}

function does(a) {
  switch (a.kind) {
    case "script":
      return "Runs JavaScript";
    case "launch":
      return a.target ? `Tries to open ${a.target}` : "Tries to open a program or file";
    case "file":
      return a.target ? `Opens another file: ${a.target}` : "Opens another file";
    case "uri":
      return a.target ? `Opens ${a.target}` : "Opens a web page";
    case "submit":
      return a.target ? `Sends form data to ${a.target}` : "Sends form data";
    case "unknown":
      return a.type ? `Runs an action of an unknown type, ${a.type}` : "Runs an action of an unknown type";
    default:
      if (a.type === "Named" && a.target) return `Runs the ${a.target} menu command`;
      if (a.type === "GoTo") return "Jumps to a page";
      return a.type ? `Runs a ${a.type} action` : "Runs an action";
  }
}

const BLOCK_WORDS = {
  print: "printing",
  printhigh: "high-quality printing",
  edit: "editing",
  copy: "copying text and images",
  comment: "adding comments",
  forms: "filling in forms",
  assemble: "adding, removing or rotating pages",
};

function method(enc) {
  if (enc.method === "AESv3") return "AES-256";
  if (enc.method === "AESv2") return "AES-128";
  if (enc.method === "RC4") return enc.bits ? `RC4 ${enc.bits}-bit` : "RC4";
  return "Encrypted";
}

function entry(value, opts = {}) {
  const li = document.createElement("li");
  if (opts.when) {
    const w = document.createElement("span");
    w.className = "safety-when";
    w.textContent = opts.when;
    li.append(w);
  }
  if (value) {
    const v = document.createElement("span");
    v.className = "safety-value";
    v.textContent = value;
    li.append(v);
  }
  if (opts.code !== undefined) {
    const pre = document.createElement("pre");
    pre.className = "safety-code";
    pre.textContent = opts.code || "(empty script)";
    li.append(pre);
  }
  return li;
}

function addRow({ name, tone, state, note, summary, entries = [], more = 0 }) {
  const row = template.content.firstElementChild.cloneNode(true);
  row.dataset.tone = tone;
  row.querySelector(".safety-name").textContent = name;
  row.querySelector(".safety-state").textContent = state;
  row.querySelector(".safety-note").textContent = note;
  if (entries.length) {
    const details = row.querySelector(".safety-details");
    details.hidden = false;
    details.querySelector("summary").textContent = summary;
    const list = details.querySelector(".safety-entries");
    list.append(...entries);
    if (more > 0) list.append(entry(`And ${plural(more, "more")}`));
  }
  checkList.append(row);
  return tone === "warn";
}

function capped(items, make) {
  return { entries: items.slice(0, MAX_ENTRIES).map(make), more: Math.max(0, items.length - MAX_ENTRIES) };
}

function report(r) {
  checkList.replaceChildren();
  let found = 0;
  const actions = r.actions || [];

  const scripts = actions.filter((a) => a.kind === "script");
  found += addRow(
    scripts.length
      ? {
          name: "JavaScript",
          tone: "warn",
          state: plural(scripts.length, "script"),
          note: "Desktop PDF apps such as Adobe Acrobat can run these. Browser PDF viewers run only some of them or none.",
          summary: scripts.length === 1 ? "Show the script" : "Show the scripts",
          ...capped(scripts, (a) =>
            a.unreadable
              ? entry("This script is stored in a way that can't be shown here.", { when: when(a.triggers) })
              : entry(a.truncated ? "Showing the first 4,000 characters." : "", { when: when(a.triggers), code: a.code }),
          ),
        }
      : { name: "JavaScript", tone: "ok", state: "None found", note: "No scripts in this file." },
  );

  const autoRuns = actions.filter((a) => a.auto);
  const risky = autoRuns.filter((a) => AUTO_RISK.has(a.kind));
  const autoEntries = (list) => capped(list, (a) => entry(does(a), { when: when(a.triggers.filter((t) => AUTO_ON.has(t.on))) }));
  if (risky.length) {
    found += addRow({
      name: "Actions that run on their own",
      tone: "warn",
      state: plural(risky.length, "action"),
      note: "These start without a click, for example when the file opens or a page comes into view.",
      summary: "Show what runs and when",
      ...autoEntries(autoRuns),
    });
  } else if (autoRuns.length) {
    addRow({
      name: "Actions that run on their own",
      tone: "ok",
      state: "Harmless only",
      note: "Only simple actions run on their own here, such as jumping to a page when the file opens.",
      summary: "Show what runs and when",
      ...autoEntries(autoRuns),
    });
  } else {
    addRow({ name: "Actions that run on their own", tone: "ok", state: "None found", note: "Nothing starts by itself when the file or a page opens." });
  }

  const opens = actions.filter((a) => a.kind === "launch" || a.kind === "file");
  found += addRow(
    opens.length
      ? {
          name: "Opens programs or other files",
          tone: "warn",
          state: plural(opens.length, "action"),
          note: "A PDF app may ask before it opens one of these. Say no unless you expected it.",
          summary: "Show what it tries to open",
          ...capped(opens, (a) => entry(does(a), { when: when(a.triggers) })),
        }
      : { name: "Opens programs or other files", tone: "ok", state: "None found", note: "Nothing in this file tries to start a program or open another file." },
  );

  const files = r.attachments || [];
  found += addRow(
    files.length
      ? {
          name: "Attached files",
          tone: "warn",
          state: plural(files.length, "file"),
          note: "Files stored inside the PDF. Open one only if you trust where the PDF came from.",
          summary: files.length === 1 ? "Show the file" : "Show the files",
          ...capped(files, (f) => entry(`${f.name || "Unnamed file"}${f.size != null ? ` (${formatBytes(f.size)})` : ""}`)),
        }
      : { name: "Attached files", tone: "ok", state: "None found", note: "No files are stored inside this PDF." },
  );

  const submits = actions.filter((a) => a.kind === "submit");
  if (submits.length) {
    found += addRow({
      name: "Sends form data",
      tone: "warn",
      state: plural(submits.length, "button"),
      note: "Pressing one of these form buttons sends what you typed in the form to the address shown.",
      summary: "Show where it sends data",
      ...capped(submits, (a) => entry(a.target || "No address given", { when: when(a.triggers) })),
    });
  }

  if (r.xfa) {
    found += addRow({
      name: "Dynamic form (XFA)",
      tone: "warn",
      state: "Found",
      note: "This older form type can hold its own scripts, which this check can't read. Many PDF apps no longer open it.",
    });
  }

  const links = [...new Set(actions.filter((a) => a.kind === "uri" && a.target).map((a) => a.target))];
  addRow(
    links.length
      ? {
          name: "Web links",
          tone: "info",
          state: plural(links.length, "link"),
          note: "Links open only when you click them. Check where each one goes first.",
          summary: links.length === 1 ? "Show the link" : "Show the links",
          ...capped(links, (url) => entry(url)),
        }
      : { name: "Web links", tone: "ok", state: "None found", note: "No links to websites." },
  );

  if (r.media) {
    addRow({
      name: "Video, sound or 3D",
      tone: "info",
      state: plural(r.media, "item"),
      note: "Some PDF apps play these or load extra content for them.",
    });
  }

  const enc = r.encryption || {};
  if (enc.encrypted) {
    const blocks = (enc.blocks || []).map((b) => BLOCK_WORDS[b]).filter(Boolean);
    const parts = [enc.needsPassword ? "Needs a password to open." : "Opens without a password."];
    if (blocks.length) parts.push(`Blocks ${listWords(blocks)}.`);
    if (enc.method === "RC4") parts.push("This is an older, weaker kind of encryption.");
    addRow({ name: "Encryption", tone: "info", state: method(enc), note: parts.join(" ") });
  } else {
    addRow({ name: "Encryption", tone: "info", state: "Not encrypted", note: "No password and no limits on printing, copying or editing." });
  }

  if (r.warnings) {
    addRow({
      name: "File structure",
      tone: "info",
      state: "Small errors",
      note: "The file has small errors that were worked around while reading it. Most PDF apps open files like this without trouble.",
    });
  }

  resultTitle.textContent = found ? (found === 1 ? "1 thing to look at" : `${found} things to look at`) : "Nothing risky found";
  resultLead.textContent = found
    ? "Read the details below before you open this file in a PDF app."
    : "No scripts, automatic actions, attached files or links to programs.";
  // SVG elements have no hidden property, so set the attribute itself.
  iconClean.toggleAttribute("hidden", Boolean(found));
  iconFound.toggleAttribute("hidden", !found);
  result.classList.toggle("is-warn", Boolean(found));
  statBefore.textContent = (r.pages || 0).toLocaleString();
  statAfter.textContent = formatBytes(tool.size);
  tool.hideMsg();
  result.hidden = false;
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function inspect() {
  tool.clearResult();
  const r = await tool.run({}, tool.password ? "Unlocking…" : "Checking your PDF…");
  if (!r) return;
  if (!r.ok) {
    tool.fail(r, damaged("checked"));
    return;
  }
  report(r);
}
