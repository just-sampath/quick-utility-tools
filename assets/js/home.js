import { initTheme } from "./common.js";
initTheme(document.querySelector(".theme-toggle"));

const searchInput = document.getElementById("toolSearch");
const groupsEl = document.getElementById("toolGroups");
const results = document.getElementById("resultGrid");
const empty = document.getElementById("toolEmpty");
const shelf = document.getElementById("quickShelf");
const shelfItems = document.getElementById("quickItems");
const categoryButtons = [...document.querySelectorAll("[data-group-filter]")];
const pills = [...document.querySelectorAll(".filter-pill[data-filter]")];
const sections = [...groupsEl.querySelectorAll(".tool-group")];
const aliases = {
  "pdf-size-reducer": "compress pdf shrink pdf reduce file size small pdf",
  "pdf-target-size": "reduce pdf exact size compress pdf 200kb 100kb 500kb size limit kilobytes",
  "image-target-size": "compress photo 50kb resize photo 20kb passport upload",
  "image-size-reducer": "compress image resize photo smaller photo reduce image size",
  "fill-any-pdf": "add text to pdf type on pdf write on pdf fill non fillable pdf overlay text",
  "pdf-form-filler": "fill interactive pdf fill existing fillable form",
  "pdf-form-creator": "create fillable pdf make interactive form add form field",
  "pdf-redaction": "hide account number redact private information black out text censor pdf mask sensitive data",
  "image-redaction": "hide account number redact screenshot black out photo blur personal information mask image",
  "pdf-to-word": "pdf to word convert pdf docx editable word",
  "bank-statement": "bank statement to excel xlsx spreadsheet csv export",
  "bank-statement-analyser": "analyse bank statement cash flow bank transactions expenses",
  "credit-card-statement-analyser": "credit card statement spending expense tracking card transactions budget",
  "extract-text": "ocr read text photo scan pdf searchable text extract text",
  "document-scanner": "scan document photo scan pdf document perspective"
};
const normalize = (s) => s.toLowerCase().replace(/(\d+)\s+(kb|mb)\b/g, "$1$2").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const cards = sections.flatMap(section => [...section.querySelectorAll(".tool-link")].map(el => {
  const id = el.getAttribute("href").split("/")[2];
  return { el, id, group: section.dataset.group, format: el.dataset.category,
    title: el.querySelector(".tool-link-name").textContent.trim(),
    name: normalize(el.querySelector(".tool-link-name").textContent),
    alias: normalize(aliases[id] || ""),
    keywords: normalize(el.dataset.keywords || ""),
    description: normalize(el.querySelector(".tool-link-desc").textContent) };
}));
const byId = new Map(cards.map(card => [card.id, card]));
const storageKeys = { favorites: "qut.favoriteTools.v1", recent: "qut.recentTools.v1" };
function readList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(storageKeys[key]) || "[]");
    return Array.isArray(value) ? [...new Set(value.filter(id => byId.has(id)))] : [];
  } catch { return []; }
}
function writeList(key, value) {
  try { localStorage.setItem(storageKeys[key], JSON.stringify(value)); } catch {}
}
let favorites = readList("favorites");
let recent = readList("recent").slice(0, 6);
let group = "all";
let format = "all";

function rank(card, raw) {
  const query = normalize(raw);
  if (!query) return 0;
  const terms = query.split(" ").filter(term => !["a", "an", "to", "the", "my", "with", "for"].includes(term));
  if (!terms.length) return 0;
  const fields = [card.name, card.alias, card.keywords, card.description];
  let score = card.name === query ? 100 : card.alias.includes(query) ? 55 : card.name.includes(query) ? 45 : 0;
  for (const term of terms) {
    const number = /^\d+(kb|mb)$/.test(term);
    const match = fields.findIndex(field => field.split(" ").includes(term) || (number && field.includes(term.slice(-2))));
    if (match < 0) return -1;
    score += [14, 10, 5, 2][match];
  }
  return score;
}

function remember(id) {
  recent = [id, ...recent.filter(value => value !== id)].slice(0, 6);
  writeList("recent", recent);
}
function decorate(card, el = card.el) {
  const wrap = document.createElement("div");
  wrap.className = "workspace-card";
  wrap.dataset.toolGroup = card.group;
  const star = document.createElement("button");
  star.className = "favorite-button";
  star.type = "button";
  star.dataset.favorite = card.id;
  wrap.append(el, star);
  el.addEventListener("click", () => remember(card.id));
  el.addEventListener("auxclick", e => { if (e.button === 1) remember(card.id); });
  star.addEventListener("click", () => {
    favorites = favorites.includes(card.id) ? favorites.filter(id => id !== card.id) : [...favorites, card.id];
    writeList("favorites", favorites);
    if (group === "favorites") render();
    else updateFavorites();
  });
  return wrap;
}
function updateFavorites() {
  document.getElementById("favoriteCount").textContent = String(favorites.length);
  document.querySelectorAll("[data-favorite]").forEach(button => {
    const card = byId.get(button.dataset.favorite);
    const pinned = favorites.includes(card.id);
    button.textContent = pinned ? "★" : "☆";
    button.setAttribute("aria-label", (pinned ? "Remove from favourites: " : "Add to favourites: ") + card.title);
    button.setAttribute("aria-pressed", String(pinned));
  });
}
for (const card of cards) {
  const marker = document.createComment("tool");
  card.el.replaceWith(marker);
  marker.replaceWith(decorate(card));
}
function renderShelf() {
  shelf.hidden = group !== "all" || format !== "all" || Boolean(searchInput.value.trim());
  if (shelf.hidden) return;
  const ids = recent.length ? recent.slice(0, 3) : ["pdf-size-reducer", "pdf-merge-split", "credit-card-statement-analyser"];
  document.getElementById("quickTitle").textContent = recent.length ? "Recently opened" : "Quick picks";
  document.getElementById("quickHint").textContent = recent.length ? "Stored on this browser" : "Start with a common task";
  shelfItems.replaceChildren(...ids.map(id => decorate(byId.get(id), byId.get(id).el.cloneNode(true))));
}
function render() {
  const query = searchInput.value.trim();
  const matches = cards.filter(card => (group === "all" || (group === "favorites" ? favorites.includes(card.id) : card.group === group)) && (format === "all" || card.format === format)).map(card => ({ card, score: rank(card, query) })).filter(item => !query || item.score >= 0).sort((a,b) => b.score - a.score);
  const visible = new Set(matches.map(item => item.card.id));
  const flat = Boolean(query) || group === "favorites";
  groupsEl.hidden = flat;
  results.hidden = !flat;
  results.replaceChildren(...(flat ? matches.map(({card}) => decorate(card, card.el.cloneNode(true))) : []));
  for (const section of sections) {
    let n = 0;
    for (const card of cards.filter(card => card.group === section.dataset.group)) {
      card.el.parentElement.hidden = !visible.has(card.id);
      if (visible.has(card.id)) n++;
    }
    section.hidden = n === 0;
    section.querySelector(".section-count").textContent = String(n);
  }
  categoryButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.groupFilter === group)));
  pills.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.filter === format)));
  document.getElementById("browseTitle").textContent = query ? "Search results" : group === "all" ? "Explore all tools" : group === "favorites" ? "Your favourites" : categoryButtons.find(button => button.dataset.groupFilter === group).children[1].textContent;
  document.getElementById("browseSubtitle").textContent = matches.length + (matches.length === 1 ? " tool" : " tools") + (query ? " found" : "");
  empty.hidden = matches.length > 0;
  document.getElementById("emptyMessage").textContent = group === "favorites" && !favorites.length ? "No favourites yet. Star any tool to keep it here." : "No tools match your search or filter.";
  renderShelf();
  updateFavorites();
}
categoryButtons.forEach(button => button.addEventListener("click", () => { group = button.dataset.groupFilter; format = "all"; searchInput.value = ""; render(); }));
pills.forEach(button => button.addEventListener("click", () => { format = button.dataset.filter; render(); }));
searchInput.addEventListener("input", () => { group = "all"; format = "all"; render(); });
document.querySelectorAll("[data-query]").forEach(button => button.addEventListener("click", () => { searchInput.value = button.dataset.query; group = "all"; format = "all"; render(); searchInput.focus(); }));
document.getElementById("toolEmptyReset").addEventListener("click", () => { searchInput.value = ""; group = format = "all"; render(); searchInput.focus(); });
window.addEventListener("pageshow", () => { favorites = readList("favorites"); recent = readList("recent").slice(0,6); render(); });
window.addEventListener("storage", event => { if (Object.values(storageKeys).includes(event.key)) { favorites = readList("favorites"); recent = readList("recent").slice(0,6); render(); } });
document.addEventListener("keydown", event => {
  if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) {
    event.preventDefault(); searchInput.focus(); searchInput.select();
  }
  if (event.key === "Escape" && document.activeElement === searchInput && searchInput.value) { searchInput.value = ""; render(); }
});
render();
