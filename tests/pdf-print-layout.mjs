import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const raw = await readFile(new URL('../tools/pdf-print-layout/layout.js', import.meta.url), 'utf8');
const { arrange, slots, fit, sheetSize, mmToPt } = await import('data:text/javascript;base64,' + Buffer.from(raw).toString('base64'));
assert.deepEqual(arrange([1, 2, 3, 4, 5], '2'), [[1,2],[3,4],[5]]);
assert.deepEqual(arrange([1,2,3,4,5], 'booklet'), [[null,1],[2,null],[null,3],[4,5]]);
assert.deepEqual(arrange([1,2,3,4], 'booklet'), [[4,1],[2,3]]);
const [w,h] = sheetSize('letter','landscape');
assert.deepEqual([w,h],[792,612]);
const cells = slots('4', w,h,mmToPt(8),mmToPt(4));
assert.equal(cells.length,4);
for (const cell of cells) {
  const p = fit(600,800,cell);
  assert.ok(p.x >= cell.x && p.y >= cell.y);
  assert.ok(p.w <= cell.w && p.h <= cell.h);
  assert.ok(Math.abs(p.w / p.h - .75)<.001);
}
assert.ok(cells[0].x+cells[0].w < cells[1].x);
assert.throws(()=>slots('4',100,100,60,0));
assert.throws(()=>arrange([1], '7'));
console.log('PDF Print Layout: geometry and booklet tests passed');
const writer = await readFile(new URL('../assets/js/pdf-writer.js', import.meta.url), 'utf8');
const writerURL = 'data:text/javascript;base64,' + Buffer.from(writer).toString('base64');
const sheet = (await readFile(new URL('../tools/pdf-print-layout/sheet-pdf.js', import.meta.url), 'utf8')).replace('../../assets/js/pdf-writer.js',writerURL);
const { printPdf } = await import('data:text/javascript;base64,' + Buffer.from(sheet).toString('base64'));
const output = printPdf(792,612);
// Use a known JPEG fixture; JPEG dimensions must match the XObject.
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/2wBDAQICAgICAgUDAwUKBwYHCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgr/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD4vooor+Uz/fw//9k=','base64');
// Verify structurally: the sheet writer uses the declared dimensions and one embedded image per side.
output.add({bytes:jpeg,w:1,h:1});
output.add({bytes:jpeg,w:1,h:1});
const rendered = Buffer.from(await output.finish().arrayBuffer());
const ascii = rendered.toString('latin1');
assert.match(ascii, /\/Count 2/);
assert.equal((ascii.match(/\/MediaBox \[0 0 792 612\]/g) || []).length,2);
assert.equal((ascii.match(/\/Subtype \/Image/g) || []).length,2);
assert.match(ascii, /\/PrintScaling \/None/);
const xref = Number(/startxref\n(\d+)/.exec(ascii)[1]);
assert.equal(ascii.slice(xref,xref+4),'xref');
console.log('PDF Print Layout: PDF structure tests passed');
