import { animateChange, initTheme, settleMotion } from "./common.js";
initTheme(document.querySelector(".theme-toggle"));

const searchInput = document.getElementById("toolSearch");
const groupsEl = document.getElementById("toolGroups");
const results = document.getElementById("resultGrid");
const empty = document.getElementById("toolEmpty");
const emptyReset = document.getElementById("toolEmptyReset");
const quickMore = document.getElementById("quickMore");
const clearButtons = [...document.querySelectorAll("[data-clear-recent]")];
const sidebar = document.querySelector(".workspace-nav");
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
const groupTitle = (id) => categoryButtons.find(button => button.dataset.groupFilter === id).children[1].textContent;
const cards = sections.flatMap(section => [...section.querySelectorAll(".tool-link")].map(el => {
  const id = el.getAttribute("href").split("/")[2];
  const name = normalize(el.querySelector(".tool-link-name").textContent);
  const alias = normalize(aliases[id] || "");
  const fields = [name, alias, normalize(el.dataset.keywords || ""),
    normalize(el.querySelector(".tool-link-desc").textContent),
    normalize(groupTitle(section.dataset.group))].map(field => field.split(" "));
  return { el, id, group: section.dataset.group, format: el.dataset.category,
    title: el.querySelector(".tool-link-name").textContent.trim(), name, alias, fields };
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
const appHome = document.getElementById("appHome");
const appBrowse = document.getElementById("appBrowse");
const catalogueRail = document.getElementById("catalogueRail");
const appCommand = document.getElementById("appCommand");
const appBottom = document.getElementById("appBottomNav");
const validGroups = new Set(["home", "all", "favorites", "recent", ...sections.map(section => section.dataset.group)]);
const groupFromHash = () => validGroups.has(location.hash.slice(1)) ? location.hash.slice(1) : "home";
let group = groupFromHash();
let format = "all";

function rank(card, raw) {
  const query = normalize(raw);
  if (!query) return 0;
  const words = query.split(" ");
  const named = words.filter(word => !["a", "an", "to", "the", "my", "with", "for"].includes(word));
  const terms = named.length ? named : words;
  let score = card.name === query ? 100 : card.alias.includes(query) ? 55 : card.name.includes(query) ? 45 : 0;
  for (const term of terms) {
    const number = /^\d+(kb|mb)$/.test(term);
    const stem = number ? term.slice(-2) : term.length > 3 ? term.replace(/([^s])s$/, "$1") : term;
    const match = card.fields.findIndex(field => field.some(word => number ? word === term || word === stem : word.startsWith(stem)));
    if (match < 0) return -1;
    score += [14, 10, 5, 2, 1][match];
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
    settleMotion();
    favorites = favorites.includes(card.id) ? favorites.filter(id => id !== card.id) : [...favorites, card.id];
    writeList("favorites", favorites);
    if (group !== "favorites") return updateFavorites();
    const place = [...results.querySelectorAll(".favorite-button")].indexOf(star);
    render();
    const stars = results.querySelectorAll(".favorite-button");
    (stars[Math.min(place, stars.length - 1)] ?? emptyReset).focus();
  });
  return wrap;
}
function updateFavorites() {
  document.getElementById("favoriteCount").textContent = String(favorites.length);
  document.getElementById("recentCount").textContent = String(recent.length);
  document.querySelectorAll("[data-favorite]").forEach(button => {
    const card = byId.get(button.dataset.favorite);
    const pinned = favorites.includes(card.id);
    button.textContent = pinned ? "★" : "☆";
    button.setAttribute("aria-label", (pinned ? "Remove from favourites: " : "Add to favourites: ") + card.title);
    button.setAttribute("aria-pressed", String(pinned));
  });
}
for (const section of sections) {
  const category = document.querySelector('.app-category[data-open-group="' + section.dataset.group + '"]');
  const art = category.querySelector(".category-vignette").cloneNode(true);
  art.classList.add("catalogue-illustration");
  const header = section.querySelector(".group-head");
  const choice = document.createElement("span");
  choice.className = "catalogue-choice-title";
  choice.textContent = "Choose a tool";
  header.append(choice, art);
}
const shortNames = { compress: "Compress", convert: "Convert", edit: "Edit", forms: "Forms", privacy: "Privacy", finance: "Finance", scan: "Scan", everyday: "Everyday" };
const catalogueButtons = [["all", "All tools"], ...sections.map(section => [section.dataset.group, shortNames[section.dataset.group]])].map(([id, title]) => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "catalogue-chip";
  button.dataset.catalogueGroup = id;
  button.dataset.toolGroup = id;
  button.textContent = title;
  button.setAttribute("aria-pressed", "false");
  button.addEventListener("click", () => navigate(id));
  catalogueRail.append(button);
  return button;
});
for (const card of cards) {
  const cue = document.createElement("span");
  cue.className = "catalogue-open";
  cue.setAttribute("aria-hidden", "true");
  cue.textContent = "Open tool";
  const arrow = document.createElement("span");
  arrow.textContent = "→";
  cue.append(arrow);
  card.el.querySelector(".tool-link-text").append(cue);
  const marker = document.createComment("tool");
  card.el.replaceWith(marker);
  marker.replaceWith(decorate(card));
}
const resultCards = new Map();
const shelfCards = new Map();
let resultKey = "", shelfKey = "";

function syncCards(container, ids, cache, previous) {
  const key = ids.join(",");
  if (key === previous) return key;
  const nodes = ids.map(id => {
    if (!cache.has(id)) cache.set(id, decorate(byId.get(id), byId.get(id).el.cloneNode(true)));
    return cache.get(id);
  });
  container.replaceChildren(...nodes);
  return key;
}

function renderShelf() {
  shelf.hidden = group !== "home" || Boolean(searchInput.value.trim());
  if (shelf.hidden) return;
  const ids = recent.length ? recent.slice(0, 4) : ["pdf-size-reducer", "pdf-merge-split", "image-size-reducer", "credit-card-statement-analyser"];
  document.getElementById("quickTitle").textContent = recent.length ? "Recently opened" : "Quick picks";
  document.getElementById("quickHint").textContent = recent.length ? "Kept in this browser only." : "Start with a common task.";
  shelfKey = syncCards(shelfItems, ids, shelfCards, shelfKey);
  quickMore.dataset.openGroup = recent.length ? "recent" : "all";
  quickMore.textContent = recent.length ? "View history →" : "View all →";
  if (recent.length) {
    if (appHome.firstElementChild !== shelf) appHome.prepend(shelf);
  } else if (shelf.nextElementSibling !== appHome.querySelector(".app-trust-strip")) appHome.insertBefore(shelf, appHome.querySelector(".app-trust-strip"));
}
function render() {
  const query = searchInput.value.trim();
  const home = group === "home" && !query;
  const membership = card => query || group === "all" || group === "home" ||
    (group === "favorites" ? favorites.includes(card.id) : group === "recent" ? recent.includes(card.id) : card.group === group);
  const ranked = cards.filter(membership)
    .map(card => ({ card, score: rank(card, query) })).filter(item => !query || item.score >= 0)
    .sort((a,b) => b.score - a.score || (group === "recent" && !query ? recent.indexOf(a.card.id) - recent.indexOf(b.card.id) : 0));
  const matches = ranked.filter(({ card }) => format === "all" || card.format === format);
  const visible = new Set(matches.map(item => item.card.id));
  const flat = Boolean(query) || group === "favorites" || group === "recent";
  appHome.hidden = !home;
  appBrowse.hidden = home;
  const catalogue = !query && (group === "all" || sections.some(section => section.dataset.group === group));
  catalogueRail.hidden = !catalogue;
  appBrowse.dataset.catalogue = String(catalogue);
  appBrowse.dataset.toolGroup = catalogue && group !== "all" ? group : "";
  catalogueButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.catalogueGroup === group)));
  const selected = catalogueButtons.find(button => button.dataset.catalogueGroup === group);
  if (selected && catalogueRail.clientWidth) {
    const railRect = catalogueRail.getBoundingClientRect(), buttonRect = selected.getBoundingClientRect();
    if (buttonRect.left < railRect.left || buttonRect.right > railRect.right)
      catalogueRail.scrollLeft += buttonRect.left - railRect.left - (railRect.width - buttonRect.width) / 2;
  }
  // Keep the input anchored while typing on Home; only route switches change its position.
  appCommand.dataset.compact = String(group !== "home");
  appBottom.hidden = false;
  groupsEl.hidden = home || flat;
  groupsEl.dataset.singleGroup = String(sections.some(section => section.dataset.group === group) && !query);
  results.hidden = home || !flat;
  resultKey = syncCards(results, !home && flat ? matches.map(({card}) => card.id) : [], resultCards, resultKey);
  for (const section of sections) {
    let n = 0;
    for (const card of cards.filter(card => card.group === section.dataset.group)) {
      card.el.parentElement.hidden = !visible.has(card.id);
      if (visible.has(card.id)) n++;
    }
    section.hidden = n === 0;
    section.dataset.visibleCount = String(n);
    section.querySelector(".section-count").textContent = String(n);
  }
  categoryButtons.forEach(button => {
    const target = button.dataset.groupFilter;
    const nestedMobile = Boolean(button.closest(".app-bottom-nav")) && target === "all" && sections.some(section => section.dataset.group === group);
    button.setAttribute("aria-pressed", String(query ? target === "all" : target === group || nestedMobile));
  });
  const pdfCount = ranked.filter(({ card }) => card.format === "pdf").length;
  const imageCount = ranked.length - pdfCount;
  pills[0].parentElement.hidden = format === "all" && (!pdfCount || !imageCount);
  pills.forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.filter === format));
    button.querySelector(".pill-count").textContent = String(button.dataset.filter === "all" ? ranked.length : button.dataset.filter === "pdf" ? pdfCount : imageCount);
  });
  document.getElementById("browseTitle").textContent = query ? "Search results" : group === "all" ? "All tools" : group === "favorites" ? "Your favourites" : group === "recent" ? "Recently opened" : group === "home" ? "All tools" : groupTitle(group);
  const single = !query && sections.find(section => section.dataset.group === group);
  document.getElementById("browseSubtitle").textContent = matches.length + (matches.length === 1 ? " tool" : " tools") + (query ? " found" : single ? " · " + single.querySelector(".group-blurb").textContent : group === "recent" && recent.length ? " · Kept in this browser only." : "");
  empty.hidden = home || matches.length > 0;
  document.getElementById("emptyMessage").textContent = group === "favorites" && !favorites.length ? "No favourites yet. Star any tool to keep it here." : group === "recent" && !recent.length ? "No recently opened tools yet. Open a tool and come back here." : "No tools match your search or filter.";
  clearButtons.forEach(button => { button.hidden = !recent.length || Boolean(query) || !["home", "recent"].includes(group); });
  renderShelf();
  updateFavorites();
}
function revealGroup() {
  const button = sidebar.querySelector('[data-group-filter="' + group + '"]').getBoundingClientRect(), box = sidebar.getBoundingClientRect();
  if (box.height && (button.top < box.top || button.bottom > box.bottom)) sidebar.scrollTop += button.top - box.top - (box.height - button.height) / 2;
}
function clearRecent() {
  settleMotion();
  recent = [];
  writeList("recent", recent);
  render();
  (group === "recent" ? emptyReset : quickMore).focus();
}
function navigate(next) {
  if (!validGroups.has(next)) return;
  settleMotion();
  const changed = group !== next;
  searchInput.value = "";
  format = "all";
  group = next;
  if (location.hash !== "#" + next) history.pushState(null, "", "#" + next);
  const update = () => { render(); window.scrollTo(0, 0); };
  if (changed) animateChange(update, "route");
  else update();
}
categoryButtons.forEach(button => button.addEventListener("click", () => navigate(button.dataset.groupFilter)));
document.querySelectorAll("[data-open-group]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.openGroup)));
pills.forEach(button => button.addEventListener("click", () => { settleMotion(); format = button.dataset.filter; render(); }));
searchInput.addEventListener("input", () => { settleMotion(); format = "all"; render(); });
document.querySelectorAll("[data-query]").forEach(button => button.addEventListener("click", () => { settleMotion(); searchInput.value = button.dataset.query; format = "all"; render(); searchInput.focus(); }));
emptyReset.addEventListener("click", () => navigate("all"));
clearButtons.forEach(button => button.addEventListener("click", clearRecent));
function restoreGroup() {
  const next = groupFromHash();
  if (next === group && !searchInput.value && format === "all") return;
  settleMotion();
  const changed = next !== group;
  group = next;
  format = "all";
  searchInput.value = "";
  if (changed) animateChange(render, "route");
  else render();
}
window.addEventListener("popstate", restoreGroup);
window.addEventListener("hashchange", restoreGroup);
window.addEventListener("pageshow", () => { settleMotion(); group = groupFromHash(); favorites = readList("favorites"); recent = readList("recent").slice(0,6); render(); });
window.addEventListener("storage", event => { if (Object.values(storageKeys).includes(event.key)) { settleMotion(); favorites = readList("favorites"); recent = readList("recent").slice(0,6); render(); } });
document.addEventListener("keydown", event => {
  if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) {
    event.preventDefault(); searchInput.focus(); searchInput.select();
  }
  if (event.key === "Escape" && document.activeElement === searchInput) {
    if (!searchInput.value) return searchInput.blur();
    settleMotion();
    searchInput.value = "";
    render();
  }
});
render();
revealGroup();
document.body.dataset.ready = "true";
