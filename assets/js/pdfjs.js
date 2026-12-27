const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/";

let ready = null;

function loadPdfjs() {
  if (!ready) {
    ready = import(PDFJS + "legacy/build/pdf.min.mjs").then(
      (lib) => {
        lib.GlobalWorkerOptions.workerSrc = PDFJS + "legacy/build/pdf.worker.min.mjs";
        return lib;
      },
      (err) => {
        ready = null;
        throw err;
      },
    );
  }
  return ready;
}

export async function pdfOps() {
  return (await loadPdfjs()).OPS;
}

export class PdfError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export async function openPdf(bytes, password = "") {
  let lib;
  try {
    lib = await loadPdfjs();
  } catch {
    throw new PdfError("engine");
  }
  const task = lib.getDocument({
    data: bytes.slice(0),
    password,
    cMapUrl: PDFJS + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: PDFJS + "standard_fonts/",
    wasmUrl: PDFJS + "wasm/",
    iccUrl: PDFJS + "iccs/",
    isEvalSupported: false,
    enableXfa: false,
    useSystemFonts: false,
    stopAtErrors: false,
  });
  try {
    return await task.promise;
  } catch (err) {
    await task.destroy().catch(() => {});
    if (err?.name === "PasswordException") {
      throw new PdfError(err.code === lib.PasswordResponses.INCORRECT_PASSWORD ? "wrongPassword" : "needsPassword");
    }
    throw new PdfError(/Exception$/.test(err?.name || "") ? "damaged" : "engine");
  }
}

export async function drawPdfPage(page, viewport, { width = viewport.width, height = viewport.height, signal, operationsFilter } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(width));
  canvas.height = Math.max(1, Math.floor(height));
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const task = page.render({ canvasContext: ctx, viewport, background: "#ffffff", operationsFilter });
  signal?.addEventListener("abort", () => task.cancel());
  try {
    await task.promise;
  } catch (err) {
    canvas.width = canvas.height = 0;
    throw err;
  }
  return canvas;
}
