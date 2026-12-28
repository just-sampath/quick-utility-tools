import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { testPdfFormCreator } from "./pdf-form-creator.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = path.join(ROOT, "tests", "fixtures");
const offline = process.argv.includes("--offline");
let passed = 0;
let failed = 0;

function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    return;
  }
  failed++;
  console.log(`  FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

async function section(title, fn) {
  console.log(title);
  try {
    await fn();
  } catch (err) {
    failed++;
    console.log(`  FAIL ${title} threw: ${(err && err.stack) || err}`);
  }
}

function walk(dir, ext) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(rel, ext));
    else if (rel.endsWith(ext)) out.push(rel);
  }
  return out;
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const scripts = [...walk("assets", ".js"), ...walk("core", ".js"), ...walk("tools", ".js")];

function localImports(rel, seen = new Set()) {
  if (seen.has(rel)) return seen;
  seen.add(rel);
  for (const m of read(rel).matchAll(/(?:from|import\()\s*"(\.{1,2}\/[^"]+\.js)"/g)) {
    localImports(path.normalize(path.join(path.dirname(rel), m[1])), seen);
  }
  return seen;
}
const pages = ["index.html", ...walk("tools", ".html")];

function staticImports(rel, seen = new Set()) {
  if (seen.has(rel)) return seen;
  seen.add(rel);
  for (const m of read(rel).matchAll(/^\s*(?:import|export)\s[^;]*?from\s*"(\.{1,2}\/[^"]+\.js)"|^\s*import\s*"(\.{1,2}\/[^"]+\.js)"/gm)) {
    staticImports(path.normalize(path.join(path.dirname(rel), m[1] || m[2])), seen);
  }
  return seen;
}
const isClassic = (rel) => /^importScripts\(/m.test(read(rel)) || rel === path.join("assets", "js", "qpdf.js");

await section("Syntax", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qut-syntax-"));
  for (const rel of scripts) {
    const copy = path.join(tmp, "file" + (isClassic(rel) ? ".cjs" : ".mjs"));
    fs.copyFileSync(path.join(ROOT, rel), copy);
    let error = "";
    try {
      execFileSync(process.execPath, ["--check", copy], { stdio: "pipe" });
    } catch (err) {
      error = String(err.stderr || err.message).split("\n").slice(0, 5).join(" ");
    }
    check(`${rel} parses`, !error, error);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

await section("Pages", () => {
  for (const rel of pages) {
    const html = read(rel);
    const csp = (/http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html) || [])[1] || "";
    check(`${rel} has a CSP that starts from default-src 'none'`, csp.startsWith("default-src 'none'"));
    for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
      const hash = createHash("sha256").update(m[1].replace(/\r\n/g, "\n")).digest("base64");
      check(`${rel} inline script hash is in the CSP`, csp.includes(`'sha256-${hash}'`), `sha256-${hash}`);
    }
    const themeWith = (dark, stored) => {
      const dataset = {};
      const page = {
        document: { documentElement: { dataset } },
        matchMedia: () => ({ matches: dark }),
        get localStorage() {
          if (stored === "blocked") throw new Error("SecurityError");
          return { theme: stored };
        },
      };
      try {
        vm.runInNewContext((/<script>([\s\S]*?)<\/script>/.exec(html) || [])[1], page);
      } catch {}
      return dataset.theme;
    };
    const themes = [themeWith(true, "blocked"), themeWith(false, "blocked"), themeWith(true), themeWith(false), themeWith(true, "light"), themeWith(false, "dark")].join();
    check(`${rel} starts in the device's theme when storage is blocked or empty, else in the saved one`, themes === "dark,light,dark,light,light,dark", themes);
    check(`${rel} has no inline styles`, !/\sstyle="|<style[\s>]/i.test(html));
    check(`${rel} has the color-scheme meta`, html.includes('<meta name="color-scheme" content="light dark">'));
    const dir = path.dirname(rel);
    const workers = dir === "." ? [] : fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith("-worker.js"));
    const entryFile = (/<script type="module" src="([^"]+)"/.exec(html) || [])[1];
    const usesPdfjs = Boolean(entryFile) && staticImports(path.normalize(path.join(dir, entryFile))).has(path.join("assets", "js", "pdfjs.js"));
    const engine = usesPdfjs || workers.some((w) => /qpdf\.js|codecs\.js/.test(read(path.join(dir, w))));
    const cdn = csp.includes("https://cdn.jsdelivr.net") && csp.includes("'wasm-unsafe-eval'") && csp.includes("worker-src 'self'");
    check(`${rel} CSP ${engine ? "allows" : "does not allow"} the engine CDN`, engine ? cdn : !/jsdelivr|wasm-unsafe-eval|worker-src/.test(csp));
    if (usesPdfjs) check(`${rel} CSP allows the pdf.js worker and page previews`, /worker-src 'self' blob:/.test(csp) && /img-src [^;]*blob:/.test(csp));
    const entry = (/<script type="module" src="([^"]+)"/.exec(html) || [])[1];
    if (entry) {
      const want = [...staticImports(path.normalize(path.join(dir, entry)))].slice(1).sort();
      const have = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => path.normalize(path.join(dir, m[1]))).sort();
      check(`${rel} preloads exactly its static module imports`, want.join() === have.join(), `want ${want.join(", ")}; have ${have.join(", ")}`);
    }
    if (dir === ".") continue;
    const files = new Set();
    for (const f of fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith(".js"))) localImports(path.join(dir, f), files);
    const js = [...files].map(read).join("\n");
    const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of js.matchAll(/(?:getElementById|\$)\("([^"]+)"\)/g)) check(`${rel} has #${m[1]}`, ids.has(m[1]), `needed by ${[...files].filter((f) => read(f).includes(m[0])).join(", ")}`);
    if (files.has(path.join("core", "image", "file-list.js"))) {
      const item = (/<template id="itemTemplate">([\s\S]*?)<\/template>/.exec(html) || [])[1] || "";
      for (const part of ["file-meta", "file-name", "file-size", "saving", "<a ", "data-remove"]) check(`${rel} item template has ${part}`, item.includes(part));
    }
  }
});

await section("Home page and tool lists", () => {
  const home = read("index.html");
  const readme = read("README.md");
  const agents = read("AGENTS.md");
  const tools = fs.readdirSync(path.join(ROOT, "tools")).sort();
  const same = (a, b) => [...a].sort().join() === [...b].sort().join();
  const names = (text) => [...text.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]).filter((name) => tools.includes(name));
  const groups = [...home.matchAll(/<section class="tool-group"[\s\S]*?<\/section>/g)].map(([html]) => ({
    title: /class="group-title">([^<]+?) </.exec(html)[1],
    count: Number(/section-count">(\d+)</.exec(html)[1]),
    cards: [...html.matchAll(/<a class="tool-link" href="\.\/tools\/([^/]+)\/index\.html" data-category="(\w+)"[\s\S]*?tool-link-name">([^<]+)/g)].map((m) => ({ tool: m[1], category: m[2], name: m[3].trim().replace("&amp;", "and") })),
  }));
  const cards = groups.flatMap((g) => g.cards);
  check("every tool has one card on the home page", same(cards.map((c) => c.tool), tools), tools.filter((t) => cards.filter((c) => c.tool === t).length !== 1).join());
  for (const g of groups) check(`the ${g.title} count is right before scripts run`, g.count === g.cards.length, `${g.count} written, ${g.cards.length} cards`);
  for (const filter of ["all", "pdf", "image"]) {
    const written = Number(new RegExp(`data-filter="${filter}"[\\s\\S]*?pill-count">(\\d+)<`).exec(home)[1]);
    const real = cards.filter((c) => filter === "all" || c.category === filter).length;
    check(`the ${filter} filter count is right before scripts run`, written === real, `${written} written, ${real} cards`);
  }
  const taskByTool = new Map();
  for (const [section] of home.matchAll(/<section class="tool-group"[\s\S]*?<\/section>/g)) {
    const task = /data-group="([^"]+)"/.exec(section)?.[1];
    for (const match of section.matchAll(/href="\.\/tools\/([^/]+)\/index\.html"/g)) taskByTool.set(match[1], task);
  }
  const roles = { simple: 0, editor: 0, workspace: 0 };
  for (const id of tools) {
    const page = read("tools/" + id + "/index.html");
    const body = /<body[^>]*>/.exec(page)?.[0] || "";
    const task = taskByTool.get(id);
    const mode = /data-tool-layout="([^"]+)"/.exec(body)?.[1];
    check(id + " uses its correct task group", body.includes('data-task-group="' + task + '"'));
    check(id + " has its own local history ID", body.includes('data-tool-id="' + id + '"'));
    check(id + " has a defined tool layout", Object.hasOwn(roles, mode));
    if (Object.hasOwn(roles, mode)) roles[mode]++;
    check(id + " links back to all tools and its task", page.includes('href="../../index.html#all"') && page.includes('href="../../index.html#' + task + '"'));
    const companions = /<aside class="tool-companions"[\s\S]*?<\/aside>/.exec(page)?.[0] || "";
    const destinations = [...companions.matchAll(/href="\.\.\/([^/]+)\/index\.html"/g)].map(m => m[1]);
    check(id + " has two distinct valid related tools", destinations.length === 2 && new Set(destinations).size === 2 && destinations.every(to => to !== id && tools.includes(to)));
    check(id + " has the matching illustrated tool heading", page.includes('class="tool-vignette"'));
    const steps = /<ol class="tool-flow"[\s\S]*?<\/ol>/.exec(page)?.[0] || "";
    check(id + " shows its three steps", (steps.match(/<li>/g) || []).length === 3);
  }
  check("all three workspace layouts are represented", Object.values(roles).every(n => n > 0));
  const [pdfPart, imagePart] = readme.slice(readme.indexOf("## PDF tools"), readme.indexOf("## Run locally")).split("## Image tools").map((part) => [...part.matchAll(/^### (.+)$/gm)].map((m) => m[1]));
  const order = [...pdfPart, ...imagePart];
  check("every card has its README section", same(cards.map((c) => c.name), order), cards.map((c) => c.name).filter((n) => !order.includes(n)).join());
  check("cards and README agree on PDF and image tools", cards.every((c) => (c.category === "pdf" ? pdfPart : imagePart).includes(c.name)), cards.filter((c) => !(c.category === "pdf" ? pdfPart : imagePart).includes(c.name)).map((c) => c.name).join());
  for (const g of groups) {
    const at = g.cards.map((c) => order.indexOf(c.name));
    check(`the ${g.title} cards follow the README order`, at.every((n, i) => !i || n > at[i - 1]), g.cards.map((c) => c.name).join(", "));
  }
  const shared = [...walk("assets/js", ".js"), ...walk("tests", ".mjs")].map((f) => f.split(path.sep).join("/"));
  const missing = [...tools.map((t) => `tools/${t}/`), ...shared].filter((p) => !new RegExp(`^${p.replace(/[.]/g, "\\.")} `, "m").test(readme));
  check("the README layout lists every tool and shared script", !missing.length, missing.join());
  const inAgents = [...walk("assets/js", ".js"), ...walk("core", ".js")].map((f) => f.split(path.sep).join("/")).filter((f) => !new RegExp(`^${f.replace(/[.]/g, "\\.")} `, "m").test(agents));
  check("AGENTS.md lists every shared script", !inAgents.length, inAgents.join());
  const line = (start) => agents.split("\n").find((l) => l.trimStart().startsWith(start)) || "";
  const runsOn = names(line("- What each tool runs on."));
  check("AGENTS.md says what every tool runs on", tools.every((t) => runsOn.includes(t)), tools.filter((t) => !runsOn.includes(t)).join());
  const importers = (file) => tools.filter((t) => staticImports(path.join("tools", t, "app.js")).has(path.normalize(file)));
  for (const [what, text, file] of [
    ["createPdfFileTool", line("- `createPdfFileTool("), "core/pdf/single-file.js"],
    ["createFileList", line("- `createFileList("), "core/image/file-list.js"],
    ["pdf.js", line("- pdf.js (`pdfjs-dist`").split("through `assets")[0], "assets/js/pdfjs.js"],
  ]) {
    const listed = new Set(names(what === "pdf.js" ? text : text.split("It owns")[0]));
    const real = importers(file);
    check(`AGENTS.md lists the tools that use ${what}`, same(listed, real), `missing ${real.filter((t) => !listed.has(t)).join() || "none"}; extra ${[...listed].filter((t) => !real.includes(t)).join() || "none"}`);
  }
});

await section("Shared styles and page leftovers", () => {
  const css = read("assets/css/style.css");
  const body = css.slice(css.indexOf("\n* {"));
  const raw = [...body.matchAll(/^.*(?:#[0-9a-f]{3,8}\b|(?:rgb|hsl)a?\().*$/gim)].map((m) => m[0].trim());
  check("colors come only from the custom properties at the top", css.includes("\n* {") && !raw.length, raw.join(" | "));
  const known = new Set([...css.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]));
  const unknown = [...css.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]).filter((name) => !known.has(name) && !scripts.some((f) => read(f).includes(name)));
  check("every custom property in use is defined", !unknown.length, [...new Set(unknown)].join());
  check("no height uses vh, which jumps when a phone's address bar hides", !/[\d.]vh\b/.test(css));
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*hover: ?hover[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
  check("hover effects apply only where there is a mouse", !plain.includes(":hover"), (/[^\n]*:hover[^\n]*/.exec(plain) || [])[0]);
  check("an open panel turns only its own arrow", !/\.info-disclosure\[open\] summary/.test(css));
  const markup = [...pages, ...scripts].map(read).join("\n");
  const launcher = css.slice(css.indexOf("\n.workspace-shell {"));
  const spare = [...new Set([...launcher.replace(/\{[^{}]*\}/g, "{}").matchAll(/\.([a-z][\w-]*)/gi)].map((m) => m[1]))].filter((name) => !new RegExp(`["'\\s.\`]${name}["'\\s\`]`).test(markup));
  check("every class the design styles is used by a page", !spare.length, spare.join());
  for (const name of [".favorite-button", ".workspace-browse .filter-pill", ".workspace-examples button", ".app-text-button"]) check(`${name} takes a press over at least 44 px`, new RegExp(`(?:^|,\\n)${name.replace(/\./g, "\\.")}::after[^{]*\\{[^}]*height: max\\(100%, 44px\\)`, "m").test(launcher));
  check("the home sidebar scrolls when the screen is too short for it", /\.app-launcher \.workspace-nav \{[^}]*max-height: calc\(100dvh[^}]*overflow-y: auto/.test(launcher));
  const wide = css.replace(/@media ?\(max-width: 1023px\) \{(?:[^{}]|\{[^{}]*\})*\}/g, "");
  check("the button bar in the side panel keeps its own spacing on wide screens", !/:has\(> #saveBtn\)[^{]*\{[^}]*padding/.test(wide));
  const dropzone = css.indexOf('body[data-tool-layout] .dropzone {');
  const dragover = css.indexOf('body[data-tool-layout] .dropzone.dragover {');
  const dragStyle = css.slice(dragover, css.indexOf("}", dragover));
  check("the redesigned dropzone preserves its drag-over border and background", dropzone >= 0 && dragover > dropzone && ["border-style: solid", "border-color: var(--accent)", "background: var(--accent-soft)"].every(rule => dragStyle.includes(rule)));
  check("the redesigned dropzone preserves mouse and keyboard focus feedback", css.includes('body[data-tool-layout] .dropzone:hover { border-color: var(--accent); }') && css.includes('body[data-tool-layout] .dropzone:has(input:focus-visible) { border-color: var(--accent); }'));
  const countStyles = [...css.matchAll(/\.category-button small\s*\{([^}]+)\}/g)].map(m => m[1]);
  check("sidebar counts inherit full-opacity navigation text", countStyles.length > 0 && countStyles.every(rule => !/\bopacity\s*:\s*(?:0?\.)\d+/.test(rule)));
  const tiny = [...launcher.matchAll(/font(?:-size)?:[^;]* (\.\d+)rem/g)].filter((m) => Number(m[1]) < 0.75).map((m) => m[0]);
  check("no label is set below 12 px", !tiny.length, tiny.join(" | "));
  const tokens = (selector) => Object.fromEntries(css.split(`\n${selector} {`).slice(1).flatMap((part) => [...part.split("\n}")[0].matchAll(/(--[\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]])));
  const light = tokens(":root");
  const dark = { ...light, ...tokens('[data-theme="dark"]') };
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mix = (a, b, part) => a.map((v, i) => v * part + b[i] * (1 - part));
  const luminance = (color) => color.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
  for (const [theme, t] of Object.entries({ light, dark })) {
    const inactive = Math.min(contrast(rgb(t["--text-secondary"]), rgb(t["--bg"])), contrast(rgb(t["--text-secondary"]), rgb(t["--surface-2"])));
    const selected = contrast(rgb(t["--workspace-accent"]), rgb(t["--workspace-wash"]));
    check(`inactive sidebar counts meet text contrast in the ${theme} theme`, inactive >= 4.5, inactive.toFixed(2));
    check(`selected sidebar counts meet text contrast in the ${theme} theme`, selected >= 4.5, selected.toFixed(2));
    for (const task of Object.keys(light).filter((name) => /^--task-[a-z]+$/.test(name))) {
      const color = rgb(t[task]);
      const soft = rgb(t[`${task}-soft`]);
      const worst = Math.min(contrast(color, soft), contrast(color, rgb(t["--surface"])), contrast(color, rgb(t["--bg"])), contrast(mix(color, rgb(t["--text"]), 0.8), mix(color, soft, 0.13)));
      check(`${task.slice(7)} text is readable in the ${theme} theme`, worst >= 4.5, worst.toFixed(2));
    }
    for (const rel of pages) check(`${rel} names the ${theme} background for the browser bar`, read(rel).includes(`<meta name="theme-color" content="${t["--bg"]}" media="(prefers-color-scheme: ${theme})">`));
  }
  for (const rel of pages.slice(1)) {
    const html = read(rel);
    const js = [...localImports(path.join(path.dirname(rel), "app.js"), new Set())].map(read).join("\n");
    const unused = [...html.matchAll(/<template id="([^"]+)"/g)].map((m) => m[1]).filter((id) => !js.includes(`"${id}"`));
    check(`${rel} has no unused templates`, !unused.length, unused.join());
  }
});

await section("CDN pins", () => {
  for (const rel of scripts) {
    for (const m of read(rel).matchAll(/cdn\.jsdelivr\.net\/npm\/((?:@[^/@"]+\/)?[^/@"]+)(@[^/"]*)?/g)) {
      check(`${rel} pins ${m[1]} to an exact version`, /^@\d+\.\d+\.\d+$/.test(m[2] || ""), m[0]);
    }
  }
});

const importModule = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const fixture = (name) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

await section("Image upload limits", async () => {
  const { fitQuality } = await importModule("core/image/quality.js");
  const encode = async (q) => new Blob([new Uint8Array(600 + 20 * q)], { type: "image/jpeg" });
  check("selects the highest tested quality under the byte limit", (await fitQuality(encode, 92, 1010)).data.size === 1000);
  check("keeps requested quality without a limit", (await fitQuality(encode, 92, 0)).data.size === 2440);
  check("returns the minimum quality when the cap is impossible", (await fitQuality(encode, 92, 600)).data.size === 620);
  let calls = 0;
  const png = async () => { calls++; return new Blob([new Uint8Array(2000)], { type: "image/png" }); };
  check("lossless output is measured once", (await fitQuality(png, 92, 1000)).data.size === 2000 && calls === 1);
});

await section("Image already under its limit", async () => {
  let reply;
  globalThis.self = { postMessage: (message) => { reply = message; } };
  try {
    await importModule("tools/image-target-size/target-worker.js");
    const png = fixture("exif.png");
    await self.onmessage({ data: { id: 1, kind: "png", file: new Blob([png]), settings: { target: png.length, format: "same" } } });
    check("PNG with no reported MIME type keeps PNG bytes and type", reply.ok && reply.kept && reply.type === "image/png"
      && reply.ext === "png" && Buffer.from(reply.bytes).equals(Buffer.from(png)));
  } finally {
    delete globalThis.self;
  }
});

await section("Crop drag keeps the chosen ratio", () => {
  const app = read("tools/image-crop-rotate/app.js");
  const start = app.indexOf("function resizeCrop(");
  const body = app.slice(start, app.indexOf("\n}\n", start) + 2);
  const W = 1200;
  const H = 900;
  let broken = "";
  for (const r of [16 / 9, 4 / 3, 1, 3 / 2, 9 / 16]) {
    const resizeCrop = new Function("dims", "ratioValue", "MIN_CROP", "clamp", `${body}; return resizeCrop;`)(
      () => ({ W, H }), () => r, 48, (v, lo, hi) => Math.min(hi, Math.max(lo, v)));
    for (const handle of ["se", "nw", "ne", "sw", "e", "w", "n", "s"]) {
      for (let p = 3; p < 1200 && !broken; p += 0.37) {
        const c = resizeCrop(handle, { x: 300, y: 200, w: 320, h: Math.round(320 / r) }, { x: p, y: p * 0.71 });
        const fromW = Math.max(1, Math.round(c.w / r));
        const fromH = Math.max(1, Math.round(c.h * r));
        const inside = c.x >= 0 && c.y >= 0 && c.x + c.w <= W && c.y + c.h <= H && [c.x, c.y, c.w, c.h].every(Number.isInteger);
        if (!inside || (c.h !== fromW && c.w !== fromH)) broken = `${handle} ${r.toFixed(3)} ${JSON.stringify(c)}`;
      }
    }
  }
  check("dragging a crop edge or corner gives the size typing that width or height would", !broken, broken);
});

await section("Exam Photo and Signature", async () => {
  const { PRESETS, presetFor, byteLimits, RULES_READ } = await importModule("tools/exam-photo/presets.js");
  const { readJpeg, addFiller, fitRange, checkFile } = await importModule("tools/exam-photo/jpeg.js");
  const { setJpegDpi } = await importModule("assets/js/jpeg-dpi.js");
  const { place, zoomAt, coverScale, wholeScale, zoomRange, hasWhiteEdges, sliderToScale, scaleToSlider } = await importModule("tools/exam-photo/frame.js");

  const numbers = Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, [p.width, p.height, p.minKB, p.maxKB].join()]));
  check("presets hold the numbers read from the notices", JSON.stringify(numbers) === JSON.stringify({
    "upsc-photo": "700,900,20,200", "upsc-signature": "480,480,20,100", "ssc-signature": "709,236,10,20", "bank-photo": "200,230,20,50", "bank-signature": "140,60,10,20",
  }), JSON.stringify(numbers));
  check("every preset links to an official notice", Boolean(RULES_READ) && Object.values(PRESETS).every((p) => p.sources.length && p.sources.every((s) => /^https:\/\/([a-z]+\.)*(upsconline\.nic\.in|ssc\.gov\.in|ibps\.in)\//.test(s.url))));
  check("SSC has no photo preset", presetFor("ssc", "photo") === null);
  const bank = byteLimits(PRESETS["bank-signature"]);
  check("limits pass forms that count 1,000 or 1,024 bytes", bank.min === 10240 && bank.max === 20000);

  const jpeg = (scan, width = 140, height = 60, jfif = true) => {
    const header = jfif ? [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0] : [];
    const frame = [0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0];
    return Uint8Array.from([0xff, 0xd8, ...header, ...frame, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, ...new Array(scan).fill(0x55), 0xff, 0xd9]);
  };
  const small = jpeg(3000);
  const info = readJpeg(small);
  check("reads a JPG's pixel size", info.ok && info.width === 140 && info.height === 60 && info.dpi === 0);
  check("a cut-off JPG fails the check", !readJpeg(small.subarray(0, 2000)).ok);
  check("DPI is written into the JFIF header without changing the size", readJpeg(setJpegDpi(small, 200)).dpi === 200 && setJpegDpi(small, 200).length === small.length);
  check("DPI is added when there is no JFIF header", readJpeg(setJpegDpi(jpeg(100, 140, 60, false), 300)).dpi === 300);
  let filled = "";
  for (const target of [small.length + 1, small.length + 5, 10752, small.length + 65535, small.length + 65537, small.length + 65539, 200000]) {
    const out = addFiller(small, target);
    const read = readJpeg(out);
    const same = Buffer.from(out.subarray(out.length - 3020)).equals(Buffer.from(small.subarray(small.length - 3020))) && Buffer.from(out.subarray(0, 20)).equals(Buffer.from(small.subarray(0, 20)));
    if (!same || !read.ok || read.width !== 140 || out.length < target || out.length > target + 4 || read.filler !== out.length - small.length) filled ||= `${target} gave ${out.length}`;
  }
  check("filler reaches the size and leaves the picture data alone", !filled, filled);

  const tried = [];
  const encoder = (sizeAt) => async (quality) => {
    tried.push(quality);
    return jpeg(sizeAt(quality));
  };
  const inRange = (made, limits) => made.met && made.data.length >= limits.min && made.data.length <= limits.max;
  const normal = await fitRange(encoder((q) => 160 * q), bank);
  check("a file already in range is left at quality 92", inRange(normal, bank) && normal.quality === 92 && !normal.filler && tried.join() === "92");
  const heavy = await fitRange(encoder((q) => 1000 * q), bank);
  check("a heavy file drops quality to fit", inRange(heavy, bank) && heavy.quality < 92 && !heavy.filler);
  const light = await fitRange(encoder((q) => (q > 92 ? 1500 * (q - 92) : 5000)), bank);
  check("a light file goes up in quality before filler", inRange(light, bank) && light.quality > 92 && !light.filler);
  const tiny = await fitRange(encoder((q) => 40 * q), bank);
  check("a file too light at full quality gets filler, and says how much", inRange(tiny, bank) && tiny.quality === 100 && tiny.filler === tiny.data.length - tiny.plain && readJpeg(tiny.data).filler === tiny.filler, JSON.stringify({ q: tiny.quality, f: tiny.filler }));
  const jump = await fitRange(encoder((q) => (q > 60 ? 30000 : 6000)), bank);
  check("a jump over the range still lands inside it", inRange(jump, bank) && jump.quality === 60 && jump.filler > 0);
  const never = await fitRange(encoder(() => 30000), bank);
  check("a file that can't get under the maximum isn't passed", !never.met && !checkFile(never.data, PRESETS["bank-signature"], bank).size);
  const good = checkFile(tiny.data, PRESETS["bank-signature"], bank);
  check("the finished file is checked against the preset", good.format && good.size && good.dimensions && !checkFile(tiny.data, PRESETS["bank-photo"], bank).dimensions);

  const out = { width: 140, height: 60 };
  let loose = "";
  for (const img of [{ width: 4000, height: 3000 }, { width: 900, height: 2400 }, { width: 140, height: 60 }]) {
    for (const quarter of [0, 1, 2, 3]) {
      for (const fine of [-20, -3.5, 0, 12]) {
        const rad = ((quarter * 90 + fine) * Math.PI) / 180;
        const cover = place({ x: 5000, y: -5000, scale: coverScale(img, out, rad), quarter, fine }, img, out);
        const far = place({ ...cover, x: -9000, y: 9000, scale: cover.scale * 3 }, img, out);
        for (const v of [cover, far]) {
          const corners = [[-70, -30], [70, -30], [70, 30], [-70, 30]].map(([x, y]) => {
            const dx = x - v.x;
            const dy = y - v.y;
            return [(dx * Math.cos(rad) + dy * Math.sin(rad)) / v.scale, (dy * Math.cos(rad) - dx * Math.sin(rad)) / v.scale];
          });
          if (hasWhiteEdges(v, img, out) || corners.some(([x, y]) => Math.abs(x) > img.width / 2 + 0.6 / v.scale || Math.abs(y) > img.height / 2 + 0.6 / v.scale)) loose ||= `${img.width}x${img.height} at ${quarter * 90 + fine}`;
        }
      }
    }
  }
  check("dragging can't pull a covering picture off the frame", !loose, loose);
  const photo = { width: 4000, height: 3000 };
  const whole = place({ x: 0, y: 0, scale: 0, quarter: 0, fine: 0 }, photo, out);
  check("zooming out stops when the whole picture shows, with white edges", Math.abs(whole.scale - wholeScale(photo, out, 0)) < 1e-9 && hasWhiteEdges(whole, photo, out));
  const zooms = zoomRange(photo, out, 0);
  check("the zoom slider maps both ways", [0, 37, 100].every((v) => Math.abs(scaleToSlider(sliderToScale(v, zooms), zooms) - v) < 1e-6));
  const pinned = zoomAt({ x: 10, y: 5, scale: 1 }, 2, 30, 20);
  check("zooming keeps the point under the fingers still", pinned.x === -10 && pinned.y === -10);

  const document = fakePage(read("tools/exam-photo/index.html"));
  const $ = (id) => document.getElementById(id);
  let weight = 40;
  const make = document.createElement;
  document.createElement = (tag) => {
    const el = make(tag);
    if (tag === "canvas") {
      el.toBlob = (done, type, q) => done(new Blob([jpeg(Math.round(weight * q * 100), el.width, el.height)], { type }));
      el.getContext = () => new Proxy({}, { get: (t, k) => t[k] ?? (() => {}), set: () => true });
    }
    return el;
  };
  const restore = withGlobals({
    document,
    window: { addEventListener() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: { getItem: () => null, setItem() {} },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    innerHeight: 800,
    devicePixelRatio: 1,
    ResizeObserver: class { observe() {} },
    MutationObserver: class { observe() {} },
    requestAnimationFrame: (fn) => (fn(), 0),
    createImageBitmap: async (f) => {
      if (f.name === "broken.jpg") throw new Error("no");
      return { width: 1600, height: 1200, close() {} };
    },
  });
  try {
    const until = async (done) => {
      for (let i = 0; i < 400 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
      return done();
    };
    const pick = (name, value) => {
      const radios = document.querySelectorAll(`input[name="${name}"]`);
      for (const r of radios) r.checked = r.value === value;
      radios.find((r) => r.checked).fire("change");
    };
    const add = async (name) => {
      $("fileInput").files = [new File([jpeg(50)], name, { type: "image/jpeg" })];
      $("fileInput").fire("change");
      await until(() => !/Opening/.test($("msg").textContent) || $("msg").hidden);
    };
    const made = async () => {
      $("makeBtn").click();
      await until(() => !$("makeBtn").disabled);
      return $("checks").children.map((li) => li.dataset.ok).join();
    };
    await importModule("tools/exam-photo/app.js");
    check("the page opens on the UPSC photo rule with its source", $("ruleSize").textContent === "20 to 200 KB" && $("ruleSources").textContent.includes(RULES_READ) && $("options").hidden);
    await add("broken.jpg");
    check("an unreadable picture gets a message", /Couldn't read/.test($("msg").textContent) && $("stage").hidden, $("msg").textContent);
    await add("me.jpg");
    check("a picture opens in the frame", !$("stage").hidden && !$("options").hidden && $("dropzone").hidden && $("frameFlag").hidden);
    check("a UPSC photo passes with the name UPSC requires", (await made()) === "true,true,true,true" && $("downloadBtn").getAttribute("download") === "photo.jpg" && !$("resultNote").hidden, $("checks").textContent);
    pick("form", "bank");
    check("changing the form clears the old file", $("result").hidden && $("downloadBtn").getAttribute("href") === null && $("rulePixels").textContent === "200 × 230 px");
    check("a bank photo passes and says filler was added", (await made()) === "true,true,true" && /blank filler/.test($("resultNote").textContent) && $("downloadBtn").getAttribute("download") === "me_photo.jpg", $("checks").textContent);
    pick("form", "ssc");
    check("SSC photo explains the live capture instead", !$("liveNote").hidden && $("stage").hidden && $("options").hidden && $("dropzone").hidden && $("rules").hidden);
    $("toSignatureBtn").click();
    check("its button goes to the signature", $("liveNote").hidden && !$("stage").hidden && $("rulePixels").textContent === "709 × 236 px" && (await made()) === "true,true,true");
    pick("form", "custom");
    check("Custom starts from the last form", $("customWidth").value === "709" && $("customMax").value === "20" && !$("customFields").hidden && (await made()) === "true,true,true");
    $("customMin").value = "20";
    $("customMin").fire("input");
    check("a minimum at the maximum is refused", /3% above/.test($("msg").textContent) && $("result").hidden);
    $("makeBtn").click();
    check("no file is made from limits that can't work", $("result").hidden && /3% above/.test($("msg").textContent));
    $("customMin").value = "";
    $("customMax").value = "1";
    $("customMax").fire("input");
    weight = 4000;
    check("a file over the maximum isn't called ready", (await made()) === "true,false,true" && /doesn't fit/.test($("resultTitle").textContent) && !$("resultFlag").hidden, $("checks").textContent);
    $("wholeBtn").click();
    check("white edges are flagged", !$("frameFlag").hidden && /white/.test($("frameFlag").textContent));
  } finally {
    restore();
  }
});

await section("Passport photo sheet", async () => {
  const { PHOTO_SIZES, CUSTOM_LIMITS, headGuide } = await importModule("tools/passport-photo-sheet/sizes.js");
  const { PAPERS, planSheet, sheetCells, cutLines, pixelSheet, mmToPx, buildSheetPdf } = await importModule("tools/passport-photo-sheet/sheet.js");
  const { setJpegDpi } = await importModule("assets/js/jpeg-dpi.js");
  const { fitView, moveView, zoomView, pxPerMm, MAX_ZOOM } = await importModule("tools/passport-photo-sheet/framing.js");
  const size = (id) => PHOTO_SIZES.find((s) => s.id === id);
  const near = (a, b, tolerance = 0.001) => Math.abs(a - b) <= tolerance;
  const extremes = [{ w: CUSTOM_LIMITS.max, h: CUSTOM_LIMITS.max }, { w: CUSTOM_LIMITS.min, h: CUSTOM_LIMITS.min }, { w: CUSTOM_LIMITS.min, h: CUSTOM_LIMITS.max }, { w: CUSTOM_LIMITS.max, h: CUSTOM_LIMITS.min }];

  for (const s of PHOTO_SIZES) {
    check(`${s.id} names its official page`, s.url.startsWith("https://") && s.source.length > 0);
    const guide = headGuide(s);
    if (guide) check(`${s.id} head outline stays inside the photo`, guide.y - guide.h / 2 >= 0 && guide.y + guide.h / 2 <= s.h && guide.w < s.w);
  }
  check("Indian passport is 35 x 45 mm", size("in-passport").w === 35 && size("in-passport").h === 45);
  check("PAN card is 25 x 35 mm", size("in-pan").w === 25 && size("in-pan").h === 35);

  const counts = { "in-passport": [8, 30], "in-pan": [12, 50], us: [2, 15] };
  for (const [id, [small, a4]] of Object.entries(counts)) {
    check(`${id} count on 4x6`, planSheet(size(id), PAPERS["4x6"]).count === small, String(planSheet(size(id), PAPERS["4x6"]).count));
    check(`${id} count on A4`, planSheet(size(id), PAPERS.a4).count === a4, String(planSheet(size(id), PAPERS.a4).count));
  }

  for (const [name, paper] of Object.entries(PAPERS)) {
    for (const photo of [...PHOTO_SIZES, ...extremes]) {
      const label = `${photo.w} x ${photo.h} mm on ${name}`;
      const plan = planSheet(photo, paper);
      const cells = sheetCells(plan);
      const { pageW, pageH } = plan;
      check(`${label}: at least one copy`, plan.count >= 1 && cells.length === plan.count);
      check(`${label}: stays inside the margins`, cells.every((c) => c.x >= paper.margin - 1e-6 && c.y >= paper.margin - 1e-6 && c.x + photo.w <= pageW - paper.margin + 1e-6 && c.y + photo.h <= pageH - paper.margin + 1e-6));
      check(`${label}: room to cut between copies`, cells.every((a, i) => cells.every((b, j) => i === j || Math.abs(a.x - b.x) >= photo.w + paper.gap - 1e-6 || Math.abs(a.y - b.y) >= photo.h + paper.gap - 1e-6)));
      const clear = (lines, boxes, w, h) => lines.every((l) => boxes.every((c) => l.x + l.w <= c.x + 1e-6 || l.x >= c.x + w - 1e-6 || l.y + l.h <= c.y + 1e-6 || l.y >= c.y + h - 1e-6));
      check(`${label}: cutting lines stay off the photos`, clear(cutLines(plan), cells, photo.w, photo.h));
      const px = pixelSheet(plan);
      check(`${label}: pixel lines stay off the photos`, clear(px.lines, px.cells, px.photo.w, px.photo.h));
      check(`${label}: pixel photo is true size`, near((px.photo.w / 300) * 25.4, photo.w, 0.05) && near((px.photo.h / 300) * 25.4, photo.h, 0.05));
      check(`${label}: pixel photos stay whole`, [px, ...px.cells, px.photo].every((o) => Object.values(o).filter((v) => typeof v === "number").every(Number.isInteger)));
    }
  }
  const small = pixelSheet(planSheet(size("in-passport"), PAPERS["4x6"]));
  check("4x6 at 300 DPI is 1800 x 1200 px", small.pageW === 1800 && small.pageH === 1200, `${small.pageW} x ${small.pageH}`);
  check("35 mm is 413 px at 300 DPI", mmToPx(35) === 413);

  const { sniffImage } = await importModule("assets/js/codecs.js");
  const { readMetadata } = await importModule("assets/js/image-metadata.js");
  const plain = setJpegDpi(fixture("exif.jpg"), 300);
  check("JPG says 300 DPI", sniffImage(plain).dpi === 300);
  check("JPG drops the old Exif block", !readMetadata(plain).groups.some((g) => g.id === "exif" || g.id === "gps"));
  const again = setJpegDpi(plain, 600);
  check("JPG density is replaced, not repeated", sniffImage(again).dpi === 600 && again.length === plain.length);
  const scan = (b) => b.indexOf(0xda, b.findIndex((v, i) => v === 0xff && b[i + 1] === 0xda));
  check("JPG picture data is unchanged", Buffer.compare(plain.subarray(scan(plain)), fixture("exif.jpg").subarray(scan(fixture("exif.jpg")))) === 0);
  let refused = false;
  try {
    setJpegDpi(ascii("not a jpeg"), 300);
  } catch {
    refused = true;
  }
  check("setJpegDpi refuses other files", refused);

  for (const [id, name, box] of [["in-passport", "4x6", "432.000 288.000"], ["us", "a4", "595.276 841.890"]]) {
    const photo = size(id);
    const plan = planSheet(photo, PAPERS[name]);
    const pdf = Buffer.from(await buildSheetPdf(plan, { bytes: plain, width: 40, height: 30 }, cutLines(plan)).arrayBuffer()).toString("latin1");
    check(`${id} PDF page is ${name}`, pdf.includes(`/MediaBox [0 0 ${box}]`));
    check(`${id} PDF asks for no scaling`, pdf.includes("/PrintScaling /None"));
    const placed = [...pdf.matchAll(/q ([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm \/Im0 Do Q/g)].map((m) => m.slice(1).map((v) => (Number(v) * 25.4) / 72));
    check(`${id} PDF places every copy at true size`, placed.length === plan.count && placed.every(([w, h]) => near(w, photo.w) && near(h, photo.h)));
    check(`${id} PDF stores the photo once`, pdf.split("/Subtype /Image").length === 2);
    const start = Number(/startxref\n(\d+)/.exec(pdf)[1]);
    check(`${id} PDF cross-reference table is where it says`, pdf.startsWith("xref", start));
  }

  const inside = (view, image, photo) => {
    const k = pxPerMm(view, image, photo);
    const c = Math.cos(view.angle);
    const s = Math.sin(view.angle);
    return [[-1, -1], [1, -1], [-1, 1], [1, 1]].every(([sx, sy]) => {
      const dx = (sx * photo.w) / 2;
      const dy = (sy * photo.h) / 2;
      const x = view.cx + (dx * c + dy * s) * k;
      const y = view.cy + (dy * c - dx * s) * k;
      return x >= -0.01 && y >= -0.01 && x <= image.width + 0.01 && y <= image.height + 0.01;
    });
  };
  for (const image of [{ width: 3000, height: 4000 }, { width: 4000, height: 600 }, { width: 80, height: 90 }]) {
    for (const photo of [size("in-passport"), size("us")]) {
      let ok = true;
      for (const degrees of [0, 7.5, -20, 90, 110, 180, 270]) {
        for (const zoom of [1, 2.3, MAX_ZOOM]) {
          const view = fitView({ cx: 1e6, cy: -1e6, zoom, angle: (degrees * Math.PI) / 180 }, image, photo);
          ok &&= inside(view, image, photo) && inside(moveView(view, image, photo, 30, -30), image, photo) && inside(zoomView(view, image, photo, 1.4, 10, 5), image, photo);
        }
      }
      check(`crop never leaves a ${image.width} x ${image.height} photo (${photo.id})`, ok);
    }
  }
  const image = { width: 3000, height: 4000 };
  const photo = size("in-passport");
  const start = { cx: 1500, cy: 2000, zoom: 3, angle: 0 };
  const moved = moveView(start, image, photo, 2, 0);
  check("dragging right moves the photo right", near(start.cx - moved.cx, 2 * pxPerMm(start, image, photo)) && moved.cy === start.cy);
  const turned = moveView({ ...start, angle: Math.PI / 2 }, image, photo, 2, 0);
  check("dragging follows the finger on a turned photo", near(turned.cx, start.cx) && turned.cy > start.cy);
  const pinched = zoomView(start, image, photo, 4, 5, -5);
  const under = (v) => [v.cx + 5 * pxPerMm(v, image, photo), v.cy - 5 * pxPerMm(v, image, photo)];
  check("zoom keeps the point under the fingers", near(under(start)[0], under(pinched)[0]) && near(under(start)[1], under(pinched)[1]));
  check("zoom stays in range", fitView({ ...start, zoom: 99 }, image, photo).zoom === MAX_ZOOM && fitView({ ...start, zoom: 0 }, image, photo).zoom === 1);
});

await section("ZIP writer", async () => {
  const { crc32, makeZip } = await importModule("assets/js/zip.js");
  check("crc32 check value", crc32(ascii("123456789")) === 0xcbf43926);
  const zip = new Uint8Array(await makeZip([{ name: "a.txt", bytes: ascii("hello") }, { name: "b.txt", bytes: ascii("") }]).arrayBuffer());
  const view = new DataView(zip.buffer);
  const end = zip.length - 22;
  check("ZIP ends with an end-of-central-directory record", view.getUint32(end, true) === 0x06054b50);
  check("ZIP lists both files", view.getUint16(end + 10, true) === 2);
  check("ZIP local header CRC", view.getUint32(14, true) === crc32(ascii("hello")));
});

await section("WhatsApp chat export reader", async () => {
  const { readHeader, parseChat, dateOrder, dayOf, chatTitle, fileType } = await importModule("tools/whatsapp-chat-pdf/chat-parser.js");
  const heads = [
    ["23/12/26, 9:41 pm - Ravi: hi", "dash 2026 23 12 9:41 PM"],
    ["12/23/26, 9:41\u202fPM - Ravi: hi", "dash 2026 12 23 9:41 PM"],
    ["23/12/2026, 21:41 - Ravi: hi", "dash 2026 23 12 21:41"],
    ["23.12.26, 21:41 - Ravi: hi", "dash 2026 23 12 21:41"],
    ["23-12-2026 21:41 - Ravi: hi", "dash 2026 23 12 21:41"],
    ["2026-12-23, 21:41 - Ravi: hi", "dash 2026 12 23 21:41"],
    ["23/12/2026 à 21:41 - Ravi: hi", "dash 2026 23 12 21:41"],
    ["23/12/26, 9:41 p. m. - Ravi: hi", "dash 2026 23 12 9:41 PM"],
    ["२३/१२/२६, ९:४१ pm - Ravi: hi", "dash 2026 23 12 9:41 PM"],
    ["[23/12/26, 9:41:05\u202fPM] Ravi: hi", "bracket 2026 23 12 9:41 PM"],
    ["\u200e[23/12/2026, 21:41:05] Ravi: hi", "bracket 2026 23 12 21:41"],
    ["[2026/12/23 下午9:41:05] Ravi: hi", "bracket 2026 12 23 下午 9:41"],
  ];
  for (const [line, want] of heads) {
    const h = readHeader(line);
    check(`reads "${line}"`, h && `${h.style} ${h.year} ${h.first} ${h.second} ${h.time}` === want && line.slice(h.end) === "Ravi: hi", JSON.stringify(h));
  }
  for (const line of ["31/02/2026, 10:00 - Ravi: hi", "23/12/2026 10:15 meeting - Ravi: hi", "[23/12/26, 9:41 - Ravi: hi", "23/12/26, 9:75 - Ravi: hi", "12 people - Ravi: hi", ""]) check(`"${line}" starts no message`, readHeader(line) === null);

  const android = parseChat(
    [
      "05/10/2026, 09:31 - Messages and calls are end-to-end encrypted. Tap to learn more.",
      '05/10/2026, 09:32 - Anjali changed the subject from "Trip" to "Trip: day 2"',
      "05/10/2026, 09:33 - Anjali: first: line",
      "second line",
      "",
      "13/10/2026, 10:00 not a header",
      "05/10/2026, 09:34 - +91 90000 00001: IMG-20261005-WA0003.jpg (file attached)",
      "a caption",
      "05/10/2026, 09:35 - Ravi: <Media omitted>",
      "05/10/2026, 09:36 - Ravi: This message was deleted",
      "05/10/2026, 09:37 - Ravi: done <This message was edited>",
      "05/10/2026, 09:38 - Ravi: notes (draft).txt (see below)",
      "05/10/2026, 09:39 - Ravi: bill.pdf (ఫైల్ జోడించబడింది)",
    ].join("\r\n"),
    { fileNames: ["bill.pdf"] },
  );
  const a = android.messages;
  check("Android: one message per header", a.length === 9, String(a.length));
  check("Android: notices have no sender, even with a colon in a quoted name", a[0].system && a[1].system && a[1].items[0].text.endsWith('"Trip: day 2"'));
  check("Android: line breaks and look-alike lines stay in the message", a[2].items[0].text === "first: line\nsecond line\n\n13/10/2026, 10:00 not a header", JSON.stringify(a[2].items));
  check("Android: attachment with its caption", a[3].sender === "+91 90000 00001" && a[3].items[0].type === "photo" && a[3].items[1].text === "a caption");
  check("Android: media left out", a[4].items[0].kind === "omitted");
  check("Android: deleted message", a[5].items[0].kind === "deleted");
  check("Android: edited message", a[6].edited && a[6].items[0].text === "done");
  check("Android: words in brackets after a file name aren't an attachment", a[7].items[0].kind === "text");
  check("Android: attachment wording in another language", a[8].items[0].kind === "file" && a[8].items[0].name === "bill.pdf");

  const iphone = parseChat(
    [
      '[05/10/26, 9:30:02\u202fAM] Trip: \u200eAnjali created group "Trip"',
      "\u200e[05/10/26, 9:31:02\u202fAM] ~\u202fRavi: \u200e<attached: 00000012-PHOTO-2026-10-05-09-31-02.jpg>",
      "[05/10/26, 9:32:02\u202fAM] Ravi: two \u200e<attached: 00000013-PHOTO-2026-10-05-09-32-02.jpg> \u200e<attached: 00000014-VIDEO-2026-10-05-09-32-02.mp4>",
      "[05/10/26, 9:33:02\u202fAM] Ravi: \u200eimage omitted",
      "[05/10/26, 9:34:02\u202fAM] Ravi: Menu.pdf • \u200e3 pages \u200edocument omitted",
      "[05/10/26, 9:35:02\u202fAM] Ravi: image omitted",
      "[05/10/26, 9:36:02\u202fAM] Ravi: \u200eMissed voice call. \u200eTap to call back",
      "[05/10/26, 9:37:02\u202fAM] Ravi: \u200eYou deleted this message.",
      "[05/10/26, 9:38:02\u202fAM] Ravi: ok\u200e <This message was edited>",
      "[05/10/26, 9:39:02\u202fAM] Ravi: a <b> c",
    ].join("\n"),
    { title: "Trip" },
  );
  const b = iphone.messages;
  check("iPhone: one message per header", b.length === 10, String(b.length));
  check("iPhone: a notice under the group's name has no sender", b[0].system && !iphone.people.has("Trip"));
  check("iPhone: attachment, and the ~ before unsaved names is dropped", b[1].sender === "Ravi" && b[1].items[0].kind === "file");
  check("iPhone: text and two attachments in one message", b[2].items.map((i) => i.type || i.text).join() === "two,photo,video", JSON.stringify(b[2].items));
  check("iPhone: photo left out", b[3].items[0].label === "Photo");
  check("iPhone: document left out keeps its name", b[4].items[0].label === "Document" && b[4].items[0].name === "Menu.pdf", JSON.stringify(b[4].items));
  check("iPhone: typing the same words stays a message", b[5].items[0].kind === "text");
  check("iPhone: a call keeps its sender", b[6].notice && b[6].sender === "Ravi");
  check("iPhone: deleted message", b[7].items[0].kind === "deleted");
  check("iPhone: edited message", b[8].edited && b[8].items[0].text === "ok", JSON.stringify(b[8]));
  check("iPhone: typed angle brackets stay", b[9].items[0].text === "a <b> c");

  const flood = [" ".repeat(60000), "\n".repeat(60000), "<".repeat(60000), "\u200e".repeat(60000), "a.b (".repeat(12000), "x ".repeat(30000)];
  const began = performance.now();
  parseChat(flood.map((text) => `05/10/2026, 09:31 - Ravi: a${text}b`).join("\n"));
  check("very long messages don't stall the reader", performance.now() - began < 1500, `${Math.round(performance.now() - began)} ms`);
  const accents = parseChat("05/10/2026, 09:31 - Ravi: re\u0301sume\u0301.pdf (joint)", { fileNames: ["r\u00e9sum\u00e9.pdf"] }).messages[0];
  check("file names match however their accents are stored", accents.items[0].kind === "file");

  const on = (...days) => parseChat(days.map((d) => `${d}, 10:00 - Ravi: hi`).join("\n")).messages;
  const order = (messages, today) => JSON.stringify(Object.values(dateOrder(messages, today)));
  check("date order: a day over 12 in first place", order(on("03/04/2026", "23/04/2026")) === '["dmy","days"]');
  check("date order: a day over 12 in second place", order(on("4/3/26", "4/23/26")) === '["mdy","days"]');
  check("date order: year first", order(on("2026-04-03")) === '["ymd","year"]');
  check("date order: asks when both readings fit", order(on("03/04/2026", "04/05/2026")) === '[null,"unclear"]');
  check("date order: asks when the export contradicts itself", order(on("23/04/2026", "04/23/2026")) === '[null,"mixed"]');
  check("date order: nothing to ask when both readings are the same day", order(on("04/04/2026")) === '["dmy","same"]');
  check("date order: messages run forwards", order(on("01/12/2026", "02/11/2026")) === '["mdy","sequence"]', order(on("01/12/2026", "02/11/2026")));
  check("date order: nothing is in the future", order(on("05/12/2026"), 20261020) === '["mdy","future"]');
  check("date order: file names settle it", order(parseChat("03/04/2026, 10:00 - Ravi: IMG-20260403-WA0001.jpg (file attached)").messages) === '["dmy","files"]');
  check("days are worked out in the chosen order", dayOf(on("03/04/2026")[0], "dmy") === 20260403 && dayOf(on("03/04/2026")[0], "mdy") === 20260304);

  check("chat name from the Android file", chatTitle(["WhatsApp Chat with Family 🏡.txt", "x.zip"]) === "Family 🏡");
  check("chat name from the iPhone ZIP", chatTitle(["_chat.txt", "WhatsApp Chat - Trip (1).zip"]) === "Trip");
  check("file kinds", ["a.JPG", "STK-1.webp", "PTT-1.opus", "a.mp3", "a.mp4", "a.vcf", "a.xlsx"].map(fileType).join() === "photo,sticker,voice,audio,video,contact,document");
});

const { crc32: zipCrc } = await importModule("assets/js/zip.js");
const canInflate = (() => {
  try {
    return Boolean(new DecompressionStream("deflate-raw"));
  } catch {
    return false;
  }
})();

function testZip(files, { count = files.length, cut = 0 } = {}) {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const method = f.method ?? (canInflate ? 8 : 0);
    const data = method === 0 ? Buffer.from(f.data) : zlib.deflateRawSync(Buffer.from(f.data));
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt16LE(f.flags || 0x800, 2);
    fields.writeUInt16LE(method, 4);
    fields.writeUInt32LE(f.crc ?? zipCrc(Buffer.from(f.data)), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(f.size ?? f.data.length, 18);
    fields.writeUInt16LE(name.length, 22);
    parts.push(Buffer.from("PK\x03\x04"), fields, name, data);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), fields, tail, name);
    offset += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  const all = Buffer.concat([...parts, dir, end]);
  return new Blob([all.subarray(0, all.length - cut)]);
}

await section("ZIP reader", async () => {
  const { isZip, readZip, readEntry } = await importModule("tools/whatsapp-chat-pdf/zip-reader.js");
  const code = async (fn) => {
    try {
      await fn();
      return "ok";
    } catch (err) {
      return err.code || String(err);
    }
  };
  const text = "hello ".repeat(500);
  const good = testZip([{ name: "_chat.txt", data: Buffer.from(text) }, { name: "media/ఫోటో.jpg", data: ascii("abc"), method: 0 }, { name: "__MACOSX/._chat.txt", data: ascii("x") }, { name: "media/", data: ascii(""), method: 0 }]);
  const entries = await readZip(good);
  check("lists files, not folders or Mac extras", entries.map((e) => e.name).join() === "_chat.txt,ఫోటో.jpg");
  check("unpacks a compressed file", Buffer.from(await readEntry(good, entries[0], 1e6)).toString() === text);
  check("copies a stored file", Buffer.from(await readEntry(good, entries[1], 1e6)).toString() === "abc");
  check("tells a ZIP from text", (await isZip(good)) && !(await isZip(new Blob(["PKhello"]))));
  const { makeZip } = await importModule("assets/js/zip.js");
  const own = await makeZip([{ name: "a.txt", bytes: ascii("hello") }]);
  check("reads the site's own ZIPs", Buffer.from(await readEntry(own, (await readZip(own))[0], 100)).toString() === "hello");
  check("refuses a file over the limit", (await code(() => readEntry(good, entries[0], 100))) === "zipTooBig");
  check("refuses a cut-off ZIP", (await code(() => readZip(testZip([{ name: "a.txt", data: ascii("abc") }], { cut: 5 })))) === "zipDamaged");
  check("refuses a wrong file count", (await code(() => readZip(testZip([{ name: "a.txt", data: ascii("abc") }], { count: 9 })))) === "zipDamaged");
  const read = async (file) => {
    const zip = testZip([{ name: "a.txt", data: ascii(text), ...file }]);
    return code(async () => readEntry(zip, (await readZip(zip))[0], 1e6));
  };
  check("refuses a file that unpacks to more than it says", (await read({ size: 10 })) === "zipDamaged");
  check("refuses a file that unpacks to less than it says", (await read({ size: 5000 })) === "zipDamaged");
  check("refuses a wrong checksum", (await read({ crc: 1 })) === "zipDamaged");
  check("says when a file has a password", (await read({ flags: 0x801 })) === "zipLocked");
  check("says when the compression is unknown", (await read({ method: 12 })) === "zipMethod");
  check("refuses an empty file", (await code(() => readZip(new Blob([])))) === "zipDamaged");
});

const fakeDrawer = () => ({
  shape: (text) => {
    const width = 40 * [...text].length + 8;
    const alpha = new Uint8Array(width * 100);
    for (let y = 10; y < 90; y++) for (let x = 4; x < width - 4; x++) if (y < 30 || y > 70 || x % 40 > 10) alpha[y * width + x] = 255;
    return { alpha, width, height: 100, left: 4, baseline: 80, advance: (width - 8) / 128 };
  },
  emoji: () => ({ rgb: new Uint8Array(72 * 72 * 3).fill(200), alpha: new Uint8Array(72 * 72).fill(255), size: 72 }),
});

await section("WhatsApp chat text shapes", async () => {
  const { clusters, trace, latinCode } = await importModule("tools/whatsapp-chat-pdf/glyphs.js");
  const split = (text) => clusters(text).map((c) => (c.emoji ? `(${c.text})` : c.text)).join("|");
  check("Telugu joins stay whole", split("శ్రీకాకుళం") === "శ్రీ|కా|కు|ళం", split("శ్రీకాకుళం"));
  check("Hindi joins stay whole", split("विद्यार्थी") === "वि|द्या|र्थी", split("विद्यार्थी"));
  check("Arabic words stay whole", split("مرحبا!") === "مرحبا|!", split("مرحبا!"));
  check("emoji families, flags, skin tones and keycaps stay whole", split("👨‍👩‍👧🇮🇳👍🏽1️⃣❤️a") === "(👨‍👩‍👧)|(🇮🇳)|(👍🏽)|(1️⃣)|(❤️)|a", split("👨‍👩‍👧🇮🇳👍🏽1️⃣❤️a"));
  check("plain symbols and digits aren't emoji", split("©™12#") === "©|™|1|2|#", split("©™12#"));
  check("Windows-1252 codes", latinCode("A") === 65 && latinCode("€") === 128 && latinCode("’") === 146 && latinCode("é") === 233 && latinCode("₹") === 0);

  const alpha = new Uint8Array(20 * 20);
  for (let y = 4; y < 16; y++) for (let x = 4; x < 16; x++) if (x < 8 || x > 11 || y < 8 || y > 11) alpha[y * 20 + x] = 255;
  const { path: shape, box } = trace({ alpha, width: 20, height: 20, left: 0, baseline: 20 });
  const area = shape.split("h").map((loop) => {
    const p = [...loop.matchAll(/(-?\d+) (-?\d+) [ml]/g)].map((m) => [Number(m[1]), Number(m[2])]);
    return p.reduce((n, [x, y], i) => n + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0) / 2;
  }).filter(Boolean);
  check("a ring is traced as an outline and a hole turning the other way", area.length === 2 && area[0] * area[1] < 0, area.join());
  check("the traced size matches the drawing", box.join() === "0,0,125,125", box.join());
});

await section("WhatsApp chat PDF", async () => {
  const { buildChatPdf, breakLines, visualOrder, formatDay } = await importModule("tools/whatsapp-chat-pdf/chat-pdf.js");
  const { parseChat } = await importModule("tools/whatsapp-chat-pdf/chat-parser.js");
  const q = await loadWorker("tools/pdf-size-reducer/compress-worker.js", await cachedEngine()).qpdf();
  const messages = parseChat(
    [
      "05/10/2026, 09:31 - Anjali: Good (morning) \\ é €5",
      "05/10/2026, 09:32 - Ravi: శ్రీ శ్రీ నమస్తే 😀 مرحبا",
      "05/10/2026, 09:33 - Ravi: IMG-20261005-WA0003.jpg (file attached)",
      "05/10/2026, 09:34 - Ravi: IMG-20261005-WA0004.jpg (file attached)",
      "05/10/2026, 09:35 - Ravi: PTT-20261005-WA0005.opus (file attached)",
      ...Array.from({ length: 200 }, (_, i) => `${String(6 + Math.floor(i / 20)).padStart(2, "0")}/11/2026, 10:${String(i % 60).padStart(2, "0")} - Anjali: message ${i}`),
    ].join("\n"),
  ).messages;
  const make = (settings = {}) =>
    buildChatPdf({
      title: "Trip 🏖️",
      messages,
      order: "dmy",
      settings: { from: 0, to: 99999999, photos: "normal", page: "a4", ...settings },
      drawer: fakeDrawer(),
      hasFile: (name) => name !== "PTT-20261005-WA0005.opus",
      loadPhoto: async (name) => (name.includes("0003") ? { jpeg: fixture("exif.jpg"), width: 60, height: 40 } : null),
      now: new Date(Date.UTC(2026, 11, 23)),
    });
  const made = await make();
  const bytes = new Uint8Array(await made.blob.arrayBuffer());
  check("counts photos, unreadable photos and files not in the export", made.photos === 1 && made.failed === 1 && made.missing === 1 && made.messages === 205, JSON.stringify(made));
  q.FS.writeFile("/chat.pdf", bytes);
  check("qpdf finds nothing wrong with the PDF", q.callMain(["--check", "/chat.pdf"]) === 0);
  const { json, obj, data } = dumpPdf(q, bytes);
  check("page count", json.pages.length === made.pages && made.pages > 2, String(made.pages));
  const pageText = json.pages.map((p) => p.contents.map(data).join("\n"));
  const plain = (ops) => [...ops.matchAll(/\/(\w+) [\d.]+ Tf|<([0-9A-F]+)> Tj/g)].reduce((s, m) => (m[1] ? { ...s, font: m[1] } : { ...s, out: s.out + (s.font === "F1" || s.font === "F2" ? Buffer.from(m[2], "hex").toString("latin1") : "") + "\n" }), { font: "", out: "" }).out;
  check("Latin text is ordinary text", plain(pageText[0]).includes("Good (morning) \\ \u00e9 \u00805"), plain(pageText[0]).slice(0, 300));
  check("dates are written out", plain(pageText[0]).includes("Monday, 5 October 2026"));
  check("every page is numbered", pageText.every((t, i) => plain(t).includes(`Page ${i + 1} of ${made.pages}`)));
  check("a name is repeated at the top of a new page", plain(pageText[1]).slice(0, 200).includes("Anjali"), plain(pageText[1]).slice(0, 200));
  const maps = Object.keys(json.qpdf[1]).map((k) => data(k.slice(4))).filter((d) => d && d.includes("begincmap")).join("\n");
  const code = (text) => [...Array(text.length).keys()].map((i) => text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0")).join("");
  check("a repeated letter is stored once and can be searched", maps.split(`<${code("శ్రీ")}>`).length === 2);
  check("emoji can be searched", maps.includes(`<${code("😀")}>`));
  check("right-to-left words are stored the way PDF apps expect", maps.includes(`<${code([..."مرحبا"].reverse().join(""))}>`));
  const root = obj(json.qpdf[1].trailer.value["/Root"]);
  check("bookmarks by month", obj(root["/Outlines"])["/Count"] === 2, JSON.stringify(obj(root["/Outlines"])));
  const pinned = buildChatPdf({
    title: "Trip",
    messages: parseChat([...Array.from({ length: 34 }, (_, i) => `05/10/2026, 10:${10 + i} - Ravi: message ${i}`), "05/10/2026, 11:00 - Anjali: IMG-1.jpg (file attached)"].join("\n")).messages,
    order: "dmy",
    settings: { from: 0, to: 99999999, photos: "normal", page: "a4" },
    drawer: fakeDrawer(),
    loadPhoto: async () => ({ jpeg: fixture("exif.jpg"), width: 900, height: 1200 }),
  });
  const last = dumpPdf(q, new Uint8Array(await (await pinned).blob.arrayBuffer()));
  const lastPages = last.json.pages.map((p) => plain(last.data(p.contents[0])));
  check("a name moves to the next page with its photo", lastPages.length === 2 && !lastPages[0].slice(120).includes("Anjali\n") && lastPages[1].split("Anjali\n").length === 2, JSON.stringify(lastPages.map((t) => t.slice(-60))));
  const small = await make({ from: 20261107, to: 20261107, page: "letter", photos: "none" });
  check("the date range is kept to", small.messages === 20 && small.pages === 1 && small.photos === 0);
  check("a range with no messages makes no PDF", (await make({ from: 20270101 })).empty === true);
  check("day names", formatDay(20260301, true) === "Sunday, 1 March 2026" && formatDay(20261223, true) === "Wednesday, 23 December 2026");

  const units = (text) => [...text].map((ch) => ({ font: "F1", code: ch.charCodeAt(0) & 255, width: 0.5, top: 0.7, bottom: -0.2 }));
  const wrapped = breakLines("aa bb cc\n\ndddddddddddd", 10, 30, units).map((l) => l.words.map((w) => String.fromCharCode(...w.units.map((u) => u.code))).join(" "));
  check("wraps at spaces, keeps blank lines and cuts a long word", wrapped.join("/") === "aa bb/cc//dddddd/dddddd", wrapped.join("/"));
  const bidi = (list) => visualOrder(list.map(([id, dir]) => ({ id, dir }))).map((w) => w.id).join("");
  check("a right-to-left line is laid out from the right", bidi([["1", "R"], ["2", "R"], ["3", ""], ["4", "L"], ["5", "L"], ["6", "R"]]) === "645321", bidi([["1", "R"], ["2", "R"], ["3", ""], ["4", "L"], ["5", "L"], ["6", "R"]]));
  check("right-to-left words inside a left-to-right line", bidi([["1", "L"], ["2", "R"], ["3", "R"], ["4", "L"]]) === "1324");
});

await section("WhatsApp chat worker", async () => {
  const replies = [];
  class Canvas {
    constructor(w, h) {
      Object.assign(this, { width: w, height: h });
    }
    getContext() {
      return {
        measureText: (t) => ({ width: 60 * t.length, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 60 * t.length, actualBoundingBoxAscent: 90, actualBoundingBoxDescent: 20 }),
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
        clearRect() {}, fillRect() {}, fillText() {}, drawImage() {}, save() {}, restore() {}, translate() {}, scale() {},
      };
    }
    async convertToBlob() {
      return new Blob([fixture("exif.jpg")], { type: "image/jpeg" });
    }
  }
  globalThis.self = { postMessage: (m) => replies.push(m) };
  globalThis.OffscreenCanvas = Canvas;
  globalThis.createImageBitmap = async (blob) => {
    if (blob.size < 10) throw new Error("not an image");
    return { width: 60, height: 40, close() {} };
  };
  try {
    await importModule("tools/whatsapp-chat-pdf/chat-worker.js");
    let id = 0;
    const ask = async (payload) => {
      await self.onmessage({ data: { id: ++id, today: 20261223, ...payload } });
      return replies.filter((r) => r.id === id && !("progress" in r))[0];
    };
    const file = (blob, name) => Object.assign(new Blob([blob]), { name });
    const chat = "03/04/2026, 10:00 - Ravi: నమస్తే\n03/04/2026, 10:01 - Ravi: IMG-1.jpg (file attached)\n03/04/2026, 10:02 - Anjali: IMG-2.jpg (file attached)\n";
    const zip = file(testZip([{ name: "notes.txt", data: ascii("shopping list, much longer than the chat itself ".repeat(20)) }, { name: "WhatsApp Chat with Ravi.txt", data: Buffer.from(chat) }, { name: "IMG-1.jpg", data: fixture("exif.jpg") }, { name: "img-2.JPG", data: ascii("bad") }]), "export.zip");
    const seen = await ask({ type: "read", files: [zip], key: 1 });
    check("reads a ZIP and finds the chat among other text files", seen.ok && seen.title === "Ravi" && seen.messages === 3 && seen.people === 2 && seen.photos === 2, JSON.stringify(seen));
    check("asks for the date order when the chat doesn't settle it", seen.order === null && seen.example.first === 3 && seen.days.dmy[0] === 20260403 && seen.days.mdy[0] === 20260304);
    const made = await ask({ type: "make", files: [zip], key: 1, settings: { order: "mdy", from: 20260304, to: 20260304, photos: "normal", page: "a4" } });
    check("makes a PDF with the good photo and names the broken one", made.ok && made.photos === 1 && made.failed === 1 && made.blob.size > 1000, JSON.stringify(made));
    check("a ZIP without a chat is refused", (await ask({ type: "read", files: [file(testZip([{ name: "a.jpg", data: ascii("abc") }]), "a.zip")], key: 2 })).error === "noText");
    check("a text file that isn't a chat is refused", (await ask({ type: "read", files: [file("hello\nworld", "a.txt")], key: 3 })).error === "notChat");
    check("a damaged ZIP is refused", (await ask({ type: "read", files: [file(testZip([{ name: "a.txt", data: Buffer.from(chat) }], { cut: 8 }), "a.zip")], key: 4 })).error === "zipDamaged");
    check("a bare TXT works", (await ask({ type: "read", files: [file(chat, "_chat.txt")], key: 5 })).messages === 3);
  } finally {
    delete globalThis.self;
    delete globalThis.OffscreenCanvas;
    delete globalThis.createImageBitmap;
  }
});

await section("Image sniffing", async () => {
  const { sniffImage, capSize, MAX_PIXELS } = await importModule("assets/js/codecs.js");
  check("JPEG", sniffImage(fixture("exif.jpg")).kind === "jpeg");
  check("PNG", sniffImage(fixture("exif.png")).kind === "png");
  check("WebP", sniffImage(fixture("exif.webp")).kind === "webp");
  check("GIF", sniffImage(ascii("GIF89a\0\0\0\0\0\0")).kind === "gif");
  check("HEIC", sniffImage(ascii("\0\0\0\x18ftypheic\0\0\0\0mif1heic")).kind === "heic");
  check("AVIF before HEIC brands", sniffImage(ascii("\0\0\0\x1cftypmif1\0\0\0\0avifmiaf")).kind === "avif");
  check("unknown", sniffImage(ascii("hello world, not an image")).kind === null);
  const big = capSize(8000, 6000);
  check("capSize keeps small images", !capSize(4000, 3000).capped);
  check("capSize scales large images under the limit", big.capped && big.width * big.height <= MAX_PIXELS);
});

await section("QR code maker", async () => {
  const { encodeQr, qrSvg, qrPixels } = await importModule("tools/qr-code/qr-encode.js");
  const { linkText, wifiText, upiText, upiAmount, fileStem, describe, showHidden } = await importModule("tools/qr-code/qr-content.js");

  const known = [
    ["https://example.com/menu?table=12", "M", 3, 3, "M", "499af7ea62b755e9"],
    ["0123456789012345", "H", 0, 1, "H", "a69a1ed8d6f3dce4"],
    ["HTTPS://EXAMPLE.COM/A-1", "Q", 7, 2, "Q", "f6607c36464fd02c"],
    ["నమస్తే 👋 ".repeat(30), "M", 2, 22, "M", "603b8c567b18f358"],
    ["x".repeat(2953), "L", 2, 40, "L", "28b307e2bd81e3ef"],
  ];
  for (const [text, level, mask, version, kept, hash] of known) {
    const qr = encodeQr(text, level, mask);
    const got = createHash("sha256").update(qr.grid).digest("hex").slice(0, 16);
    check(`QR version ${version}-${kept} matches qrcode-generator square for square`, qr.version === version && qr.level === kept && got === hash, `${qr.version}-${qr.level} ${got}`);
  }
  check("spare room raises the protection level", encodeQr("HELLO", "M").level === "H" && encodeQr("HELLO", "M").version === 1);
  let tooLong = null;
  try {
    encodeQr("x".repeat(2954), "L");
  } catch (err) {
    tooLong = err;
  }
  check("text over the QR limit is refused", tooLong instanceof RangeError);

  const qr = encodeQr("https://example.com", "Q");
  const drawn = new Uint8Array(qr.size * qr.size);
  for (const [, x, y, w] of qrSvg(qr).matchAll(/M(\d+) (\d+)h(\d+)v1/g)) drawn.fill(1, (y - 4) * qr.size + (x - 4), (y - 4) * qr.size + (x - 4) + Number(w));
  check("the SVG draws the same squares as the code", Buffer.compare(Buffer.from(drawn), Buffer.from(qr.grid)) === 0);
  const image = qrPixels(qr, 1000);
  check("the PNG uses whole pixels per square and is never smaller than asked", image.width >= 1000 && image.width === image.scale * (qr.size + 8));

  const link = (text) => linkText(text).text;
  check("a bare address gets https://", link(" example.com/a ") === "https://example.com/a" && link("localhost:8000") === "https://localhost:8000");
  check("complete addresses are left alone", ["http://a.in", "upi://pay?pa=a@b", "mailto:a@b.in", "tel:112"].every((t) => link(t) === t));
  check("broken links are refused", ["", "two words.com", "https://", "http://."].every((t) => linkText(t).error));
  const wifi = wifiText({ name: 'My;Home:"5G"', password: "a\\b;c,d", security: "WPA", hidden: true });
  const wifiRead = describe(wifi.text);
  check("Wi-Fi details with special characters survive", wifiRead.password === "a\\b;c,d" && wifiRead.rows[0][1] === 'My;Home:"5G"' && wifiRead.rows.some(([k]) => k === "Hidden"), wifi.text);
  check("an open network has no password in its code", wifiText({ name: "Cafe", password: "left over", security: "nopass" }).text === "WIFI:T:nopass;S:Cafe;;");
  check("missing or oversized Wi-Fi details are refused", wifiText({ name: "", password: "12345678", security: "WPA" }).error && wifiText({ name: "A", password: "", security: "WPA" }).error && wifiText({ name: "తెలుగు వైఫై ఇల్లు", password: "12345678", security: "WPA" }).error);
  check("download names are safe", fileStem("link", "https://www.example.com/a/b") === "example.com" && fileStem("link", "tel:112") === "link" && fileStem("wifi", wifi.text) === "wifi");

  const site = (text) => describe(text).rows[0][1];
  check("a link with a fake site before the @ shows the real one", site("https://mybank.com@evil.example/login") === "evil.example" && describe("https://mybank.com@evil.example/login").flags.length === 1);
  check("look-alike letters are shown in plain form", site("https://\u0430pple.com") === "xn--pple-43d.com" && describe("https://\u0430pple.com").flags.length === 1);
  check("number addresses, short links and http are flagged", ["https://192.168.1.5/a", "https://bit.ly/abc", "http://example.com"].every((t) => describe(t).flags.length === 1));
  check("an ordinary link has no warning", describe("https://example.com/a?b=c@d").flags.length === 0);
  check("only web links can be opened", ["javascript:alert(1)", "data:text/html,hi", "upi://pay?pa=a@b", "tel:112", "hello"].every((t) => !describe(t).href));
  check("invisible characters are shown", showHidden("a\u202eb\u0000\n") === "a[U+202E]b[U+0000]\n");
  const upi = describe("upi://pay?pa=shop@bank&pn=My%20Shop&am=250");
  check("a UPI code shows who is paid and how much", upi.rows.map((r) => r[1]).join() === "shop@bank,My Shop,₹250" && upi.flags.length === 1);
  check("UPI amounts read with Indian commas, odd ones as written", describe("upi://pay?pa=a@b&pn=A&am=150000.50").rows[2][1] === "₹1,50,000.50" && describe("upi://pay?pa=a@b&pn=A&am=-5").rows[2][1] === "-5");
  check("scanned UPI amounts normalize leading zeros, single decimals, non-INR cu, missing ? and #fragments", describe("upi://pay?pa=a@b&pn=A&am=0100").rows[2][1] === "₹100" && describe("upi://pay?pa=a@b&pn=A&am=250.5").rows[2][1] === "₹250.50" && describe("upi://pay?pa=a@b&pn=A&am=250.0").rows[2][1] === "₹250" && describe("upi://pay?pa=a@b&pn=A&am=25&cu=USD").rows[2][1] === "USD 25" && describe("upi://pay&pa=a@b").rows.length === 0 && describe("upi://pay?pa=a@b&pn=Shop#frag").rows[1][1] === "Shop");
  const made = upiText({ id: " shop.1@okaxis ", name: "  Ravi   & Sons ", amount: "₹1,499.5", note: "Rent #3" });
  check("a UPI code keeps the ID as typed, encodes the rest and fixes paise", made.text === "upi://pay?pa=shop.1@okaxis&pn=Ravi%20%26%20Sons&am=1499.50&cu=INR&tn=Rent%20%233", made.text);
  check("what a made UPI code holds reads back the same", describe(made.text).rows.map((r) => r[1]).join("|") === "shop.1@okaxis|Ravi & Sons|₹1,499.50|Rent #3");
  check("invisible characters are left out of a UPI name and note", upiText({ id: "a@ybl", name: "\u200eAsha\u202e", amount: "", note: "\u200bRent" }).text === "upi://pay?pa=a@ybl&pn=Asha&cu=INR&tn=Rent");
  check("zero-width marks are stripped from a UPI ID, bidi overrides are refused", upiText({ id: "\u200e9876543210@ybl", name: "Asha", amount: "", note: "" }).text === "upi://pay?pa=9876543210@ybl&pn=Asha&cu=INR" && Boolean(upiText({ id: "\u202e9876543210@ybl", name: "Asha", amount: "", note: "" }).error));
  check("joiners that Indian scripts need are kept in a UPI name", describe(upiText({ id: "a@ybl", name: "క్\u200cష", amount: "", note: "" }).text).rows[1][1] === "క్\u200cష");
  check("a UPI code without an amount leaves it to the payer", upiText({ id: "9876543210@ybl", name: "Asha", amount: " ", note: "" }).text === "upi://pay?pa=9876543210@ybl&pn=Asha&cu=INR");
  check("a UPI name in Telugu survives", describe(upiText({ id: "a@ybl", name: "రవి", amount: "", note: "" }).text).rows[1][1] === "రవి");
  check("amounts are written with two decimals", ["250", "Rs. 250", "INR 250", "1,00,000", "100,000", "1,234,567.89", ".5", "007.10", "12.", "\u200e500"].map((t) => upiAmount(t).value).join() === "250.00,250.00,250.00,100000.00,100000.00,1234567.89,0.50,7.10,12.00,500.00");
  check("wrong amounts are refused", ["₹", "Rs.", "Rs", "INR", ",", ",250", "250,", "250,00", "14,50", "12.3,4", "250 50", "2₹50", "0", "0.00", "-5", "1.234", "12a", "1e5", "1234567890"].every((t) => upiAmount(t).error) && /too large/i.test(upiAmount("1234567890").error) && /dot/i.test(upiAmount("250,00").error));
  check("wrong UPI IDs, missing names and long notes are refused", ["", "9876543210", "a b@ybl", "a@", "@ybl", "a@b", "a@1bank", "a@ok.axis", "ravi.@okaxis", "ravi-@okaxis", "ravi_@okaxis", "ravi..1@okaxis", "a".repeat(252) + "@okaxis"].every((id) => upiText({ id, name: "A", amount: "", note: "" }).error) && upiText({ id: "a@ybl", name: " ", amount: "", note: "" }).error && upiText({ id: "a@ybl", name: "A", amount: "", note: "x".repeat(51) }).error);
  check("a UPI amount over ₹1,00,000 is flagged, not refused", /1,00,000/.test(upiText({ id: "a@ybl", name: "A", amount: "150000", note: "" }).note) && !/1,00,000/.test(upiText({ id: "a@ybl", name: "A", amount: "100000", note: "" }).note));
  check("UPI download names are plain", fileStem("upi", made.text) === "upi");

  const app = read("tools/qr-code/app.js");
  check("scanned text never goes in as HTML and nothing opens by itself", !/innerHTML|insertAdjacentHTML|window\.open|location\s*[.=]/.test(app));
});

await section("QR code reader", async () => {
  const { encodeQr, qrPixels } = await importModule("tools/qr-code/qr-encode.js");
  const worker = read("tools/qr-code/qr-worker.js");
  const base = (/ZXING = "([^"]+)"/.exec(worker) || [])[1];
  const dir = path.join(os.tmpdir(), "quick-utility-tools-check", `zxing-wasm-${(/@([^/]+)\//.exec(base) || [])[1]}`);
  const files = ["share.js", "reader/index.js", "reader/zxing_reader.wasm"];
  const remote = { "share.js": "es/share.js", "reader/index.js": "es/reader/index.js", "reader/zxing_reader.wasm": "reader/zxing_reader.wasm" };
  if (offline && files.some((file) => !fs.existsSync(path.join(dir, file)))) {
    console.log("  skipped: the reader is not cached; run once without --offline");
    return;
  }
  fs.mkdirSync(path.join(dir, "reader"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  for (const file of files) {
    const local = path.join(dir, file);
    if (fs.existsSync(local)) continue;
    const res = await fetch(base + remote[file]);
    if (!res.ok) throw new Error(`download failed: ${base + remote[file]} (${res.status})`);
    fs.writeFileSync(local + ".part", Buffer.from(await res.arrayBuffer()));
    fs.renameSync(local + ".part", local);
  }
  const zxing = await import(pathToFileURL(path.join(dir, "reader", "index.js")).href);
  await zxing.prepareZXingModule({ overrides: { wasmBinary: fs.readFileSync(path.join(dir, "reader", "zxing_reader.wasm")) }, fireImmediately: true });
  const options = new Function(`return ${(/OPTIONS = (\{[^}]+\})/.exec(worker) || [])[1]}`)();
  const readBack = async (image) => (await zxing.readBarcodes({ data: image.rgba, width: image.width, height: image.height }, options)).map((r) => r.text);
  const alphabet = "abcdefghijklmnopqrstuvwxyz ABC 0123456789 -_/?&=;:\\\"' తెలుగు हिन्दी é 👋 \n";
  const letters = [...alphabet];
  const text = (length) => Array.from({ length }, (_, i) => letters[(i * 7 + length) % letters.length]).join("");
  const versions = new Set();
  const wrong = [];
  for (const level of ["M", "Q", "H"]) {
    for (let length = 1; length < 1400; length = Math.ceil(length * 1.35) + 1) {
      let qr;
      try {
        qr = encodeQr(text(length), level);
      } catch {
        break;
      }
      versions.add(qr.version);
      const got = await readBack(qrPixels(qr, 500));
      if (got.length !== 1 || got[0] !== text(length)) wrong.push(`${level} ${length}`);
    }
  }
  for (const sample of ["7", "00123", "31415926535", "A", "AB-1", "WIFI:T:WPA;S:Home;P:12345678;;", "upi://pay?pa=shop.1@okaxis&pn=Ravi%20%26%20Sons&am=1499.50&cu=INR&tn=Rent%20%233", "a\u0001b", "ÀÉ"]) {
    const got = await readBack(qrPixels(encodeQr(sample), 300));
    if (got[0] !== sample) wrong.push(sample);
  }
  check(`the pinned reader reads back every code (${versions.size} sizes)`, !wrong.length && versions.size > 15, wrong.join(", "));

  const one = qrPixels(encodeQr("first"), 200);
  const two = qrPixels(encodeQr("second"), 200);
  const both = { width: one.width + two.width, height: Math.max(one.height, two.height) };
  both.rgba = new Uint8ClampedArray(both.width * both.height * 4).fill(255);
  for (const [part, left] of [[one, 0], [two, one.width]]) {
    for (let y = 0; y < part.height; y++) both.rgba.set(part.rgba.subarray(y * part.width * 4, (y + 1) * part.width * 4), (y * both.width + left) * 4);
  }
  check("two codes in one picture are both found", (await readBack(both)).sort().join() === "first,second");
  const light = { ...one, rgba: one.rgba.map((v, i) => (i % 4 === 3 ? 255 : 255 - v)) };
  check("a white-on-black code is read", (await readBack(light))[0] === "first");
  check("a picture without a code finds nothing", (await readBack({ width: 300, height: 300, rgba: new Uint8ClampedArray(360000).fill(255) })).length === 0);
});

await section("Image metadata", async () => {
  const { readMetadata, stripMetadata } = await importModule("assets/js/image-metadata.js");
  for (const name of ["exif.jpg", "exif.png", "exif.webp"]) {
    const bytes = fixture(name);
    const meta = readMetadata(bytes);
    const labels = meta.ok ? meta.groups.map((g) => g.id) : [];
    check(`${name} is read`, meta.ok, meta.error);
    check(`${name} shows EXIF and GPS`, labels.includes("exif") && labels.includes("gps"), labels.join(","));
    check(`${name} orientation`, meta.orientation === 6);
    const kept = stripMetadata(bytes, { keepOrientation: true });
    const keptMeta = readMetadata(kept.bytes);
    check(`${name} strip keeps only orientation`, kept.changed && keptMeta.orientation === 6 && !keptMeta.groups.some((g) => g.id === "gps"));
    const dropped = stripMetadata(bytes, { keepOrientation: false });
    const droppedMeta = readMetadata(dropped.bytes);
    check(`${name} strip removes everything`, droppedMeta.ok && droppedMeta.groups.length === 0 && droppedMeta.orientation === 1);
    check(`${name} strip of a clean file changes nothing`, stripMetadata(dropped.bytes, { keepOrientation: false }).changed === false);
  }
});

await section("Bank Statement to Excel", async () => {
  const S = await importModule("tools/bank-statement/statement.js");
  const { buildCsv, buildXlsx } = await importModule("tools/bank-statement/sheet.js");
  const B = await importModule("tests/bank-statements.mjs");
  const parse = (made) => S.parseStatement(B.toPages(made.doc, S.pageWords));
  const paise = (n) => Math.round(n * 100);
  const same = (acc, rows) => acc.rows.length === rows.length && rows.every((r, i) => {
    const g = acc.rows[i];
    return g.date === r.date && (g.debit || 0) === paise(r.debit) && (g.credit || 0) === paise(r.credit) && (g.balance === null || g.balance === paise(r.balance));
  });
  const layouts = [
    ["SBI", "sbi", B.sbi(), "ok"],
    ["HDFC", "hdfc", B.hdfc(), "ok"],
    ["ICICI detailed", "icici", B.iciciDetailed(), "partial"],
    ["ICICI monthly, deposits first", "icici", B.iciciMonthly(), "ok"],
    ["Axis, text above the row", "axis", B.axis(), "ok"],
    ["Kotak", "kotak", B.kotak(), "ok"],
    ["Kotak, newest first", "kotak", B.kotak({ newest: true }), "ok"],
    ["Kotak, one Dr/Cr column", "kotak", B.kotak({ single: true }), "ok"],
    ["PNB branch, narration last", "pnb", B.pnbBranch(), "partial"],
    ["PNB branch, overdrawn", "pnb", B.pnbBranch({ data: B.sampleRows(30, { opening: -300000 }) }), "partial"],
    ["PNB online, newest first", "pnb", B.pnbOnline(), "partial"],
  ];
  for (const [name, bank, made, status] of layouts) {
    const r = parse(made);
    const acc = r.accounts[0];
    check(`${name}: bank and layout are recognised`, r.ok && r.bank?.id === bank && r.known && r.accounts.length === 1, JSON.stringify([r.reason, r.bank?.id, r.known]));
    if (!acc) continue;
    check(`${name}: every row, date and figure`, same(acc, made.data.rows), `${acc.rows.length} of ${made.data.rows.length}`);
    check(`${name}: result is ${status}`, acc.status === status && acc.bad === 0 && acc.checked === acc.rows.length - (status === "partial" ? 1 : 0), `${acc.status} ${acc.checked}`);
    const last = made.data.rows.findIndex((v) => v.lines.length > 1);
    const want = bank === "hdfc" ? `UPI-${made.data.rows[last].who}-SAMPLE${last}@OKBANK-TEST0000001-${made.data.rows[last].ref}-PAYMENT FOR ORDER ${last}` : name === "ICICI detailed" ? "UPI/" : made.data.rows[last].lines.slice(0, 2).join(" ");
    check(`${name}: wrapped description is joined`, acc.rows[last].description.includes(want), acc.rows[last].description);
  }

  const edit = (index, kind, to) => B.sbi({ tamper: (s, i, k) => (i === index && k === kind ? to : s) });
  const flagged = (made) => parse(made).accounts[0];
  const amount = B.sampleRows(40).rows[9];
  let acc = flagged(edit(9, "debit", B.money(amount.debit + 9)));
  check("a wrong amount flags that row only", acc.status === "bad" && acc.bad === 1 && acc.rows[9].state === "bad" && acc.rows[9].debit === paise(amount.debit + 9) && acc.rows[9].off === 900, acc.rows[9].note);
  acc = flagged(edit(9, "balance", "1.00"));
  check("a wrong balance flags the row and the next one", acc.bad === 2 && acc.rows[9].state === "bad" && acc.rows[10].state === "bad");
  acc = flagged(edit(9, "debit", ""));
  check("a missing amount is flagged and left blank", acc.rows[9].state === "bad" && acc.rows[9].debit === null && acc.rows[9].credit === null);
  acc = flagged(edit(9, "balance", "12,34.5"));
  check("a figure that can't be read is flagged", acc.rows[9].state === "bad" && acc.rows[9].balance === null);
  acc = flagged(B.hdfc({ skip: 20 }));
  check("a missing row is caught by the balance, totals and counts", acc.rows[20].state === "bad" && acc.problems.length === 2, acc.problems.join(" "));
  acc = flagged(B.hdfc({ skip: 69 }));
  check("a missing last row is caught by the closing balance", acc.bad === 0 && acc.status === "bad" && acc.problems.some((p) => p.includes("closing balance")));

  const mirrored = B.sbi({ count: 20 });
  for (const p of mirrored.doc.pages) for (const item of p.items) item.str = { Debit: "Credit", Credit: "Debit" }[item.str] || item.str;
  acc = flagged(mirrored);
  check("debits under a Credit heading are flagged, not swapped", acc.bad === 20 && acc.rows[0].credit === paise(mirrored.data.rows[0].debit) && acc.notes.some((n) => n.includes("opposite way")));

  const two = B.sbi({ count: 12 });
  const second = B.sbi({ account: "00000099988877766", data: B.sampleRows(9, { opening: 900, start: "2026-05-01" }), doc: two.doc });
  const both = parse(two);
  check("two accounts are kept apart", both.accounts.length === 2 && both.accounts.every((a) => a.status === "ok") && same(both.accounts[0], two.data.rows) && same(both.accounts[1], second.data.rows)
    && both.accounts.every((a) => a.rows.every((r, i) => r.description.endsWith(two.data.rows[i].lines.join(" ")))));
  check("accounts are named by their last digits", S.accountName(both.accounts[1]) === "Account ending 7766");

  const holed = B.sbi({ count: 60 });
  holed.doc.pages[1].items = [];
  const gap = parse(holed);
  check("a page without text is reported and its gap is flagged", gap.emptyPages.join() === "2" && gap.accounts[0].bad === 1 && S.statementNotes(gap)[0].text.includes("Page 2"));
  check("a scan is reported as a scan", S.parseStatement([{ width: 595, height: 842, words: [] }]).reason === "scan");
  const letter = { pages: [{ width: 595, height: 842, items: [{ str: "Thank you for your letter about the date, the credit and the balance of it.", x: 50, y: 80, width: 300, size: 9 }] }] };
  check("a PDF without a transaction table is refused", S.parseStatement(B.toPages(letter, S.pageWords)).reason === "layout");

  const plain = parse(B.plainAmount({ marks: true }));
  check("an unknown bank is read from its headings, with a note", !plain.known && same(plain.accounts[0], B.sampleRows(20).rows) && S.statementNotes(plain).some((n) => n.tone === "warn"));
  acc = flagged(B.plainAmount());
  check("amounts without Dr or Cr follow the balance, except a first row that can't be known", acc.rows[0].state === "bad" && acc.rows[0].debit === null && acc.checked === 19 && acc.notes.length === 1);
  acc = flagged(B.plainAmount({ marks: true, balance: false }));
  check("a statement without balances says nothing was checked", acc.status === "unchecked" && acc.checked === 0 && S.verdict(acc).tone === "warn");

  check("dates in every form", ["1 Apr 2026", "01/04/26", "01-04-2026", "01.04.2026", "2026-04-01", "01-APR-2026", "1st April 2026", "Apr 1, 2026", "01Apr2026"].every((d) => S.parseDate(d)?.iso === "2026-04-01"));
  check("impossible dates are refused", ["31/02/2026", "00/01/2026", "12/13/2026", "45 Apr 2026"].every((d) => S.parseDate(d) === null));
  const figure = (s) => S.parseMoney(s)?.paise;
  check("figures", figure("1,25,000.50") === 12500050 && figure("104,936.83") === 10493683 && figure(".00") === 0 && figure("-500.00") === -50000 && figure("(500.00)") === -50000 && figure("500.00-") === -50000 && figure("₹1,000.00") === 100000);
  check("Dr and Cr marks", S.parseMoney("5,000.00Cr").mark === "cr" && S.parseMoney("5,000.00 (Dr)").mark === "dr" && S.parseMoney("5,000.00 Dr.").mark === "dr");
  check("broken comma groups are refused", ["12,34.50", "1,23,45.00", "1,,000.00", "12.345"].every((s) => S.parseMoney(s) === null));
  check("rupee grouping", S.rupees(12345678950) === "12,34,56,789.50" && S.rupees(-99999) === "-999.99" && S.rupees(5) === "0.05");

  const tricky = B.sampleRows(6);
  tricky.rows.forEach((r, i) => { r.lines = [["=SUM(A1:A9)", "+91 TEST", "-CASHBACK", "@HANDLE", 'A "QUOTED", <b>&amp;</b>', "PLAIN"][i]]; });
  const risky = parse(B.kotak({ data: tricky }));
  const zip = Buffer.from(await buildXlsx(risky, "made up.pdf").arrayBuffer());
  const part = (name) => {
    const at = zip.indexOf(name);
    const size = zip.readUInt32LE(at - 30 + 22);
    return zip.subarray(at + name.length, at + name.length + size).toString("utf8");
  };
  const sheet = part("xl/worksheets/sheet1.xml");
  check("Excel: descriptions are text, never formulas", !/<f[ >]/.test(sheet) && tricky.rows.slice(0, 4).every((r) => sheet.includes(`s="4" t="inlineStr"><is><t xml:space="preserve">${r.lines[0]}</t>`)));
  check("Excel: markup in a description is escaped", sheet.includes("A &quot;QUOTED&quot;, &lt;b&gt;&amp;amp;&lt;/b&gt;"));
  check("Excel: dates and amounts are numbers", sheet.includes('<c r="A2" s="2"><v>46113</v></c>') && sheet.includes(`<v>${tricky.rows[0].debit.toFixed(2)}</v>`));
  check("Excel: a Summary sheet comes last", /name="Transactions".*name="Summary"/.test(part("xl/workbook.xml")));
  const csv = await buildCsv(risky).text();
  check("CSV: descriptions that look like formulas are neutralised", ["'=SUM(A1:A9)", "'+91 TEST", "'-CASHBACK", "'@HANDLE", '"A ""QUOTED"", <b>&amp;</b>"'].every((s) => csv.includes(`,${s},`)), csv);
  check("CSV: dates and figures are plain", csv.includes(`2026-04-01,'=SUM(A1:A9),`) && csv.includes(`,${tricky.rows[0].debit.toFixed(2)},`));
});

async function cachedEngine() {
  const base = (/QPDF_BASE = "([^"]+)"/.exec(read("assets/js/qpdf.js")) || [])[1];
  const version = (/qpdf-wasm@([^/]+)\//.exec(base) || [])[1];
  const dir = path.join(os.tmpdir(), "quick-utility-tools-check", `qpdf-wasm-${version}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const file of ["qpdf.js", "qpdf.wasm"]) {
    const local = path.join(dir, file);
    if (fs.existsSync(local)) continue;
    if (offline) throw new Error(`${local} is not cached; run once without --offline`);
    const res = await fetch(base + file);
    if (!res.ok) throw new Error(`download failed: ${base + file} (${res.status})`);
    fs.writeFileSync(local + ".part", Buffer.from(await res.arrayBuffer()));
    fs.renameSync(local + ".part", local);
  }
  return { base, dir };
}

function loadWorker(rel, engine) {
  const file = path.join(ROOT, rel);
  const local = (url) => (url.startsWith(engine.base) ? path.join(engine.dir, url.slice(engine.base.length)) : fileURLToPath(url));
  const pending = new Map();
  const ctx = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    TextDecoder,
    TextEncoder,
    URL,
    WebAssembly,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    location: { href: pathToFileURL(file).href },
    Blob: globalThis.Blob,
    CompressionStream: globalThis.CompressionStream,
    DecompressionStream: globalThis.DecompressionStream,
    Response: globalThis.Response,
    fetch: async (url) => new Response(fs.readFileSync(local(String(url))), { headers: { "content-type": "application/wasm" } }),
    importScripts: (...urls) => {
      for (const url of urls) {
        const target = local(new URL(url, pathToFileURL(file)).href);
        vm.runInContext(fs.readFileSync(target, "utf8"), ctx, { filename: target });
      }
    },
    postMessage: (msg) => {
      if ("progress" in msg) return;
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    },
  };
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(file, "utf8"), ctx, { filename: file });
  let nextId = 0;
  const run = (payload) =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      ctx.self.onmessage({ data: { ...payload, id } });
    });
  return { run, qpdf: () => ctx.loadQpdf(), ctx };
}

const buf = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

function inspectPdf(q, bytes, password = "") {
  try {
    q.FS.mkdir("/t");
  } catch {}
  q.FS.writeFile("/t/in.pdf", bytes);
  const pw = password ? ["--password=" + password] : [];
  const code = q.callMain([...pw, "--json=2", "--json-key=encrypt", "--json-key=pages", "--json-key=qpdf", "--json-stream-data=none", "/t/in.pdf", "/t/out.json"]);
  if (code !== 0 && code !== 3) return null;
  const json = JSON.parse(new TextDecoder().decode(q.FS.readFile("/t/out.json")));
  const objects = json.qpdf[1];
  const info = objects[`obj:${objects.trailer.value["/Info"]}`]?.value || {};
  return {
    encrypted: json.encrypt.encrypted,
    capabilities: json.encrypt.capabilities,
    pages: json.pages.map((p) => objects[`obj:${p.object}`].value),
    info,
  };
}

function dumpPdf(q, bytes) {
  try {
    q.FS.mkdir("/t");
  } catch {}
  q.FS.writeFile("/t/dump.pdf", bytes);
  q.callMain(["--json=2", "--json-key=pages", "--json-key=qpdf", "--json-stream-data=inline", "--decode-level=generalized", "/t/dump.pdf", "/t/dump.json"]);
  const json = JSON.parse(new TextDecoder().decode(q.FS.readFile("/t/dump.json")));
  const entry = (ref) => json.qpdf[1][`obj:${ref}`];
  return {
    json,
    obj: (ref) => entry(ref)?.value || entry(ref)?.stream?.dict,
    data: (ref) => {
      const d = entry(ref)?.stream?.data;
      return d === undefined ? undefined : Buffer.from(d, "base64").toString("latin1");
    },
  };
}

async function samplePdf(filter = "/DCTDecode") {
  const { createPdf } = await importModule("assets/js/pdf-writer.js");
  const pdf = createPdf();
  const catalogId = pdf.reserve();
  const pagesId = pdf.reserve();
  const infoId = pdf.reserve();
  const imageId = pdf.reserve();
  const pageIds = [];
  pdf.object(imageId, `/Type /XObject /Subtype /Image /Width 40 /Height 30 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${filter}`, fixture("exif.jpg"));
  for (let i = 0; i < 3; i++) {
    const contentId = pdf.reserve();
    const pageId = pdf.reserve();
    const draw = i === 0 ? "q 300 0 0 225 50 400 cm /Im0 Do Q" : `q 0 0 1 rg 50 50 ${100 * (i + 1)} 100 re f Q`;
    pdf.object(contentId, "", new TextEncoder().encode(draw));
    const resources = i === 0 ? `<< /XObject << /Im0 ${imageId} 0 R >> >>` : "<< >>";
    pdf.object(pageId, `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  pdf.object(pagesId, `<< /Type /Pages /Count 3 /Kids [${pageIds.map((p) => p + " 0 R").join(" ")}] >>`);
  pdf.object(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  pdf.object(infoId, "<< /Producer (Quick Utility Tools) /Title (Sample) /Author (Tester) >>");
  return new Uint8Array(await pdf.finish(catalogId, infoId).arrayBuffer());
}

async function longPdf(count) {
  const { createPdf } = await importModule("assets/js/pdf-writer.js");
  const pdf = createPdf();
  const catalogId = pdf.reserve();
  const pagesId = pdf.reserve();
  const infoId = pdf.reserve();
  const pageIds = [];
  for (let i = 0; i < count; i++) {
    const contentId = pdf.reserve();
    const pageId = pdf.reserve();
    pdf.object(contentId, "", new TextEncoder().encode(`q 0 0 1 rg 50 50 ${10 + i} 100 re f Q`));
    pdf.object(pageId, `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  pdf.object(pagesId, `<< /Type /Pages /Count ${count} /Kids [${pageIds.map((p) => p + " 0 R").join(" ")}] >>`);
  pdf.object(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  pdf.object(infoId, "<< /Producer (Quick Utility Tools) >>");
  return new Uint8Array(await pdf.finish(catalogId, infoId).arrayBuffer());
}

async function formPdf({ page = "", acro = "", extra = null, bare = false } = {}) {
  const { createPdf } = await importModule("assets/js/pdf-writer.js");
  const pdf = createPdf();
  const ids = Object.fromEntries(["catalog", "pages", "page", "content", "font", "acro", "info", "on", "off", "name", "code", "notes", "agree", "bare", "group", "red", "blue", "state", "langs", "total", "fixed", "locked"].map((k) => [k, pdf.reserve()]));
  const text = (s) => new TextEncoder().encode(s);
  const widget = (id, rect, body) => pdf.object(id, `<< /Type /Annot /Subtype /Widget /F 4 /Rect [${rect}] ${body.includes("/DA") ? "" : "/DA (/Helv 11 Tf 0 g)"} ${body} >>`);
  const look = "/Type /XObject /Subtype /Form /BBox [0 0 14 14]";
  pdf.object(ids.on, look, text("0 0 14 14 re f"));
  pdf.object(ids.off, look, text("0 0 14 14 re S"));
  pdf.object(ids.fixed, "/Type /XObject /Subtype /Form /BBox [0 0 100 20]", text("0 0 100 20 re S"));
  pdf.object(ids.font, "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>");
  widget(ids.name, "50 700 250 720", "/FT /Tx /T (name) /TU (Full name) /Ff 2 /DA (/Tb 12 Tf 1 0 0 rg)");
  widget(ids.code, "50 660 170 680", "/FT /Tx /T (code) /Ff 16777216 /MaxLen 6 /MK << /BC [0] >>");
  widget(ids.notes, "50 560 250 640", "/FT /Tx /T (notes) /Ff 4096 /V (first\\rsecond)");
  widget(ids.agree, "50 520 64 534", `/FT /Btn /T (agree) /AS /Off /AP << /N << /Ja#20so ${ids.on} 0 R /Off ${ids.off} 0 R >> >>`);
  widget(ids.bare, "90 520 104 534", "/FT /Btn /T (bare) /AS /Off /MK << /BC [0] /CA (8) >> /AP << /N << /Yes << >> >> >>");
  pdf.object(ids.group, `<< /FT /Btn /Ff 49152 /T (color) /Kids [${ids.red} 0 R ${ids.blue} 0 R] >>`);
  widget(ids.red, "50 480 64 494", `/Parent ${ids.group} 0 R /AS /Off /AP << /N << /R ${ids.on} 0 R >> >>`);
  widget(ids.blue, "90 480 104 494", `/Parent ${ids.group} 0 R /AS /Off /AP << /N << /B ${ids.on} 0 R >> >>`);
  widget(ids.state, "50 440 200 460", "/FT /Ch /T (state) /Ff 131072 /Opt [[(AP) (Andhra Pradesh)] [(TS) (Telangana)]]");
  widget(ids.langs, "50 360 200 420", "/FT /Ch /T (langs) /Ff 2097152 /Opt [(Telugu) (Hindi) (Tamil)]");
  widget(ids.total, "50 320 150 340", "/FT /Tx /T (total) /Ff 1 /AA << /C << /S /JavaScript /JS (1) >> >> /MK << /R 90 >>");
  widget(ids.locked, "50 280 150 300", `/FT /Tx /T (ref) /Ff 1 /V (REF) /AP << /N ${ids.fixed} 0 R >>`);
  const kids = bare ? "" : [ids.name, ids.code, ids.notes, ids.agree, ids.bare, ids.group, ids.state, ids.langs, ids.total, ids.locked].map((n) => `${n} 0 R`).join(" ");
  const annots = bare ? "" : [ids.name, ids.code, ids.notes, ids.agree, ids.bare, ids.red, ids.blue, ids.state, ids.langs, ids.total, ids.locked].map((n) => `${n} 0 R`).join(" ");
  const more = extra ? extra(pdf, widget) : { fields: "", annots: "" };
  pdf.object(ids.content, "", text("q 0.5 0 0 0.5 0 0 cm (q ) Tj 10 10 50 50 re f"));
  pdf.object(ids.page, `<< /Type /Page /Parent ${ids.pages} 0 R /Contents ${ids.content} 0 R /Annots [${annots} ${more.annots}] ${page} >>`);
  pdf.object(ids.pages, `<< /Type /Pages /Count 1 /Kids [${ids.page} 0 R] /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${ids.font} 0 R >> >> >>`);
  pdf.object(ids.acro, `<< /Fields [${kids} ${more.fields}] /DR << /Font << /Tb ${ids.font} 0 R >> >> ${acro} >>`);
  pdf.object(ids.catalog, `<< /Type /Catalog /Pages ${ids.pages} 0 R /AcroForm ${ids.acro} 0 R >>`);
  pdf.object(ids.info, "<< /Producer (Quick Utility Tools) >>");
  return new Uint8Array(await pdf.finish(ids.catalog, ids.info).arrayBuffer());
}

function packedPdf(objects, groups, trailer) {
  let out = "%PDF-1.5\n";
  const rows = [[0, 0, 65535]];
  groups.forEach((ids, group) => {
    const stream = objects.length + 1 + group;
    let head = "";
    let body = "";
    ids.forEach((id, i) => {
      head += `${id} ${body.length} `;
      body += objects[id - 1] + "\n";
      rows[id] = [2, stream, i];
    });
    rows[stream] = [1, out.length, 0];
    out += `${stream} 0 obj\n<< /Type /ObjStm /N ${ids.length} /First ${head.length} /Length ${head.length + body.length} >>\nstream\n${head}${body}\nendstream\nendobj\n`;
  });
  const start = out.length;
  rows.push([1, start, 0]);
  const table = rows.map(([type, a, b]) => [type, a, b].map((n, i) => n.toString(16).padStart([2, 8, 4][i], "0")).join("")).join("");
  out += `${rows.length - 1} 0 obj\n<< /Type /XRef /Size ${rows.length} /W [1 4 2] ${trailer} /Filter /ASCIIHexDecode /Length ${table.length + 1} >>\nstream\n${table}>\nendstream\nendobj\nstartxref\n${start}\n%%EOF\n`;
  return ascii(out);
}

const packedFormPdf = () =>
  packedPdf([
    "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 612 792] >>",
    "<< /Type /Page /Parent 2 0 R /Annots [5 0 R 6 0 R] >>",
    "<< /Fields [5 0 R 6 0 R] >>",
    "<< /Type /Annot /Subtype /Widget /FT /Sig /T (sign) /Rect [50 500 250 520] /MK 7 0 R >>",
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (second) /Rect [50 600 250 620] >>",
    "<< /BC [0] >>",
  ], [[1, 2, 3], [4, 5, 6, 7]], "/Root 1 0 R");

function formFacts(q, bytes) {
  const dump = dumpPdf(q, bytes);
  const objects = dump.json.qpdf[1];
  const root = dump.obj(objects.trailer.value["/Root"]);
  const acro = dump.obj(root["/AcroForm"]) || root["/AcroForm"] || null;
  const page = dump.obj(dump.json.pages[0].object);
  const field = (name) => Object.values(objects).map((o) => o.value).find((v) => v?.["/T"] === "u:" + name);
  const look = (dict) => {
    const n = dict["/AP"]["/N"];
    const ref = typeof n === "string" ? n : n[dict["/AS"]];
    return { dict: dump.obj(ref), ops: dump.data(ref) };
  };
  return { dump, root, acro, page, field, look };
}

async function activePdf() {
  const { createPdf } = await importModule("assets/js/pdf-writer.js");
  const pdf = createPdf();
  const [catalogId, pagesId, pageId, contentId, openId, scriptId, fileId, specId, linkId, fieldId, infoId] = Array.from({ length: 11 }, () => pdf.reserve());
  pdf.object(contentId, "", new TextEncoder().encode("q 0 0 1 rg 50 50 100 100 re f Q"));
  pdf.object(openId, "<< /S /JavaScript /JS (app.alert\\('hi'\\);) /Next << /S /Launch /F (calc.exe) >> >>");
  pdf.object(scriptId, "", new TextEncoder().encode("this.print({bUI: false});"));
  pdf.object(fileId, "/Type /EmbeddedFile /Params << /Size 11 >>", new TextEncoder().encode("hello world"));
  pdf.object(specId, `<< /Type /Filespec /F (note.txt) /UF (note.txt) /EF << /F ${fileId} 0 R >> >>`);
  pdf.object(linkId, "<< /Type /Annot /Subtype /Link /Rect [0 0 100 100] /A << /S /URI /URI (https://example.com/a) >> >>");
  pdf.object(fieldId, "<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /T (Send) /Rect [0 200 100 240] /A << /S /SubmitForm /F (https://example.com/collect) >> >>");
  pdf.object(pageId, `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Annots [${linkId} 0 R ${fieldId} 0 R] /AA << /O << /S /JavaScript /JS ${scriptId} 0 R >> >> >>`);
  pdf.object(pagesId, `<< /Type /Pages /Count 1 /Kids [${pageId} 0 R] >>`);
  pdf.object(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R /OpenAction ${openId} 0 R /AcroForm << /Fields [${fieldId} 0 R] >> /Names << /EmbeddedFiles << /Names [(note.txt) ${specId} 0 R] >> /JavaScript << /Names [(init) << /S /JavaScript /JS (var ready = true;) >>] >> >> >>`);
  pdf.object(infoId, "<< /Producer (Quick Utility Tools) >>");
  return new Uint8Array(await pdf.finish(catalogId, infoId).arrayBuffer());
}

await section("PDF tools (real worker files on the pinned qpdf build)", async () => {
  const engine = await cachedEngine();
  const plain = await samplePdf();
  await testPdfFormCreator({check,loadWorker,engine,buf,longPdf,formPdf,inspectPdf});
  const remover = loadWorker("tools/pdf-password-remover/decrypt-worker.js", engine);
  const adder = loadWorker("tools/pdf-password-adder/encrypt-worker.js", engine);
  const mergeSplit = loadWorker("tools/pdf-merge-split/merge-split-worker.js", engine);
  const organizer = loadWorker("tools/pdf-page-organizer/organize-worker.js", engine);
  const signer = loadWorker("tools/pdf-sign/sign-worker.js", engine);
  Object.assign(signer.ctx, { atob, btoa });
  const xfaInspection = await signer.run({ op:"inspect", bytes:buf(await formPdf({ acro:"/XFA (x)" })) });
  check("Fill Any PDF detects XFA rather than stamping an unsupported preview", xfaInspection.ok && xfaInspection.xfa === true);
  const metadata = loadWorker("tools/pdf-metadata-editor/metadata-worker.js", engine);
  const safety = loadWorker("tools/pdf-safety-check/safety-worker.js", engine);
  const reducer = loadWorker("tools/pdf-size-reducer/compress-worker.js", engine);
  const fitter = loadWorker("tools/pdf-target-size/target-worker.js", engine);
  const extractor = loadWorker("tools/pdf-image-extractor/extract-worker.js", engine);
  const q = await remover.qpdf();

  q.FS.writeFile("/check.pdf", plain);
  check("Images to PDF writer output passes qpdf --check", q.callMain(["--check", "/check.pdf"]) === 0);

  const password = "-dash and spaces";
  const locked = await adder.run({ bytes: buf(plain), password, ownerPassword: "" });
  check("adder accepts a password that starts with a dash", locked.ok, JSON.stringify(locked));
  if (!locked.ok) return;
  const user = new Uint8Array(locked.bytes);
  check("adder output needs the password", inspectPdf(q, user) === null && inspectPdf(q, user, password)?.encrypted === true);
  check("adder output allows everything by default", Object.values(inspectPdf(q, user, password).capabilities).every(Boolean));

  const restricted = await adder.run({ bytes: buf(plain), password: "open", ownerPassword: "owner", permissions: { print: false, copy: false, edit: false } });
  const caps = restricted.ok ? inspectPdf(q, new Uint8Array(restricted.bytes), "open").capabilities : {};
  check("adder blocks printing", restricted.ok && !caps.printhigh && !caps.printlow, JSON.stringify(caps));
  check("adder blocks copying", restricted.ok && !caps.extract);
  check("adder blocks editing", restricted.ok && !caps.modify && !caps.modifyannotations && !caps.modifyforms && !caps.modifyassembly);
  const ownerOnly = await adder.run({ bytes: buf(plain), password: "", ownerPassword: "owner", permissions: { print: false } });
  const owner = new Uint8Array(ownerOnly.bytes);
  check("owner-only fixture opens without a password", ownerOnly.ok && inspectPdf(q, owner)?.encrypted === true);
  check("adder rejects a PDF that needs a password", (await adder.run({ bytes: buf(user), password: "x" })).alreadyEncrypted === true);
  check("adder rejects an owner-only PDF", (await adder.run({ bytes: buf(owner), password: "x" })).alreadyEncrypted === true);
  check("adder check accepts an unencrypted PDF", (await adder.run({ op: "check", bytes: buf(plain) })).ok === true);
  check("adder check rejects encrypted PDFs", (await adder.run({ op: "check", bytes: buf(user) })).alreadyEncrypted === true && (await adder.run({ op: "check", bytes: buf(owner) })).alreadyEncrypted === true);

  const pageOf = (b) => inspectPdf(q, new Uint8Array(b))?.pages.length;
  const damaged = ascii("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n");
  let r = await remover.run({ bytes: buf(user), password: "" });
  check("remover asks for a password", r.needsPassword === true);
  r = await remover.run({ bytes: buf(user), password: "wrong" });
  check("remover reports a wrong password", r.wrongPassword === true);
  r = await remover.run({ bytes: buf(user), password });
  check("remover decrypts with the right password", r.ok && inspectPdf(q, new Uint8Array(r.bytes))?.encrypted === false);
  r = await remover.run({ bytes: buf(owner), password: "" });
  check("remover unlocks an owner-only PDF without a password", r.ok && inspectPdf(q, new Uint8Array(r.bytes))?.encrypted === false);
  r = await remover.run({ bytes: buf(damaged), password: "" });
  check("remover treats a damaged file as damaged, not as a password problem", !r.needsPassword && !r.wrongPassword && !r.fatal && !r.notEncrypted, JSON.stringify(r));
  r = await remover.run({ bytes: buf(plain), password: "" });
  check("remover says a PDF without a password has none, and returns no copy", !r.ok && r.notEncrypted === true && !r.bytes, JSON.stringify(r));

  r = await mergeSplit.run({ op: "inspect", bytes: buf(plain), password: "" });
  check("merge/split counts pages", r.ok && r.pages === 3);
  r = await mergeSplit.run({ op: "inspect", bytes: buf(user), password: "" });
  check("merge/split asks for a password", r.needsPassword === true);
  r = await mergeSplit.run({
    op: "build",
    files: [{ bytes: buf(plain), password: "" }, { bytes: buf(user), password }],
    outputs: [[{ file: 0, range: "1-z" }, { file: 1, range: "1-z" }], [{ file: 0, range: "2-3" }], [{ file: 1, range: "z" }]],
  });
  const counts = r.ok ? r.results.map((b) => inspectPdf(q, new Uint8Array(b))?.pages.length) : [];
  check("merge, split and extract page counts", counts.join(",") === "6,2,1", counts.join(","));

  {
    const filler = loadWorker("tools/pdf-form-filler/form-worker.js", engine);
    filler.ctx.btoa = btoa;
    filler.ctx.atob = atob;
    const { planLook, textOps, fontName } = await importModule("tools/pdf-form-filler/form-text.js");
    const fillForm = async (pdfBytes, answers, options = {}) => {
      const read = await filler.run({ op: "read", bytes: buf(pdfBytes), password: options.password || "" });
      const changes = read.fields.flatMap((field) => {
        const answer = answers[field.key.split(":")[1]];
        if (field.kind === "check" || field.kind === "radio") return answer ? [{ key: field.key, checked: answer }] : [];
        if (answer === undefined && !field.stale) return [];
        const looks = field.widgets.map((w) => {
          if (answer?.picture) return { ops: "", font: null, image: answer.picture };
          const plan = planLook(field, w, answer ?? field.value);
          return { ops: (plan.bars || "") + textOps(plan.lines, plan.size, w.style.color), font: fontName(w.style), image: null, top: plan.top || 0 };
        });
        return [{ key: field.key, looks, ...(answer === undefined ? {} : { value: answer.text ?? answer }) }];
      });
      const out = await filler.run({ op: "fill", bytes: buf(pdfBytes), password: options.password || "", changes, lock: Boolean(options.lock) });
      return { read, out, bytes: out.ok ? new Uint8Array(out.bytes) : null };
    };
    const answers = { name: "Zoë €5", code: "533101", notes: "one\ntwo", agree: [true], bare: [true], color: [false, true], state: "TS", langs: ["Hindi", "Tamil"], total: "750" };
    const form = await formPdf();
    const filled = await fillForm(form, answers);
    const kinds = filled.read.fields.map((f) => `${f.key}${f.locked ? "!" : ""}`).join(" ");
    check("form filler finds every kind of field and keeps a drawn read-only one on the page", kinds === "text:name text:code text:notes check:agree check:bare radio:color combo:state list:langs text:total", kinds);
    const byKey = Object.fromEntries(filled.read.fields.map((f) => [f.key.split(":")[1], f]));
    check("form filler reads labels, limits, choices and values", byKey.name.label === "Full name" && byKey.name.required && byKey.code.comb && byKey.code.maxLen === 6 && byKey.notes.value === "first\nsecond" && byKey.state.options[1].text === "Telangana" && byKey.langs.multi, JSON.stringify(byKey.notes));
    check("form filler reads the form's font, size and color", byKey.name.widgets[0].style.family === "Times" && byKey.name.widgets[0].style.bold && byKey.name.widgets[0].style.size === 12 && byKey.name.widgets[0].style.color.join() === "1,0,0");
    check("form filler opens a read-only box that a script would have worked out", byKey.total.calculated && !byKey.total.locked && filled.read.calculated === 1 && filled.read.scripts);
    const background = inspectPdf(q, new Uint8Array(filled.read.background));
    check("form filler page picture leaves out only the boxes it draws itself", background?.pages[0]["/Annots"].length === 1);
    let facts = filled.bytes ? formFacts(q, filled.bytes) : null;
    check("form filler saves a file", Boolean(facts), JSON.stringify(filled.out).slice(0, 200));
    if (facts) {
      check("form filler stores text, line breaks and characters outside ASCII", facts.field("name")["/V"] === "b:5a6feb20a035" && facts.field("notes")["/V"] === "u:one\rtwo" && facts.field("code")["/V"] === "u:533101", JSON.stringify([facts.field("name")["/V"], facts.field("notes")["/V"], facts.field("code")["/V"]]));
      check("form filler draws the answer into the field's own look", facts.look(facts.field("name")).ops.includes("<5a6feb208035> Tj") && facts.look(facts.field("name")).ops.includes("1 0 0 rg /QF 12 Tf"), facts.look(facts.field("name")).ops);
      check("form filler puts one character in each comb cell", (facts.look(facts.field("code")).ops.match(/ Tj/g) || []).length === 6);
      check("form filler ticks a box whose state name has a space", facts.field("agree")["/V"] === "/Ja so" && facts.field("agree")["/AS"] === "/Ja so");
      check("form filler draws a mark for a tick box that has no look of its own", facts.look(facts.field("bare")).ops.includes("(8) Tj"));
      check("form filler sets one radio button and clears the rest", facts.field("color")["/V"] === "/B" && facts.dump.obj(facts.field("color")["/Kids"][0])["/AS"] === "/Off" && facts.dump.obj(facts.field("color")["/Kids"][1])["/AS"] === "/B");
      check("form filler saves a choice by its export value and shows its text", facts.field("state")["/V"] === "u:TS" && facts.look(facts.field("state")).ops.includes(Buffer.from("Telangana").toString("hex")));
      check("form filler saves several list choices with their positions", facts.field("langs")["/V"].join() === "u:Hindi,u:Tamil" && facts.field("langs")["/I"].join() === "1,2" && (facts.look(facts.field("langs")).ops.match(/re f/g) || []).length === 2);
      check("form filler turns the look of a turned box", facts.look(facts.field("total")).dict["/Matrix"]?.join() === "0,1,-1,0,100,0" && facts.look(facts.field("total")).dict["/BBox"].join() === "0,0,20,100");
      q.FS.writeFile("/t/filled.pdf", filled.bytes);
      check("form filler output passes qpdf --check", q.callMain(["--check", "/t/filled.pdf"]) === 0);
      const again = await filler.run({ op: "read", bytes: buf(filled.bytes), password: "" });
      const seen = Object.fromEntries(again.fields.map((f) => [f.key.split(":")[1], f]));
      check("form filler reads its own answers back", seen.name.value === "Zoë €5" && seen.notes.value === "one\ntwo" && seen.agree.widgets[0].checked && !seen.color.widgets[0].checked && seen.color.widgets[1].checked && seen.langs.value.join() === "Hindi,Tamil");
    }
    facts = formFacts(q, (await fillForm(packedFormPdf(), { second: "two" })).bytes);
    check("form filler keeps an answer when the PDF packs its form into an object stream", facts.field("second")["/V"] === "u:two" && facts.look(facts.field("second")).ops.includes("<74776f> Tj"));
    const picture = { width: 2, height: 1, alpha: zlib.deflateSync(Uint8Array.from([255, 0])), color: zlib.deflateSync(new Uint8Array(6)) };
    facts = formFacts(q, (await fillForm(form, { name: { text: "సాయి ₹", picture } })).bytes);
    const drawn = facts.look(facts.field("name"));
    const image = facts.dump.obj(drawn.dict["/Resources"]["/XObject"]["/QI"]);
    check("form filler saves other scripts as text plus a picture with see-through edges", facts.field("name")["/V"] === "u:సాయి ₹" && drawn.ops.includes("200 0 0 20 0 0 cm /QI Do") && image["/Width"] === 2 && facts.dump.obj(image["/SMask"])["/ColorSpace"] === "/DeviceGray");
    const old = await fillForm(await formPdf({ acro: "/NeedAppearances true /XFA (x)" }), {});
    facts = formFacts(q, old.bytes);
    check("form filler draws the looks a form left to the reader, and drops its XFA copy", old.read.xfa && !("/NeedAppearances" in facts.acro) && !("/XFA" in facts.acro) && facts.look(facts.field("notes")).ops.includes(Buffer.from("second").toString("hex")) && facts.look(facts.field("ref") || {}).ops.includes(Buffer.from("REF").toString("hex")));
    const flatForm = await fillForm(form, answers, { lock: true });
    facts = formFacts(q, flatForm.bytes);
    const layers = facts.page["/Contents"].map((ref) => facts.dump.data(ref));
    check("locking removes the form and its boxes", facts.acro === null && facts.page["/Annots"].length === 0);
    check("locking draws every answer on the page in place", (layers[2].match(/ Do Q/g) || []).length === 10 && layers[2].includes("1 0 0 1 50 700 cm"), JSON.stringify(layers));
    check("locking closes a page's own unfinished drawing state first", layers[0] === "q\n" && layers[2].startsWith("\nQ\nQ\n") && !layers[2].startsWith("\nQ\nQ\nQ"));
    check("locking keeps the page's inherited fonts", Boolean(facts.page["/Resources"]["/Font"]?.["/F1"]) && Object.keys(facts.page["/Resources"]["/XObject"]).length === 10);
    const signature = (value) => (pdf, widget) => {
      const id = pdf.reserve();
      widget(id, "300 100 400 140", `/FT /Sig /T (sign) ${value}`);
      return { fields: `${id} 0 R`, annots: `${id} 0 R` };
    };
    r = await filler.run({ op: "read", bytes: buf(await formPdf({ extra: signature("/V << /Type /Sig /Contents <00> >>") })), password: "" });
    check("form filler notices a signature that is already there", r.ok && r.signed === true && !r.fields.some((f) => f.key.includes("sign")));
    r = await filler.run({ op: "read", bytes: buf(await formPdf({ extra: signature("") })), password: "" });
    check("form filler doesn't call an empty signature box a signature", r.ok && r.signed === false);
    const direct = await formPdf({ extra: () => ({ fields: "", annots: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (loose) /Rect [300 200 400 220] /F 4 >>" }) });
    facts = formFacts(q, (await fillForm(direct, { loose: "found" })).bytes);
    check("form filler fills a box that only its page lists", facts.field("loose")?.["/V"] === "u:found");
    r = await filler.run({ op: "read", bytes: buf(plain), password: "" });
    check("form filler says when a PDF has no fields", r.ok && !r.usable && !r.dynamic && r.fields.length === 0 && !r.background);
    r = await filler.run({ op: "read", bytes: buf(await formPdf({ bare: true, acro: "/XFA (x)" })), password: "" });
    check("form filler recognises a dynamic XFA form", r.ok && !r.usable && r.dynamic);
    const lockedForm = new Uint8Array((await adder.run({ bytes: buf(form), password: "open", ownerPassword: "" })).bytes);
    r = await filler.run({ op: "read", bytes: buf(lockedForm), password: "" });
    check("form filler asks for a password", r.needsPassword === true);
    r = await filler.run({ op: "read", bytes: buf(lockedForm), password: "no" });
    check("form filler reports a wrong password", r.wrongPassword === true);
    const secret = await fillForm(lockedForm, { name: "Kept" }, { password: "open" });
    check("form filler shows a protected form and keeps its password on the saved copy", inspectPdf(q, new Uint8Array(secret.read.background))?.encrypted === false && inspectPdf(q, secret.bytes) === null && inspectPdf(q, secret.bytes, "open")?.encrypted === true);
    r = await filler.run({ op: "read", bytes: buf(damaged), password: "" });
    check("form filler treats a damaged file as damaged", !r.ok && !r.needsPassword && !r.wrongPassword && !r.fatal, JSON.stringify(r));
  }

  r = await organizer.run({ op: "inspect", bytes: buf(plain), password: "" });
  check("organizer lists pages", r.ok && r.pages.length === 3 && r.pages[0].w === 612);
  check("organizer inspection returns geometry for photo and vector pages without exporting image streams", r.ok && r.pages.every((p) => p.h === 792 && p.rotation === 0) && !r.thumbs);
  r = await organizer.run({ op: "build", bytes: buf(user), password, order: [{ page: 3, rotate: 90 }, { page: 1, rotate: 0 }] });
  const organized = r.ok ? inspectPdf(q, new Uint8Array(r.bytes), password) : null;
  check("organizer reorders, rotates and deletes", organized?.pages.length === 2 && organized.pages[0]["/Rotate"] === 90 && !organized.pages[1]["/Rotate"]);
  check("organizer keeps the password", organized?.encrypted === true);

  const { stampMatrix } = await importModule("tools/pdf-sign/placement.js");
  const signPdf = await (async () => {
    const { createPdf } = await importModule("assets/js/pdf-writer.js");
    const pdf = createPdf();
    const [cat, tree, info, font, field, look, link, seal, sealField] = Array.from({ length: 9 }, () => pdf.reserve());
    const kids = [];
    const page = (attrs, streams) => {
      const contents = streams.map((text) => {
        const id = pdf.reserve();
        pdf.object(id, "", new TextEncoder().encode(text));
        return id;
      });
      const id = pdf.reserve();
      pdf.object(id, `<< /Type /Page /Parent ${tree} 0 R ${attrs} /Contents [${contents.map((c) => c + " 0 R").join(" ")}] >>`);
      kids.push(id);
    };
    pdf.object(font, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    pdf.object(look, "/Type /XObject /Subtype /Form /BBox [0 0 200 60]", new TextEncoder().encode("1 1 0 rg 0 0 200 60 re f"));
    pdf.object(field, `<< /Type /Annot /Subtype /Widget /FT /Tx /T (a) /Rect [100 100 300 160] /MK << /BG [1 1 0] >> /AP << /N ${look} 0 R >> >>`);
    pdf.object(link, "<< /Type /Annot /Subtype /Link /Rect [0 0 500 700] /A << /S /URI /URI (https://example.com) >> >>");
    page("/MediaBox [0 0 600 800] /CropBox [100 30 580 780] /Rotate 90", ["BT /F1 20 Tf 200 300 Td (kept) Tj ET"]);
    page("/MediaBox [0 0 500 700]", ["q q 2 0 0 2 0 0 cm (Q \\) Q) pop % Q Q", "0 0 1 rg"]);
    page("/MediaBox [0 0 500 700]", ["Q Q 0.5 0 0 0.5 0 0 cm BT /F1 9 Tf (open) Tj"]);
    page("/MediaBox [0 0 500 700]", ["q BI /W 1 /H 3 /CS /G /BPC 8 ID Q Q EI Q"]);
    page(`/MediaBox [0 0 500 700] /Annots [${link} 0 R ${field} 0 R]`, []);
    const sealed = `/AcroForm << /SigFlags 3 /Fields [${sealField} 0 R] >>`;
    pdf.object(seal, "<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 1 2 3] /Contents <0011> >>");
    pdf.object(sealField, `<< /FT /Sig /T (s) /V ${seal} 0 R >>`);
    pdf.object(tree, `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => k + " 0 R").join(" ")}] /Resources << /Font << /F1 ${font} 0 R >> >> >>`);
    pdf.object(info, "<< >>");
    pdf.object(cat, `<< /Type /Catalog /Pages ${tree} 0 R ${sealed} >>`);
    return new Uint8Array(await pdf.finish(cat, info).arrayBuffer());
  })();
  r = await signer.run({ op: "inspect", bytes: buf(plain), password: "" });
  check("sign counts pages and finds no certificate signature in a plain PDF", r.ok && r.pages === 3 && r.certified === false, JSON.stringify(r));
  r = await signer.run({ op: "inspect", bytes: buf(signPdf), password: "" });
  check("sign finds a certificate signature", r.ok && r.certified === true, JSON.stringify(r));
  r = await signer.run({ op: "inspect", bytes: buf(user), password: "" });
  check("sign asks for a password", r.needsPassword === true);
  r = await signer.run({ op: "inspect", bytes: buf(user), password: "wrong" });
  check("sign reports a wrong password", r.wrongPassword === true);
  r = await signer.run({ op: "inspect", bytes: buf(damaged), password: "" });
  check("sign treats a damaged file as damaged", !r.ok && !r.needsPassword && !r.wrongPassword && !r.fatal, JSON.stringify(r));
  const inkSignature = { kind: "ink", width: 100, height: 50, ops: "0 0 0 RG\n1 J 1 j\n4 w 10 10 m 20 20 30 30 90 40 c S\n" };
  const pictureSignature = { kind: "image", width: 2, height: 1, rgb: Uint8Array.from([1, 2, 3, 4, 5, 6]), alpha: Uint8Array.from([0, 255]) };
  const upright = (h) => [1, 0, 0, -1, 0, h];
  const mark = { x: 100, y: 200, w: 200, h: 100 };
  const turned = stampMatrix([0, 1, 1, 0, -30, -100], mark);
  r = await signer.run({
    op: "sign",
    bytes: buf(signPdf),
    password: "",
    signatures: [inkSignature, pictureSignature],
    stamps: [
      { page: 1, sig: 0, matrix: turned },
      ...[2, 3, 4].map((page) => ({ page, sig: 1, matrix: stampMatrix(upright(700), mark) })),
      { page: 5, sig: 0, matrix: stampMatrix(upright(700), { x: 120, y: 550, w: 100, h: 50 }) },
      { page: 5, sig: 1, matrix: stampMatrix(upright(700), { x: 10, y: 10, w: 50, h: 25 }) },
    ],
  });
  check("sign adds signatures to every page asked for", r.ok, JSON.stringify({ ok: r.ok, fatal: r.fatal }));
  if (r.ok) {
    const signed = new Uint8Array(r.bytes);
    q.FS.writeFile("/check.pdf", signed);
    check("signed PDF passes qpdf --check", q.callMain(["--check", "/check.pdf"]) === 0);
    check("sign names only the page where a filled form field may cover the signature", r.covered.join() === "5", r.covered.join());
    const d = dumpPdf(q, signed);
    const parts = d.json.pages.map((p) => p.contents.map((ref) => d.data(ref)));
    const pageAt = (i) => d.obj(d.json.pages[i].object);
    check("sign keeps the page's boxes, turn and own contents", JSON.stringify([pageAt(0)["/MediaBox"], pageAt(0)["/CropBox"], pageAt(0)["/Rotate"]]) === "[[0,0,600,800],[100,30,580,780],90]" && parts[0][1] === "BT /F1 20 Tf 200 300 Td (kept) Tj ET");
    check("sign places by crop box and turn", turned.join() === "0,200,-100,0,400,130" && parts[0][2].includes("q 0 2 -2 0 400 130 cm /Signature1 Do Q"), `${turned.join()} ${parts[0][2]}`);
    const wrap = (i) => [parts[i][0].match(/q/g).length, (/^\s*(ET\n)?((?:Q\n)*)q /.exec(parts[i].at(-1)) || []).slice(1).map((s) => (s || "").replace(/\s/g, "")).join("|")].join(" ");
    check("sign closes what a page leaves open, and only that", [1, 2, 3].map(wrap).join(", ") === "1 |QQQ, 3 ET|Q, 1 |Q", [1, 2, 3].map(wrap).join(", "));
    const xobjects = (i) => pageAt(i)["/Resources"]["/XObject"];
    check("sign stores each signature once and keeps inherited fonts", xobjects(1)["/Signature1"] === xobjects(3)["/Signature1"] && xobjects(0)["/Signature1"] === xobjects(4)["/Signature1"] && xobjects(4)["/Signature2"] === xobjects(1)["/Signature1"] && Boolean(pageAt(0)["/Resources"]["/Font"]));
    const pictured = d.obj(xobjects(1)["/Signature1"]);
    check("sign keeps a picture's clear pixels", pictured["/Subtype"] === "/Image" && d.data(pictured["/SMask"]) === "\0\xff" && d.data(xobjects(1)["/Signature1"]) === "\x01\x02\x03\x04\x05\x06");
    const again = await signer.run({ op: "sign", bytes: r.bytes, password: "", signatures: [inkSignature], stamps: [{ page: 1, sig: 0, matrix: turned }] });
    const second = again.ok ? inspectPdf(q, new Uint8Array(again.bytes)).pages[0]["/Resources"]["/XObject"] : {};
    check("signing twice keeps the first signature", Object.keys(second).sort().join() === "/Signature1,/Signature2", Object.keys(second).join());
  }
  r = await signer.run({ op: "sign", bytes: buf(user), password, signatures: [inkSignature], stamps: [{ page: 2, sig: 0, matrix: stampMatrix(upright(792), mark) }] });
  check("signed copy keeps the password", r.ok && inspectPdf(q, new Uint8Array(r.bytes)) === null && inspectPdf(q, new Uint8Array(r.bytes), password)?.encrypted === true);

  r = await metadata.run({ op: "read", bytes: buf(plain), password: "" });
  check("metadata reads the Info dictionary", r.ok && r.fields["/Title"] === "Sample" && r.fields["/Author"] === "Tester" && !r.hasXmp);
  r = await metadata.run({ op: "write", bytes: buf(plain), password: "", changes: { "/Title": "Café ✓", "/Author": "" } });
  const edited = r.ok ? await metadata.run({ op: "read", bytes: r.bytes, password: "" }) : {};
  check("metadata writes non-ASCII text and clears fields", edited.fields?.["/Title"] === "Café ✓" && edited.fields?.["/Author"] === "");
  r = await metadata.run({ op: "strip", bytes: buf(plain), password: "" });
  check("metadata strip removes the Info dictionary", r.ok && (await metadata.run({ op: "read", bytes: r.bytes, password: "" })).hasInfo === false);
  r = await metadata.run({ op: "read", bytes: buf(user), password: "" });
  check("metadata asks for a password", r.needsPassword === true);
  r = await metadata.run({ op: "write", bytes: buf(user), password, changes: { "/Title": "Locked" } });
  check("metadata keeps the password", r.ok && inspectPdf(q, new Uint8Array(r.bytes), password)?.info["/Title"] === "u:Locked");
  const packed = packedPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 612 792] >>",
    "<< /Type /Page /Parent 2 0 R /Rotate 4 0 R >>",
    "0",
    "<< /Title (Ann\\220s r\\351sum\\351 \\205 v2) /Author (Ann) /Subject (S) /Keywords (K) /Creator (C) /Producer (P) /CreationDate (D:20200101000000Z) /ModDate (D:20200101000000Z) /Custom (Keep) >>",
  ], [[1, 2, 3], [4, 5]], "/Root 1 0 R /Info 5 0 R");
  const packedLocked = new Uint8Array((await adder.run({ bytes: buf(packed), password, ownerPassword: "" })).bytes);
  const everyField = { "/Title": "Sai’s “résumé” – €5", "/Author": "తెలుగు", "/Subject": "", "/Keywords": "a, b", "/Creator": "c", "/Producer": "p", "/CreationDate": "D:20240102030405+05'30'", "/ModDate": "D:20250102030405Z" };
  r = await metadata.run({ op: "read", bytes: buf(packed), password: "" });
  check("metadata reads a title with accents, curly quotes and dashes", r.fields?.["/Title"] === "Ann’s résumé – v2", r.fields?.["/Title"]);
  for (const [name, bytes, pw] of [["", packed, ""], [" and asks for a password", packedLocked, password]]) {
    r = await metadata.run({ op: "write", bytes: buf(bytes), password: pw, changes: everyField });
    const after = r.ok ? await metadata.run({ op: "read", bytes: r.bytes, password: pw }) : {};
    check(`metadata saves every field when the PDF packs its details with other objects${name}`, Object.entries(everyField).every(([k, v]) => after.fields?.[k] === v), JSON.stringify(after.fields || r));
    check(`metadata keeps details it doesn't show${name}`, r.ok && inspectPdf(q, new Uint8Array(r.bytes), pw)?.info["/Custom"] === "u:Keep");
    r = await metadata.run({ op: "strip", bytes: buf(bytes), password: pw });
    check(`metadata strips packed details${name}`, r.ok && (await metadata.run({ op: "read", bytes: r.bytes, password: pw })).hasInfo === false);
  }
  const realExec = metadata.ctx.qpdfExec;
  metadata.ctx.qpdfExec = (engine, args) => realExec(engine, args.filter((a) => !a.startsWith("--update-from-json")));
  for (const op of ["write", "strip"]) {
    r = await metadata.run({ op, bytes: buf(plain), password: "", changes: { "/Title": "Lost" } });
    check(`metadata never reports a ${op} that didn't take as saved`, r.ok === false && r.damaged === true, JSON.stringify({ ok: r.ok }));
  }
  metadata.ctx.qpdfExec = realExec;

  r = await safety.run({ bytes: buf(plain), password: "" });
  check("safety check finds nothing in a plain PDF", r.ok && r.pages === 3 && r.actions.length === 0 && r.attachments.length === 0 && !r.xfa && !r.encryption.encrypted && !r.warnings, JSON.stringify(r));
  const active = await activePdf();
  q.FS.writeFile("/check.pdf", active);
  check("active test PDF passes qpdf --check", q.callMain(["--check", "/check.pdf"]) === 0);
  r = await safety.run({ bytes: buf(active), password: "" });
  const kinds = (kind) => (r.ok ? r.actions.filter((a) => a.kind === kind) : []);
  const on = (a) => a.triggers.map((t) => t.on + (t.page || "")).join(",");
  const scripts = kinds("script");
  check("safety check finds the open action script and its Launch", scripts.some((a) => a.code === "app.alert('hi');" && on(a) === "open" && a.auto) && kinds("launch").some((a) => a.target === "calc.exe" && on(a) === "open" && a.auto), JSON.stringify(r.actions));
  check("safety check finds the document script", scripts.some((a) => a.code === "var ready = true;" && on(a) === "docscript"));
  check("safety check reads a page open script stored as a stream", scripts.some((a) => a.code === "this.print({bUI: false});" && on(a) === "pageopen1" && a.auto));
  check("safety check lists links and form submits without counting them as automatic", kinds("uri").some((a) => a.target === "https://example.com/a" && on(a) === "link1" && !a.auto) && kinds("submit").some((a) => a.target === "https://example.com/collect" && on(a) === "field1" && !a.auto));
  check("safety check lists attachments with their size", r.ok && r.attachments.length === 1 && r.attachments[0].name === "note.txt" && r.attachments[0].size === 11, JSON.stringify(r.attachments));
  r = await safety.run({ bytes: buf(user), password: "" });
  check("safety check asks for a password", r.needsPassword === true);
  r = await safety.run({ bytes: buf(user), password: "wrong" });
  check("safety check reports a wrong password", r.wrongPassword === true);
  r = await safety.run({ bytes: buf(user), password });
  check("safety check reports AES-256 that needs a password", r.ok && r.encryption.encrypted && r.encryption.needsPassword && r.encryption.method === "AESv3" && r.encryption.blocks.length === 0, JSON.stringify(r.encryption));
  r = await safety.run({ bytes: buf(owner), password: "" });
  check("safety check reports an owner-only PDF and the printing block", r.ok && r.encryption.encrypted && !r.encryption.needsPassword && r.encryption.blocks.includes("print"), JSON.stringify(r.encryption));
  r = await safety.run({ bytes: buf(damaged), password: "" });
  check("safety check treats a damaged file as damaged", !r.ok && !r.needsPassword && !r.wrongPassword && !r.fatal, JSON.stringify(r));

  r = await reducer.run({ bytes: buf(plain), password: "", preset: "lossless" });
  check("size reducer lossless pass", r.ok && inspectPdf(q, new Uint8Array(r.bytes))?.pages.length === 3);
  r = await reducer.run({ bytes: buf(user), password: "", preset: "lossless" });
  check("size reducer asks for a password", r.needsPassword === true);
  r = await reducer.run({ bytes: buf(user), password, preset: "lossless" });
  check("size reducer keeps the password", r.ok && inspectPdf(q, new Uint8Array(r.bytes), password)?.encrypted === true);

  r = await fitter.run({ bytes: buf(plain), password: "", target: plain.length });
  check("exact size keeps images when cleanup is enough", r.ok && r.met && r.lossless && r.bytes.byteLength <= plain.length && inspectPdf(q, new Uint8Array(r.bytes))?.pages.length === 3, JSON.stringify({ ...r, bytes: r.bytes?.byteLength }));
  r = await fitter.run({ bytes: buf(user), password: "", target: 1000 });
  check("exact size asks for a password", r.needsPassword === true);
  r = await fitter.run({ bytes: buf(user), password: "wrong", target: 1000 });
  check("exact size reports a wrong password", r.wrongPassword === true);
  r = await fitter.run({ bytes: buf(user), password, target: user.length });
  check("exact size keeps the password", r.ok && r.met && inspectPdf(q, new Uint8Array(r.bytes), password)?.encrypted === true);
  for (const filter of ["/DCTDecode", "[/DCTDecode]"]) {
    const fq = await fitter.qpdf();
    fitter.ctx.qpdfClearJob(fq);
    fq.FS.writeFile("/job/in.pdf", await samplePdf(filter));
    const found = fitter.ctx.pdfFindImages(fq, [], "/job/in.pdf");
    const exported = found && fitter.ctx.pdfExportImages(fq, [], "/job/in.pdf", found.targets);
    check(`PDF image shrinking finds a JPEG written as Filter ${filter}`, exported && found.targets.length === 1 && found.targets[0].raw?.byteLength === fixture("exif.jpg").byteLength, JSON.stringify(found?.targets.map((t) => t.key)));
    fitter.ctx.qpdfClearJob(fq);
  }
  const textOnly = await longPdf(40);
  r = await fitter.run({ bytes: buf(textOnly), password: "", target: 1000 });
  check("exact size flags a target it can't reach and returns the smallest copy", r.ok && r.met === false && r.bytes.byteLength < textOnly.length && pageOf(r.bytes) === 40, JSON.stringify({ ...r, bytes: r.bytes?.byteLength }));
  r = await fitter.run({ bytes: buf(damaged), password: "", target: 1000 });
  check("exact size treats a damaged file as damaged", !r.ok && !r.needsPassword && !r.wrongPassword && !r.fatal, JSON.stringify(r));

  const { crc32: pngCrc } = await importModule("assets/js/zip.js");
  const { createPdf, flate } = await importModule("assets/js/pdf-writer.js");
  const sameBytes = (a, b) => Buffer.from(a).equals(Buffer.from(b));
  const jpeg = fixture("exif.jpg");
  function pngPixels(png) {
    const bytes = Buffer.from(png);
    if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
    let at = 8;
    let width = 0;
    let height = 0;
    let color = 0;
    const idat = [];
    while (at + 12 <= bytes.length) {
      const len = bytes.readUInt32BE(at);
      const type = bytes.subarray(at + 4, at + 8);
      const data = bytes.subarray(at + 8, at + 8 + len);
      if (data.length !== len || at + 12 + len > bytes.length) return null;
      if (bytes.readUInt32BE(at + 8 + len) !== pngCrc(Buffer.concat([type, data]))) return null;
      const name = type.toString("latin1");
      if (name === "IHDR") {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        color = data[9];
      } else if (name === "IDAT") idat.push(data);
      else if (name === "IEND") break;
      at += 12 + len;
    }
    const channels = color === 0 ? 1 : color === 2 ? 3 : color === 6 ? 4 : 0;
    if (!channels) return null;
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = width * channels;
    const pixels = Buffer.alloc(stride * height);
    let src = 0;
    for (let y = 0; y < height; y++) {
      if (raw[src++] !== 0) return null;
      raw.copy(pixels, y * stride, src, src + stride);
      src += stride;
    }
    if (src !== raw.length) return null;
    return { width, height, channels, pixels };
  }
  function isPng(img, width, height, channels, pixels) {
    const decoded = img && pngPixels(img.bytes);
    return Boolean(img && img.ext === "png" && decoded && decoded.width === width && decoded.height === height && decoded.channels === channels && decoded.pixels.equals(Buffer.from(pixels)));
  }
  async function documentPdf(draw) {
    const pdf = createPdf();
    const catalogId = pdf.reserve();
    const pagesId = pdf.reserve();
    const infoId = pdf.reserve();
    const pageIds = [];
    const doc = {
      stream(dict, bytes) {
        const id = pdf.reserve();
        pdf.object(id, dict, bytes);
        return id;
      },
      page(content, resources) {
        const contentId = pdf.reserve();
        const pageId = pdf.reserve();
        pdf.object(contentId, "", new TextEncoder().encode(content));
        pdf.object(pageId, `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 200 200] /Resources ${resources} /Contents ${contentId} 0 R >>`);
        pageIds.push(pageId);
      },
    };
    await draw(doc);
    pdf.object(pagesId, `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => id + " 0 R").join(" ")}] >>`);
    pdf.object(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    pdf.object(infoId, "<< /Producer (Quick Utility Tools) >>");
    return new Uint8Array(await pdf.finish(catalogId, infoId).arrayBuffer());
  }
  const predict = (samples, width, height, channels) => {
    const stride = width * channels;
    const out = new Uint8Array(height * (stride + 1));
    for (let y = 0; y < height; y++) {
      const row = samples.subarray(y * stride, (y + 1) * stride);
      const dest = y * (stride + 1);
      out[dest] = y === 0 ? 1 : 0;
      if (y === 0) {
        for (let x = 0; x < stride; x++) out[dest + 1 + x] = (row[x] - (x >= channels ? row[x - channels] : 0)) & 255;
      } else out.set(row, dest + 1);
    }
    return out;
  };
  for (const filter of ["/DCTDecode", "[/DCTDecode]"]) {
    r = await extractor.run({ bytes: buf(await samplePdf(filter)), password: "" });
    check(`extractor returns the JPEG stored as Filter ${filter} unchanged`, r.ok && r.pages === 3 && r.images.length === 1 && r.images[0].ext === "jpg" && r.images[0].width === 40 && r.images[0].height === 30 && r.images[0].pages.join() === "1" && sameBytes(r.images[0].bytes, jpeg) && r.skipped.other === 0, JSON.stringify({ ...r, images: r.images?.map((img) => img.bytes.byteLength) }));
  }
  const wrapped = await documentPdf(async (doc) => {
    const imageId = doc.stream("/Type /XObject /Subtype /Image /Width 40 /Height 30 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/FlateDecode /DCTDecode]", await flate(jpeg));
    doc.page("/Im0 Do", `<< /XObject << /Im0 ${imageId} 0 R >> >>`);
  });
  r = await extractor.run({ bytes: buf(wrapped), password: "" });
  check("extractor unwraps Flate around a JPEG and keeps the JPEG bytes", r.ok && r.images.length === 1 && sameBytes(r.images[0].bytes, jpeg), JSON.stringify({ ok: r.ok, n: r.images?.length, skipped: r.skipped, size: r.images?.[0]?.bytes.byteLength }));
  const placed = await documentPdf(async (doc) => {
    const imageId = doc.stream("/Type /XObject /Subtype /Image /Width 40 /Height 30 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", jpeg);
    const unusedId = doc.stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode", ascii("unused"));
    const formId = doc.stream(`/Type /XObject /Subtype /Form /BBox [0 0 40 30] /Resources << /XObject << /Im0 ${imageId} 0 R >> >>`, new TextEncoder().encode("/Im0 Do"));
    doc.page("/Im0 Do", `<< /XObject << /Im0 ${imageId} 0 R /Im1 ${unusedId} 0 R >> >>`);
    doc.page("/Fm0 Do", `<< /XObject << /Fm0 ${formId} 0 R >> >>`);
  });
  r = await extractor.run({ bytes: buf(placed), password: "" });
  check("extractor keeps one copy of an image drawn on a page and inside a form, and leaves an unused image out", r.ok && r.images.length === 1 && r.images[0].pages.join() === "1,2" && sameBytes(r.images[0].bytes, jpeg) && r.skipped.other === 0, JSON.stringify({ n: r.images?.length, pages: r.images?.[0]?.pages, skipped: r.skipped }));
  const veiled = await documentPdf(async (doc) => {
    const maskId = doc.stream("/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode", await flate(Uint8Array.from([255, 255, 255, 255])));
    const imageId = doc.stream(`/Type /XObject /Subtype /Image /Width 40 /Height 30 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /SMask ${maskId} 0 R`, jpeg);
    doc.page("/Im0 Do", `<< /XObject << /Im0 ${imageId} 0 R >> >>`);
  });
  r = await extractor.run({ bytes: buf(veiled), password: "" });
  check("extractor keeps a JPEG that has a soft mask and says the edges are not included", r.ok && r.images.length === 1 && r.images[0].note === "transparent" && sameBytes(r.images[0].bytes, jpeg));
  const rgb = Uint8Array.from([200, 10, 10, 10, 200, 10, 10, 10, 200, 0, 0, 0]);
  const rawPredicted = Uint8Array.from([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);
  const maskedRgb = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
  const mask = Uint8Array.from([255, 128, 0, 64]);
  const maskedRgba = Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 0, 64]);
  const indexed = Uint8Array.from([255, 0, 0, 0, 0, 255, 0, 0, 255, 255, 0, 0]);
  const samples = await documentPdf(async (doc) => {
    const plainId = doc.stream("/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode", await flate(rgb));
    const predictedId = doc.stream("/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /Columns 2 >>", await flate(predict(rawPredicted, 2, 2, 3)));
    const maskId = doc.stream("/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode", await flate(mask));
    const maskedId = doc.stream(`/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /SMask ${maskId} 0 R`, await flate(maskedRgb));
    const indexedId = doc.stream("/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace [/Indexed /DeviceRGB 1 <FF00000000FF>] /BitsPerComponent 8 /Filter /FlateDecode", await flate(Uint8Array.from([0, 1, 1, 0])));
    const profileId = doc.stream("/N 3 /Alternate /DeviceRGB", new Uint8Array(128));
    const iccId = doc.stream(`/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace [/ICCBased ${profileId} 0 R] /BitsPerComponent 8 /Filter /FlateDecode`, await flate(Uint8Array.from([1, 2, 3])));
    doc.page("/Im0 Do", `<< /XObject << /Im0 ${plainId} 0 R >> >>`);
    doc.page("/Im0 Do", `<< /XObject << /Im0 ${predictedId} 0 R >> >>`);
    doc.page("/Im0 Do", `<< /XObject << /Im0 ${maskedId} 0 R >> >>`);
    doc.page("/Im0 Do", `<< /XObject << /Im0 ${indexedId} 0 R >> >>`);
    doc.page("/Im0 Do", `<< /XObject << /Im0 ${iccId} 0 R >> >>`);
  });
  r = await extractor.run({ bytes: buf(samples), password: "" });
  const pics = r.ok ? r.images : [];
  check("extractor rebuilds Flate RGB pixels as a PNG", pics.length === 5 && isPng(pics[0], 2, 2, 3, rgb) && pics[0].pages.join() === "1", JSON.stringify({ n: pics.length, skipped: r.skipped, first: pics[0] && { ext: pics[0].ext, w: pics[0].width, h: pics[0].height } }));
  check("extractor undoes a PNG predictor", isPng(pics[1], 2, 2, 3, rawPredicted));
  check("extractor puts a soft mask into the PNG alpha", isPng(pics[2], 2, 2, 4, maskedRgba) && pics[2].pages.join() === "3");
  check("extractor expands an indexed image to its palette", isPng(pics[3], 2, 2, 3, indexed));
  check("extractor treats an ICC gray-or-RGB image as that many channels", isPng(pics[4], 1, 1, 3, [1, 2, 3]));
  const skippedPdf = await documentPdf(async (doc) => {
    const jpxId = doc.stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode", ascii("jpx"));
    const faxId = doc.stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode", ascii("fax"));
    const jbigId = doc.stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode", ascii("jbig"));
    const cmykId = doc.stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /FlateDecode", await flate(Uint8Array.from([1, 2, 3, 4])));
    const decodeId = doc.stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Decode [1 0] /Filter /FlateDecode", await flate(Uint8Array.from([0])));
    doc.page(`/Im0 Do\nBI /W 1 /H 1 /CS /G /BPC 8 ID\n \nEI\n/Im1 Do\n/Im2 Do\n/Im3 Do\n/Im4 Do`, `<< /XObject << /Im0 ${jpxId} 0 R /Im1 ${faxId} 0 R /Im2 ${jbigId} 0 R /Im3 ${cmykId} 0 R /Im4 ${decodeId} 0 R >> >>`);
  });
  r = await extractor.run({ bytes: buf(skippedPdf), password: "" });
  check("extractor counts fax, JPEG 2000, JBIG2, inline and other pictures it can't save", r.ok && r.images.length === 0 && r.skipped.jpx === 1 && r.skipped.ccitt === 1 && r.skipped.jbig2 === 1 && r.skipped.inline === 1 && r.skipped.other === 2, JSON.stringify({ n: r.images?.length, skipped: r.skipped }));
  const blank = await documentPdf(async (doc) => {
    doc.page("0 0 1 rg 10 10 20 20 re f", "<< >>");
  });
  r = await extractor.run({ bytes: buf(blank), password: "" });
  check("extractor reports a PDF with no stored pictures", r.ok && r.pages === 1 && r.images.length === 0 && Object.values(r.skipped).every((n) => n === 0), JSON.stringify(r));
  r = await extractor.run({ bytes: buf(user), password: "" });
  check("extractor asks for a password", r.needsPassword === true);
  r = await extractor.run({ bytes: buf(user), password: "wrong" });
  check("extractor reports a wrong password", r.wrongPassword === true);
  r = await extractor.run({ bytes: buf(user), password });
  check("extractor reads a password-protected PDF", r.ok && r.images.length === 1 && sameBytes(r.images[0].bytes, jpeg), JSON.stringify({ ok: r.ok, n: r.images?.length, needsPassword: r.needsPassword, wrongPassword: r.wrongPassword }));
  r = await extractor.run({ bytes: buf(owner), password: "" });
  check("extractor opens an owner-only PDF without a password", r.ok && r.images.length === 1 && sameBytes(r.images[0].bytes, jpeg));
  r = await extractor.run({ bytes: buf(damaged), password: "" });
  check("extractor treats a damaged file as damaged", !r.ok && !r.needsPassword && !r.wrongPassword && !r.fatal, JSON.stringify(r));

  r = await remover.run({ file: new Blob([owner]), password: "" });
  check("workers accept a File instead of bytes", r.ok && inspectPdf(q, new Uint8Array(r.bytes))?.encrypted === false);

  let repeated = 0;
  for (let k = 0; k < 300; k++) {
    const read = await metadata.run({ op: "read", bytes: buf(plain), password: "" });
    if (read.ok && read.fields["/Title"] === "Sample") repeated++;
  }
  check("300 jobs in a row on one worker all succeed", repeated === 300, `${repeated} of 300`);

  const long = await longPdf(300);
  const every = Array.from({ length: 300 }, (_, i) => [{ file: 0, range: String(i + 1) }]);
  r = await mergeSplit.run({ op: "build", files: [{ bytes: buf(long), password: "" }], outputs: every, split: 1 });
  const isPdf = (b) => new TextDecoder().decode(new Uint8Array(b).subarray(0, 5)) === "%PDF-";
  check("split every page of a 300-page PDF", r.ok && r.results.length === 300 && r.results.every(isPdf), r.ok ? String(r.results.length) : JSON.stringify(r));
  check("split pages come out one page each, in order", r.ok && pageOf(r.results[0]) === 1 && pageOf(r.results[299]) === 1 && r.results[0].byteLength > 0);
  const chunks = [];
  for (let a = 1; a <= 300; a += 7) chunks.push([{ file: 0, range: `${a}-${Math.min(a + 6, 300)}` }]);
  r = await mergeSplit.run({ op: "build", files: [{ bytes: buf(long), password: "" }], outputs: chunks, split: 7 });
  check("split into 7-page files", r.ok && r.results.length === 43 && pageOf(r.results[0]) === 7 && pageOf(r.results[42]) === 6);
  r = await mergeSplit.run({ op: "build", files: [{ bytes: buf(user), password }], outputs: [[{ file: 0, range: "1" }], [{ file: 0, range: "2" }], [{ file: 0, range: "3" }]], split: 1 });
  check("split works on a password-protected PDF", r.ok && r.results.length === 3 && inspectPdf(q, new Uint8Array(r.results[2]))?.encrypted === false);
  const many = Array.from({ length: 260 }, (_, i) => [{ file: 0, range: String((i % 300) + 1) }]);
  r = await mergeSplit.run({ op: "build", files: [{ file: new Blob([long]), password: "" }], outputs: many });
  check("260 separate page ranges in one job", r.ok && r.results.length === 260 && r.results.every(isPdf), r.ok ? String(r.results.length) : JSON.stringify(r));

  const { readMetadata, stripMetadata } = await importModule("assets/js/image-metadata.js");
  const bare = stripMetadata(fixture("exif.jpg"), { keepOrientation: false }).bytes;
  check("fixture JPEG has no orientation left", readMetadata(bare).orientation === 1);
  const withProfile = (space) => {
    const icc = new Uint8Array(132);
    new DataView(icc.buffer).setUint32(0, 132);
    icc.set(ascii(space), 16);
    icc.set(ascii("acsp"), 36);
    const seg = (seq, data) => {
      const len = 2 + 14 + data.length;
      return Uint8Array.from([0xff, 0xe2, len >> 8, len & 255, ...ascii("ICC_PROFILE\0"), seq, 2, ...data]);
    };
    return new Uint8Array([...bare.subarray(0, 2), ...seg(2, icc.subarray(60)), ...seg(1, icc.subarray(0, 60)), ...bare.subarray(2)]);
  };
  const posted = [];
  globalThis.self = { postMessage: (m) => posted.push(m) };
  await importModule("tools/images-to-pdf/convert-worker.js");
  const toPdf = async (jpeg, settings = { page: "fit", margin: 0 }) => {
    posted.length = 0;
    await globalThis.self.onmessage({ data: { id: 1, files: [new Blob([jpeg])], settings } });
    const out = posted.find((m) => m.blob);
    return out ? new Uint8Array(await out.blob.arrayBuffer()) : null;
  };
  const imageSpace = (pdfBytes) => {
    q.FS.writeFile("/t/icc.pdf", pdfBytes);
    if (q.callMain(["--json=2", "--json-key=qpdf", "--json-stream-data=none", "/t/icc.pdf", "/t/icc.json"]) !== 0) return null;
    const objects = JSON.parse(new TextDecoder().decode(q.FS.readFile("/t/icc.json"))).qpdf[1];
    const image = Object.values(objects).find((o) => o.stream?.dict["/Subtype"] === "/Image");
    const cs = image?.stream.dict["/ColorSpace"];
    if (!Array.isArray(cs)) return cs;
    return { cs, profile: objects["obj:" + cs[1]]?.stream?.dict };
  };
  const kept = await toPdf(withProfile("RGB "));
  const space = kept && imageSpace(kept);
  q.FS.writeFile("/t/icc.pdf", kept || new Uint8Array());
  check("Images to PDF keeps a JPEG color profile", space?.cs?.[0] === "/ICCBased" && space.profile?.["/N"] === 3 && space.profile?.["/Alternate"] === "/DeviceRGB", JSON.stringify(space));
  check("Images to PDF output with a profile passes qpdf --check", kept && q.callMain(["--check", "/t/icc.pdf"]) === 0);
  const mismatched = await toPdf(withProfile("GRAY"));
  check("Images to PDF ignores a profile that doesn't match the image", mismatched && imageSpace(mismatched) === "/DeviceRGB");
  const box = async (settings) => {
    const out = await toPdf(bare, { margin: 18, ...settings });
    return out ? inspectPdf(q, out)?.pages[0]["/MediaBox"].map(Math.round).join(" ") : "";
  };
  check("Images to PDF turns A4 sideways for a wide image on Auto", (await box({ page: "a4", orientation: "auto" })) === "0 0 842 595");
  check("Images to PDF keeps A4 portrait when asked", (await box({ page: "a4", orientation: "portrait" })) === "0 0 595 842");
  check("Images to PDF makes A3 landscape pages", (await box({ page: "a3", orientation: "landscape" })) === "0 0 1191 842");
  check("Images to PDF makes US Legal pages", (await box({ page: "legal", orientation: "portrait" })) === "0 0 612 1008");
  check("Images to PDF makes A5 pages", (await box({ page: "a5", orientation: "portrait" })) === "0 0 420 595");
  const twelveBit = Uint8Array.from(bare);
  const sof = twelveBit.findIndex((v, i) => v === 0xff && twelveBit[i + 1] === 0xc0);
  twelveBit[sof + 4] = 12;
  const deep = await toPdf(twelveBit);
  check("Images to PDF doesn't embed a 12-bit JPEG as an 8-bit one", sof > 0 && !(deep && Buffer.from(deep).includes("/DCTDecode")));
  delete globalThis.self;
});

await section("Extract Text", async () => {
  const engines = read("tools/extract-text/engines.js");
  const models = [...engines.matchAll(/MODELS \+ "([^"]+)", (\d+), \d+, "([0-9a-f]{64})"/g)];
  check("photo mode lists its seven model files", models.length === 7, String(models.length));
  for (const [, name, size, sha] of models) {
    const local = path.join(ROOT, "tools", "extract-text", "models", name);
    const bytes = fs.existsSync(local) ? fs.readFileSync(local) : null;
    check(`model ${name} matches its listed size and hash`, Boolean(bytes) && bytes.length === Number(size) && createHash("sha256").update(bytes).digest("hex") === sha);
  }
  check("model sources are recorded", fs.existsSync(path.join(ROOT, "tools", "extract-text", "models", "SOURCES.md")) && models.every(([, name]) => read("tools/extract-text/models/SOURCES.md").includes(name)));
  const html = read("tools/extract-text/index.html");
  const app = read("tools/extract-text/app.js");
  check("Extract Text loads no OCR engine with the page", !/<(?:script|link)[^>]+jsdelivr/.test(html) && !/^\s*import[^;]*from\s*"https?:/m.test(app));
  const ocrDir = "tools/extract-text";
  const notEngines = fs.readdirSync(path.join(ROOT, ocrDir)).filter((f) => f.endsWith(".js") && f !== "engines.js");
  check("only engines.js names the OCR download addresses", notEngines.every((f) => !/https?:\/\//.test(read(path.join(ocrDir, f)))), notEngines.filter((f) => /https?:\/\//.test(read(path.join(ocrDir, f)))).join());
  check("the page runs OCR code only from checked, saved copies", !/FILES\.\w+\.url|tesseractCore\(\)\.url/.test(app) && /savedUrl\(FILES\.tessLib\)/.test(app) && /savedUrl\(FILES\.ortLib\)/.test(app));
  check("photo mode refuses code that wasn't checked", /startsWith\("blob:"\)/.test(read(path.join(ocrDir, "photo-worker.js"))));
  check("no service worker is left in Extract Text", !fs.existsSync(path.join(ROOT, ocrDir, "sw.js")) && !/serviceWorker/.test(app));
  check("Extract Text asks before downloading only when a page or image needs reading", /need === "none" \|\| !\(await ensureEngine\(job\)\)/.test(app) && (app.match(/askConsent\(/g) || []).length === 2);

  const ocrWorker = (hash) => {
    const loaded = [];
    const ctx = { URLSearchParams, location: { hash, origin: "https://example.test" }, addEventListener() {}, importScripts: (...urls) => loaded.push(...urls) };
    ctx.self = ctx;
    vm.createContext(ctx);
    let error = "";
    try {
      vm.runInContext(read(path.join(ocrDir, "ocr-worker.js")), ctx);
    } catch (err) {
      error = String(err.message || err);
    }
    return { loaded, error };
  };
  const cdnWorker = ocrWorker("#core=https%3A%2F%2Fcdn.jsdelivr.net%2Fx.js&worker=https%3A%2F%2Fcdn.jsdelivr.net%2Fy.js");
  check("OCR worker refuses files that weren't checked", cdnWorker.loaded.length === 0 && /not checked/.test(cdnWorker.error), cdnWorker.error);
  const blobWorker = ocrWorker("#core=blob%3Ahttps%3A%2F%2Fexample.test%2Fa&worker=blob%3Ahttps%3A%2F%2Fexample.test%2Fb");
  check("OCR worker runs the checked core, then the checked worker", blobWorker.loaded.join() === "blob:https://example.test/a,blob:https://example.test/b", blobWorker.error);

  const { createJobRunner } = await importModule("assets/js/common.js");
  const RealWorker = globalThis.Worker;
  const made = [];
  globalThis.Worker = class {
    constructor() {
      this.terminated = false;
      made.push(this);
    }
    postMessage() {}
    terminate() {
      this.terminated = true;
    }
  };
  try {
    const idle = createJobRunner("./photo-worker.js", "module");
    idle.run({ type: "init" }).catch(() => {});
    made[0].onmessage({ data: { id: 1, ok: true } });
    idle.cancel();
    check("cancel() alone leaves an idle worker running", made[0].terminated === false);
    idle.close();
    check("close() shuts down an idle worker", made[0].terminated === true);
    const busyRunner = createJobRunner("./photo-worker.js", "module");
    const pending = busyRunner.run({ type: "run" }).then(() => "resolved", () => "rejected");
    busyRunner.close();
    check("close() shuts down a busy worker and ends its job", made[1].terminated === true && (await pending) === "rejected");
  } finally {
    globalThis.Worker = RealWorker;
  }
  check("Extract Text closes photo mode with close()", /photo\?\.runner\.close\(\)/.test(app) && !/runner\.cancel\(\)/.test(app));

  const realCaches = globalThis.caches;
  const realFetch = globalThis.fetch;
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const stores = new Map();
  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async (url) => store.get(url)?.clone(),
      put: async (url, res) => void store.set(url, res),
      delete: async (url) => store.delete(url),
      keys: async () => [...store.keys()].map((url) => ({ url })),
    };
  };
  let persisted = 0;
  let permission = "prompt";
  globalThis.caches = { open: async (n) => cacheFor(n), has: async (n) => stores.has(n), delete: async (n) => stores.delete(n), keys: async () => [...stores.keys()] };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { storage: { persist: async () => void persisted++ }, permissions: { query: async () => ({ state: permission }) } },
  });
  const served = new Map();
  globalThis.fetch = async (url, opts) => {
    const body = served.get(url);
    if (!body) throw new TypeError("offline");
    let sent = false;
    return {
      ok: true,
      body: {
        getReader: () => ({
          read: async () => {
            if (opts?.signal?.aborted) throw new DOMException("aborted", "AbortError");
            if (sent) return { done: true };
            sent = true;
            return { done: false, value: body };
          },
        }),
      },
    };
  };
  try {
    const eng = await importModule("tools/extract-text/engines.js");
    const good = new Uint8Array([1, 2, 3, 4]);
    const sha = createHash("sha256").update(good).digest("hex");
    const f = { url: "https://cdn.jsdelivr.net/npm/x@1.0.0/a.js", size: 4, transfer: 2, sha256: sha };
    served.set(f.url, new Uint8Array([1, 2, 3, 5]));
    const mismatch = await eng.downloadFiles([f], () => {}).then(() => "", (e) => e.code);
    check("a download with the wrong hash is refused and not saved", mismatch === "mismatch" && (await eng.missingFiles([f])).length === 1);
    served.set(f.url, new Uint8Array([1, 2, 3, 4, 5]));
    const tooBig = await eng.downloadFiles([f], () => {}).then(() => "", (e) => e.code);
    check("a download of the wrong size is refused", tooBig === "mismatch" && (await eng.missingFiles([f])).length === 1);
    served.set(f.url, good);
    const stop = new AbortController();
    stop.abort();
    const cancelled = await eng.downloadFiles([f], () => {}, stop.signal).then(() => "", (e) => e.code);
    check("a cancelled download saves nothing", cancelled === "cancelled" && (await eng.missingFiles([f])).length === 1);
    await eng.downloadFiles([f], () => {});
    check("a checked download is saved", (await eng.missingFiles([f])).length === 0 && (await eng.readSaved(f)).join() === "1,2,3,4");
    await (await caches.open(eng.CACHE_NAME)).put(f.url, new Response(new Uint8Array([9, 9, 9, 9])));
    const changed = await eng.readSaved(f).then(() => "", (e) => e.code);
    check("a saved file that changed since it was checked isn't used and is removed", changed === "evicted" && (await eng.missingFiles([f])).length === 1);
    await eng.downloadFiles([f], () => {});
    check("persistent storage isn't requested when the browser would ask the user", persisted === 0);
    permission = "granted";
    served.set(f.url + "?2", good);
    await eng.downloadFiles([{ ...f, url: f.url + "?2" }], () => {});
    check("persistent storage is requested when the browser allows it without asking", persisted === 1);
    const known = eng.FILES.tessWorker;
    await (await caches.open(eng.CACHE_NAME)).put(known.url, new Response(good));
    check("saved size counts the full size of known files", (await eng.savedBytes()) === known.size);
    stores.set("qut-ocr-v0", new Map());
    stores.set("other-tool", new Map());
    const removed = await eng.removeOldCaches();
    check("old saved versions are removed, others are kept", removed.join() === "qut-ocr-v0" && stores.has("other-tool") && stores.has(eng.CACHE_NAME));
    const sizes = [eng.FILES.tessLib, eng.FILES.recEn];
    check("download and saved sizes are both known", eng.transferSize(sizes) === eng.FILES.tessLib.transfer + eng.FILES.recEn.transfer && eng.storedSize(sizes) === eng.FILES.tessLib.size + eng.FILES.recEn.size);
    check("at most three languages at a time", eng.MAX_LANGUAGES === 3);
    globalThis.caches = { has: async () => { throw new DOMException("denied", "SecurityError"); }, open: async () => { throw new DOMException("denied", "SecurityError"); } };
    const blocked = await eng.missingFiles([f]).then(() => "", (e) => e.code);
    check("a browser that blocks saving gives a storage message, not a memory one", blocked === "storage");
  } finally {
    globalThis.caches = realCaches;
    globalThis.fetch = realFetch;
    if (navDesc) Object.defineProperty(globalThis, "navigator", navDesc);
    else delete globalThis.navigator;
  }

  const po = await importModule("tools/extract-text/photo-ocr.js");
  const chars = ["a", "b"];
  const probs = new Float32Array([0.1, 0.9, 0, 0.1, 0.9, 0, 0.9, 0.05, 0.05, 0.2, 0.8, 0, 0.3, 0, 0.7]);
  const ctc = po.decodeCtc(probs, 5, 3, chars);
  check("photo mode reads repeated letters only after a gap", ctc.text === "aab" && Math.abs(ctc.conf - (0.9 + 0.8 + 0.7) / 3) < 1e-6, JSON.stringify(ctc));
  const sum = po.summarize([
    { text: "clear line", conf: 0.95, quad: [0, 0, 100, 0, 100, 20, 0, 20] },
    { text: "smudge", conf: 0.3, quad: [0, 40, 60, 40, 60, 60, 0, 60] },
  ]);
  check("photo mode leaves out unclear lines", sum.kept.length === 1 && sum.kept[0].text === "clear line");
  check("photo mode confidence counts the unclear lines too", Math.abs(sum.conf - (100 * (10 * 0.95 + 6 * 0.3)) / 16) < 1e-6 && Math.abs(sum.unclear - 6 / 16) < 1e-6, JSON.stringify(sum));
  const lines = po.linesOf([
    { text: "right", conf: 1, quad: [200, 0, 300, 0, 300, 20, 200, 20] },
    { text: "below", conf: 1, quad: [0, 50, 100, 50, 100, 70, 0, 70] },
    { text: "left", conf: 1, quad: [0, 2, 100, 2, 100, 22, 0, 22] },
  ]);
  check("photo mode puts words in reading order", lines.map((l) => l.text).join("|") === "left right|below", JSON.stringify(lines.map((l) => l.text)));
  const w = 64;
  const h = 32;
  const prob = new Float32Array(w * h);
  for (let y = 10; y < 20; y++) for (let x = 8; x < 50; x++) prob[y * w + x] = 0.9;
  const found = po.boxes(prob, w, h);
  const xs = found[0]?.filter((_, i) => i % 2 === 0) || [];
  const ys = found[0]?.filter((_, i) => i % 2 === 1) || [];
  check("photo mode finds one text box and grows it to cover the letters", found.length === 1 && Math.min(...xs) < 8 && Math.max(...xs) > 50 && Math.min(...ys) < 10 && Math.max(...ys) > 20, JSON.stringify(found));

  const ps = await importModule("tools/extract-text/page-scan.js");
  const OPS = { save: 10, restore: 11, transform: 12, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75, paintImageMaskXObject: 83, paintImageXObject: 85, paintInlineImageXObject: 86 };
  const area = 612 * 792;
  const logo = ps.imagesOnPage([10, 12, 85, 11], [[], [100, 0, 0, 40, 50, 700], ["img1", 400, 160], []], OPS, area);
  check("a small logo is measured on the page", logo.length === 1 && logo[0].pixels === 64000 && Math.abs(logo[0].cover - 4000 / area) < 1e-9);
  check("a page with its own text and a small logo isn't read again", ps.ocrNeed(500, logo) === "none");
  const chart = ps.imagesOnPage([10, 74, 12, 85, 75, 11], [[], [[2, 0, 0, 2, 0, 0], null], [200, 0, 0, 150, 0, 0], ["img2", 800, 600], [], []], OPS, area);
  check("a picture inside a form is measured with the form's scale", Math.abs(chart[0].cover - (4 * 200 * 150) / area) < 1e-9);
  check("a picture beside the page's own text is read", ps.ocrNeed(500, chart) === "images");
  check("a picture is placed where the page draws it", JSON.stringify(chart[0].corners) === JSON.stringify([[0, 0], [400, 0], [400, 300], [0, 300]]), JSON.stringify(chart[0].corners));
  const letterhead = ps.imagesOnPage([10, 12, 85, 11], [[], [100, 0, 0, 33, 40, 740], ["logo", 300, 100], []], OPS, area);
  check("a letterhead logo doesn't make every page get read", ps.ocrNeed(800, letterhead) === "none");
  const scan = [{ pixels: 2550 * 3300, cover: 1, corners: [[0, 0], [612, 0], [612, 792], [0, 792]] }];
  check("a scan that already has a text layer isn't read again", ps.ocrNeed(1500, scan) === "none");
  check("a scan with only a short stamp is read", ps.ocrNeed(40, scan) === "images" && ps.ocrNeed(5, scan) === "scan");
  check("a blank page or a page with only a short heading isn't read", ps.ocrNeed(0, []) === "none" && ps.ocrNeed(9, [], 2) === "none");
  check("a page whose text was turned into drawn shapes is read", ps.ocrNeed(0, [], 120) === "scan");
  check("paths drawn on the page are counted", ps.drawnPaths([91, 10, 91, 11, 91], { constructPath: 91 }) === 3);
  const view = [2, 0, 0, -2, 0, 1584];
  const regions = ps.imageRegions(chart, view, 1224, 1584);
  check("only the picture's part of the page is read", regions.length === 1 && JSON.stringify(regions[0]) === JSON.stringify({ x0: 0, y0: 976, x1: 808, y1: 1584 }), JSON.stringify(regions));
  const twoPics = [
    { pixels: 90000, cover: 0.1, corners: [[100, 100], [300, 100], [300, 300], [100, 300]] },
    { pixels: 90000, cover: 0.1, corners: [[290, 120], [500, 120], [500, 320], [290, 320]] },
    { pixels: 90000, cover: 0.1, corners: [[100, 500], [300, 500], [300, 700], [100, 700]] },
  ];
  const joined = ps.imageRegions(twoPics, view, 1224, 1584);
  check("overlapping pictures are read together, apart ones separately", joined.length === 2 && joined[1].x0 === 192 && joined[1].x1 === 1008 && joined[0].x1 === 608, JSON.stringify(joined));
  const native = ps.textBoxes([{ str: "Quarterly Report 2026", transform: [12, 0, 0, 12, 50, 700], width: 150 }, { str: "Thank you for all the work on the year", transform: [12, 0, 0, 12, 50, 650], width: 220 }], [1, 0, 0, -1, 0, 792]);
  check("the page's own text is measured where it is drawn", native.length === 2 && Math.round(native[0].x0) === 50 && Math.round(native[0].x1) === 200 && Math.round(native[0].y0) === 80 && Math.round(native[0].y1) === 95, JSON.stringify(native));
  const kept = ps.outsideText(
    [
      { words: [{ text: "Quarterly", quad: [52, 82, 110, 82, 110, 94, 52, 94] }, { text: "Rep0rt", quad: [114, 82, 160, 82, 160, 94, 114, 94] }, { text: "2026", quad: [164, 82, 198, 82, 198, 94, 164, 94] }] },
      { words: [{ text: "Sale", quad: [60, 300, 100, 300, 100, 320, 60, 320] }, { text: "of", quad: [104, 300, 120, 300, 120, 320, 104, 320] }, { text: "the", quad: [124, 300, 150, 300, 150, 320, 124, 320] }, { text: "year", quad: [154, 300, 200, 300, 200, 320, 154, 320] }] },
      { words: [{ text: "Thank", quad: [60, 400, 100, 400, 100, 420, 60, 420] }, { text: "you", quad: [104, 400, 130, 400, 130, 420, 104, 420] }, { text: "for", quad: [134, 400, 160, 400, 160, 420, 134, 420] }, { text: "all", quad: [164, 400, 180, 400, 180, 420, 164, 420] }, { text: "the", quad: [184, 400, 200, 400, 200, 420, 184, 420] }, { text: "work", quad: [204, 400, 240, 400, 240, 420, 204, 420] }] },
    ],
    native,
  );
  check("a misread copy of the page's own text isn't added", !kept.some((l) => l.words[0].text === "Quarterly"));
  check("captions in pictures are kept even when their words are common", kept.length === 2 && kept[0].words[0].text === "Sale" && kept[1].words[0].text === "Thank", JSON.stringify(kept.map((l) => l.words[0].text)));
  const [tw, th] = [400, 300];
  const forward = { 90: (x, y) => [th - y, x], 180: (x, y) => [tw - x, th - y], 270: (x, y) => [y, tw - x] };
  check(
    "words read on a turned page are put back where they are",
    [90, 180, 270].every((deg) => {
      const back = ps.unturn(deg, tw, th);
      return [
        [10, 20],
        [390, 5],
        [123, 288],
      ].every(([x, y]) => JSON.stringify(back(...forward[deg](x, y))) === JSON.stringify([x, y]));
    }),
  );
  const tiltedLines = (deg) => {
    const a = (deg * Math.PI) / 180;
    const rot = (x, y) => [100 + x * Math.cos(a) - y * Math.sin(a), 100 + x * Math.sin(a) + y * Math.cos(a)];
    const out = [];
    for (let line = 0; line < 4; line++) {
      for (let word = 2; word >= 0; word--) {
        const [x0, x1, y0, y1] = [word * 220, word * 220 + 200, line * 40, line * 40 + 28];
        out.push({ text: `${line}.${word}`, conf: 0.9, quad: [...rot(x0, y0), ...rot(x1, y0), ...rot(x1, y1), ...rot(x0, y1)] });
      }
    }
    return out;
  };
  const want = "0.0 0.1 0.2|1.0 1.1 1.2|2.0 2.1 2.2|3.0 3.1 3.2";
  for (const deg of [4, 6, 8, -6]) {
    const got = po.linesOf(tiltedLines(deg)).map((l) => l.text).join("|");
    check(`photo mode keeps lines apart in a photo tilted ${deg}°`, got === want, got);
  }
  const [rw, rh] = [760, 300];
  const tiltProb = new Float32Array(rw * rh);
  const tilt = (6 * Math.PI) / 180;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const u = (x - 20) * Math.cos(tilt) + (y - 20) * Math.sin(tilt);
      const v = -(x - 20) * Math.sin(tilt) + (y - 20) * Math.cos(tilt);
      if (u < 0 || v < 0 || v % 40 > 16 || v >= 160 || u % 220 > 180 || u >= 660) continue;
      tiltProb[y * rw + x] = 0.9;
    }
  }
  const tiltFound = po.boxes(tiltProb, rw, rh).map((quad) => {
    const cx = (quad[0] + quad[2] + quad[4] + quad[6]) / 4 - 20;
    const cy = (quad[1] + quad[3] + quad[5] + quad[7]) / 4 - 20;
    const u = cx * Math.cos(tilt) + cy * Math.sin(tilt);
    const v = -cx * Math.sin(tilt) + cy * Math.cos(tilt);
    return { text: `${Math.floor(v / 40)}.${Math.floor(u / 220)}`, conf: 0.9, quad };
  });
  const tiltText = po.linesOf(tiltFound).map((l) => l.text).join("|");
  check("photo mode reads a 6° tilted photo line by line", tiltFound.length === 12 && tiltText === want, `${tiltFound.length} ${tiltText}`);

  const { buildPdf, textOps, createEncoder, toUnicodeCmap, layerMatrix, fontFile } = await importModule("tools/extract-text/searchable-pdf.js");
  const ocr = { width: 1000, height: 500, lines: [{ words: [{ text: "Hello", quad: [100, 100, 300, 100, 300, 150, 100, 150] }, { text: "తెలుగు", quad: [320, 100, 520, 100, 520, 150, 320, 150] }] }] };
  const ops = textOps(ocr, 500, 250);
  check("searchable text is invisible", ops.startsWith("BT\n3 Tr\n"));
  check("searchable text keeps the words and the space between them", ops.includes("<00480065006C006C006F0020>") && ops.includes("<0C240C460C320C410C170C41>"));
  check("searchable text sits where the word was", ops.includes(" 50 175 Tm "), ops);
  const enc = createEncoder();
  const emoji = enc.hex("a\u{1F600}b\u{1F600}");
  check("an emoji is one character in the text layer", emoji === "0061D8000062D800", emoji);
  const cmap = toUnicodeCmap(enc);
  check("the text layer maps an emoji back to itself", cmap.includes("<D800> <D83DDE00>") && !cmap.includes("<D800> <D8FF>"));
  const rotations = [
    { name: "upright", t: [1, 0, 0, -1, -20, 780], h: 750, user: [120, 130], shown: [100, 650] },
    { name: "turned 90", t: [0, 1, 1, 0, -30, -20], h: 560, user: [120, 130], shown: [100, 100] },
    { name: "turned 180", t: [-1, 0, 0, 1, 580, -30], h: 750, user: [120, 130], shown: [460, 100] },
    { name: "turned 270", t: [0, -1, -1, 0, 780, 580], h: 560, user: [120, 130], shown: [650, 460] },
  ];
  for (const r of rotations) {
    const m = layerMatrix(r.t, r.h);
    const [u, y] = [r.shown[0], r.h - r.shown[1]];
    const x = m[0] * u + m[2] * y + m[4];
    const yy = m[1] * u + m[3] * y + m[5];
    check(`text layer lines up on a page ${r.name}`, Math.abs(x - r.user[0]) < 1e-6 && Math.abs(yy - r.user[1]) < 1e-6, `${m} -> ${x},${yy}`);
  }
  const textPdf = new Uint8Array(await (await buildPdf([{ width: 500, height: 250, ocr }])).arrayBuffer());
  const engine = await cachedEngine();
  const overlay = loadWorker("tools/extract-text/overlay-worker.js", engine);
  overlay.ctx.btoa = btoa;
  const q = await overlay.qpdf();
  q.FS.writeFile("/ocr.pdf", textPdf);
  check("searchable PDF output passes qpdf --check", q.callMain(["--check", "/ocr.pdf"]) === 0);
  const font = { file: fontFile(), toUnicode: toUnicodeCmap(enc) };
  const scanPdf = await samplePdf();
  const before = inspectPdf(q, scanPdf)?.pages || [];
  const merged = await overlay.run({ original: buf(scanPdf), layers: [{ page: 1, ops, width: 612, height: 792, matrix: [1, 0, 0, 1, 0, 0] }], font });
  check("text layer merges onto a scanned PDF", merged.ok, JSON.stringify(merged));
  if (merged.ok) {
    const out = new Uint8Array(merged.pdf);
    q.FS.writeFile("/merged.pdf", out);
    check("merged PDF passes qpdf --check", q.callMain(["--check", "/merged.pdf"]) === 0);
    const pages = inspectPdf(q, out)?.pages || [];
    const layers = (p) => Object.keys(p?.["/Resources"]?.["/XObject"] || {}).filter((k) => k.startsWith("/OcrText")).length;
    check("text layer goes only on the page that was read", pages.length === 3 && layers(pages[0]) === 1 && layers(pages[1]) === 0 && layers(pages[2]) === 0, JSON.stringify(pages.map((p) => p["/Resources"])));
    const imageOf = (pdf) => {
      const d = dumpPdf(q, pdf);
      const page = d.obj(d.json.pages[0].object);
      return JSON.stringify(d.obj(page["/Resources"]["/XObject"]["/Im0"]));
    };
    check("the page keeps its own pictures", imageOf(out) === imageOf(scanPdf));
  }
  const { createPdf } = await importModule("assets/js/pdf-writer.js");
  const boxed = createPdf();
  const [cat, kids, info, content, pageId] = [boxed.reserve(), boxed.reserve(), boxed.reserve(), boxed.reserve(), boxed.reserve()];
  const oldLayer = boxed.reserve();
  boxed.object(content, "", new TextEncoder().encode("0 0 1 rg 100 100 50 50 re f"));
  boxed.object(oldLayer, "/Type /XObject /Subtype /Form /BBox [0 0 1 1]", new TextEncoder().encode("0 0 m"));
  boxed.object(pageId, `<< /Type /Page /Parent ${kids} 0 R /MediaBox [0 0 600 800] /CropBox [100 30 580 780] /TrimBox [120 60 560 760] /Rotate 90 /Contents ${content} 0 R >>`);
  boxed.object(kids, `<< /Type /Pages /Count 1 /Kids [${pageId} 0 R] /Resources << /XObject << /OcrText ${oldLayer} 0 R >> >> >>`);
  boxed.object(cat, `<< /Type /Catalog /Pages ${kids} 0 R >>`);
  boxed.object(info, "<< >>");
  const boxedPdf = new Uint8Array(await boxed.finish(cat, info).arrayBuffer());
  const matrix = layerMatrix([0, 1, 1, 0, -30, -100], 480);
  const onBoxes = await overlay.run({ original: buf(boxedPdf), layers: [{ page: 1, ops, width: 750, height: 480, matrix }], font });
  check("text layer merges onto a turned page with crop and trim boxes", onBoxes.ok, JSON.stringify(onBoxes));
  if (onBoxes.ok) {
    const out = new Uint8Array(onBoxes.pdf);
    q.FS.writeFile("/boxed.pdf", out);
    check("merged turned page passes qpdf --check", q.callMain(["--check", "/boxed.pdf"]) === 0);
    const d = dumpPdf(q, out);
    const page = d.obj(d.json.pages[0].object);
    const xo = page["/Resources"]["/XObject"];
    const form = d.obj(xo["/OcrText1"]) || {};
    const text = (ref) => d.data(ref);
    check("the page keeps its boxes and turn", JSON.stringify([page["/MediaBox"], page["/CropBox"], page["/TrimBox"], page["/Rotate"]]) === JSON.stringify([[0, 0, 600, 800], [100, 30, 580, 780], [120, 60, 560, 760], 90]));
    const parts = d.json.pages[0].contents.map(text);
    check("the text layer is drawn first, from a clean state, and the page's own drawing is left as it was", parts.length === 2 && /^q\s+\/OcrText1 Do\s+Q\s*$/.test(parts[0]) && parts[1] === "0 0 1 rg 100 100 50 50 re f", JSON.stringify(parts));
    check("an inherited name isn't reused for the text layer", text(xo["/OcrText"]) === "0 0 m" && Boolean(xo["/OcrText1"]), JSON.stringify(xo));
    check("text layer is placed by the page's crop box and turn", JSON.stringify(form["/Matrix"]) === JSON.stringify(matrix) && JSON.stringify(matrix) === JSON.stringify([0, 1, -1, 0, 580, 30]), JSON.stringify(form["/Matrix"]));
  }
  const broken = await overlay.run({ original: buf(new TextEncoder().encode("%PDF-1.4\nnot really a pdf")), layers: [{ page: 1, ops, width: 10, height: 10, matrix: [1, 0, 0, 1, 0, 0] }], font });
  check("a damaged PDF gives a clear answer instead of a broken file", broken.ok === false && broken.error === "damaged", JSON.stringify(broken));
});

await section("Sign PDF", async () => {
  const { stampMatrix, keepOnPage, resizeMark, firstMark, repeatMark } = await importModule("tools/pdf-sign/placement.js");
  const page = { width: 600, height: 800 };
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const inside = (m, p) => m.x >= -1e-6 && m.y >= -1e-6 && m.x + m.w <= p.width + 1e-6 && m.y + m.h <= p.height + 1e-6;
  check("a signature maps to page coordinates from the bottom left", stampMatrix([1, 0, 0, -1, 0, 800], { x: 100, y: 200, w: 200, h: 100 }).join() === "200,0,0,100,100,500");
  check("a page twice the unit size halves the coordinates", stampMatrix([2, 0, 0, -2, 0, 800], { x: 100, y: 200, w: 200, h: 100 }).join() === "100,0,0,50,50,250");
  const far = keepOnPage({ x: 590, y: -40, w: 200, h: 50 }, page);
  check("a dragged signature stays on the page", inside(far, page) && far.x === 400 && far.y === 0 && far.w === 200);
  const big = resizeMark({ x: 500, y: 700, w: 50, h: 20 }, page, 900);
  check("resizing keeps the shape and stops at the page edge", inside(big, page) && near(big.h / big.w, 0.4) && near(big.w, 100));
  check("a signature can't be shrunk away", resizeMark({ x: 0, y: 0, w: 50, h: 20 }, page, -30).w === 12);
  check("a tall signature starts small enough for the page", inside(firstMark(6, page, { x: 590, y: 790 }), page));
  const copy = repeatMark({ x: 400, y: 750, w: 200, h: 50 }, page, { width: 842, height: 595 });
  check("a copy on another page size keeps its size and corner", copy.w === 200 && near(copy.x + copy.w, 842) && near(copy.y + copy.h, 595));
  check("a copy is shrunk to fit a tiny page", inside(repeatMark({ x: 10, y: 10, w: 300, h: 200 }, page, { width: 100, height: 100 }), { width: 100, height: 100 }));

  const { strokePieces, inkBox, inkOps } = await importModule("tools/pdf-sign/ink.js");
  const points = Array.from({ length: 30 }, (_, i) => ({ x: 100 + i * 20, y: 200 + 60 * Math.sin(i / 3), t: i * 12, pressure: 0 }));
  const pieces = strokePieces(points, 8);
  check("a drawn line runs from its first point to its last without gaps", pieces[0].x0 === 100 && near(pieces.at(-1).x3, points.at(-1).x) && near(pieces.at(-1).y3, points.at(-1).y) && pieces.every((p, i) => !i || (near(p.x0, pieces[i - 1].x3) && near(p.y0, pieces[i - 1].y3))));
  check("line width changes smoothly", pieces.every((p, i) => p.width > 3 && p.width < 11 && (!i || Math.abs(p.width - pieces[i - 1].width) < 1.3)));
  const firm = strokePieces(points.map((p) => ({ ...p, pressure: 0.9 })), 8);
  const light = strokePieces(points.map((p) => ({ ...p, pressure: 0.2 })), 8);
  check("pen pressure changes the line width", firm[5].width > light[5].width * 2);
  check("a single tap leaves a dot", strokePieces([points[0]], 8).length === 1);
  const box = inkBox(pieces);
  const ops = inkOps(pieces, [22, 53, 158], box);
  const numbers = [...ops.matchAll(/^([\d.]+) w ([\d.-]+) ([\d.-]+) m/gm)].map((m) => m.slice(1).map(Number));
  check("PDF lines stay inside the signature's box, right way up", numbers.length === pieces.length && numbers.every(([w, x, y]) => x >= w / 2 && x <= box.width - w / 2 && y >= w / 2 && y <= box.height - w / 2) && Math.abs(numbers[0][2] - (box.height - (200 - box.y))) < 0.01 && !/NaN|e-/.test(ops));

  const { liftInk, keepPicture, hasClearPixels } = await importModule("tools/pdf-sign/paper.js");
  const [w, h] = [400, 160];
  const photo = (ink, paper) => {
    const px = new Uint8ClampedArray(w * h * 4);
    let seed = 7;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const on = ink && x > 80 && x < 320 && Math.abs(y - 80 - 30 * Math.sin(x / 18)) < 3;
        const light = 1 - 0.45 * (x / w);
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const noise = (seed >> 16) % 7 - 3;
        for (let c = 0; c < 3; c++) px[(y * w + x) * 4 + c] = (on ? ink[c] : paper[c]) * light + noise;
        px[(y * w + x) * 4 + 3] = 255;
      }
    }
    return px;
  };
  const lifted = liftInk(photo([20, 40, 150], [225, 218, 205]), w, h);
  check("paper removal trims to the signature", lifted && Math.abs(lifted.width - 243) < 10 && Math.abs(lifted.height - 69) < 10, JSON.stringify(lifted && [lifted.width, lifted.height]));
  const clear = lifted ? lifted.alpha.filter((a) => a === 0).length / lifted.alpha.length : 0;
  const solid = lifted ? lifted.alpha.findIndex((a) => a > 250) : -1;
  check("paper removal clears shaded paper and keeps blue ink blue", clear > 0.7 && clear < 0.95 && solid >= 0 && lifted.rgb[solid * 3 + 2] > lifted.rgb[solid * 3] + 60, `${clear}`);
  check("paper removal finds nothing on an empty sheet", liftInk(photo(null, [225, 218, 205]), w, h) === null);
  const plainPicture = keepPicture(photo([0, 0, 0], [255, 255, 255]), w, h);
  check("a picture kept as it is stays whole", plainPicture.alpha === null && plainPicture.width === w);
  const cut = new Uint8ClampedArray(w * h * 4);
  for (let y = 60; y < 90; y++) for (let x = 100; x < 200; x++) cut[(y * w + x) * 4 + 3] = 255;
  check("a transparent picture is recognized and trimmed", hasClearPixels(cut) && !hasClearPixels(photo(null, [255, 255, 255])) && keepPicture(cut, w, h).width === 104);
  check("an empty transparent picture gives nothing", keepPicture(new Uint8ClampedArray(w * h * 4), w, h) === null);

  const html = read("tools/pdf-sign/index.html");
  const app = read("tools/pdf-sign/app.js");
  check("the sign page says it isn't a certificate signature", /not a certificate-based digital signature/.test(html));
  check("signatures are never stored", !/localStorage|sessionStorage|indexedDB|caches\.|document\.cookie/.test(app));
  check("sign locks its page and settings while it saves", app.includes("stage.inert = on;") && app.includes("options.inert = on;"));
});

await section("ZIP from files on disk", async () => {
  const { crc32, crc32Async, buildZip } = await importModule("assets/js/zip.js");
  const big = new Uint8Array(20 * 1024 * 1024 + 123);
  for (let i = 0; i < big.length; i += 997) big[i] = i & 255;
  check("chunked crc32 matches", (await crc32Async(big)) === crc32(big) && (await crc32Async(new Blob([big]))) === crc32(big));
  const zip = new Uint8Array(await (await buildZip([{ name: "a.txt", blob: new Blob([ascii("hello")]) }, { name: "b.txt", bytes: ascii("world") }])).arrayBuffer());
  const view = new DataView(zip.buffer);
  const end = zip.length - 22;
  check("ZIP from blobs lists both files", view.getUint32(end, true) === 0x06054b50 && view.getUint16(end + 10, true) === 2);
  check("ZIP from blobs has the right CRC and size", view.getUint32(14, true) === crc32(ascii("hello")) && view.getUint32(18, true) === 5);
  check("ZIP from blobs keeps the data", new TextDecoder().decode(zip.subarray(35, 40)) === "hello");
});

await section("Form filler text layout", async () => {
  const { encodeText, standardMeasure, wrapText, layoutText, layoutList, textOps, planLook } = await importModule("tools/pdf-form-filler/form-text.js");
  const measure = standardMeasure("Helvetica");
  check("standard widths match Helvetica", Math.abs(measure("Hello") - 2.278) < 0.001 && Math.abs(standardMeasure("Times-Bold")("W") - 1) < 0.001 && standardMeasure("Courier")("abc").toFixed(1) === "1.8");
  check("text the standard fonts can't show is refused", encodeText("₹") === null && encodeText("తె") === null && encodeText("Ł") === null && encodeText("\u0081") === null);
  check("curly quotes, dashes and the euro sign keep their codes", encodeText("€“”–é").join() === "128,147,148,150,233");
  const lines = wrapText("one two three\n\nabcdefghijkl", 4, (t) => t.length * 0.6);
  check("long words and empty lines wrap", lines.join("|") === "one|two|three||abcdef|ghijkl", lines.join("|"));
  const box = { width: 100, height: 20, measure };
  const fit = layoutText({ ...box, text: "A fairly long answer that has to shrink" });
  check("automatic size shrinks text to the box", !fit.overflow && fit.size < 7 && measure(fit.lines[0].text) * fit.size <= 96.01);
  check("fixed size reports text that doesn't fit", layoutText({ ...box, text: "A fairly long answer that has to shrink", size: 12 }).overflow && !layoutText({ ...box, text: "Short", size: 12 }).overflow);
  const right = layoutText({ ...box, text: "Right", size: 10, align: 2 }).lines[0].x;
  const middle = layoutText({ ...box, text: "Right", size: 10, align: 1 }).lines[0].x;
  check("text is placed left, centered or right", Math.abs(right - (98 - measure("Right") * 10)) < 0.01 && Math.abs(middle - (50 - measure("Right") * 5)) < 0.01);
  const many = layoutText({ ...box, height: 60, text: "word ".repeat(60), multiline: true });
  check("several lines shrink until they fit and stay in order", !many.overflow && many.size < 12 && many.lines.every((l, i) => !i || l.y < many.lines[i - 1].y) && many.lines.at(-1).y > 0);
  const cells = layoutText({ ...box, text: "12", size: 10, cells: 4, align: 2 }).lines;
  check("comb text sits in the middle of its cells", Math.abs(cells[0].x + measure("1") * 5 - 62.5) < 0.01 && Math.abs(cells[1].x + measure("2") * 5 - 87.5) < 0.01);
  const options = Array.from({ length: 10 }, (_, i) => ({ value: String(i), text: `Row ${i}` }));
  const list = layoutList({ options, chosen: ["8"], width: 100, height: 50, size: 10 });
  check("a list scrolls to the chosen row", list.top === 6 && list.lines.some((l) => l.text === "Row 8" && l.y > 0) && (list.bars.match(/re f/g) || []).length === 1, JSON.stringify(list));
  check("drawn text is hex, so brackets need no escaping", textOps([{ text: "(a)", x: 1, y: 2 }], 9, [0, 0, 0.5]) === "BT 0 0 0.5 rg /QF 9 Tf\n1 0 0 1 1 2 Tm <286129> Tj\nET\n");
  const combo = planLook({ kind: "combo", options: [{ value: "TS", text: "Telangana" }] }, { width: 100, height: 20, align: 0, borderWidth: 1, style: { family: "Helvetica", bold: false, size: 10, color: [0, 0, 0] } }, "TS");
  check("a dropdown shows the choice's text, not its code", combo.plain && combo.lines[0].text === "Telangana");
});

await section("Document Scanner engine", async () => {
  const {
    fullCorners,
    rotateCorners,
    isConvexQuad,
    orderCorners,
    estimateOutputSize,
    pageRatio,
    warpRgba,
    detectCorners,
    enhanceScan,
    pack1Bit,
  } = await importModule("tools/document-scanner/scan-engine.js");

  const start = [
    { x: 0.12, y: 0.18 },
    { x: 0.86, y: 0.14 },
    { x: 0.9, y: 0.84 },
    { x: 0.1, y: 0.88 },
  ];
  const fullTurn = rotateCorners(start, 4);
  check(
    "rotating corners 4 times returns to start",
    fullTurn.every((p, i) => Math.abs(p.x - start[i].x) < 1e-9 && Math.abs(p.y - start[i].y) < 1e-9),
  );
  check("convex quad passes and bow-tie fails", isConvexQuad(start) && !isConvexQuad([start[0], start[2], start[1], start[3]]));
  const ordered = orderCorners([start[2], start[0], start[3], start[1]]);
  check("orderCorners restores TL, TR, BR, BL order", ordered[0].x === 0.12 && ordered[1].x === 0.86 && ordered[2].x === 0.9 && ordered[3].x === 0.1);

  const a4 = estimateOutputSize(fullCorners(), 1000, 1400, "a4");
  const idLand = estimateOutputSize(fullCorners(), 1200, 700, "id");
  check("estimateOutputSize matches A4 portrait and ID card landscape ratios", Math.abs(a4.width / a4.height - 210 / 297) < 0.01 && Math.abs(idLand.width / idLand.height - 85.6 / 53.98) < 0.01);

  const sw = 200;
  const sh = 240;
  const docScene = new Uint8ClampedArray(sw * sh * 4);
  const poly = [
    { x: 34, y: 28 },
    { x: 168, y: 40 },
    { x: 176, y: 206 },
    { x: 24, y: 196 },
  ];
  const insidePoly = (x, y) => {
    for (let i = 0; i < 4; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % 4];
      if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < 0) return false;
    }
    return true;
  };
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      const inDoc = insidePoly(x, y);
      const shade = inDoc ? 236 : 36;
      docScene[i] = shade;
      docScene[i + 1] = shade;
      docScene[i + 2] = shade;
      docScene[i + 3] = 255;
    }
  }
  const det = detectCorners(docScene, sw, sh);
  const maxErr = det.detected
    ? Math.max(...det.corners.map((c, idx) => Math.hypot(c.x * (sw - 1) - poly[idx].x, c.y * (sh - 1) - poly[idx].y)))
    : Infinity;
  check("detectCorners locates a tilted white page on a dark desk", det.detected && maxErr < 10, `detected=${det.detected} maxErr=${maxErr.toFixed(1)}`);

  const blank = new Uint8ClampedArray(120 * 120 * 4).fill(240);
  check("detectCorners falls back cleanly on a uniform image", !detectCorners(blank, 120, 120).detected);

  const warped = warpRgba(docScene, sw, sh, det.corners, 120, 160, 0);
  const mid = ((80 * 120) + 60) * 4;
  check("warpRgba unwraps the detected page cleanly", warped[mid] > 210 && warped[mid + 1] > 210 && warped[mid + 2] > 210);

  const ew = 160;
  const eh = 120;
  const shadowed = new Uint8ClampedArray(ew * eh * 4);
  for (let y = 0; y < eh; y++) {
    for (let x = 0; x < ew; x++) {
      const i = (y * ew + x) * 4;
      const bg = x < 80 ? 130 : 235;
      const isText = y >= 50 && y <= 55 && x >= 20 && x <= 140;
      const isBlueStamp = y >= 82 && y <= 96 && x >= 100 && x <= 125;
      if (isText) {
        shadowed[i] = Math.round(bg * 0.18);
        shadowed[i + 1] = Math.round(bg * 0.18);
        shadowed[i + 2] = Math.round(bg * 0.18);
      } else if (isBlueStamp) {
        shadowed[i] = 25;
        shadowed[i + 1] = 65;
        shadowed[i + 2] = 215;
      } else {
        shadowed[i] = bg;
        shadowed[i + 1] = Math.round(bg * 0.96);
        shadowed[i + 2] = Math.round(bg * 0.85);
      }
      shadowed[i + 3] = 255;
    }
  }
  const px = (buf, x, y) => {
    const o = (y * ew + x) * 4;
    return [buf[o], buf[o + 1], buf[o + 2]];
  };
  const cleanColor = enhanceScan(shadowed, ew, eh, { mode: "color", strength: 50 });
  const cleanGray = enhanceScan(shadowed, ew, eh, { mode: "gray", strength: 50 });
  const cleanBw = enhanceScan(shadowed, ew, eh, { mode: "bw", strength: 50 });
  const leftPaper = px(cleanColor, 20, 20);
  const darkInk = px(cleanColor, 40, 52);
  const stamp = px(cleanColor, 112, 88);
  check("Clean color lifts shadowed paper to white while keeping ink dark and blue stamps blue", leftPaper[0] > 235 && leftPaper[2] > 230 && darkInk[0] < 90 && stamp[2] - stamp[0] > 90, JSON.stringify({ leftPaper, darkInk, stamp }));
  check("Grayscale removes shadow gradient and outputs neutral gray", px(cleanGray, 20, 20)[0] > 235 && px(cleanGray, 40, 52)[0] < 80 && px(cleanGray, 112, 88)[0] === px(cleanGray, 112, 88)[2]);
  check("Black & white outputs crisp binary black text on white paper", px(cleanBw, 20, 20)[0] === 255 && px(cleanBw, 40, 52)[0] === 0 && px(cleanBw, 120, 52)[0] === 0);

  const bitTest = new Uint8ClampedArray(10 * 2 * 4);
  for (let i = 0; i < 20; i++) {
    const v = i % 2 === 0 ? 255 : 0;
    bitTest[i * 4] = bitTest[i * 4 + 1] = bitTest[i * 4 + 2] = v;
    bitTest[i * 4 + 3] = 255;
  }
  const packed = pack1Bit(bitTest, 10, 2);
  check("pack1Bit packs 10px rows MSB-first into 2 bytes per row", packed.length === 4 && packed[0] === 0xaa && packed[1] === 0x80 && packed[2] === 0xaa && packed[3] === 0x80, JSON.stringify([...packed]));

  const at = (buf, w, x, y) => [...buf.subarray((y * w + x) * 4, (y * w + x) * 4 + 3)];
  const paint = (w, h, color) => {
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = color(x, y);
        const o = (y * w + x) * 4;
        buf[o] = c[0] ?? c;
        buf[o + 1] = c[1] ?? c;
        buf[o + 2] = c[2] ?? c;
        buf[o + 3] = 255;
      }
    }
    return buf;
  };
  const depthIn = (quad, x, y) =>
    Math.min(
      ...quad.map((a, i) => {
        const b = quad[(i + 1) % 4];
        return ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y);
      }),
    );
  const missBy = (found, quad, w, h) =>
    found.detected ? Math.max(...found.corners.map((c, i) => Math.hypot(c.x * (w - 1) - quad[i].x, c.y * (h - 1) - quad[i].y))) : Infinity;

  const flatPage = paint(500, 700, (x, y) => {
    if (y < 90) return [20, 60, 120];
    const inTable = x >= 40 && x <= 460 && y >= 150 && y <= 560;
    if (inTable && ((x - 40) % 105 < 2 || (y - 150) % 41 < 2)) return 40;
    if (x > 50 && x < 440 && y > 600 && y % 18 < 5 && x % 9 < 6) return 60;
    return 255;
  });
  check("a flat page with a header bar and a table isn't cropped", !detectCorners(flatPage, 500, 700).detected);

  const framed = [{ x: 70, y: 60 }, { x: 420, y: 80 }, { x: 440, y: 560 }, { x: 50, y: 540 }];
  const frameScene = paint(500, 640, (x, y) => {
    const depth = depthIn(framed, x, y);
    if (depth < 0) return [96, 72, 50];
    return depth > 40 && depth < 44 ? 30 : 235;
  });
  const frameMiss = missBy(detectCorners(frameScene, 500, 640), framed, 500, 640);
  check("a printed frame inside the page isn't taken for its edge", frameMiss < 12, `off by ${frameMiss.toFixed(1)} px`);

  const paleScene = paint(500, 640, (x, y) => (depthIn(framed, x, y) < 0 ? [186, 176, 160] : [232, 231, 228]));
  const paleMiss = missBy(detectCorners(paleScene, 500, 640), framed, 500, 640);
  check("white paper on a light desk is found at its edge", paleMiss < 12, `off by ${paleMiss.toFixed(1)} px`);

  const shoot = (tilt, turn) => {
    const [w, h] = [3000, 4000];
    const [ct, st, cz, sz] = [Math.cos(tilt), Math.sin(tilt), Math.cos(turn), Math.sin(turn)];
    return [[-105, -148.5], [105, -148.5], [105, 148.5], [-105, 148.5]].map(([x, y]) => {
      const [rx, ry] = [x * cz - y * sz, x * sz + y * cz];
      const z = 620 + ry * st;
      return { x: (w / 2 + (3000 * rx) / z) / w, y: (h / 2 + (3000 * ry * ct) / z) / h };
    });
  };
  for (const [tilt, turn] of [[0.45, 0], [0.6, 0.12], [0.9, 0.05]]) {
    const { ratio } = pageRatio(shoot(tilt, turn), 3000, 4000);
    check(`an A4 page tilted ${Math.round((tilt * 180) / Math.PI)} degrees keeps its proportions`, Math.abs(ratio * (297 / 210) - 1) < 0.04, `ratio ${ratio.toFixed(3)}`);
  }
  const steep = estimateOutputSize(shoot(0.9, 0.05), 3000, 4000, "a4");
  check("the A4 shape stays portrait for a steeply tilted page", steep.width < steep.height, JSON.stringify(steep));

  check("corners in reverse order are refused", !isConvexQuad([start[1], start[0], start[3], start[2]]));

  const quarters = paint(80, 60, (x, y) => (y < 30 ? (x < 40 ? [250, 0, 0] : [0, 250, 0]) : x < 40 ? [0, 0, 250] : [250, 250, 0]));
  const names = { "250,0,0": "red", "0,250,0": "green", "0,0,250": "blue", "250,250,0": "yellow" };
  const inset = [{ x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }];
  for (const [rotation, want] of [[0, "red green yellow blue"], [90, "blue red green yellow"], [180, "yellow blue red green"], [270, "green yellow blue red"]]) {
    const [w, h] = rotation % 180 ? [60, 80] : [80, 60];
    for (const corners of [fullCorners(), inset]) {
      const out = warpRgba(quarters, 80, 60, corners, w, h, rotation);
      const got = [[6, 6], [w - 7, 6], [w - 7, h - 7], [6, h - 7]].map(([x, y]) => names[at(out, w, x, y)]).join(" ");
      check(`a page turned ${rotation} degrees is saved the right way round`, got === want, got);
    }
  }

  const blocks = (size) => {
    const u = size / 100;
    const inside = (x, y, [x0, y0, x1, y1]) => x >= x0 * u && x < x1 * u && y >= y0 * u && y < y1 * u;
    return paint(size, size, (x, y) => {
      const light = 0.72 + (0.28 * x) / size;
      if (y < 12 * u) return [24 * light, 26 * light, 30 * light];
      if (inside(x, y, [10, 25, 45, 55])) return [28 * light, 28 * light, 28 * light];
      if (inside(x, y, [55, 25, 90, 55])) return [200 * light, 30 * light, 36 * light];
      if (y > 65 * u && y < 90 * u && x > 10 * u && x < 90 * u && (y / u) % 8 < 3) return 50 * light;
      return [240 * light, 236 * light, 226 * light];
    });
  };
  const spots = (buf, size) => Object.fromEntries(
    Object.entries({ band: [50, 6], black: [27, 40], red: [72, 40], paper: [50, 60] }).map(([k, [x, y]]) => [k, at(buf, size, (x * size) / 100, (y * size) / 100)]),
  );
  const page300 = blocks(300);
  for (const mode of ["color", "gray", "bw"]) {
    const out = spots(enhanceScan(page300, 300, 300, { mode, strength: 50 }), 300);
    const solid = Math.max(...out.band, ...out.black) < 60 && Math.min(...out.paper) > 235;
    const red = mode !== "color" || (out.red[0] > 170 && out.red[1] < 70);
    check(`solid blocks stay solid in the ${mode} look`, solid && red, JSON.stringify(out));
    const own = new Uint8ClampedArray(page300);
    enhanceScan(own, 300, 300, { mode, strength: 50, inPlace: true });
    check(`the ${mode} look gives the same result when it reuses the buffer`, Buffer.compare(Buffer.from(own), Buffer.from(enhanceScan(page300, 300, 300, { mode, strength: 50 }))) === 0);
  }

  const strokes = (size) => paint(size, size, (x, y) => ((x / size) * 20) % 2 < 1 && y > size * 0.1 && y < size * 0.9 ? 118 : 236);
  const inkShare = (size) => {
    const out = enhanceScan(strokes(size), size, size, { mode: "bw", strength: 50, inPlace: true });
    let ink = 0;
    for (let i = 0; i < out.length; i += 4) if (!out[i]) ink++;
    return ink / (size * size);
  };
  const [small, large] = [inkShare(700), inkShare(2100)];
  check("Black & white looks the same in the preview and the full-size file", Math.abs(small - large) < 0.03, `${small.toFixed(3)} and ${large.toFixed(3)}`);

  const twoColor = paint(160, 120, (x) => (x < 80 ? [200, 10, 10] : [10, 110, 10]));
  const twoColorGray = at(enhanceScan(twoColor, 160, 120, { mode: "gray", strength: 50 }), 160, 30, 60);
  const twoColorClean = at(enhanceScan(twoColor, 160, 120, { mode: "color", strength: 50 }), 160, 30, 60);
  check(
    "a colored page with no neutral paper doesn't wash out to white",
    twoColorGray[0] < 120 && twoColorClean[0] > 200 && twoColorClean[1] < 20,
    JSON.stringify({ twoColorGray, twoColorClean }),
  );

  const sparsePaper = paint(160, 120, (x, y) => {
    if (x < 8 && y < 8) return [240, 240, 240];
    if (x < 54) return [160, 10, 10];
    return x < 107 ? [10, 85, 10] : [10, 10, 240];
  });
  const sparseGray = at(enhanceScan(sparsePaper, 160, 120, { mode: "gray", strength: 50 }), 160, 140, 100);
  const sparseClean = at(enhanceScan(sparsePaper, 160, 120, { mode: "color", strength: 50 }), 160, 140, 100);
  check(
    "a colored page with very little white paper keeps its far side intact",
    sparseGray[0] < 60 && sparseClean[2] > 200 && sparseClean[0] < 20,
    JSON.stringify({ sparseGray, sparseClean }),
  );
});

await section("Document Scanner PDF", async () => {
  const { buildScanPdf, placeScan } = await importModule("tools/document-scanner/scan-pdf.js");
  const drawn = placeScan({ width: 1654, height: 2339, ptPerPx: 72 / 200 }, "fit", 0);
  check("a PDF page drawn at 200 DPI keeps its size on Fit to scan", Math.abs(drawn.pageW - 595.4) < 1 && Math.abs(drawn.pageH - 842) < 1, JSON.stringify(drawn));
  const wide = placeScan({ width: 2000, height: 1000, ptPerPx: 0.75 }, "a4", 18);
  check("a wide scan gets a sideways A4 page inside its margin", wide.pageW > wide.pageH && Math.abs(wide.x - 18) < 0.01 && Math.abs(wide.w / wide.h - 2) < 0.001, JSON.stringify(wide));
  const item = (pdfKind, width) => ({ pdfKind, width, height: 100, ptPerPx: 0.75, bytes: ascii("data-" + pdfKind) });
  const bytes = Buffer.from(await buildScanPdf([item("bw1", 80), item("grayJpeg", 90), item("rgbJpeg", 70)], "letter", 0).arrayBuffer());
  const text = bytes.toString("latin1");
  const image = (width) => text.match(new RegExp(`/Width ${width} [^\\n]*`))?.[0] || "";
  check("each kind of page is labeled with its own color space and filter", /DeviceGray.*Component 1 .*Flate/.test(image(80)) && /DeviceGray.*Component 8 .*DCT/.test(image(90)) && /DeviceRGB.*Component 8 .*DCT/.test(image(70)));
  const offsets = [...text.slice(text.lastIndexOf("\nxref")).matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]));
  check("the PDF's object table points at every object", offsets.length === 12 && offsets.every((o, i) => text.startsWith(`${i + 1} 0 obj`, o)));
  check("the PDF lists its pages in order", /\/Count 3 \/Kids \[6 0 R 9 0 R 12 0 R\]/.test(text));
});

function withGlobals(values) {
  const before = Object.keys(values).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  for (const [k, value] of Object.entries(values)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  return () => {
    for (const [k, old] of before) {
      if (old) Object.defineProperty(globalThis, k, old);
      else delete globalThis[k];
    }
  };
}

class FakeImageData {
  constructor(data, width, height) {
    Object.assign(this, { data, width, height });
  }
}

await section("Document Scanner worker", async () => {
  const photo = { width: 200, height: 260, data: new Uint8ClampedArray(200 * 260 * 4) };
  for (let y = 0; y < 260; y++) {
    for (let x = 0; x < 200; x++) photo.data.fill(x > 30 && x < 170 && y > 25 && y < 235 ? 238 : 60, (y * 200 + x) * 4, (y * 200 + x) * 4 + 4);
  }
  const drawn = new WeakMap();
  class FakeCanvas {
    constructor(width, height) {
      Object.assign(this, { width, height, data: new Uint8ClampedArray(width * height * 4) });
    }
    getContext() {
      return {
        fillRect() {},
        putImageData: (image) => (this.data = image.data),
        drawImage: (bitmap) => (this.data = new Uint8ClampedArray(bitmap.data)),
        getImageData: () => ({ data: this.data }),
      };
    }
    async convertToBlob({ type }) {
      const blob = new Blob([this.data], { type });
      drawn.set(blob, { width: this.width, height: this.height, data: this.data });
      return blob;
    }
  }
  const replies = [];
  const restore = withGlobals({
    self: { postMessage: (m) => replies.push(m) },
    ImageData: FakeImageData,
    OffscreenCanvas: FakeCanvas,
    createImageBitmap: async (blob) => {
      if (blob.name === "broken.jpg") throw new Error("can't decode");
      return { ...(drawn.get(blob) || photo), close() {} };
    },
  });
  try {
    await importModule("tools/document-scanner/scan-worker.js");
    let id = 0;
    const run = async (job) => {
      await globalThis.self.onmessage({ data: { id: ++id, ...job } });
      return replies.find((m) => m.id === id && "ok" in m);
    };
    const jpeg = (name) => new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])], name, { type: "image/jpeg" });
    const look = { mode: "color", strength: 50 };
    const pages = [];
    for (let pageId = 1; pageId <= 5; pageId++) pages.push(await run({ action: "prepareImage", pageId, file: jpeg("ok.jpg"), previewMax: 1100, look }));
    const [first] = pages;
    check("a photo is cropped to the paper and gets a preview and a thumbnail", first?.ok && first.detected && first.corners[0].x > 0.1 && first.preview.size > 0 && first.thumb.size > 0);
    const fromPdf = await run({ action: "preparePdfPage", pageId: 9, rgba: new Uint8ClampedArray(photo.data), width: 200, height: 260, look });
    check("a PDF page starts whole and keeps the found edges for Auto-detect", fromPdf?.ok && fromPdf.corners[0].x === 0 && fromPdf.found[0].x > 0.1);
    const shape = { corners: first.corners, rotation: 0, aspect: "auto", mode: "bw", strength: 50 };
    const again = await run({ action: "renderPreview", pageId: 1, preview: first.preview, previewWidth: 200, previewHeight: 260, maxSide: 1000, ...shape });
    check("a page that left the worker's memory still renders", again?.ok && again.width > 100 && again.rgba.length === again.width * again.height * 4);
    const broken = await run({ action: "prepareImage", pageId: 6, file: jpeg("broken.jpg"), previewMax: 1100, look });
    check("a photo that can't be decoded gets an answer", broken?.ok === false && broken.error === "decode", JSON.stringify(broken));
    const gray = await run({ action: "processPage", file: jpeg("ok.jpg"), ...shape, mode: "gray", format: "pdf", quality: 85 });
    check("a grayscale page is labeled RGB when the JPEG encoder can't load", gray?.ok && gray.pdfKind === "rgbJpeg", gray?.pdfKind);
    const bw = await run({ action: "processPage", file: jpeg("ok.jpg"), ...shape, format: "pdf", quality: 85 });
    check("a Black & white page is packed at 1 bit per pixel", bw?.pdfKind === "bw1" && zlib.inflateSync(bw.bytes).length === Math.ceil(bw.width / 8) * bw.height);
  } finally {
    restore();
  }
});

function fakePage(html) {
  const VOID = new Set(["input", "link", "meta", "img", "br", "path"]);
  const matches = (el, part) => {
    const [, tag, rest] = part.match(/^([a-z0-9]*)(.*)$/i);
    if ((tag && el.tag !== tag) || (rest.endsWith(":checked") && !el.checked)) return false;
    return [...rest.matchAll(/\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, cls, name, value]) =>
      cls ? el.className.split(" ").includes(cls) : name in el.attrs && (value === undefined || el.attrs[name] === value),
    );
  };
  class FakeElement {
    constructor(tag, attrs = {}) {
      Object.assign(this, { tag, attrs, children: [], parentElement: null, listeners: {}, text: "", files: [] });
      Object.assign(this, { value: attrs.value ?? "", checked: "checked" in attrs, hidden: "hidden" in attrs, disabled: "disabled" in attrs, inert: false });
      this.style = { setProperty() {} };
      this.classList = { add() {}, remove() {}, toggle() {} };
      this.dataset = new Proxy(attrs, {
        get: (a, k) => a["data-" + String(k).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())],
        set: (a, k, v) => ((a["data-" + k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())] = String(v)), true),
      });
    }
    get className() { return this.attrs.class || ""; }
    set className(v) { this.attrs.class = v; }
    get textContent() { return this.text + this.children.map((c) => c.textContent).join(""); }
    set textContent(v) { this.children = []; this.text = String(v); }
    set innerHTML(v) { this.text = ""; this.children = []; build(this, v); }
    get lastElementChild() { return this.children.at(-1); }
    get clientWidth() { return 700; }
    get valueAsNumber() { return this.value === "" ? NaN : Number(this.value); }
    get validity() { return { valid: true }; }
    append(...items) {
      for (const item of items) {
        const el = item instanceof FakeElement ? item : Object.assign(new FakeElement("#text"), { text: String(item) });
        el.remove();
        el.parentElement = this;
        this.children.push(el);
      }
    }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    setAttribute(name, value) { this.attrs[name] = String(value); }
    getAttribute(name) { return this.attrs[name] ?? null; }
    toggleAttribute(name, on) { if (on) this.attrs[name] = ""; else delete this.attrs[name]; }
    removeAttribute(name) { delete this.attrs[name]; }
    get firstElementChild() { return this.children[0] || null; }
    get content() { return this.attrs.content ?? { firstElementChild: this.firstElementChild }; }
    set content(v) { this.attrs.content = v; }
    contains(el) { return el === this || this.all().includes(el); }
    insertBefore(el, next) { this.append(el); this.children.pop(); this.children.splice(this.children.indexOf(next), 0, el); }
    prepend(el) { this.append(el); this.children.unshift(this.children.pop()); }
    replaceWith(el) { this.parentElement.insertBefore(el, this); this.remove(); }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this); }
    after(el) { const list = this.parentElement.children; el.parentElement = this.parentElement; list.splice(list.indexOf(this) + 1, 0, el); }
    cloneNode() {
      const copy = Object.assign(new FakeElement(this.tag, { ...this.attrs }), { text: this.text, hidden: this.hidden });
      copy.append(...this.children.map((c) => c.cloneNode()));
      return copy;
    }
    select() {}
    all() { return this.children.flatMap((c) => [c, ...c.all()]); }
    querySelectorAll(selector) {
      const parts = selector.split(" ");
      const last = parts.pop();
      return this.all().filter((el) => matches(el, last) && parts.every((p) => el.closest(p)));
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    closest(selector) { return matches(this, selector) ? this : this.parentElement?.closest(selector) || null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    fire(type, event = {}) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, stopPropagation() {}, ...event }); }
    click() { if (!this.disabled) this.fire("click"); }
    focus() {}
    scrollIntoView() {}
    setPointerCapture() {}
    getBoundingClientRect() { return { left: 0, top: 0, width: 700, height: 500 }; }
    getContext() {
      return new Proxy({}, { get: (t, k) => t[k] ?? (k === "getImageData" ? (x, y, w, h) => new FakeImageData(new Uint8ClampedArray(w * h * 4), w, h) : () => {}) });
    }
  }
  function build(root, source) {
    let parent = root;
    for (const [, close, tag, attrText, text] of source.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>|([^<]+)/gi)) {
      if (text) {
        if (text.trim() && !parent.children.length) parent.text += text.trim();
      } else if (close) {
        for (let el = parent; el && el !== root; el = el.parentElement) if (el.tag === tag) { parent = el.parentElement; break; }
      } else {
        const el = new FakeElement(tag, Object.fromEntries([...attrText.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], m[2] ?? ""])));
        parent.append(el);
        if (!VOID.has(tag) && !attrText.endsWith("/")) parent = el;
      }
    }
  }
  const root = new FakeElement("html");
  build(root, html.slice(html.indexOf("<head>")).replace(/<!--[\s\S]*?-->|<(script|style)[\s\S]*?<\/\1>/g, ""));
  for (const el of root.querySelectorAll("select")) el.value = (el.querySelector("option[selected]") || el.querySelector("option"))?.attrs.value ?? "";
  return {
    documentElement: root,
    querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
    getElementById: (id) => root.all().find((el) => el.attrs.id === id) || null,
    createElement: (tag) => new FakeElement(tag),
    createComment: () => new FakeElement("#comment"),
    addEventListener() {},
  };
}

await section("Document Scanner page", async () => {
  const document = fakePage(read("tools/document-scanner/index.html"));
  const $ = (id) => document.getElementById(id);
  const crop = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }];
  const full = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const jobs = [];
  let hold = "";
  class FakeWorker {
    postMessage(data) {
      jobs.push(data);
      if (data.action === hold) return;
      const flat = data.file?.name.startsWith("flat");
      const answer = {
        prepareImage: () => ({ preview: new Blob(["p"]), thumb: new Blob(["t"]), width: 80, height: 100, corners: flat ? full : crop, found: flat ? full : crop, detected: !flat }),
        renderPreview: () => ({ rgba: new Uint8ClampedArray(16), width: 2, height: 2 }),
        renderThumb: () => ({ thumb: new Blob(["t"]) }),
        processPage: () => ({ pdfKind: "rgbJpeg", type: "image/jpeg", bytes: ascii("scan"), width: 80, height: 100, scaled: false }),
      }[data.action]();
      const reply = data.file?.name.startsWith("bad") ? { ok: false, error: "decode" } : { ok: true, ...answer };
      setTimeout(() => this.stopped || this.onmessage({ data: { id: data.id, ...reply } }), 0);
    }
    terminate() {
      this.stopped = true;
    }
  }
  const restore = withGlobals({
    document,
    window: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: { getItem: () => null, setItem() {} },
    getComputedStyle: () => ({ paddingLeft: "0", paddingRight: "0", getPropertyValue: () => "" }),
    innerHeight: 800,
    devicePixelRatio: 1,
    ImageData: FakeImageData,
    OffscreenCanvas: class {},
    ResizeObserver: class { observe() {} },
    createImageBitmap: async () => ({ width: 80, height: 100, close() {} }),
    Worker: FakeWorker,
  });
  try {
    const until = async (done) => {
      for (let i = 0; i < 400 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
      return done();
    };
    const jpeg = (name) => new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0, 0, 0, 0, 0, 0])], name, { type: "image/jpeg" });
    const add = async (...files) => {
      $("fileInput").files = files;
      $("fileInput").fire("change");
      await until(() => $("loadBar").hidden);
    };
    const said = () => $("msg").textContent;
    const ready = () => !$("stage").hidden && !$("stage").inert && !$("options").children[0].inert;
    await importModule("tools/document-scanner/app.js");

    check("Take photo is offered before the first page", !$("cameraStart").hidden && $("cameraStartBtn").closest(".ds-camera-start") !== null);
    await add(new File([ascii("%PDF-1.7\n%%EOF")], "letter.pdf", { type: "application/pdf" }));
    check("a PDF goes to the PDF reader instead of being skipped", /PDF reader/.test(said()), said());

    await add(jpeg("bad.jpg"), jpeg("one.jpg"), jpeg("flat.jpg"), jpeg("two.jpg"), new File(["text"], "notes.txt"));
    check("one unreadable photo doesn't hide the good ones", ready() && $("pageCount").textContent === "3 pages" && /bad\.jpg/.test(said()) && /1 unsupported file/.test(said()), said());
    const labels = () => $("pageStrip").children.map((b) => b.getAttribute("aria-label"));
    check("cropped pages are marked", labels().map((l) => l.endsWith(", cropped")).join() === "true,false,true" && /Cropped 2 of 3 pages/.test(said()), labels().join(" / "));

    hold = "processPage";
    $("exportBtn").click();
    await until(() => jobs.at(-1).action === "processPage");
    $("stopBtn").click();
    check("Stop during a save unlocks the page", (await until(ready)) && said() === "Stopped before saving." && $("result").hidden && $("stopBtn").hidden, said());
    hold = "";
    $("exportBtn").click();
    check("saving works again after Stop", (await until(() => !$("result").hidden)) && $("statPages").textContent === "3" && $("downloadBtn").download === "one_scanned.pdf", said());

    hold = "prepareImage";
    $("fileInput").files = [jpeg("three.jpg")];
    $("fileInput").fire("change");
    await until(() => jobs.at(-1).action === "prepareImage");
    check("Stop is offered while files load", !$("loadBar").hidden);
    $("loadStopBtn").click();
    check("Stop while files load keeps the earlier pages", (await until(ready)) && $("pageCount").textContent === "3 pages" && said() === "Stopped.", said());
    hold = "";

    $("aspectSelect").value = "id";
    $("aspectSelect").fire("change");
    const bw = document.querySelectorAll('input[name="scanMode"]').find((r) => r.value === "bw");
    for (const r of document.querySelectorAll('input[name="scanMode"]')) r.checked = r === bw;
    bw.fire("change");
    jobs.length = 0;
    $("applyAllBtn").click();
    await until(() => jobs.filter((j) => j.action === "renderThumb").length >= 3);
    const redrawn = jobs.filter((j) => j.action === "renderThumb");
    check("Apply look updates every thumbnail and leaves the page shape alone", redrawn.length === 3 && redrawn.every((j) => j.mode === "bw") && redrawn.map((j) => j.aspect).sort().join() === "auto,auto,id", JSON.stringify(redrawn.map((j) => [j.mode, j.aspect])));

    const cornersView = document.querySelectorAll('input[name="viewMode"]').find((r) => r.value === "corners");
    for (const r of document.querySelectorAll('input[name="viewMode"]')) r.checked = r === cornersView;
    cornersView.fire("change");
    const corner = $("cornerKeys").querySelectorAll("button")[0];
    const place = corner.textContent;
    await new Promise((r) => setTimeout(r, 20));
    for (let i = 0; i < 5; i++) corner.fire("keydown", { key: "ArrowRight", shiftKey: true });
    check("arrow keys move a corner", /^Top left corner, 10% across/.test(place) && !corner.textContent.startsWith("Top left corner, 10% across"), `${place} then ${corner.textContent}`);

    $("clearBtn").click();
    check("Clear all goes back to the start", !$("dropzone").hidden && $("stage").hidden && !$("cameraStart").hidden);

    const previewView = document.querySelectorAll('input[name="viewMode"]').find((r) => r.value === "preview");
    for (const r of document.querySelectorAll('input[name="viewMode"]')) r.checked = r === previewView;
    previewView.fire("change");
    jobs.length = 0;
    await add(jpeg("p1.jpg"), jpeg("p2.jpg"), jpeg("p3.jpg"), jpeg("p4.jpg"), jpeg("p5.jpg"));
    const waitPreview = async (count) => {
      await until(() => jobs.filter((j) => j.action === "renderPreview").length >= count);
      await new Promise((r) => setTimeout(r, 15));
    };
    await waitPreview(1);
    $("pageStrip").children[1].click();
    await waitPreview(2);
    $("pageStrip").children[2].click();
    await waitPreview(3);
    $("pageStrip").children[3].click();
    await waitPreview(4);
    $("deletePageBtn").click();
    await waitPreview(5);
    jobs.length = 0;
    $("pageStrip").children[0].click();
    await new Promise((r) => setTimeout(r, 25));
    check(
      "deleting a page frees its open-page cache slot",
      jobs.filter((j) => j.action === "renderPreview").length === 0,
      JSON.stringify(jobs.map((j) => j.action)),
    );
    $("clearBtn").click();
  } finally {
    restore();
  }
});

function rawPdf(objects, trailer = "/Root 1 0 R") {
  let out = "%PDF-1.7\n";
  const offsets = objects.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${typeof o === "string" ? o : `<< ${o.dict || ""} /Length ${o.data.length} >>\nstream\n${o.data}\nendstream`}\nendobj\n`;
    return at;
  });
  const start = out.length;
  return ascii(`${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} ${trailer} >>\nstartxref\n${start}\n%%EOF\n`);
}

let pageCount = 0;

async function onToolPage(tool, workerFile, use, { prepare = () => {}, ...globals } = {}) {
  const document = fakePage(read(`tools/${tool}/index.html`));
  const $ = (id) => document.getElementById(id);
  prepare($, document);
  const worker = workerFile ? loadWorker(`tools/${tool}/${workerFile}`, await cachedEngine()) : null;
  const jobs = [];
  const files = new Map();
  const makeUrl = URL.createObjectURL;
  URL.createObjectURL = (blob) => {
    files.set(`blob:page/${files.size}`, blob);
    return `blob:page/${files.size - 1}`;
  };
  const restore = withGlobals({
    document,
    window: { addEventListener() {}, scrollTo() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: { getItem: () => null, setItem() {} },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    innerHeight: 800,
    devicePixelRatio: 1,
    requestAnimationFrame: (fn) => (fn(), 0),
    ResizeObserver: class { observe() {} },
    MutationObserver: class { observe() {} },
    addEventListener() {},
    Worker: class {
      postMessage(data) {
        jobs.push(data);
        worker.run(data).then((reply) => this.onmessage({ data: { ...reply, id: data.id } }));
      }
      terminate() {}
    },
    ...globals,
  });
  const until = async (done) => {
    for (let i = 0; i < 1000 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
    return done();
  };
  const idle = () => until(() => !$("msg").querySelector(".spinner"));
  const page = {
    document,
    $,
    jobs,
    until,
    idle,
    qpdf: worker?.qpdf,
    said: () => ($("msg").hidden ? "" : $("msg").textContent),
    async pick(bytes, name = "file.pdf", type = "application/pdf") {
      $("fileInput").files = [new File([bytes], name, { type })];
      $("fileInput").fire("change");
      await until(() => $("dropzone").hidden || !$("msg").hidden);
      await idle();
    },
    async press(id) {
      $(id).click();
      await idle();
    },
    type(el, value, event = "input") {
      el.value = value;
      el.fire(event);
    },
    choose(name, value) {
      const radios = document.querySelectorAll(`input[name="${name}"]`);
      for (const r of radios) r.checked = r.value === value;
      radios.find((r) => r.checked).fire("change");
    },
    download: async (id = "downloadBtn") => new Uint8Array(await files.get($(id).href).arrayBuffer()),
  };
  try {
    await import(`${pathToFileURL(path.join(ROOT, `tools/${tool}/app.js`)).href}?page=${++pageCount}`);
    await use(page);
  } finally {
    restore();
    URL.createObjectURL = makeUrl;
  }
}

const holds = (bytes, text) => Buffer.from(bytes).includes(text);
const XMP = "/Type /Metadata /Subtype /XML";
const uprightPhoto = () => {
  const jpg = Buffer.from(fixture("exif.jpg"));
  const tag = jpg.indexOf(Buffer.from([0x01, 0x12, 0x00, 0x03]));
  const little = jpg.indexOf(Buffer.from([0x12, 0x01, 0x03, 0x00]));
  if (tag >= 0) jpg[tag + 9] = 1;
  else jpg[little + 8] = 1;
  return new Uint8Array(jpg);
};

await section("Photo details stay out of saved files", async () => {
  const { sniffImage } = await importModule("assets/js/codecs.js");
  const { readMetadata, stripMetadata } = await importModule("assets/js/image-metadata.js");
  const photo = uprightPhoto();
  check("the test photo is upright and carries GPS", readMetadata(photo).orientation === 1 && readMetadata(photo).groups.some((g) => g.id === "gps"));

  const posted = [];
  const restore = withGlobals({ self: { postMessage: (m) => posted.push(m) } });
  try {
    await import(`${pathToFileURL(path.join(ROOT, "tools/images-to-pdf/convert-worker.js")).href}?photo`);
    await self.onmessage({ data: { id: 1, files: [new Blob([photo])], settings: { page: "fit", margin: 0 } } });
  } finally {
    restore();
  }
  const pdf = new Uint8Array(await posted.find((m) => m.blob).blob.arrayBuffer());
  const at = Buffer.from(pdf).indexOf(Buffer.from([0xff, 0xd8, 0xff]));
  check("Images to PDF leaves the location and camera out of an upright JPG", holds(pdf, "/DCTDecode") && at > 0 && !holds(pdf, "TestModel") && !holds(pdf, "Exif"));
  const scan = (b) => b.subarray(b.lastIndexOf(Buffer.from([0xff, 0xda])));
  check("Images to PDF leaves the picture itself as it was", Buffer.from(pdf).includes(scan(Buffer.from(photo).subarray(0, Buffer.from(photo).lastIndexOf(Buffer.from([0xff, 0xd9])) + 2))));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qut-reduce-"));
  const url = (rel) => JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href);
  fs.writeFileSync(path.join(tmp, "codecs.mjs"), `export * from ${url("assets/js/codecs.js")};\nexport const encodeJpeg = async () => self.encoded;\nexport const encodePng = encodeJpeg;\nexport const encodeWebp = encodeJpeg;\n`);
  fs.writeFileSync(path.join(tmp, "worker.mjs"), read("tools/image-size-reducer/compress-worker.js").replace(/"\.\.\/\.\.\/([^"]+)"/g, (_, rel) => (rel.endsWith("codecs.js") ? '"./codecs.mjs"' : url(rel))));
  const replies = [];
  const pixels = { fillRect() {}, drawImage() {}, getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) };
  const undo = withGlobals({
    self: { postMessage: (m) => replies.push(m), encoded: new ArrayBuffer(1000000) },
    createImageBitmap: async () => ({ width: 40, height: 30, close() {} }),
    OffscreenCanvas: class { getContext() { return pixels; } },
  });
  try {
    await import(pathToFileURL(path.join(tmp, "worker.mjs")).href);
    for (const [kind, name] of [["jpeg", "exif.jpg"], ["png", "exif.png"], ["webp", "exif.webp"]]) {
      replies.length = 0;
      await self.onmessage({ data: { id: 1, kind, file: new Blob([fixture(name)]), settings: { unit: "percent", width: 100, height: 100, format: "same", quality: 75, dpi: 0 } } });
      const reply = replies.find((m) => "ok" in m);
      const meta = reply.ok && readMetadata(new Uint8Array(reply.bytes));
      check(`Image Size Reducer returns a ${kind} it can't shrink without its location, still upright`, reply.ok && reply.kept && reply.cleaned && meta.orientation === 6 && !meta.groups.some((g) => g.id === "gps") && !holds(new Uint8Array(reply.bytes), "TestModel"), JSON.stringify({ ok: reply.ok, kept: reply.kept }));
    }
    replies.length = 0;
    self.encoded = buf(stripMetadata(photo).bytes);
    await self.onmessage({ data: { id: 1, kind: "jpeg", file: new Blob([photo]), settings: { unit: "percent", width: 100, height: 100, format: "jpeg", quality: 75, dpi: 300 } } });
    const sized = replies.find((m) => "ok" in m);
    check("Image Size Reducer writes the resolution it was given", sized.ok && !sized.kept && sniffImage(new Uint8Array(sized.bytes)).dpi === 300, JSON.stringify({ ok: sized.ok, error: sized.error }));
  } finally {
    undo();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await section("PDF Metadata Editor page", async () => {
  const engine = await cachedEngine();
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Metadata 6 0 R /Contents 8 0 R /Resources << /XObject << /Metadata 7 0 R >> /Properties << /MC0 << /Metadata 9 0 R >> >> >> >>",
    "<< /Title (Old title) /Author (Secret Author) /Company (Secret Company) >>",
    { dict: XMP, data: "<xmp>Secret Author</xmp>" },
    { dict: XMP, data: "<xmp>Secret Page</xmp>" },
    { dict: "/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Metadata 10 0 R", data: "a" },
    { data: "q /Metadata Do Q" },
    { dict: XMP, data: "<xmp>Secret Layer</xmp>" },
    { dict: XMP, data: "<xmp>Secret Picture</xmp>" },
  ];
  const file = rawPdf(objects, "/Root 1 0 R /Info 4 0 R");
  await onToolPage("pdf-metadata-editor", "metadata-worker.js", async ({ $, document, pick, press, type, download, qpdf }) => {
    await pick(file, "report.pdf");
    check("the page says when a PDF has XMP", /XMP/.test($("xmpNote").textContent));
    await press("stripBtn");
    const q = await qpdf();
    const text = (bytes) => JSON.stringify(dumpPdf(q, bytes).json.qpdf[1], (k, v) => (k === "data" ? Buffer.from(v, "base64").toString("latin1") : v));
    const first = text(await download());
    check("Strip removes details from the file, its pages, pictures and layers", !$("result").hidden && !first.includes("Secret"), (first.match(/Secret \w+/g) || []).join());
    check("Strip leaves the page and its picture alone", first.includes('"/Metadata":"') && first.includes('"/Subtype":"/Image"') && first.includes("q /Metadata Do Q"));
    type(document.querySelector('[data-key="/Title"]'), "New title");
    await press("saveBtn");
    const second = await download();
    check("a title saved after Strip doesn't bring the old details back", !text(second).includes("Secret") && JSON.stringify(inspectPdf(q, second).info) === '{"/Title":"u:New title"}', JSON.stringify(inspectPdf(q, second)?.info));
    await press("clearBtn");
    await pick(file, "report.pdf");
    type(document.querySelector('[data-key="/Title"]'), "Newer title");
    await press("saveBtn");
    check("saving without Strip keeps the other details", text(await download()).includes("Secret Company") && $("resultTitle").textContent === "Edited copy ready");
  });
  const worker = loadWorker("tools/pdf-metadata-editor/metadata-worker.js", engine);
  const packed = packedPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 612 792] >>",
    "<< /Type /Page /Parent 2 0 R /Rotate 4 0 R /PieceInfo << /App << /LastModified (D:2024) >> >> >>",
    "0",
    "<< /Title (Secret) >>",
  ], [[1, 2, 3], [4, 5]], "/Root 1 0 R /Info 5 0 R");
  const r = await worker.run({ op: "write", strip: true, bytes: buf(packed), password: "", changes: { "/Author": "Me" } });
  const q = await worker.qpdf();
  check("Strip and save works when the PDF packs its objects", r.ok && JSON.stringify(inspectPdf(q, new Uint8Array(r.bytes)).info) === '{"/Author":"u:Me"}' && holds(new Uint8Array(r.bytes), "/ObjStm") && inspectPdf(q, new Uint8Array(r.bytes)).pages.length === 1, JSON.stringify(r.ok && inspectPdf(q, new Uint8Array(r.bytes)).info));
});

await section("PDF Safety Check page", async () => {
  const opening = (action, ...more) => rawPdf(["<< /Type /Catalog /Pages 2 0 R /OpenAction " + action + " >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>", ...more]);
  await onToolPage("pdf-safety-check", "safety-worker.js", async ({ $, pick }) => {
    const read = async (bytes) => {
      await pick(bytes);
      const seen = { title: $("resultTitle").textContent, rows: $("checkList").textContent };
      $("clearBtn").click();
      return seen;
    };
    const direct = await read(opening("<< /S /Launch /F (calc.exe) >>"));
    check("a program that starts by itself is reported", direct.title === "2 things to look at" && direct.rows.includes("calc.exe"), direct.title);
    for (const [name, bytes] of [
      ["its type", opening("<< /S 4 0 R /F (calc.exe) >>", "/Launch")],
      ["its file name", opening("<< /S /Launch /F 4 0 R >>", "(calc.exe)")],
      ["everything about it", opening("4 0 R", "<< /S 5 0 R /F << /UF 6 0 R >> >>", "/Launch", "(calc.exe)")],
    ]) {
      const seen = await read(bytes);
      check(`a program is reported the same when ${name} is stored apart`, seen.title === direct.title && seen.rows === direct.rows, `${seen.title}: ${seen.rows.slice(0, 200)}`);
    }
    const script = await read(opening("<< /S /JavaScript /JS 4 0 R >>", "(app.alert\\(1\\))"));
    check("a script stored apart is shown", script.rows.includes("app.alert(1)"), script.rows.slice(0, 200));
    const odd = await read(opening("<< /S /Mystery >>"));
    check("an unknown action that runs by itself is a warning", odd.title === "1 thing to look at" && /unknown type, Mystery/.test(odd.rows), odd.title);
    const jump = await read(opening("<< /S /GoTo /D [3 0 R /Fit] >>"));
    check("a jump to a page is still harmless", jump.title === "Nothing risky found" && jump.rows.includes("Harmless only"), jump.title);
  });
});

class Pen {
  setTransform(...m) { this.m = m; }
  mul([a, b, c, d, e, f]) {
    const m = this.m;
    this.m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
  }
  translate(x, y) { this.mul([1, 0, 0, 1, x, y]); }
  scale(x, y) { this.mul([x, 0, 0, y, 0, 0]); }
  rotate(t) { this.mul([Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0]); }
  drawImage(_, x, y, w, h) {
    const m = this.m;
    this.corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([a, b]) => [m[0] * a + m[2] * b + m[4], m[1] * a + m[3] * b + m[5]]);
  }
}
for (const name of ["save", "restore", "beginPath", "rect", "clip", "fillRect", "moveTo", "lineTo", "stroke", "strokeRect", "arc", "fill"]) Pen.prototype[name] = () => {};

await section("Image Crop, Rotate & Flip page", async () => {
  const pen = new Pen();
  let saved = 0;
  await onToolPage("image-crop-rotate", null, async ({ $, pick, press, type }) => {
    const middle = () => pen.corners.reduce(([a, b], [x, y]) => [a + x / 4, b + y / 4], [0, 0]);
    const first = () => {
      const [mx, my] = middle();
      const [x, y] = pen.corners[0];
      return `${y < my ? "top" : "bottom"} ${x < mx ? "left" : "right"}`;
    };
    const slope = () => {
      const [a, b] = pen.corners;
      const t = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      return Math.round(t > 90 ? t - 180 : t < -90 ? t + 180 : t);
    };
    const photo = new Uint8Array(250000);
    photo.set(fixture("exif.jpg"));
    await pick(photo, "photo.jpg", "image/jpeg");
    check("a picture opens upright", !$("stage").hidden && first() === "top left", first());
    await press("rotateRightBtn");
    check("Rotate right turns the picture right", first() === "top right", first());
    await press("rotateLeftBtn");
    for (const id of ["flipHBtn", "flipVBtn"]) {
      await press(id);
      const start = first();
      const clockwise = ["top left", "top right", "bottom right", "bottom left"];
      await press("rotateRightBtn");
      check(`Rotate right still turns right after ${id === "flipHBtn" ? "Flip horizontal" : "Flip vertical"}`, clockwise.indexOf(first()) === (clockwise.indexOf(start) + 1) % 4, `${start} to ${first()}`);
      await press("rotateLeftBtn");
      check("and Rotate left turns it back", first() === start, first());
      type($("angleInput"), "10");
      check("the straighten slider leans the same way on a flipped picture", slope() === 10, String(slope()));
      const before = pen.corners.map((c) => [...c]);
      const [mx, my] = middle();
      await press(id);
      const mirrored = before.map(([x, y]) => (id === "flipHBtn" ? [2 * mx - x, y] : [x, 2 * my - y]));
      check("flipping a straightened picture is a plain mirror, and the slider follows", pen.corners.every(([x, y], i) => Math.hypot(x - mirrored[i][0], y - mirrored[i][1]) < 0.01) && $("angleValue").textContent === "-10°" && $("angleInput").value === "-10", $("angleValue").textContent);
      await press("resetBtn");
    }
    const width = $("cropW").value;
    type($("cropW"), "", "change");
    check("an emptied crop box goes back to its last value", width === "400" && $("cropW").value === "400", $("cropW").value);
    type($("cropW"), "120", "change");
    check("a typed crop width is used", $("cropW").value === "120");
    const save = async (size, limit) => {
      saved = size;
      type($("maxKB"), limit);
      await press("saveBtn");
      return `${$("statAfter").textContent} | ${$("resultFlag").hidden ? $("resultNote").textContent : $("resultFlag").textContent.slice(0, 33)}`;
    };
    const over = await save(201000, "200");
    check("a crop over its KB limit shows a size over it", over === "201.0 KB | The file is over the 200 KB limit", over);
    const barely = await save(200040, "200");
    check("and so does one that is over by a few bytes", barely === "200.04 KB | The file is over the 200 KB limit", barely);
    const fits = await save(199000, "200");
    check("a crop under its KB limit shows a size under it", fits === "199.0 KB | Fits the 200 KB limit.", fits);
    check("the opened picture's size is counted the same way", $("imageName").textContent.endsWith(" · 250.0 KB") && $("statBefore").textContent === "250.0 KB", `${$("imageName").textContent} | ${$("statBefore").textContent}`);
  }, {
    prepare: ($, document) => {
      $("canvas").getContext = () => pen;
      const make = document.createElement;
      document.createElement = (tag) => Object.assign(make(tag), tag === "canvas" && {
        getContext: () => new Pen(),
        toBlob: (done, type) => done(new Blob([new Uint8Array(saved)], { type })),
      });
    },
    createImageBitmap: async () => ({ width: 400, height: 200, close() {} }),
  });
});

await section("Exact Size pages", async () => {
  const padded = (size) => {
    const bytes = new Uint8Array(size);
    bytes.set(rawPdf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>"]));
    return bytes;
  };
  await onToolPage("pdf-target-size", null, async ({ $, choose, pick, press, type }) => {
    await pick(padded(501000));
    type($("targetInput"), "500");
    check("a PDF just over 500 KB isn't shown as under it", $("targetHint").textContent === "This PDF is 501.0 KB. The copy will be 500 KB or less." && $("fileSize").textContent === "501.0 KB", `${$("targetHint").textContent} | ${$("fileSize").textContent}`);
    choose("targetUnit", "1000000");
    type($("targetInput"), "1");
    const hint = async (size) => {
      await pick(padded(size));
      return $("targetHint").textContent;
    };
    const under = await hint(999960);
    check("a PDF just under 1 MB isn't rounded up to it", under === "This PDF is 999.96 KB, already under 1 MB.", under);
    const over = await hint(1040000);
    check("a PDF just over 1 MB isn't rounded down to it", over === "This PDF is 1.04 MB. The copy will be 1 MB or less." && $("fileSize").textContent === "1.04 MB", `${over} | ${$("fileSize").textContent}`);
    await press("compressBtn");
    check("a PDF that stays just over 1 MB shows a size over it", $("resultFlag").textContent.startsWith("This is the smallest this PDF can get, 1.0004 MB, which is still over 1 MB.") && $("statAfter").textContent === "1.0004 MB", `${$("resultFlag").textContent} | ${$("statAfter").textContent}`);
  }, {
    Worker: class {
      postMessage({ id }) {
        setTimeout(() => this.onmessage({ data: { id, ok: true, met: false, bytes: new ArrayBuffer(1000400) } }), 0);
      }
      terminate() {}
    },
  });
  const targets = [];
  let smallest = 500500;
  await onToolPage("image-target-size", null, async ({ $, choose, until, type }) => {
    type($("targetInput"), "500");
    $("fileInput").files = [new File([fixture("exif.jpg"), new Uint8Array(501000 - fixture("exif.jpg").length)], "photo.jpg", { type: "image/jpeg" })];
    $("fileInput").fire("change");
    await until(() => $("fileList").children.length);
    const row = () => $("fileList").children[0];
    check("the picture's size is counted the way its limit is", row().querySelector(".file-size").textContent === "501.0 KB", row().textContent);
    $("compressBtn").click();
    await until(() => !$("result").hidden);
    check("a picture still over the limit shows a size over it", row().querySelector(".file-flag").textContent.includes("500.5 KB, still over 500 KB") && $("statAfter").textContent === "500.5 KB" && targets[0] === 500000, row().querySelector(".file-flag").textContent);
    choose("targetUnit", "1000000");
    type($("targetInput"), "1");
    smallest = 1040000;
    $("compressBtn").click();
    await until(() => !$("result").hidden);
    check("a picture just over 1 MB isn't rounded down to it", row().querySelector(".file-flag").textContent.includes("1.04 MB, still over 1 MB") && row().querySelector(".file-size").textContent.includes("→ 1.04 MB") && $("statAfter").textContent === "1.04 MB", `${row().textContent} | ${$("statAfter").textContent}`);
  }, {
    OffscreenCanvas: class {},
    Worker: class {
      postMessage({ id, settings }) {
        targets.push(settings.target);
        setTimeout(() => this.onmessage({ data: { id, ok: true, met: false, bytes: new ArrayBuffer(smallest), type: "image/jpeg", ext: "jpg", width: 9, height: 9, quality: 1 } }), 0);
      }
      terminate() {}
    },
  });
});

await section("Details shared by every page", async () => {
  const { bindZipButton } = await importModule("assets/js/zip.js");
  const { readZip } = await importModule("tools/whatsapp-chat-pdf/zip-reader.js");
  const button = fakePage("<head></head><body><a id=\"zip\">ZIP</a></body>").getElementById("zip");
  let zip = null;
  const makeUrl = URL.createObjectURL;
  URL.createObjectURL = (blob) => ((zip = blob), "blob:zip");
  bindZipButton(button, "all.zip", () => ["IMG_1.JPG", "img_1.jpg", "a.jpg", "a.jpg", "A (1).jpg"].map((name) => ({ name, blob: new Blob([name]) })), () => {});
  button.click();
  for (let i = 0; i < 200 && !zip; i++) await new Promise((r) => setTimeout(r, 5));
  URL.createObjectURL = makeUrl;
  const names = (await readZip(zip)).map((e) => e.name);
  check("names in a ZIP stay apart on Windows, which ignores capitals", names.length === 5 && new Set(names.map((n) => n.toLowerCase())).size === 5 && names[0] === "IMG_1.JPG", names.join());

  const document = fakePage("<head></head><body><button id=\"theme\"></button></body>");
  document.documentElement.dataset.theme = "light";
  const restore = withGlobals({ document, getComputedStyle: () => ({ getPropertyValue: () => "" }), localStorage: { setItem() { throw new Error("blocked"); } } });
  try {
    const { initTheme } = await importModule("assets/js/common.js");
    const theme = document.getElementById("theme");
    initTheme(theme);
    let error = "";
    try {
      theme.click();
    } catch (err) {
      error = err.message;
    }
    check("the theme button works when the browser blocks storage", !error && document.documentElement.dataset.theme === "dark" && theme.getAttribute("aria-label") === "Switch to light mode", `${error} ${theme.getAttribute("aria-label")}`);
  } finally {
    restore();
  }

  const { readMetadata, stripMetadata } = await importModule("assets/js/image-metadata.js");
  const jpg = stripMetadata(fixture("exif.jpg"), { keepOrientation: false }).bytes;
  const header = [...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1];
  const withThumb = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 28, ...header, 2, 2, ...ascii("SECRETTHUMB!"), ...jpg.subarray(2)]);
  const clean = stripMetadata(withThumb);
  check("a thumbnail in the JPG header is listed", readMetadata(withThumb).groups.some((g) => g.id === "thumbnail"));
  check("and removed, with the header kept", clean.removed.join() === "thumbnail" && Buffer.from(clean.bytes).equals(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...header, 0, 0, ...jpg.subarray(2)])), clean.removed?.join());
  check("a plain JPG header is left alone", stripMetadata(clean.bytes).changed === false);
});

const onePage = (page, ...more) => rawPdf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>", `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] ${page} >>`, ...more]);
const grayPicture = { dict: "/Type /XObject /Subtype /Image /Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceGray", data: "abcd" };

function pngSamples(bytes) {
  const png = Buffer.from(bytes);
  const data = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  return [...zlib.inflateSync(Buffer.concat(data)).subarray(1)];
}

await section("PDF Image Extractor on unusual PDFs", async () => {
  const worker = loadWorker("tools/pdf-image-extractor/extract-worker.js", await cachedEngine());
  const extract = (bytes) => worker.run({ bytes: buf(bytes), password: "" });
  const colors = (first) => [...first, 0x60, 0x70, 0x50, 0x40, 0x7a, 0x7a, 0x7a, 0x30, 0x60, 0x50];
  const palettes = {
    "a byte the PDF text code gives another meaning": [0x60, 0x60, 0x60, 0x70, 0x50, 0x40, 0x7a, 0x7a, 0x7a, 0x84, 0x60, 0x50],
    "a byte that stands for € in PDF text": [0x60, 0x60, 0x60, 0x70, 0x50, 0x40, 0x7a, 0x7a, 0x7a, 0xa0, 0x60, 0x50],
    "control bytes": [0, 0, 0, 10, 20, 30, 200, 100, 50, 255, 255, 255],
    "the start of UTF-16 text": colors([0xfe, 0xff]),
    "the start of reversed UTF-16 text": colors([0xff, 0xfe]),
    "brackets and backslashes after the start of UTF-16 text": [0xfe, 0xff, 0x28, 0x29, 0x5c, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47],
    "the start of UTF-8 text": [0xef, 0xbb, 0xbf, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49],
  };
  for (const [name, palette] of Object.entries(palettes)) {
    for (const apart of [false, true]) {
      const hex = `<${Buffer.from(palette).toString("hex")}>`;
      const r = await extract(onePage("/Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >>", { data: "/Im0 Do" }, { dict: `/Type /XObject /Subtype /Image /Width 4 /Height 1 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 3 ${apart ? "6 0 R" : hex}]`, data: "\0\x01\x02\x03" }, ...(apart ? [hex] : [])));
      const got = r.images?.[0] && pngSamples(r.images[0].bytes).join();
      check(`a palette with ${name} keeps its colors${apart ? " when stored apart" : ""}`, got === palette.join(), got || JSON.stringify(r.skipped));
    }
  }

  const xobjects = "/XObject << /Im0 5 0 R >>";
  const stamp = (flags) => onePage("/Annots [6 0 R]", "null", grayPicture, `<< /Type /Annot /Subtype /Stamp /Rect [0 0 9 9] /F ${flags} /AP << /N 7 0 R >> >>`, { dict: `/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Resources << ${xobjects} >>`, data: "/Im0 Do" });
  const found = async (bytes) => (await extract(bytes)).images.map((i) => `${i.width}x${i.height} on ${i.pages}`).join();
  check("a picture in a stamp is found", (await found(stamp(4))) === "2x2 on 1", await found(stamp(4)));
  check("a picture in a hidden stamp isn't", (await found(stamp(2))) === "");
  check("a picture in a button's current look is found", (await found(onePage("/Annots [6 0 R]", "null", grayPicture, "<< /Type /Annot /Subtype /Widget /Rect [0 0 9 9] /AS /On /AP << /N << /On 7 0 R /Off 8 0 R >> >> >>", { dict: `/Subtype /Form /BBox [0 0 9 9] /Resources << ${xobjects} >>`, data: "/Im0 Do" }, { dict: "/Subtype /Form /BBox [0 0 9 9]", data: "" }))) === "2x2 on 1");
  check("a picture in a fill pattern is found", (await found(onePage("/Contents 4 0 R /Resources << /Pattern << /P0 6 0 R >> >>", { data: "/Pattern cs /P0 scn 0 0 200 200 re f" }, grayPicture, { dict: `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources << ${xobjects} >>`, data: "/Im0 Do" }))) === "2x2 on 1");
  check("a drawing command split over two content streams is found", (await found(onePage(`/Contents [4 0 R 6 0 R] /Resources << ${xobjects} >>`, { data: "q /Im0" }, grayPicture, { data: "Do Q" }))) === "2x2 on 1");
  check("a picture that is never drawn is still left out", (await found(onePage(`/Contents 4 0 R /Resources << ${xobjects} >>`, { data: "q Q" }, grayPicture))) === "");

  const depth = 26;
  const nested = Array.from({ length: depth }, (_, i) => ({ dict: `/Subtype /Form /BBox [0 0 9 9] /Resources << /XObject << /F0 ${i + 1 < depth ? i + 7 : 5} 0 R >> >>`, data: "/F0 Do /F0 Do" }));
  const started = performance.now();
  const deep = await found(onePage("/Contents 4 0 R /Resources << /XObject << /F0 6 0 R >> >>", { data: "/F0 Do" }, grayPicture, ...nested));
  check("groups nested 26 deep are read once each", deep === "2x2 on 1" && performance.now() - started < 5000, `${deep} in ${Math.round(performance.now() - started)} ms`);
});

await section("Signed PDFs", async () => {
  const engine = await cachedEngine();
  const filler = loadWorker("tools/pdf-form-filler/form-worker.js", engine);
  Object.assign(filler.ctx, { atob, btoa });
  const signer = loadWorker("tools/pdf-sign/sign-worker.js", engine);
  Object.assign(signer.ctx, { atob, btoa });
  const seal = "<< /Type /Sig /Filter /Adobe.PPKLite /ByteRange [0 10 20 30] /Contents <00> >>";
  const make = (listed) => formPdf({
    extra: (pdf) => {
      const id = pdf.reserve();
      pdf.object(id, `<< /Type /Annot /Subtype /Widget /FT /Sig /T (sig) /Rect [0 0 0 0] /V ${seal} >>`);
      return { fields: `${id} 0 R`, annots: listed ? `${id} 0 R` : "" };
    },
  });
  for (const listed of [true, false]) {
    const read = await filler.run({ op: "read", bytes: buf(await make(listed)), password: "" });
    const inspected = await signer.run({ op: "inspect", bytes: buf(await make(listed)), password: "" });
    check(`Form Filler and Sign PDF both notice a signature ${listed ? "on the page" : "that no page lists"}`, read.signed === true && inspected.certified === true, `${read.signed} ${inspected.certified}`);
  }
  const plain = await filler.run({ op: "read", bytes: buf(await formPdf()), password: "" });
  check("a form without a signature gets no warning", plain.ok && plain.signed === false);
});

async function onHomePage(use, { saved = {}, hash = "" } = {}) {
  const document = fakePage(read("index.html"));
  const $ = (id) => document.getElementById(id);
  const store = { ...saved };
  const keys = [];
  const windowEvents = [];
  document.body = document.querySelector("body");
  document.addEventListener = (type, fn) => type === "keydown" && keys.push(fn);
  const Base = Object.getPrototypeOf(document.body);
  Base.focus = function () { document.activeElement = this; };
  Base.blur = function () { document.activeElement = document.body; };
  Object.defineProperty(Base, "tagName", { get() { return this.tag.toUpperCase(); }, configurable: true });
  const location = { hash };
  const restore = withGlobals({
    document,
    location,
    history: { pushState: (state, title, url) => (location.hash = url) },
    window: { addEventListener: (type, fn) => windowEvents.push([type, fn]), scrollTo() {} },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    localStorage: { getItem: (key) => store[key] ?? null, setItem: (key, value) => (store[key] = value) },
  });
  const seen = (el) => { for (let e = el; e; e = e.parentElement) if (e.hidden) return false; return true; };
  const idOf = (link) => link.getAttribute("href").split("/")[2];
  try {
    await import(`${pathToFileURL(path.join(ROOT, "assets/js/home.js")).href}?page=${++pageCount}`);
    await use({
      document,
      $,
      store,
      seen,
      tools: () => [...$("toolGroups").querySelectorAll(".tool-link"), ...$("resultGrid").querySelectorAll(".tool-link")].filter(seen).map(idOf),
      shelf: () => $("quickItems").querySelectorAll(".tool-link").filter(seen).map(idOf),
      search(text) { $("toolSearch").value = text; $("toolSearch").fire("input"); return this.tools(); },
      open: (id) => document.querySelector(`.app-category[data-open-group="${id}"]`).click(),
      star: (id, root = $("resultGrid")) => root.querySelector(`[data-favorite="${id}"]`),
      clear: () => document.querySelectorAll("[data-clear-recent]").filter(seen),
      key: (key) => { for (const fn of keys) fn({ key, preventDefault() {} }); },
      back: (to) => { location.hash = to; for (const [type, fn] of windowEvents) if (type === "popstate") fn(); },
    });
  } finally {
    restore();
  }
}

await section("Home page", async () => {
  const total = fs.readdirSync(path.join(ROOT, "tools")).length;
  await onHomePage(async (page) => {
    const { $, document } = page;
    check("the home view shows once the script has run", document.body.dataset.ready === "true" && page.seen($("appHome")) && !page.seen($("toolGroups")));
    page.search("redac");
    const firstResults = $("resultGrid").querySelectorAll(".tool-link");
    check("typing on home leaves the search header expanded and anchored", $("appCommand").dataset.compact === "false" && firstResults.length === 2);
    page.search("redact");
    check("unchanged search results reuse the same DOM nodes", $("resultGrid").querySelectorAll(".tool-link").every((el, i) => el === firstResults[i]));
    page.search("");
    const nav = document.querySelectorAll("[data-group-filter]");
    const pressed = (selector, target) => document.querySelector(`${selector} [data-group-filter="${target}"]`).getAttribute("aria-pressed");
    const validPressed = () => nav.every(button => ["true", "false"].includes(button.getAttribute("aria-pressed")));
    check("all navigation buttons have valid ARIA pressed states on home", validPressed() && pressed(".category-nav", "home") === "true" && pressed(".category-nav", "all") === "false");
    page.open("finance");
    check("desktop category and mobile Tools are selected for a group", validPressed() && pressed(".category-nav", "finance") === "true" && pressed(".category-nav", "all") === "false" && pressed(".app-bottom-nav", "all") === "true");
    check("catalogue navigation uses the compact search header", $("appCommand").dataset.compact === "true");
    page.search("pdf");
    check("search selects Tools in both navigation layouts", validPressed() && pressed(".category-nav", "all") === "true" && pressed(".app-bottom-nav", "all") === "true");
    page.back("");
    const finds = (text, id) => {
      const found = page.search(text);
      check(`searching "${text}" finds ${id}`, found.includes(id), found.join());
    };
    for (const [text, id] of [["comp", "pdf-size-reducer"], ["compre", "image-size-reducer"], ["pass", "pdf-password-adder"], ["redac", "pdf-redaction"], ["merg", "pdf-merge-split"], ["exce", "bank-statement"], ["whats", "whatsapp-chat-pdf"], ["statements", "credit-card-statement-analyser"], ["image to pdf", "images-to-pdf"], ["add password", "pdf-password-adder"], ["resi", "image-size-reducer"]]) finds(text, id);
    check("the best match for sign comes first", page.search("sign")[0] === "pdf-sign", page.search("sign").join());
    for (const text of ["2mb pdf", "200 KB pdf"]) check(`"${text}" finds only the exact size tool`, page.search(text).join() === "pdf-target-size", page.search(text).join());
    check("a size is not found inside other words", !page.search("50 kb").includes("pdf-form-filler"), page.search("50 kb").join());
    check("a word like to does not list every tool", page.search("to").length < total, String(page.search("to").length));
    check("a search with no match says so", !page.search("zzz").length && page.seen($("toolEmpty")));
    for (const section of document.querySelectorAll(".tool-group")) {
      const words = section.querySelector(".group-title").textContent.toLowerCase().replace("&amp;", "").match(/[a-z]{4,}/g);
      const own = section.querySelectorAll(".tool-link").map((el) => el.getAttribute("href").split("/")[2]);
      for (const word of words) check(`searching "${word}" finds its whole group`, own.every((id) => page.search(word).includes(id)), page.search(word).join());
    }
    page.search("merge");
    $("toolSearch").focus();
    page.key("Escape");
    check("Escape clears the search", $("toolSearch").value === "" && document.activeElement === $("toolSearch") && page.seen($("appHome")));
    page.key("Escape");
    check("and a second Escape leaves the box", document.activeElement === document.body);
    page.key("/");
    check("the / key goes to the search", document.activeElement === $("toolSearch"));
  });
  await onHomePage(async (page) => {
    for (const section of page.document.querySelectorAll(".tool-group")) {
      const id = section.dataset.group;
      page.open(id);
      const own = section.querySelectorAll(".tool-link").map((el) => el.getAttribute("href").split("/")[2]);
      check(`the ${id} card opens its tools`, page.tools().join() === own.join(), page.tools().join());
      page.back("");
    }
    check("Back returns to the home view", page.seen(page.$("appHome")));
  });
  await onHomePage(async (page) => {
    check("a link to a group opens it", page.tools().length === 3 && page.tools().includes("bank-statement"), page.tools().join());
  }, { hash: "#finance" });
  await onHomePage(async (page) => {
    const { $, document, store } = page;
    page.back("#all");
    for (const id of ["pdf-sign", "qr-code"]) page.star(id, $("toolGroups")).click();
    check("starred tools are saved", store["qut.favoriteTools.v1"] === '["pdf-sign","qr-code"]', store["qut.favoriteTools.v1"]);
    page.back("#favorites");
    check("and listed under Favourites", page.tools().join() === "pdf-sign,qr-code", page.tools().join());
    page.star("pdf-sign").focus();
    page.star("pdf-sign").click();
    check("removing one moves on to the next", page.tools().join() === "qr-code" && document.activeElement?.dataset.favorite === "qr-code");
    page.star("qr-code").click();
    check("removing the last one moves to Show all tools", store["qut.favoriteTools.v1"] === "[]" && document.activeElement === $("toolEmptyReset"));
  });
  const recent = { "qut.recentTools.v1": '["pdf-sign","old-tool","qr-code"]' };
  await onHomePage(async (page) => {
    check("recent tools show on the home view", page.shelf().join() === "pdf-sign,qr-code", page.shelf().join());
    check("with a note on where they are kept", page.seen(page.$("quickHint")) && !page.$("quickHint").className.includes("visually-hidden") && page.$("quickHint").textContent.includes("this browser"));
    check("and one Clear button", page.clear().length === 1);
    page.clear()[0].click();
    check("which empties the list", page.store["qut.recentTools.v1"] === "[]" && !page.clear().length && page.$("quickTitle").textContent === "Quick picks" && page.document.activeElement === page.$("quickMore"));
  }, { saved: recent });
  await onHomePage(async (page) => {
    check("the recent view has its own Clear button", page.tools().join() === "pdf-sign,qr-code" && page.clear().length === 1);
    page.clear()[0].click();
    check("which leaves a way on", !page.tools().length && page.document.activeElement === page.$("toolEmptyReset"));
  }, { saved: recent, hash: "#recent" });
  await onHomePage(async (page) => {
    check("damaged saved lists are ignored", page.shelf().length === 4 && page.$("favoriteCount").textContent === "0");
  }, { saved: { "qut.recentTools.v1": "{oops", "qut.favoriteTools.v1": '{"a":1}' } });

  const document = fakePage(read("tools/pdf-sign/index.html"));
  document.body = document.querySelector("body");
  const store = { "qut.recentTools.v1": '["qr-code","pdf-sign"]' };
  const restore = withGlobals({ document, getComputedStyle: () => ({ getPropertyValue: () => "" }), localStorage: { getItem: (key) => store[key], setItem: (key, value) => (store[key] = value) } });
  try {
    const { initTheme } = await importModule("assets/js/common.js");
    initTheme(document.querySelector(".theme-toggle"));
    check("opening a tool puts it first in the recent list", store["qut.recentTools.v1"] === '["pdf-sign","qr-code"]', store["qut.recentTools.v1"]);
  } finally {
    restore();
  }
});

await section("Motion coordination", async () => {
  const calls = [], queued = [];
  let reduced = false;
  const document = { documentElement: { dataset: {} }, visibilityState: "visible",
    startViewTransition(update) {
      let finish;
      const transition = { ready: Promise.resolve(), finished: new Promise(resolve => { finish = resolve; }), skipTransition: () => finish() };
      queued.push({ update, finish, transition });
      return transition;
    }
  };
  const restore = withGlobals({ document, matchMedia: () => ({ matches: reduced }) });
  try {
    const { animateChange, settleMotion } = await importModule("assets/js/common.js");
    animateChange(() => calls.push("route"), "route");
    check("a supported route change requests a native transition", calls.length === 0 && document.documentElement.dataset.motion === "route" && queued.length === 1);
    animateChange(() => calls.push("theme"), "theme");
    check("a rapid second interaction completes the first update exactly once", calls.join() === "route" && queued.length === 2 && document.documentElement.dataset.motion === "theme");
    queued[0].update();
    queued[1].update();
    settleMotion();
    check("skipped transition callbacks cannot replay or lose state", calls.join() === "route,theme" && !document.documentElement.dataset.motion);
    reduced = true;
    animateChange(() => calls.push("reduced"), "route");
    check("reduced motion updates immediately without a transition", calls.join() === "route,theme,reduced" && queued.length === 2);
    reduced = false;
    delete document.startViewTransition;
    animateChange(() => calls.push("fallback"), "theme");
    check("browsers without view transitions still update immediately", calls.at(-1) === "fallback");
    document.startViewTransition = () => { throw new Error("not available"); };
    animateChange(() => calls.push("throw"), "route");
    check("a failed native transition still applies the update", calls.at(-1) === "throw" && !document.documentElement.dataset.motion);
  } finally { restore(); }
});

await section("Statement pages", () => {
  const cards = "tools/credit-card-statement-analyser/";
  const document = fakePage(read(`${cards}index.html`));
  const source = read(`${cards}app.js`);
  const drill = source.slice(source.indexOf("function drill("), source.indexOf("\n}\n", source.indexOf("function drill(")) + 2);
  const onShow = (id) => { for (let el = document.getElementById(id).parentElement; el; el = el.parentElement) if (el.tag === "details" && !el.open) return false; return true; };
  const run = vm.runInNewContext(`let merchantFilter, shown; const selection = new Set(); ${drill}; drill`, { document, $: (id) => document.getElementById(id), showView() {}, renderTransactions() {} });
  run({ merchant: "store" });
  check("a merchant filter shows its own label and leaves the panel shut", !onShow("flagFilter"));
  run({ flagFilter: "flagged" });
  check("a figure that sets a filter shows the filter boxes and Reset", onShow("flagFilter") && onShow("resetFilters") && !onShow("fromDate"));
  run({ fromDate: "2026-11-01", toDate: "2026-11-30" });
  check("a date filter shows the date boxes too", onShow("fromDate"));
  const layout = document.querySelector(".cc-layout");
  check("the statements panel stays beside the results, clear of the links below", layout.children.map((el) => el.attrs.id).join() === "statementLibraryPanel,workspace" && !layout.querySelector(".tool-companions"));
  const bank = fakePage(read("tools/bank-statement-analyser/index.html"));
  for (const id of ["downloadBtn", "anotherBtn"]) check(`the bank analyser keeps #${id} in plain view`, !bank.getElementById(id).closest("details"));
});

await section("Page lists", async () => {
  const { parsePageRanges, pagesIn } = await importModule("core/pdf/page-ranges.js");
  const list = (text) => JSON.stringify(parsePageRanges(text, 10).list ?? null);
  const expected = { "1-3,5": "[[1,3],[5,5]]", "8-z": "[[8,10]]", z: "[[10,10]]", "3-": "[[3,10]]", "-2": "[[1,2]]", "5-2": "[[5,2]]", "1,,3": "[[1,1],[3,3]]", "3 – 5; 1 4": "[[3,5],[1,1],[4,4]]", 0: "null", "2-11": "null", a: "null", "": "null", "-": "null", "1-2-3": "null" };
  for (const [text, want] of Object.entries(expected)) check(`"${text}" is read as ${want}`, list(text) === want, list(text));
  check("pages are counted once and in order", pagesIn([[5, 2], [3, 3], [9, 9]]).join() === "2,3,4,5,9");
  for (const tool of ["pdf-merge-split", "pdf-to-images", "pdf-sign"]) check(`${tool} uses the shared page list`, read(`tools/${tool}/app.js`).includes('from "../../core/pdf/page-ranges.js"'));
});

await section("PDF Merge, Split & Extract page", async () => {
  const engine = await cachedEngine();
  const plain = await samplePdf();
  const adder = loadWorker("tools/pdf-password-adder/encrypt-worker.js", engine);
  const locked = new Uint8Array((await adder.run({ bytes: buf(plain), password: "open", ownerPassword: "" })).bytes);
  await onToolPage("pdf-merge-split", "merge-split-worker.js", async ({ $, choose, pick, press, type, until, download, said, qpdf }) => {
    const ready = () => until(() => !$("runBtn").disabled);
    const run = async () => {
      await press("runBtn");
      await until(() => !$("result").hidden || said());
      return $("resultNote").hidden ? "" : $("resultNote").textContent;
    };
    choose("mode", "extract");
    await pick(plain, "plain.pdf");
    await ready();
    type($("rangeInput"), "3-");
    check("Extract takes an open range", (await run()) === "" && inspectPdf(await qpdf(), await download()).pages.length === 1, said());
    choose("mode", "split");
    const splitNote = await run();
    const total = $("statSize").textContent;
    check("Split says when the files add up to more than the original", /^Together these files are larger than the original/.test(splitNote), `${splitNote} ${total} from ${plain.length}`);
    await press("clearBtn");
    choose("mode", "extract");
    await pick(locked, "locked.pdf");
    await until(() => !$("fileList").querySelector(".pms-password").hidden);
    const form = $("fileList").querySelector(".pms-password");
    form.querySelector("input").value = "open";
    form.fire("submit");
    await ready();
    type($("rangeInput"), "1");
    const lockedNote = await run();
    check("a copy of a locked PDF is said to be unlocked, and is", /opens without a password\.$/.test(lockedNote) && inspectPdf(await qpdf(), await download())?.encrypted === false, lockedNote);
  });
  const html = read("tools/pdf-merge-split/index.html");
  check("the page says what isn't carried over", ["Bookmarks", "attached files", "document title", "password"].every((word) => new RegExp(`${word}[^.]*aren't carried over`).test(html)));
});

await section("PDF Size Reducer page", async () => {
  const sent = [];
  await onToolPage("pdf-size-reducer", null, async ({ $, choose, pick, press, type, said }) => {
    await pick(await samplePdf());
    choose("preset", "custom");
    for (const [unit, id, value, message] of [["percent", "sizeInput", "", /Scale must be a whole number from 1 to 100%/], ["percent", "sizeInput", "0", /Scale/], ["percent", "sizeInput", "150", /Scale/], ["pixels", "sizeInput", "", /Longest side must be/], ["pixels", "sizeInput", "12.5", /Longest side/], ["pixels", "qualityInput", "0", /Image quality must be/]]) {
      type($("unitSelect"), unit, "change");
      type($("qualityInput"), "75");
      type($(id), value);
      await press("compressBtn");
      check(`"${value}" for the ${unit === "percent" ? "scale" : id === "sizeInput" ? "longest side" : "quality"} is refused, not replaced`, message.test(said()) && !sent.length, said());
    }
    type($("sizeInput"), "900");
    type($("qualityInput"), "60");
    check("typing again clears the message", said() === "");
    await press("compressBtn");
    check("typed settings are used as they are", sent.length === 1 && sent[0].preset === "custom" && sent[0].unit === "pixels" && sent[0].size === 900 && sent[0].quality === 60, JSON.stringify(sent));
  }, {
    Worker: class {
      postMessage({ id, file, ...job }) {
        sent.push(job);
        setTimeout(() => this.onmessage({ data: { id, ok: true, bytes: new Uint8Array(9), resized: 0 } }), 0);
      }
      terminate() {}
    },
  });
  check("the page says that lossless pictures are converted", /Pictures stored without quality loss[^.]* are turned into JPEG/.test(read("tools/pdf-size-reducer/index.html")));
});

await section("Bank Statement edge cases", async () => {
  const S = await importModule("tools/bank-statement/statement.js");
  const B = await importModule("tests/bank-statements.mjs");
  const parse = (made) => S.parseStatement(B.toPages(made.doc, S.pageWords)).accounts[0];
  let wrong = "";
  for (const opening of [0, 0.5, 1.1, 9.75, 12.05, 28.02, 50.5, 99.99, 100, 25000]) {
    for (const count of [3, 7, 24, 40]) {
      const data = B.sampleRows(count, { opening });
      const acc = parse(B.hdfc({ data }));
      const debits = Math.round(data.rows.reduce((n, r) => n + r.debit, 0) * 100);
      if (acc.rows.length !== count || acc.status !== "ok" || acc.debit !== debits) wrong ||= `opening ${opening}: ${acc.rows.length} rows for ${count}, ${acc.status}`;
    }
  }
  check("an HDFC summary line is never read as a transaction, however small the opening balance", !wrong, wrong);

  const lines = ["PAGE INDUSTRIES LTD DIVIDEND", "NOTE 10 PRO MOBILE EMI", "Notes for exam", "Please pay rent", "Important dues", "Statement of dues", "www.shop.in order 12"];
  for (const line of lines) {
    const data = B.sampleRows(12);
    data.rows[5].lines = ["UPI/DR/612345678901", line];
    data.rows[11].lines = ["UPI/DR/612345678902", line];
    const acc = parse(B.sbi({ data }));
    check(`a description line starting "${line.split(" ")[0]}" is kept`, acc.status === "ok" && acc.rows[5].description.endsWith(line) && acc.rows[11].description.endsWith(line), `${acc.rows[5].description} | ${acc.rows[11].description}`);
  }
  for (const footer of ["Please do not share your PIN with anyone, including bank staff.", "Page intentionally left blank", "Important: keep this statement safe", "This is a computer generated statement"]) {
    const made = B.sbi({ data: B.sampleRows(12) });
    const last = made.doc.pages.at(-1).items.at(-1);
    last.str = footer;
    last.width = B.textWidth(footer, last.size);
    last.y -= 8;
    const acc = parse(made);
    check(`a footer line starting "${footer.split(" ")[0]}" stays out of the last row`, acc.status === "ok" && !acc.rows.at(-1).description.includes(footer.split(" ")[1]), acc.rows.at(-1).description);
  }
});

await section("WhatsApp chat page headers", async () => {
  const { buildChatPdf } = await importModule("tools/whatsapp-chat-pdf/chat-pdf.js");
  const { parseChat } = await importModule("tools/whatsapp-chat-pdf/chat-parser.js");
  const messages = parseChat(Array.from({ length: 90 }, (_, i) => `12/05/2024, 10:${String(i % 60).padStart(2, "0")} - Ravi: hello ${i}`).join("\n")).messages;
  const drawer = fakeDrawer();
  const drawn = [];
  const emoji = drawer.emoji;
  drawer.emoji = (text) => (drawn.push(text), emoji(text));
  let cut = "";
  for (let n = 40; n < 60; n++) {
    for (const [title, whole] of [["🎉🎂".repeat(n), /^(🎉|🎂)$/u], ["👨‍👩‍👧".repeat(n), /^👨‍👩‍👧$/u]]) {
      drawn.length = 0;
      await buildChatPdf({ title, messages, order: "dmy", settings: { page: "a4", from: 0, to: 99999999, photos: "none" }, drawer, loadPhoto: async () => null });
      cut ||= drawn.find((text) => !whole.test(text)) ? `${n} times ${title.slice(0, 8)}` : "";
    }
  }
  check("a long title is cut between emoji, never inside one", !cut, cut);
});

await section("Settings lock while a tool works", async () => {
  const pdf = rawPdf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>"]);
  const photo = [fixture("exif.jpg"), "photo.jpg", "image/jpeg"];
  for (const [tool, settings, file, start] of [
    ["images-to-pdf", "options", photo, ({ $ }) => $("convertBtn").click()],
    ["image-converter", "options", photo, ({ $ }) => $("convertBtn").click()],
    ["pdf-size-reducer", "options", [pdf], ({ $ }) => $("compressBtn").click()],
    ["pdf-target-size", "options", [new Uint8Array([...pdf, ...new Uint8Array(200000)])], ({ $, type }) => (type($("targetInput"), "100"), $("compressBtn").click())],
    ["pdf-password-adder", "passwordBlock", [pdf], ({ $, type }) => (type($("passwordInput"), "secret"), type($("confirmInput"), "secret"), $("passwordBlock").fire("submit"))],
    ["pdf-metadata-editor", "metaWrap", [pdf], ({ $ }) => $("stripBtn").click()],
  ]) {
    let answer = null;
    await onToolPage(tool, null, async (page) => {
      const { $, until } = page;
      await page.pick(...file);
      await until(() => !$(settings).hidden);
      const before = !$(settings).hidden && !$(settings).inert;
      start(page);
      const started = await until(() => answer);
      const during = $(settings).inert;
      answer?.();
      await until(() => !$(settings).inert);
      check(`${tool} locks its settings while it works and unlocks them after`, before && started && during && !$(settings).inert, JSON.stringify({ before, started: Boolean(started), during, after: $(settings).inert, said: page.said() }));
    }, {
      createImageBitmap: async () => { throw new Error("no preview"); },
      OffscreenCanvas: class {},
      Worker: class {
        postMessage({ id, op }) {
          if (op === "read" || op === "check") setTimeout(() => this.onmessage({ data: { id, ok: true, fields: new Proxy({}, { get: () => "" }), hasInfo: true } }), 0);
          else answer = () => this.onmessage({ data: { id, ok: false, fatal: "stopped", error: "crashed" } });
        }
        terminate() {}
      },
    });
  }
});

await section("PDF Redaction page", () => {
  for (const name of ["pdf-redaction-touch", "pdf-redaction-text"]) {
    try {
      const said = String(execFileSync(process.execPath, [path.join(ROOT, "tests", name + ".mjs"), ...(offline ? ["--offline"] : [])], { stdio: "pipe" }));
      if (said.startsWith("skipped")) console.log("  " + said.trim());
      else check(name + " focused tests", true);
    } catch (e) {
      check(name + " focused tests", false, String(e.stdout || "") + String(e.stderr || ""));
    }
  }
});

await section("Image Redaction page", async () => {
  const { crc32 } = await importModule("assets/js/zip.js");
  let scrolled = 0;
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), Buffer.from(data)]);
    const head = Buffer.alloc(4);
    const tail = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    tail.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([head, body, tail]);
  };
  const encode = ({ width, height, data }, extra = []) => {
    const size = Buffer.alloc(13);
    size.writeUInt32BE(width);
    size.writeUInt32BE(height, 4);
    size.set([8, 6, 0, 0, 0], 8);
    const lines = Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.concat([Buffer.from([0]), Buffer.from(data.subarray(y * width * 4, (y + 1) * width * 4))])));
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", size), ...extra, chunk("IDAT", zlib.deflateSync(lines)), chunk("IEND", [])]);
  };
  const decode = (bytes) => {
    const png = Buffer.from(bytes);
    const kinds = [];
    const parts = [];
    for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
      kinds.push(png.toString("latin1", at + 4, at + 8));
      if (kinds.at(-1) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
    }
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    const lines = zlib.inflateSync(Buffer.concat(parts));
    return { kinds, width, height, at: (x, y) => [...lines.subarray(y * (width * 4 + 1) + 1 + x * 4, y * (width * 4 + 1) + 5 + x * 4)].join() };
  };
  class SoftCanvas {
    #size = [0, 0];
    data = new Uint8ClampedArray(0);
    #resize(i, v) {
      this.#size[i] = v;
      this.data = new Uint8ClampedArray(this.#size[0] * this.#size[1] * 4);
    }
    get width() { return this.#size[0]; }
    set width(v) { this.#resize(0, v); }
    get height() { return this.#size[1]; }
    set height(v) { this.#resize(1, v); }
    close() {}
    getContext() {
      const own = this;
      let by = [1, 0, 0];
      const fill = (x, y, w, h, color) => {
        const [x0, y0, x1, y1] = [x * by[0] + by[1], y * by[0] + by[2], (x + w) * by[0] + by[1], (y + h) * by[0] + by[2]].map(Math.round);
        for (let py = Math.max(0, y0); py < Math.min(own.height, y1); py++) for (let px = Math.max(0, x0); px < Math.min(own.width, x1); px++) own.data.set(color((px - x0) / (x1 - x0), (py - y0) / (y1 - y0)), (py * own.width + px) * 4);
      };
      return {
        save() {},
        restore() {},
        setTransform: (a, b, c, d, e, f) => (by = [a, e, f]),
        fillRect(x, y, w, h) {
          const hex = this.fillStyle.length === 4 ? this.fillStyle.replace(/[0-9a-f]/g, "$&$&") : this.fillStyle;
          const color = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
          fill(x, y, w, h, () => [...color, 255]);
        },
        drawImage: (from, x, y, w = from.width, h = from.height) => fill(x, y, w, h, (u, v) => from.data.subarray((Math.floor(v * from.height + 1e-9) * from.width + Math.floor(u * from.width + 1e-9)) * 4).subarray(0, 4)),
      };
    }
    toBlob(done) {
      done(new Blob([encode(this, [chunk("tEXt", Buffer.from("Comment\0made here")), chunk("pHYs", [0, 0, 11, 19, 0, 0, 11, 19, 1])])], { type: "image/png" }));
    }
  }
  const photo = Object.assign(new SoftCanvas(), { width: 40, height: 30 });
  for (let i = 0; i < 1200; i++) photo.data.set([10 + (i % 40) * 5, 10 + Math.floor(i / 40) * 7, 77, i === 0 ? 0 : 255], i * 4);
  const original = decode(encode(photo));
  const BOX = [700, 500];
  const scale = Math.min((BOX[0] - 32) / 40, (BOX[1] - 32) / 30);
  const spot = (x, y) => ({ clientX: (BOX[0] - 40 * scale) / 2 + x * scale, clientY: (BOX[1] - 30 * scale) / 2 + y * scale });
  const wrongPixels = (png, masks) => {
    const wrong = [];
    for (let y = 0; y < 30; y++) for (let x = 0; x < 40; x++) {
      const over = masks.filter(([l, t, w, h]) => x >= l && x < l + w && y >= t && y < t + h).at(-1);
      const want = over ? (over[4] === "white" ? "255,255,255,255" : "0,0,0,255") : original.at(x, y);
      if (png.at(x, y) !== want) wrong.push([x, y, png.at(x, y), want].join(" "));
    }
    return wrong;
  };
  const run = (coarse, use) => onToolPage("image-redaction", null, async (page) => {
    const { $, until } = page;
    const canvas = $("canvas");
    const send = (type, x, y, id = 1, pointerType = "touch") => canvas.fire(type, { pointerId: id, pointerType, button: 0, ...spot(x, y) });
    const drag = (from, to, pointerType) => {
      send("pointerdown", ...from, 1, pointerType);
      send("pointermove", (from[0] + to[0]) / 2, (from[1] + to[1]) / 2, 1, pointerType);
      send("pointermove", ...to, 1, pointerType);
      send("pointerup", ...to, 1, pointerType);
    };
    const save = async () => {
      $("saveBtn").click();
      await until(() => !$("result").hidden);
      return decode(await page.download());
    };
    const fields = () => ["maskX", "maskY", "maskW", "maskH"].map((id) => Number($(id).value)).join();
    await page.pick(encode(photo), "photo.png", "image/png");
    await until(() => !$("fitBtn").disabled);
    await use({ ...page, canvas, send, drag, save, fields });
  }, {
    window: { addEventListener() {}, scrollBy: (_, by) => (scrolled += by) },
    matchMedia: (q) => ({ matches: coarse && q.includes("coarse"), addEventListener() {} }),
    createImageBitmap: async () => photo,
    requestAnimationFrame: () => 0,
    prepare($, doc) {
      Object.assign($("canvas"), { clientHeight: BOX[1] });
      const make = doc.createElement;
      doc.createElement = (tag) => (tag === "canvas" ? new SoftCanvas() : make(tag));
    },
  });

  await run(true, async ({ $, canvas, send, drag, save, fields, choose, type }) => {
    check("a touch screen starts by moving the photo", canvas.dataset.mode === "move" && /Choose Draw/.test($("tip").textContent));
    drag([15, 25], [15, 5]);
    check("a swipe scrolls the page and adds no mask until Draw is chosen", scrolled > 15 * scale && $("saveBtn").disabled && $("maskCount").textContent === "No masks yet", String(scrolled));
    choose("viewMode", "draw");
    drag([5, 5], [15, 12]);
    check("a finger draws a mask", $("maskCount").textContent === "1 mask added" && fields() === "5,5,10,7", fields());
    drag([10, 8], [20, 18]);
    check("dragging the chosen mask moves it", $("maskCount").textContent === "1 mask added" && fields() === "15,15,10,7", fields());
    const corner = 14 / scale;
    drag([25 + corner, 22 + corner], [30 + corner, 26 + corner]);
    check("dragging a corner resizes it", fields() === "15,15,15,11", fields());
    let png = await save();
    check("a moved and resized mask is burned into the saved pixels and nothing else changes", !wrongPixels(png, [[15, 15, 15, 11]]).length, wrongPixels(png, [[15, 15, 15, 11]]).slice(0, 3).join("; "));
    check("the saved PNG carries no text or other details", png.kinds.join() === "IHDR,pHYs,IDAT,IEND", png.kinds.join());

    $("color").value = "white";
    drag([2, 2], [8, 6]);
    check("a new mask hides the earlier result", $("result").hidden);
    drag([32, 3], [38, 9]);
    send("pointerdown", 20, 20);
    send("pointerup", 20, 20);
    check("a tap picks the mask under it", fields() === "15,15,15,11" && !$("deleteBtn").disabled, fields());
    $("deleteBtn").click();
    check("Delete takes away only the chosen mask", $("maskCount").textContent === "2 masks added");
    png = await save();
    const two = [[2, 2, 6, 4, "white"], [32, 3, 6, 6, "white"]];
    check("a deleted mask gives its pixels back and white masks stay white", !wrongPixels(png, two).length, wrongPixels(png, two).slice(0, 3).join("; "));
    $("undoBtn").click();
    check("Undo brings a deleted mask back", $("maskCount").textContent === "3 masks added");
    $("clearBtn").click();
    check("Clear all removes every mask", $("saveBtn").disabled && $("maskCount").textContent === "No masks yet");
    $("undoBtn").click();
    send("pointerdown", 1, 28);
    send("pointerup", 1, 28);
    check("a tap beside the masks lets go of the chosen one and adds none", $("deleteBtn").disabled && $("maskCount").textContent === "3 masks added");

    send("pointerdown", 10, 10, 1);
    send("pointermove", 14, 14, 1);
    send("pointerdown", 20, 20, 2);
    send("pointermove", 30, 28, 2);
    check("two fingers zoom without leaving a mask", parseInt($("fitBtn").textContent) > Math.round(scale * 100) * 1.2 && $("maskCount").textContent === "3 masks added", $("fitBtn").textContent);
    send("pointerup", 14, 14, 1);
    send("pointerup", 30, 28, 2);
    $("fitBtn").click();
    check("the percent button shows the whole photo again", $("fitBtn").textContent === Math.round(scale * 100) + "%");
    type($("maskX"), "39");
    type($("maskW"), "2");
    $("addBtn").click();
    check("typed positions outside the photo are refused", !$("msg").hidden && $("maskCount").textContent === "3 masks added");
  });

  await run(false, async ({ $, canvas, send, drag, save, fields, type }) => {
    check("a mouse starts by drawing", canvas.dataset.mode === "draw" && /Ctrl/.test($("tip").textContent));
    drag([5, 5], [15, 12], "mouse");
    for (const [id, value] of [["maskX", 3], ["maskY", 4], ["maskW", 7], ["maskH", 1]]) type($(id), String(value));
    $("updateBtn").click();
    check("typed positions change the chosen mask", $("maskCount").textContent === "1 mask added" && fields() === "3,4,7,1", fields());
    canvas.fire("keydown", { key: "ArrowRight" });
    canvas.fire("keydown", { key: "ArrowDown", shiftKey: true });
    check("arrow keys move the chosen mask by whole pixels", fields() === "4,14,7,1", fields());
    canvas.fire("keydown", { key: "+" });
    for (const [id, value] of [["maskX", 39], ["maskY", 29], ["maskW", 1], ["maskH", 1]]) type($(id), String(value));
    $("addBtn").click();
    const png = await save();
    const two = [[4, 14, 7, 1], [39, 29, 1, 1]];
    check("masks saved while zoomed in land on their exact pixels", !wrongPixels(png, two).length, wrongPixels(png, two).slice(0, 3).join("; "));
    canvas.fire("keydown", { key: "Enter" });
    canvas.fire("keydown", { key: "Delete" });
    check("Enter picks a mask and Delete removes it", $("maskCount").textContent === "1 mask added");
    $("newBtn").click();
    check("choosing another image starts over", !$("dropzone").hidden && $("stage").hidden && $("maskCount").textContent === "No masks yet");
  });
});

await section("QR Code UPI page", async () => {
  const { encodeQr, qrSvg } = await importModule("tools/qr-code/qr-encode.js");
  let lastMade = "";
  const qrHtml = read("tools/qr-code/index.html");
  check("UPI name and note inputs do not silently truncate pastes with maxlength", !/id="upi(?:Name|Note)"[^>]*maxlength=/.test(qrHtml));
  await onToolPage("qr-code", null, async ({ $, choose, press, type, until, said }) => {
    choose("kind", "upi");
    check("choosing UPI shows only the UPI fields", !$("upiFields").hidden && $("linkField").hidden && $("textField").hidden && $("wifiFields").hidden);
    await press("makeBtn");
    check("empty UPI form asks for the UPI ID", /UPI ID/.test(said()));
    type($("upiId"), "shop.1@okaxis");
    type($("upiName"), "Ravi & Sons");
    type($("upiNote"), "x".repeat(51));
    await press("makeBtn");
    check("a 51-character note is refused on the page", /50/.test(said()));
    type($("upiNote"), "Rent #3");
    type($("upiAmount"), "₹");
    await press("makeBtn");
    check("a bare currency sign in Amount is refused", /number/.test(said()));
    type($("upiAmount"), "1,499.5");
    await press("makeBtn");
    await until(() => !$("made").hidden);
    const want = "upi://pay?pa=shop.1@okaxis&pn=Ravi%20%26%20Sons&am=1499.50&cu=INR&tn=Rent%20%233";
    const rows = $("madeRows").children.map((c) => c.textContent).join("|");
    check("UPI result shows the encoded link, details with Indian commas, hint, warning and filenames", $("madeText").textContent === want && !$("madeRows").hidden && rows === "Pays to|shop.1@okaxis|Name given|Ravi & Sons|Amount|₹1,499.50|Note|Rent #3" && /₹1,499\.50/.test($("madeHint").textContent) && /scan it with your own UPI app/.test($("madeFlag").textContent) && $("pngBtn").download === "upi_qr.png" && $("svgBtn").download === "upi_qr.svg", rows);
    type($("upiAmount"), "150000");
    await press("makeBtn");
    await until(() => !$("made").hidden);
    check("amount over ₹1,00,000 shows the limit warning", /1,00,000/.test($("madeFlag").textContent));
    type($("upiAmount"), "");
    await press("makeBtn");
    await until(() => !$("made").hidden);
    check("empty amount shows the open-amount hint", /No amount is set/.test($("madeHint").textContent) && !$("madeText").textContent.includes("am="));
  }, {
    prepare($, doc) {
      $("preview").decode = async () => {};
      $("made").scrollIntoView = () => {};
      const make = doc.createElement;
      doc.createElement = (tag) => {
        if (tag !== "canvas") return make(tag);
        return { width: 0, height: 0, getContext: () => ({ fillStyle: "", fillRect() {}, drawImage() {}, getImageData: () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }) }) };
      };
    },
    Worker: class {
      postMessage({ id, action, text }) {
        if (action === "make") {
          lastMade = text;
          const qr = encodeQr(text, "M");
          setTimeout(() => this.onmessage({ data: { id, ok: true, png: new Blob([new Uint8Array(8)], { type: "image/png" }), svg: qrSvg(qr), width: 1000, modules: qr.size, version: qr.version } }), 0);
        } else if (action === "readImage") {
          setTimeout(() => this.onmessage({ data: { id, ok: true, codes: [{ text: lastMade, part: null }] } }), 0);
        }
      }
      terminate() {}
    },
  });
});

await section("New utility tests", () => {
  for (const name of ["image-redaction", "pdf-redaction", "pdf-print-layout", "pdf-to-word", "statement-analysers", "credit-card-workspace", "card-issuer-layouts"]) {
    try {
      execFileSync(process.execPath, [path.join(ROOT, "tests", name + ".mjs")], { stdio: "pipe" });
      check(name + " focused tests", true);
    } catch (e) {
      check(name + " focused tests", false, String(e.stdout || "") + String(e.stderr || ""));
    }
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
