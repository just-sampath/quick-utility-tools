import { openPdf, drawPdfPage } from "../../assets/js/pdfjs.js";

export function watchPreviews(file, password, pages, hint) {
  let doc = null;
  let stopped = false;
  let rendering = false;
  const pending = new Set();
  const cards = new Map(pages.map((page) => [page.el, page]));
  const urls = [];
  hint.hidden = true;

  async function renderVisible() {
    if (rendering || !doc) return;
    rendering = true;
    try {
      while (!stopped && pending.size) {
        const card = pending.values().next().value;
        pending.delete(card);
        observer.unobserve(card);
        const page = cards.get(card);
        let pdfPage;
        let canvas;
        try {
          pdfPage = await doc.getPage(page.orig);
          if (stopped) return;
          const size = pdfPage.getViewport({ scale: 1, rotation: 0 });
          const scale = 320 / Math.max(size.width, size.height);
          canvas = await drawPdfPage(pdfPage, pdfPage.getViewport({ scale, rotation: 0 }));
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
          if (stopped) return;
          if (!blob) throw new Error("preview");
          const img = document.createElement("img");
          img.className = "po-img";
          img.alt = "";
          img.draggable = false;
          img.src = URL.createObjectURL(blob);
          urls.push(img.src);
          page.face.replaceChildren(img);
        } catch {
          if (!stopped) hint.hidden = false;
        } finally {
          if (canvas) canvas.width = canvas.height = 0;
          pdfPage?.cleanup();
        }
      }
    } finally {
      rendering = false;
    }
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) pending.add(entry.target);
      else pending.delete(entry.target);
    }
    renderVisible();
  }, { rootMargin: "300px" });

  async function start() {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (stopped) return;
      const opened = await openPdf(bytes, password);
      if (stopped) {
        await opened.loadingTask.destroy();
        return;
      }
      doc = opened;
      for (const card of cards.keys()) observer.observe(card);
    } catch {
      if (!stopped) hint.hidden = false;
    }
  }
  start();

  return () => {
    stopped = true;
    observer.disconnect();
    pending.clear();
    doc?.loadingTask.destroy().catch(() => {});
    for (const url of urls) URL.revokeObjectURL(url);
  };
}
