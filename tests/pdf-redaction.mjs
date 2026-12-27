import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { rectangle, pixelBounds, fitScale, redactRgb, compressRedacted, freshPdf } from "../tools/pdf-redaction/raster.js";

const width = 12, height = 8;
const rgba = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < rgba.length; i += 4) rgba.set([20, 140, 210, 255], i);
const rect = rectangle(0.75, 0.75, 0.25, 0.25);
assert.deepEqual(rect, { x: .25, y: .25, right: .75, bottom: .75 });
assert.equal(rectangle(NaN, 0, 1, 1), null);
assert.equal(rectangle(0, 0, 0, 1), null);
assert.deepEqual(pixelBounds(rect, width, height), { x: 2, y: 1, right: 10, bottom: 7 });
const out = redactRgb(rgba, width, height, [rect]);
assert.equal(out.length, width * height * 3);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const i = (y * width + x) * 3;
  const black = x >= 2 && x < 10 && y >= 1 && y < 7;
  assert.deepEqual([...out.slice(i, i + 3)], black ? [0, 0, 0] : [20, 140, 210]);
}
assert.deepEqual([...redactRgb(new Uint8ClampedArray([20, 140, 210, 0]), 1, 1, [])], [255, 255, 255]);
assert.deepEqual([...redactRgb(new Uint8ClampedArray([20, 140, 210, 255]), 1, 1, [rectangle(0, 0, 1, 1)])], [0, 0, 0]);
const fitted = fitScale({ width: 5000, height: 9000 }, 200);
assert.ok(fitted.capped && 5000 * 9000 * fitted.scale ** 2 <= 16000000.01);
const compressed = await compressRedacted(rgba, width, height, [rect]);
assert.deepEqual([...inflateSync(compressed)], [...out]);
const pdf = freshPdf();
assert.throws(() => pdf.finish());
pdf.add({ width, height, pageWidth: 120, pageHeight: 80, data: compressed });
pdf.add({ width, height, pageWidth: 80, pageHeight: 120, data: compressed });
const bytes = Buffer.from(await pdf.finish().arrayBuffer());
const text = bytes.toString("latin1");
assert.ok(text.includes("/Count 2"));
assert.ok(text.includes("/MediaBox [0 0 120 80]"));
assert.ok(text.includes("/MediaBox [0 0 80 120]"));
for (const forbidden of ["/Font", "/AcroForm", "/Annots", "/Metadata", "/EmbeddedFiles", "/Encrypt"]) assert.ok(!text.includes(forbidden));
const offset = Number(text.match(/startxref\n(\d+)/)[1]);
assert.equal(text.slice(offset, offset + 4), "xref");
console.log("PDF redaction geometry, irreversible RGB removal, compression and fresh two-page PDF checks passed.");
