const HIDDEN_PARTS = ["/Metadata", "/PieceInfo", "/Thumb", "/AF", "/AA", "/LastModified", "/OPI", "/Alternates"];
const ROOT_PARTS = [...HIDDEN_PARTS, "/Threads", "/SpiderInfo", "/Perms", "/DSS", "/Collection", "/Legal", "/Requirements"];
const PAGE_PARTS = [...HIDDEN_PARTS, "/B", "/VP", "/PZ"];
const CARRIERS = new Set(["/FileAttachment", "/Sound", "/Movie", "/Screen", "/RichMedia", "/3D"]);
const TAG_TEXT = ["/ActualText", "/Alt", "/E", "/T", "/Phoneme"];

const isRef = (v) => typeof v === "string" && PDF_REF.test(v);
const isDict = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function createDocument(json) {
  const [head, objects] = json.qpdf;
  const out = {};
  let next = head.maxobjectid;
  const entry = (ref) => out["obj:" + ref] ?? objects["obj:" + ref];
  const get = (value) => {
    let v = value;
    for (let i = 0; i < 32 && isRef(v); i++) {
      const o = entry(v);
      v = o?.stream ? o.stream.dict : o?.value;
    }
    return v;
  };
  return {
    head,
    objects,
    out,
    entry,
    get,
    dict: (value) => {
      const v = get(value);
      return isDict(v) ? v : null;
    },
    list: (value) => {
      const v = get(value);
      return Array.isArray(v) ? v : [];
    },
    set(ref, value) {
      const old = entry(ref);
      out["obj:" + ref] = old?.stream && isDict(value) ? { stream: { ...old.stream, dict: value } } : { value };
    },
    add(content) {
      const ref = `${++next} 0 R`;
      out["obj:" + ref] = content;
      return ref;
    },
    refs: () => [...new Set([...Object.keys(objects), ...Object.keys(out)])].filter((k) => k !== "trailer").map((k) => k.slice(4)),
  };
}

function reachable(doc, starts, skip = () => false) {
  const seen = new Set();
  const stack = [...starts];
  while (stack.length) {
    const v = stack.pop();
    if (isRef(v)) {
      if (seen.has(v)) continue;
      seen.add(v);
      const o = doc.entry(v);
      const inner = o?.stream ? o.stream.dict : o?.value;
      if (isDict(inner)) for (const [k, item] of Object.entries(inner)) if (!skip(v, k)) stack.push(item);
      if (Array.isArray(inner)) stack.push(...inner);
      if (isRef(inner)) stack.push(inner);
    } else if (Array.isArray(v)) {
      for (const item of v) stack.push(item);
    } else if (isDict(v)) {
      for (const item of Object.values(v)) stack.push(item);
    }
  }
  return seen;
}

function stripScripts(value) {
  if (Array.isArray(value)) return value.map(stripScripts);
  if (!isDict(value)) return value;
  const copy = {};
  for (const [k, v] of Object.entries(value)) {
    if ((k === "/A" || k === "/PA" || k === "/Next") && isDict(v) && v["/S"] === "/JavaScript") continue;
    copy[k] = stripScripts(v);
  }
  return copy;
}

function rectOf(doc, value) {
  const n = doc.list(value).map((v) => Number(doc.get(v)));
  if (n.length < 4 || !n.every(Number.isFinite)) return null;
  return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
}

function removeAnnotations(doc, pages) {
  const gone = new Set();
  const inline = new Set();
  const notes = { fields: 0, comments: 0, links: 0, attachments: 0 };
  const kids = new Map();
  const drop = (item) => {
    if (!isRef(item)) inline.add(item);
    else if (!gone.has(item)) {
      gone.add(item);
      return true;
    }
    return !isRef(item);
  };
  const dropField = (item) => {
    let top = item;
    for (let i = 0; i < 32; i++) {
      const dict = doc.dict(top);
      const parent = dict?.["/Parent"];
      const above = isRef(parent) ? doc.dict(parent) : null;
      if (!above || (dict["/T"] !== undefined && above["/V"] === undefined)) break;
      top = parent;
    }
    if (drop(top)) notes.fields++;
    const stack = [...doc.list(doc.dict(top)?.["/Kids"])];
    while (stack.length) {
      const kid = stack.pop();
      if (isRef(kid) && gone.has(kid)) continue;
      drop(kid);
      stack.push(...doc.list(doc.dict(kid)?.["/Kids"]));
    }
  };
  pages.forEach(({ page, boxes, picture }) => {
    const annots = doc.list(page["/Annots"]);
    kids.set(page, annots);
    for (const item of annots) {
      const annot = doc.dict(item);
      if (!annot) continue;
      const kind = annot["/Subtype"];
      const rect = rectOf(doc, annot["/Rect"]);
      const covered = boxes.length > 0 && (!rect || boxes.some((b) => boxesTouch(rect, b, EDGE)));
      if (CARRIERS.has(kind)) {
        if (drop(item)) notes.attachments++;
      } else if (kind === "/Widget") {
        if (covered) dropField(item);
        else if (picture) drop(item);
      } else if (kind === "/Popup") {
        if (picture) drop(item);
      } else if (covered || picture) {
        if (drop(item) && covered) notes[kind === "/Link" ? "links" : "comments"]++;
      }
    }
  });
  for (let grew = true; grew; ) {
    grew = false;
    for (const annots of kids.values()) {
      for (const item of annots) {
        if (gone.has(item) || inline.has(item)) continue;
        const annot = doc.dict(item);
        if (!annot) continue;
        if ((annot["/Subtype"] === "/Popup" && gone.has(annot["/Parent"])) || gone.has(annot["/IRT"])) grew = drop(item) || grew;
      }
    }
  }
  for (const ref of [...gone]) {
    const popup = doc.dict(ref)?.["/Popup"];
    if (isRef(popup)) gone.add(popup);
  }
  return { gone, inline, notes, kids };
}

function cleanForm(doc, root, gone) {
  const form = doc.dict(root["/AcroForm"]);
  if (!form) return { form: null, xfa: false };
  const next = stripScripts(form);
  const xfa = "/XFA" in next;
  delete next["/XFA"];
  delete next["/SigFlags"];
  const alive = (list) => list.filter((item) => !gone.has(item));
  const prune = (list, depth = 0) => alive(list).filter((item) => {
    const field = doc.dict(item);
    if (!field || !field["/Kids"] || depth > 32) return Boolean(field);
    const kids = doc.list(field["/Kids"]);
    const left = prune(kids, depth + 1);
    if (!left.length) {
      if (isRef(item)) gone.add(item);
      return false;
    }
    if (left.length < kids.length && isRef(item)) doc.set(item, { ...field, "/Kids": left });
    return true;
  });
  next["/Fields"] = prune(doc.list(form["/Fields"]));
  if (next["/CO"]) next["/CO"] = alive(doc.list(form["/CO"]));
  return { form: next, xfa };
}

function cleanTags(doc, root, marked, gone, replaced) {
  const top = root["/StructTreeRoot"];
  if (!isRef(top)) return;
  const seen = new Set([top]);
  const order = [];
  const stack = [{ ref: top, page: null, parent: null }];
  const touched = new Set();
  while (stack.length) {
    const node = stack.pop();
    const dict = doc.dict(node.ref);
    if (!dict) continue;
    const page = dict["/Pg"] ?? node.page;
    order.push({ ...node, page });
    const kids = dict["/K"] === undefined ? [] : Array.isArray(doc.get(dict["/K"])) ? doc.get(dict["/K"]) : [dict["/K"]];
    let changed = false;
    const left = kids.filter((kid) => {
      if (typeof kid === "number") {
        if (marked.has(page)) touched.add(node.ref);
        return true;
      }
      const item = doc.dict(kid);
      if (!item) return true;
      if (item["/Type"] === "/OBJR" || item["/Type"] === "/MCR") {
        if (marked.has(item["/Pg"] ?? page)) touched.add(node.ref);
        if ((isRef(item["/Obj"]) && gone.has(item["/Obj"])) || (isRef(item["/Stm"]) && replaced.has(item["/Stm"]))) {
          changed = true;
          return false;
        }
        return true;
      }
      if (isRef(kid) && !seen.has(kid)) {
        seen.add(kid);
        stack.push({ ref: kid, page, parent: node });
      }
      return true;
    });
    if (changed) doc.set(node.ref, { ...dict, "/K": left });
    if (marked.has(page) && !kids.length) touched.add(node.ref);
  }
  const up = new Map(order.map((n) => [n.ref, n.parent?.ref]));
  for (const ref of [...touched]) for (let at = up.get(ref); at && !touched.has(at); at = up.get(at)) touched.add(at);
  for (const ref of touched) {
    const dict = { ...doc.dict(ref) };
    let changed = false;
    for (const key of TAG_TEXT) {
      if (key in dict) {
        delete dict[key];
        changed = true;
      }
    }
    if (dict["/A"] !== undefined) {
      const bare = (v) => {
        const value = doc.get(v);
        if (Array.isArray(value)) return value.map(bare);
        if (!isDict(value) || !("/Summary" in value)) return v;
        const { "/Summary": _, ...rest } = value;
        changed = true;
        return rest;
      };
      dict["/A"] = bare(dict["/A"]);
    }
    if (changed) doc.set(ref, dict);
  }
}

function cleanOpenAction(doc, value) {
  const action = doc.get(value);
  if (Array.isArray(action)) return action;
  if (isDict(action) && action["/S"] === "/GoTo") return { "/S": "/GoTo", "/D": action["/D"] };
  return null;
}

function cleanDocument(doc, pages, { finder, replaced }) {
  const trailer = { ...doc.objects.trailer.value };
  const hadInfo = Boolean(trailer["/Info"]);
  delete trailer["/Info"];
  doc.out.trailer = { value: trailer };
  const rootRef = trailer["/Root"];
  const root = { ...doc.dict(rootRef) };
  const notes = { details: hadInfo || "/Metadata" in root, scripts: false, attachments: 0, signed: false, xfa: false, layers: Boolean(root["/OCProperties"]) };
  const tree = doc.dict(root["/Names"]);
  notes.scripts = Boolean(tree?.["/JavaScript"]);
  if (tree?.["/EmbeddedFiles"]) notes.attachments = 1;
  for (const key of ROOT_PARTS) delete root[key];
  if (tree) {
    if (tree["/Dests"]) root["/Names"] = { "/Dests": tree["/Dests"] };
    else delete root["/Names"];
  }
  if ("/OpenAction" in root) {
    const open = cleanOpenAction(doc, root["/OpenAction"]);
    if (doc.dict(root["/OpenAction"])?.["/S"] === "/JavaScript") notes.scripts = true;
    if (open) root["/OpenAction"] = open;
    else delete root["/OpenAction"];
  }
  if (root["/PageMode"] === "/UseAttachments") delete root["/PageMode"];

  for (const ref of doc.refs()) {
    const o = doc.entry(ref);
    const dict = o?.stream ? o.stream.dict : o?.value;
    if (!isDict(dict) || ref === rootRef) continue;
    let next = dict;
    if (HIDDEN_PARTS.some((k) => k in dict)) {
      next = { ...dict };
      for (const k of HIDDEN_PARTS) delete next[k];
    }
    if (dict["/S"] === "/JavaScript" && ("/JS" in dict)) {
      notes.scripts = true;
      next = null;
    } else {
      const text = JSON.stringify(next);
      if (text.includes('"/JavaScript"')) {
        notes.scripts = true;
        next = stripScripts(next);
      }
    }
    if (dict["/ByteRange"] && dict["/Contents"]) {
      notes.signed = true;
      next = null;
    } else if (next?.["/FT"] === "/Sig" && next["/V"] !== undefined) {
      notes.signed = true;
      next = { ...next };
      delete next["/V"];
    }
    if (next !== dict) doc.set(ref, next);
  }

  for (const p of pages) p.page = doc.dict(p.ref);
  const { gone, inline, notes: removed, kids } = removeAnnotations(doc, pages);
  notes.attachments += removed.attachments;
  Object.assign(notes, { fields: removed.fields, comments: removed.comments, links: removed.links });
  const { form, xfa } = cleanForm(doc, root, gone);
  notes.xfa = xfa;
  if (form) root["/AcroForm"] = form;
  for (const p of pages) {
    const next = { ...p.page };
    for (const k of PAGE_PARTS) delete next[k];
    const left = kids.get(p.page).filter((item) => !gone.has(item) && !inline.has(item));
    if (left.length) next["/Annots"] = left;
    else delete next["/Annots"];
    p.next = next;
    doc.set(p.ref, next);
  }
  cleanTags(doc, root, new Set(pages.filter((p) => p.boxes.length || p.picture).map((p) => p.ref)), gone, replaced);

  const labels = [];
  const visited = new Set();
  const walkOutline = (start) => {
    const stack = [start];
    while (stack.length) {
      const ref = stack.pop();
      if (!isRef(ref) || visited.has(ref)) continue;
      visited.add(ref);
      const item = doc.dict(ref);
      if (!item) continue;
      if (item["/Title"] !== undefined) labels.push([ref, "/Title"]);
      stack.push(item["/First"], item["/Next"]);
    }
  };
  walkOutline(root["/Outlines"]);
  for (const ref of doc.list(doc.dict(root["/OCProperties"])?.["/OCGs"])) if (isRef(ref)) labels.push([ref, "/Name"]);
  notes.bookmarks = 0;
  for (const [ref, key] of labels) {
    const dict = doc.dict(ref);
    const text = pdfText(doc.get(dict?.[key]));
    if (!text || !finder.has(text)) continue;
    doc.set(ref, { ...dict, [key]: "u:" + finder.mask(text) });
    if (key === "/Title") notes.bookmarks++;
  }
  if (root["/PageLabels"]) {
    const words = [];
    const collect = (v) => {
      const value = doc.get(v);
      if (typeof value === "string") words.push(pdfText(value));
      else if (value && typeof value === "object") Object.values(value).forEach(collect);
    };
    collect(root["/PageLabels"]);
    if (words.some((w) => w && finder.has(w))) delete root["/PageLabels"];
  }
  doc.set(rootRef, root);
  for (const ref of gone) doc.out["obj:" + ref] = { value: null };
  return notes;
}

function dropLeftovers(doc, pages, doomed) {
  const kept = new Set(pages.filter((p) => !p.boxes.length && !p.picture).map((p) => p.ref));
  const onPages = reachable(doc, [...kept].flatMap((ref) => [doc.dict(ref)["/Resources"], doc.dict(ref)["/Contents"]]));
  const elsewhere = reachable(doc, [doc.out.trailer.value["/Root"]], (ref, key) => kept.has(ref) && (key === "/Resources" || key === "/Contents"));
  for (const ref of doomed) if (!onPages.has(ref) && elsewhere.has(ref)) doc.out["obj:" + ref] = { value: null };
}

function findMentions(doc, pages, finder) {
  const places = { comments: [], other: false };
  const root = doc.out.trailer.value["/Root"];
  const annotRefs = new Set();
  const strings = (value, skip) => {
    let found = false;
    const stack = [value];
    const seen = new Set();
    while (stack.length && !found) {
      const v = stack.pop();
      if (isRef(v)) {
        if (seen.has(v) || skip.has(v)) continue;
        seen.add(v);
        const o = doc.entry(v);
        stack.push(o?.stream ? o.stream.dict : o?.value);
      } else if (typeof v === "string") {
        const text = pdfText(v);
        found = Boolean(text) && finder.has(text);
      } else if (v && typeof v === "object") {
        for (const [k, item] of Object.entries(v)) if (k !== "/P" && k !== "/Dest" && k !== "/D" && k !== "/Popup" && k !== "/IRT") stack.push(item);
      }
    }
    return found;
  };
  const pageRefs = new Set(pages.map((p) => p.ref));
  pages.forEach((p, i) => {
    for (const item of doc.list(p.next["/Annots"])) {
      if (isRef(item)) annotRefs.add(item);
      if (strings(item, pageRefs) && !places.comments.includes(i + 1)) places.comments.push(i + 1);
    }
  });
  const live = reachable(doc, [root], (ref, key) => (pageRefs.has(ref) && key !== "/Parent") || key === "/Fields" || key === "/CO");
  for (const ref of live) {
    if (annotRefs.has(ref) || pageRefs.has(ref)) continue;
    const o = doc.entry(ref);
    const stack = [o?.stream ? o.stream.dict : o?.value];
    while (stack.length && !places.other) {
      const v = stack.pop();
      if (typeof v === "string") {
        const text = isRef(v) ? "" : pdfText(v);
        if (text && finder.has(text)) places.other = true;
      } else if (v && typeof v === "object") stack.push(...Object.values(v));
    }
  }
  return places;
}
