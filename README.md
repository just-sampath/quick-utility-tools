# Quick Utility Tools

Small tools that run entirely in your browser. No account, no install required, no uploads.

The launcher groups tools by task, with search, favourites and recently opened tools. Only tool IDs are saved for those shortcuts, never filenames or file contents, and the recent list has a Clear button. Each utility has its own focused, task-coloured screen and related-tool links; those links open a separate workspace without transferring files. The site has not been made installable or offline-ready.

**Live:** [just-sampath.github.io/quick-utility-tools](https://just-sampath.github.io/quick-utility-tools/)

## PDF tools

Most PDF tools run [qpdf](https://github.com/qpdf/qpdf) compiled to WebAssembly. PDF to Images draws pages with [pdf.js](https://github.com/mozilla/pdf.js). The current build can't repair damaged files the way desktop qpdf does, so a PDF with a broken cross-reference table or a cut-off ending is reported as damaged. Saving a new copy from another PDF app usually fixes it.

### PDF Password Remover

Removes the password from a PDF you have the password for. Text stays selectable and images stay as they were, because the file is decrypted rather than re-rendered.

- Runs [qpdf](https://github.com/qpdf/qpdf) compiled to WebAssembly ([`@neslinesli93/qpdf-wasm`](https://www.npmjs.com/package/@neslinesli93/qpdf-wasm)) inside a Web Worker, so the page stays responsive on large files.
- Your file and password never leave your device. The only download is the qpdf engine itself (about 2 MB from jsDelivr), fetched the first time you unlock a file.
- If a PDF needs a password to open, you enter it. PDFs that only restrict printing or copying unlock without one.

### PDF Password Adder

Locks a PDF with a password using AES-256 encryption. The content is not re-rendered, so text stays selectable and images stay as they were.

- Runs qpdf in a Web Worker, like the password remover. Your file and passwords never leave your device.
- Asks for the password twice, with an optional separate owner password (defaults to the same password). Passwords can contain any characters, including a leading dash.
- **Permissions** can block printing, copying text and images, or editing. Blocking anything needs an owner password that differs from the open password, because opening the PDF with the owner password lifts the limits. Most PDF apps respect these limits, but they can't stop someone determined to get around them.
- PDFs that are already password protected are rejected with a pointer to the remover.

### PDF Size Reducer

Makes PDFs smaller while keeping text selectable and any password protection in place.

- **Lossless** only rewrites the file structure (object streams, recompressed Flate data).
- **Balanced** (quality 75, longest side 2000 px) and **Smallest** (quality 55, 1300 px) also recompress images and scale down larger ones. Pictures stored without quality loss are turned into JPEG when that makes them smaller, and only **Lossless** leaves them alone. **Custom** unlocks the same controls: image quality (1 to 100%) and a size limit, either a percentage of the original or a longest side in pixels. Editing any value switches to Custom, and images are never enlarged. Resolution (DPI), format and background aren't offered because PDF images have no fixed DPI until placed on a page, and the output stays a PDF. The images go out through qpdf's JSON interface, get resized in a worker with MozJPEG, and are written back with qpdf.
- Uses the same qpdf engine as the password remover, plus MozJPEG when images need resizing.

### PDF to Exact Size

Shrinks a PDF to fit under a size you pick, for upload forms and portals with a limit. Text stays selectable and any password stays in place.

- Type a size in KB or MB, or tap a quick pick (20 KB up to 2 MB). 1 KB is 1,000 bytes and 1 MB is 1,000,000 bytes, so the result passes limits that count either way.
- It first rewrites the file structure without touching quality, the same as the Size Reducer's Lossless setting. If that fits, the images stay as they are.
- Otherwise it tries up to 18 steps of image size and quality (longest side 3200 px at quality 85 down to about 165 px at quality 27) and picks the gentlest one that fits, using a binary search so a typical file needs about six tries.
- When even the smallest step can't reach the target, you get the smallest copy and a note saying it is still over. A PDF that is mostly text, drawings or fonts can't get much smaller, and a file already under the target is left alone.
- Shares the image code with the Size Reducer (`assets/js/pdf-images.js`), so it uses the same qpdf engine plus MozJPEG.

### PDF to Images

Saves PDF pages as JPG or PNG images.

- Converts all pages or the ones you list (for example `1-3, 5` or `8-` for page 8 to the end).
- **Resolution** is 72 DPI for screens, 150 DPI for most uses or 300 DPI for printing. The hint shows the pixel size of page 1. Pages that would go over about 16.7 megapixels come out at a lower resolution and the page says so.
- Each page shows a preview with its own download button, and several pages download as one ZIP. Files are named after the PDF, for example `report_page-03.jpg`.
- Password-protected PDFs ask for the password first.
- Pages are drawn with pdf.js (`pdfjs-dist`, legacy build for older browsers), loaded from jsDelivr when you choose a PDF: about 160 KB for the library and 400 KB for its worker, compressed.

### PDF Image Extractor

Saves the pictures stored in a PDF at their original quality. Pages are not redrawn. To get a picture of a whole page, including text and drawings, use PDF to Images.

- A JPEG is copied byte for byte, including its color profile and metadata, even when Flate compression is wrapped around it. A picture stored as ordinary pixels (gray or RGB, including a palette) is saved as a PNG, without being resized. A transparent mask on that kind of picture is kept. A JPEG that also has transparent edges is still saved as the original JPEG, and the card says the edges aren't in the file.
- The same picture used on several pages is one file, and the card lists those pages. A picture named in the file but never drawn is left out. Pictures in stamps, form buttons and fill patterns are found too.
- Fax, JBIG2, JPEG 2000 and pictures drawn inside the page content are counted and skipped. Color profiles are kept inside a JPG and are not copied into the PNG.
- Password-protected PDFs ask for the password first. The saved pictures are not protected.
- Uses the same qpdf engine as the other PDF tools, fetched from jsDelivr the first time you open a file.

### Bank Statement to Excel

Turns a bank statement PDF into an Excel or CSV file, and checks every row against the balance printed next to it.

- Works on statements with selectable text, including password-protected ones. A scan or photo has no text to read, and the page says so.
- **The check**: the previous balance plus credits minus debits has to equal the printed balance, to the paisa. The opening and closing balances, debit and credit totals and row counts are compared too when the statement prints them. A row that doesn't match is marked on the page and in the file, with the expected and printed figures. Nothing is corrected.
- When something can't be checked (no running balance, no opening balance before the first row, a page without text, a figure that belongs to no row), the page says which rows that affects. The check can't catch a wrong date or description.
- Set up for the usual savings and current account layouts of State Bank of India, HDFC Bank, ICICI Bank, Axis Bank, Kotak Mahindra Bank and Punjab National Bank. Other statements are read from their column headings, with a note to look them over. All layouts were tested only with made-up statements (`tests/bank-statements.mjs`).
- Handles descriptions that wrap above, below or around the row, lakh and western commas, Dr and Cr marks, separate debit and credit columns or one amount column, repeated headings, page totals, carried-forward lines, newest-first statements (turned round to oldest first) and several accounts in one file (one sheet each).
- The Excel file has real dates and numbers, a Summary sheet, and descriptions stored as text, so one that starts with `=`, `+`, `-` or `@` never runs as a formula. In the CSV those descriptions start with an apostrophe.
- Uses pdf.js to read the text and a small `.xlsx` writer on top of `assets/js/zip.js`.

### PDF Merge, Split and Extract

Combines PDFs, splits one into several files, or extracts pages into a new PDF. Pages are copied as they are, so text stays selectable and images stay original.

- **Merge** joins two or more PDFs in the order listed. The arrows reorder them.
- **Split** cuts one PDF into a file per page, a file per N pages, or a file per page range (for example `1-3,4-6,7-z`). Several files are delivered as one ZIP.
- **Extract** copies the pages you list (for example `1-3,5,8-z`, where `z` is the last page) into a new PDF. `3-` runs to the last page and `5-2` puts those pages in reverse order. Ranges are checked against the page count first.
- A PDF that needs a password to open asks for it in its own row. The output is not password protected, and the page says so.
- Bookmarks, attached files and the document title are not carried over. The page says that too, and says when the new files are larger than the original.
- Uses the same qpdf engine as the other PDF tools (`--empty --pages`), fetched from jsDelivr the first time you run a job.

### PDF Form Filler

Fills in a fillable PDF on its own pages and saves a copy with the answers in place.

- Text boxes (one line, several lines, one character per cell), tick boxes, radio buttons, dropdowns and lists all work, with the form's length limits, alignment, font size and color. Read-only boxes stay as they are, and required boxes that are still empty are pointed out.
- On a phone or tablet, tapping a box opens it in a bar at the top with **Previous** and **Next** buttons. On a computer you type straight into the page.
- The saved copy stays a normal form that can be edited again. **Lock the answers** makes them part of the page instead and removes the form, empty signature boxes included.
- Every answer is drawn into the file, so it shows in readers that don't draw forms themselves. Text that the standard PDF fonts can't show (Telugu, Hindi, ₹ and so on) is drawn by the browser and stored as a 300 DPI picture. The typed text is stored in the form as well.
- Scripts inside a form never run. A total that a script would work out is opened for typing, and the page says so.
- The page says when a PDF has no boxes to fill in, when it is a dynamic XFA form that only Adobe software opens, and when it already has a digital signature that saving would make invalid. A form that carries both kinds of data keeps the normal one and drops the XFA copy.
- Boxes that hide what's typed, file pickers and signature boxes are left alone.
- A PDF that needs a password to open asks for it first, and the saved copy keeps it.
- Uses qpdf to read and save the form and PDF.js to draw the pages, both fetched from jsDelivr when you open a file.

### PDF Page Organizer

Reorders, rotates and deletes the pages of a PDF. Pages are copied as they are, so text stays selectable and images stay original.

- Each page has buttons to move it earlier or later, rotate it left or right, and delete or restore it. On a computer you can also drag pages into place. **Reset changes** undoes everything before you save.
- Full-page thumbnails include text, drawings and images. PDF.js draws cards as they approach the viewport. If a preview fails, the page number stays available for editing.
- A PDF that needs a password to open asks for it first.
- Uses the same qpdf engine as the other PDF tools (`--pages` and `--rotate`).

### Sign PDF

Puts a picture of your signature on the pages of a PDF. It isn't a certificate-based digital signature, so PDF apps won't show the file as certified or verified.

- Draw with a mouse, finger or pen in black or blue, or upload a picture. For a photo of a signature on paper, the paper is removed and only the ink is kept, with a slider for ruled lines and faint strokes. PNGs that are already transparent stay as they are.
- Place it on a preview of the real page, then drag it, resize it from its corner, or use the arrow keys, plus, minus and Delete. **Put it on more pages** copies it to a page range or to every page.
- You can make more than one signature, for example initials or a second person's.
- The rest of the PDF stays as it was: text is still selectable and images aren't recompressed. A drawn signature is saved as lines, so it stays sharp at any zoom.
- If the PDF already has a certificate signature, the page says so first, because any change makes that one show as invalid.
- A PDF that needs a password to open asks for it first, and the signed copy keeps the same password.
- Signatures stay in the tab until you close or reload it. They are never saved or sent.
- A filled-in form box or a comment always sits above the page itself, so it can cover a signature placed under it. The page tells you when that may have happened.

### PDF Metadata Editor

Shows and edits the title, author, subject, keywords, creator, producer and created/modified dates of a PDF, or strips all metadata.

- **Save PDF** writes only the fields you changed into the Info dictionary. Clearing a field removes it. Non-ASCII text is stored as a proper PDF text string.
- **Strip all metadata** removes the Info dictionary and every XMP metadata stream, including those on pages and pictures. Fields saved after a strip go into the stripped copy, so the old details stay gone. Saving without stripping leaves any XMP stream in place, and the page says when one is present.
- Uses the same qpdf engine as the other PDF tools. Password-protected PDFs ask for the password and keep it on the saved copy.

### PDF Safety Check

Reads a PDF and reports the features most often misused in harmful files, without opening it in a PDF app.

- **JavaScript**: every script in the file, with where it runs (when the file opens, when a page opens, on a link, button or form field, on a bookmark) and its code.
- **Actions that run on their own**: anything set to start without a click, such as the file's open action, page open and close actions, and document scripts. Simple ones like jumping to a page are listed but not flagged.
- **Opens programs or other files** (Launch, GoToR, GoToE and ImportData actions), **attached files** with their names and sizes, **form buttons that send data** and where to, and **dynamic XFA forms**.
- **Web links** and **encryption** (method, whether it needs a password to open, and what it blocks) are listed for information. Video, sound and 3D content and minor structural errors are noted when present.
- Nothing in the file is run or opened: names, links and scripts are shown as plain text. It isn't a virus scan, and the page says so.
- Uses the same qpdf engine as the other PDF tools (`--json=2`). A PDF that needs a password to open asks for it first.

### Images to PDF

Combines images into one PDF, one image per page. No PDF library is loaded: the file is written by a small PDF writer in this repo.

- Takes JPG, PNG, WebP and HEIC, plus GIF, BMP and AVIF where the browser can open them. HEIC opens natively where the browser supports it (Safari) and through libheif elsewhere. The arrows set the page order.
- **Page size** is each image's own size, A4, A3, A5, US Letter or US Legal. **Orientation** (for fixed page sizes) is Auto, which turns the page sideways for wide images, or always portrait or always landscape. The image is scaled to fit. **Margin** is none, small (¼ inch) or large (½ inch).
- The list shows a small preview of each image, so the order is easy to check.
- Baseline and progressive RGB or grayscale JPGs are embedded without re-encoding, so their quality doesn't change. Their photo details (EXIF, GPS, comments) are cut out first. Other images, including JPGs that need rotating from their EXIF orientation, are drawn on a canvas and stored losslessly (Flate, with a soft mask for transparency). The PDF can then be larger than the originals, and the result says so.
- Images larger than about 16.7 megapixels are scaled down and flagged.

### WhatsApp Chat to PDF

Turns a chat exported from WhatsApp into a dated PDF with names, times, messages and photos in order. This is an independent tool. It isn't made by or linked to WhatsApp.

- Opens the ZIP or TXT that **Export chat** makes on Android, iPhone, Mac and the web. Nothing is stored or sent. The ZIP is read in the browser, and a damaged, locked or oversized one is refused.
- Reads both line styles, `23/12/26, 9:41 pm - Name:` (Android) and `[23/12/26, 9:41:05 PM] Name:` (iPhone), with 12 and 24 hour times, `/`, `.` or `-` dates, year-first dates, digits and AM/PM words in other languages, messages over several lines, group notices, edited and deleted messages, and media left out of the export.
- **Day or month first** is worked out from the whole chat: a day over 12, the dates in photo file names, or the reading that keeps messages in order. When nothing settles it, the page asks before it makes the PDF.
- A **date range** keeps only part of the chat. Photos and stickers are included at up to 1000 or 2000 pixels on the longest side, or left out. Voice messages, videos and documents are listed by file name.
- Telugu, Hindi, other scripts and emoji are drawn once each with the fonts on the device. Letters are saved as vector shapes and used like a font, so they stay sharp, can be searched and copied, and add little to the file: a made-up chat of 20,000 Telugu messages came to 885 pages and 2.5 MB. English text uses the PDF's built-in Helvetica.
- In Arabic, Urdu and Hebrew, whole words can be searched, but copying a line can change the word order in some PDF apps. The wording for "file attached", "deleted" and similar is recognised in English and from the shape of the line. In other languages, a deleted message shows as the text WhatsApp wrote.

### PDF to Word

Creates a real DOCX with editable text from selected PDF pages. Supports password-protected input; the Word output is not encrypted. Reading order and layout are approximate. Images on text pages are not retained; optional raster pictures for image-only pages or placeholders do not perform OCR.

### Bank Statement Analyser

Reviews bank statement transactions locally, with categorized spending totals and export. Balance checks and unverified transaction warnings are carried through from the statement parser.

### Credit Card Statement Analyser

A private transaction review workspace, with a local statement history. Choose an INR credit card PDF, including password-protected files and supported image-based statements, and switch between imported statements without aggregating potentially overlapping billing periods.

- Purchases and fees, payments, refunds, other credits and net spending are separated. Net spending is not a card bill or outstanding balance. The original amount cannot be overwritten by changing a suggested transaction type.
- Separate Overview, Bills & EMIs, Insights and Transactions views. Inspect the printed amount due, minimum due, independently checked subtotals, and identified instalments; compare saved statement bills individually. Set a personal per-statement budget; inspect daily/monthly debits, top matching descriptions, largest transactions and repeated purchase amounts (candidates, not confirmed subscriptions). Compare each statement separately. Search by description, date, label or note; filter by label, type, review/flag, date range or amount; sort by date or amount. Select matching rows for bulk labelling, flags and review status, or open a transaction to edit its label, note and suggested classification. Export all or filtered rows with annotations to CSV (not encrypted).
- Extracted data, names, notes, and review state are saved in localStorage when the import's Remember option is checked, including spending budgets and flags. Stale transaction editors merge disjoint field changes and display a conflict before replacing competing values. The original PDF and its password are never stored. Reimporting an identical PDF opens its existing record, preserving annotations. Temporary imports can be saved explicitly. Download a statement JSON backup and restore it without overwriting an existing record. Remove individual saved statements or clear all; storage errors are reported rather than claimed as saved.
- The saved data is browser-specific and unencrypted. Other people using this browser can access it; turn off Remember on a shared device and export anything you want to keep before clearing storage.
- Recognizes text PDF INR transaction tables with date/description/amount headings and issuer-specific Slice, Scapia/Federal Bank and HDFC layouts. Scanned statements use integrity-checked English OCR assets locally; the PDF is not sent to a server. Compare extracted integer-paise amounts to the printed totals. Reconciliation discrepancies, unreadable rows and unknown formats are flagged, never silently corrected. Scanned imports with discrepancies remain temporary until explicitly saved. Review OCR rows even when totals match; foreign-currency and unknown layouts may not be supported.

### Fill Any PDF

Adds text, dates and checkmarks over ordinary PDF pages using visual placement; original text remains selectable. New marks are images, not editable AcroForm fields. Password-protected PDFs retain encryption; changes invalidate existing certificate signatures.

### PDF Form Creator

Adds real editable text and checkbox AcroForm widgets to a PDF, with unique names and optional required fields. Existing form fields are preserved where supported; password-protected files keep encryption.

### PDF Print Layout

Arranges selected pages on A4 or Letter sheets in 1/2/4/6/9-up or folded booklet order, with margins, spacing and resolution controls. The result is a freshly rendered image PDF without selectable text, form fields, links or signatures. Protected inputs produce an unlocked output; review before sharing.

### PDF Redaction

Covers parts of a PDF with black boxes and deletes what is underneath. The rest of the file stays as it was, with text you can still select.

- Tap or click a word to cover it, or drag a box over anything. On a phone, two fingers zoom and move the page, a lens shows what's under your finger, and boxes can be moved, resized and deleted.
- **Keep the text** (the default) removes the letters, picture parts and lines under each box, plus any link, comment or form field the box touches. Pages without boxes keep their original contents.
- **Turn every page into a picture** saves a fresh PDF of pictures at about 200 DPI. Pick it for the most sensitive files: with the text kept, the size of a gap can hint at a short name.
- Before the download appears, the new file is opened with a second PDF engine (pdf.js) and every page with a box is checked for text, picture parts and lines under the boxes, and for changes outside them. A page that doesn't pass is saved as a picture, and the result says which one.
- File details, attached files, scripts, XFA forms and hidden thumbnails are always removed. Covered words are also taken out of bookmarks and hidden text descriptions. If they still appear somewhere else, the result lists the pages.
- Password protection isn't kept, and certificate signatures don't carry over.
- Removing text uses [PDFium](https://pdfium.googlesource.com/pdfium/) through [@embedpdf/pdfium](https://github.com/embedpdf/embed-pdf-viewer) (about 2.2 MB from jsDelivr, compressed), fetched when you save with the text kept. qpdf and pdf.js do the rest.
- Look through every page before you share a redacted file. The tool can only remove what you cover.

## Image tools

### Image Size Reducer

Shrinks JPG, PNG, WebP and HEIC images, plus AVIF where the browser can open it, one or many at a time. Results can be downloaded one by one or as a ZIP.

- Choose the new size by percent or pixels. The padlock keeps each image's aspect ratio, and unlocking it sets an exact width and height.
- Choose the format (JPG, WebP or PNG), the quality (1 to 100) and an optional resolution in DPI. JPG and PNG files store the DPI value, WebP files can't.
- The background color (white or black) fills transparent areas when an image becomes a JPG.
- In Pixels mode with the padlock locked, every image keeps its own aspect ratio. When a batch mixes different shapes, the linked field is left on "Auto" and a note explains that the other dimension differs per image.
- PNG quality sets the palette size: 90 and above keeps every color, 75 to 89 uses 256 colors, and lower values shrink it further (down to 16). Grayscale PNGs are reduced by gray levels instead, so quality changes their size as well.
- Animated WebP and APNG files are reduced to their first frame, and the file's status line says so. GIF files are not accepted, for the same reason.
- The resolution field starts empty ("Not set"). When the original files store a resolution in a JFIF header (JPG) or pHYs chunk (PNG), a note shows it. Resolution stored only in EXIF isn't read.
- Images larger than about 16.7 megapixels are scaled down to the browser's canvas limit, and this is flagged on the file and in the result summary.
- JPG uses MozJPEG, WebP uses libwebp, and PNG is color-reduced with [image-q](https://github.com/ibezkrovnyi/image-quantization) and then optimized with oxipng. The codecs come from [jSquash](https://github.com/jamsinclair/jSquash).
- HEIC files open natively where the browser supports it (Safari). Elsewhere [libheif-js](https://github.com/catdad-experiments/libheif-js) decodes them.
- Each codec downloads only when an image needs it (MozJPEG about 250 KB, WebP 280 KB, oxipng 165 KB, image-q 100 KB, libheif 2 MB).
- Re-encoding strips photo metadata such as camera model and GPS location. If compressing would make an image bigger and you didn't ask to resize, convert or change the resolution of it, you get the original back without its photo metadata.

### Image to Exact Size

Makes photos fit under a file size you pick, like 20 KB for a passport photo or 1 MB for an upload form. Works on one image or many.

- Type a size in KB or MB, or tap a quick pick (20 KB up to 2 MB). 1 KB is 1,000 bytes and 1 MB is 1,000,000 bytes, so the result passes limits that count either way.
- Each image is saved at the highest quality that fits, found by a binary search on the encoder quality (up to 92).
- **Allow smaller dimensions** (on by default) keeps quality at 50 or more and reduces the pixel size when quality alone isn't enough. Turned off, the pixel size stays the same and quality can drop all the way to 1.
- Saves as JPG or WebP. PNG, HEIC and AVIF become JPG unless you pick WebP, and the background color fills transparent areas in a JPG. An image already under the target in the same format is kept as it is.
- When an image can't reach the target, you get the smallest version and a flag on that file.
- Re-encoding uses the same codecs as the Image Size Reducer and strips photo metadata. A file kept as it is retains its metadata.

### Image Converter

Converts JPG, PNG, WebP, HEIC and AVIF images to JPG, PNG or WebP, one or many at a time, with a ZIP download for batches.

- The pixel size is kept. JPG and WebP have a quality setting, PNG is lossless, and transparent areas become white or black when the result is a JPG.
- HEIC opens natively where the browser supports it (Safari) and through libheif elsewhere. AVIF opens where the browser can decode it. Animated WebP and APNG files keep only their first frame, and GIF isn't accepted for the same reason.
- Images larger than about 16.7 megapixels are scaled down to the browser's canvas limit and flagged.
- Uses the same codecs as the Image Size Reducer, loaded only when needed. The size change is shown for every file, including increases, and a file converted to its own format is flagged as re-encoded.

### Passport Photo Sheet

Crops one photo to a passport size and fills a 4 × 6 inch or A4 sheet with copies at their true printed size.

- Sizes: Indian passport, PAN card form, OCI card, US passport or visa, UK passport and Schengen visa, each with a link to the official page it was read on, plus any size from 15 to 90 mm.
- Drag, pinch or use the sliders to place the head. Where the official page gives a head size, a dashed outline shows it.
- Gives a 300 DPI JPG for photo shops and a PDF for printers. Print either at 100%: "Fit to page" changes the size of the photos.
- Photos sit apart so there is room to cut, with optional light cutting lines just outside each one.
- It doesn't retouch the photo, change the background or check it against the rules.

### Image Crop, Rotate and Flip

Crops, rotates, straightens and flips one image at a time, entirely on a canvas. No codec or engine is downloaded.

- Opens JPG, PNG and WebP, plus AVIF, GIF and BMP where the browser can decode them. HEIC opens only in browsers that decode it natively (Safari).
- Drag the crop box or its handles on the picture, or type exact Left, Top, Width and Height values in pixels. Crop shape presets (square, 4:3, 3:2, 16:9 and their portrait versions) keep the ratio while you resize. For upload forms, enter an exact output width and height to lock the crop to that shape, then optionally set a decimal KB limit (1 KB is 1,000 bytes). JPG and WebP lower quality to fit. The result reports when the requested dimensions and format exceed the byte limit.
- Rotate in 90 degree steps, flip horizontally or vertically, and straighten by up to 45 degrees in either direction. The crop box resets after a rotation or straightening change.
- Save as JPG, PNG, WebP or the original format, with a quality setting for JPG and WebP. The fill color (white or black) shows in the corners of a straightened JPG, while PNG and WebP keep them transparent.
- EXIF orientation is applied on load, and saving strips photo metadata such as camera model and GPS location. Results larger than 16 megapixels, just under the browser's canvas limit, are scaled down and flagged.

### Exam Photo and Signature

Makes a photo or signature that fits an application form: the right shape, pixel size and file size, including the minimum.

| Preset | File size | Dimensions | Source |
|---|---|---|---|
| UPSC photo | 20 to 200 KB | 700 × 900 px (UPSC gives no pixel size) | [UPSC photo and signature instructions](https://upsconline.nic.in/caf/assets/PDF/instruction-photo-signature-upload-upsc.pdf) |
| UPSC signature (three in one picture) | 20 to 100 KB | 480 × 480 px (UPSC asks for 350 to 500 px) | Same instructions |
| SSC signature | 10 to 20 KB | 709 × 236 px (about 6.0 × 2.0 cm at 300 DPI) | [CHSL 2026 notice](https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/notice_of_adv_chsl_2026.pdf), para 9.6, and the [Stenographers LDCE notice](https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_STENO-LDC_2026.pdf) of 17 November 2026 |
| Bank photo (IBPS, SBI, RBI) | 20 to 50 KB | 200 × 230 px | [IBPS PO/MT-XVI notification](https://www.ibps.in/wp-content/uploads/Detailed-Notification_CRP-PO-XVI_Final_V1_30.06.2026.pdf), Annexure III, with the same numbers in the SBI PO and RBI upload guidelines of 2026 |
| Bank signature (IBPS, SBI, RBI) | 10 to 20 KB | 140 × 60 px | Same notices |

- The rules were read on 23 December 2026 and each preset links to its notice. **Custom** takes any width, height, minimum and maximum. SSC has no photo preset because its forms take the photo with the camera.
- Drag, pinch or zoom the picture inside a frame in the form's shape, rotate it in 90 degree steps and straighten it by up to 20 degrees. Empty parts of the frame are saved white, and the page says so.
- The file is a JPG at quality 92 or the highest that fits under the maximum. When that is under the minimum, quality goes up to 100 first. If the file is still too small, which is normal for a 140 × 60 px signature, blank filler goes into a JPG comment, so the picture isn't enlarged or changed. The result says how much was added.
- 1 KB counts as 1,024 bytes for the minimum and 1,000 bytes for the maximum, so the file passes forms that count either way.
- The finished file is read back and checked against the preset: format, file size, pixel size and, for UPSC, the file name it requires (`photo.jpg` or `signature.jpg`).
- Opens JPG, PNG, WebP, HEIC and AVIF where the browser can. HEIC falls back to libheif, the only download this tool can make. Saving strips photo metadata.

### Document Scanner

Flattens tilted photos of paper, removes uneven lighting and shadows, and cleans up scanned PDF pages, one page or many at a time.

- Accepts JPG, PNG, WebP, HEIC, AVIF, GIF and BMP photos as well as existing PDFs (asking for a password if a PDF is locked), up to 200 pages at a time. On touch devices, **Take photo** opens the camera directly, also for the first page. Files that can't be opened are named and the rest still load.
- Crops photos to the paper when its edges are clear, and marks the cropped pages. Photos and screenshots that are already flat stay whole, and so do PDF pages, which can still be cropped with **Auto-detect**.
- Drag the four corners or edges with a live zoom loupe, or press Tab and move a corner with the arrow keys (Shift for bigger steps). Rotate pages in 90 degree steps, and reorder or remove them.
- **Page shape** Auto works out the paper's real proportions from the tilt in the photo, or pick A4, US Letter or ID card.
- **Scan look** offers **Clean color** (removes shadows and paper tint while keeping colored ink, stamps, solid blocks and photos), **Grayscale**, **Black & white** (local adaptive thresholding for sharp text) and **Original**, with a strength slider, a **Hold to compare** toggle, and **Apply look to all pages** for batches (the look and strength only, not the page shape).
- Saves as one multi-page **PDF** (A4, US Letter or Fit to scan, with optional margin; Black & white pages are packed as compact 1-bit Flate images), or as **JPG** or **PNG** images (with a ZIP download for multiple pages).
- Geometry, corner detection and image cleanup run in a Web Worker with no uploads. Photos over about 16.7 megapixels are scaled down, and photo metadata is stripped on save. Existing PDF pages are drawn at about 200 DPI using pdf.js and saved as pictures, so their text can't be selected afterwards. The page says so, and says when the scan is bigger than the files you added.

### Image Metadata Viewer and Remover

Shows what hidden data JPG, PNG and WebP images carry and removes it without re-encoding, so the pixels are never touched.

- Lists EXIF (camera make and model, date taken, exposure, lens, orientation), GPS coordinates, XMP, IPTC, comments, thumbnails in JPG headers, PNG text chunks and timestamps, and color profiles.
- Removal cuts the metadata segments or chunks out of the file and copies the image data byte for byte. PNG and WebP keep only known image chunks, so unrecognised chunks (such as C2PA content credentials) are removed too, and so is any data appended after the end of the image. Files with nothing to remove come back unchanged.
- **Keep orientation** (on by default) leaves a minimal EXIF block with only the orientation tag, so rotated photos still display upright. **Remove color profile** is off by default.
- The Image Size Reducer already drops metadata as a side effect of re-encoding. This tool is the lossless option, and it lets you inspect first.

### Extract Text

Copies the text out of photos, screenshots and scanned PDFs, one file or many at a time. Runs [tesseract.js](https://github.com/naptha/tesseract.js), with an optional photo mode on [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) models through [ONNX Runtime Web](https://onnxruntime.ai/).

- Reads 15 languages: English, Telugu, Hindi, Tamil, Kannada, Malayalam, Marathi, Bengali, Gujarati, Punjabi, Odia, Urdu, French, German and Spanish. English is picked by default, and you can pick up to 3 at once for mixed text.
- The text reader is downloaded only after you say yes, and only when a file needs it: a PDF that already has all its text never asks. The page shows the download size and the space it takes once saved (about 4.3 MB to download for English, about 1 to 3 MB for each extra language). Downloaded files are checked against a fixed size and hash, checked again each time they're loaded, saved in this browser's Cache Storage and reused on later visits, and the reader only ever runs from those checked copies. **Remove downloaded files** clears them, older saved versions are cleared automatically, and if the browser clears them itself the page asks again for only what is missing. Opening a PDF or HEIC file also loads the PDF or HEIC reader from jsDelivr at a pinned version, as the other tools do, without asking.
- **Photo mode** handles photos of signs, screens and documents taken at an angle better. It works with English, Telugu and Hindi (Telugu or Hindi, not both at once) and is about 12.9 MB to download. It runs on the processor, so it can be slow on older phones. A quick device check (processor threads, memory, Data Saver and free storage) decides whether it starts on, and you can always switch it either way.
- Accepts JPG, PNG, WebP, GIF, HEIC and AVIF images and PDFs. PDF pages that already have text are copied as they are. Only the pictures on those pages are read, so text inside a chart or a pasted screenshot isn't missed, and lines that sit on top of the page's own text aren't added twice. Small pictures like logos (under about 60,000 pixels or 3% of the page) are skipped, and blank or nearly empty pages, like one that only says "Chapter 1", are treated as text pages, not scans. Scanned pages are read at about 300 DPI, and images over about 16.7 megapixels are scaled down first. When a page or image reads with low confidence, it is also tried turned a quarter, half and three quarters, and kept turned if that reads clearly better, so sideways and upside-down scans work.
- **Stop** ends the whole run, and the files read before it are still shown.
- Results can be copied, saved as .txt (one file, or one combined file for a batch) or saved as a searchable PDF. The searchable PDF keeps each page as it looks and adds invisible, selectable text. For a PDF only the scanned pages get the text layer, and the rest of the file is kept as it was. Pages with low confidence, unclear lines left out by photo mode, or no text found are flagged.

### QR Code Maker and Reader

Makes QR codes for links, text, Wi-Fi and UPI payments, and shows what a code holds without opening it.

- **Make** takes a link (`https://` is added when it's missing), any text up to about 2,900 characters, a Wi-Fi network name, security type and password, or a UPI payment. The code is drawn by a small encoder in this repo, always black on white with the white edge scanners need.
- **UPI** takes the UPI ID that receives the money, the name to show, and an optional amount and note, and writes the standard `upi://pay` link from NPCI's linking spec, which UPI apps read when they scan a code. With an amount the payer can't change it; without one the same code works for any payment. The page refuses a UPI ID without an `@` and a bank part, writes amounts with two decimals, flags amounts over ₹1,00,000 (the usual limit for one payment) and asks you to scan the code with your own app before you share it.
- **Damage protection** is Standard (still reads with about 15% of the code damaged), High (25%) or Highest (30%). Text too long for Standard drops to 7%.
- Every code is read back from both finished files, and the downloads appear only when both hold exactly what you typed. The PNG uses whole pixels per square at about 500 to 3000 px, and the SVG stays sharp at any size.
- **Read** opens JPG, PNG, WebP, HEIC and AVIF, plus GIF and BMP where the browser can, by file, drag and drop or paste. It finds up to 20 codes in one picture, including tilted and white-on-black ones. **Use the camera** scans live and stops at the first code.
- The full content is shown as plain text and nothing opens by itself. Links also show the site they really go to, with a warning for addresses that use an `@`, look-alike letters, a bare number address, a known link shortener or plain `http`. Invisible characters are shown as codes such as `[U+202E]`. Wi-Fi and UPI payment codes are split into their parts.
- Reading runs [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (about 340 KB from jsDelivr) in a Web Worker, fetched the first time you make or read a code. Pictures, camera frames and passwords stay on the device, and nothing is saved.

### Image Redaction

Permanently masks selected areas in static JPG, PNG or WebP images using opaque rectangles. Exports a new PNG with source metadata removed, not a reversible layer. Animated files are rejected, and large images may be scaled down. Review the output before sharing.

- Drag to draw a mask. Any mask can be moved, resized or deleted later, with a finger, pen, mouse or the arrow keys, and Undo goes back one step at a time.
- On a phone, one finger moves the photo until you choose **Draw**, two fingers always zoom and move it, and a lens shows what's under your finger.
- Masks can be black or white, and exact pixel positions can be typed.

## Run locally

There's no build step and no npm install: plain HTML, CSS and ES modules. Third-party engines load from jsDelivr at pinned versions, only when a tool needs them.

```bash
python -m http.server
```

Then open http://localhost:8000. Opening the files directly (`file://`) won't work, because the Web Workers, ES modules and WASM fetches all need a server.

## Checks

```bash
node tests/check.mjs
```

Needs Node 18 or later and nothing else. The script checks that every script parses, that every page's Content-Security-Policy matches its inline scripts and engine use, that each page has the elements its scripts and the shared `core/` modules look up, that CDN packages are pinned, that the photo mode models match their listed hashes, and that the shared ZIP, image-sniffing and image-metadata code behaves. It then runs the real qpdf worker files against the pinned qpdf build, which it downloads once into the system temp folder. Add `--offline` to use only that cached copy. The image codec workers need a browser canvas, so test them in a browser.

## Layout

```text
index.html                     home page with the tool cards
LICENSE                        MIT License for the code in this repository
assets/css/style.css           shared styles and theme tokens
assets/js/common.js            theme and recent tool IDs, worker job runner, file and status helpers
assets/js/home.js              launcher navigation, ranked search, catalogue and local tool shortcuts
assets/js/qpdf.js              shared qpdf-wasm loader for PDF workers
assets/js/pdf-images.js        PDF image finder and resizer shared by the PDF Size Reducer and PDF to Exact Size workers
assets/js/pdf-extract-images.js PDF picture finder for the PDF Image Extractor: original JPEGs and lossless PNGs
assets/js/pdf-json.js          readers for qpdf's JSON: text, references and signed files, shared by the PDF workers
assets/js/pdf-writer.js        small PDF writer shared by the tools that build PDFs from pictures or text
assets/js/image-metadata.js    reader and remover for details hidden in JPG, PNG and WebP files
assets/js/jpeg-dpi.js          writes a print resolution (DPI) into a JPG
assets/js/codecs.js            on-demand image codecs (MozJPEG, WebP, oxipng, image-q, libheif), format sniffing and decode helpers
assets/js/pdfjs.js             pdf.js loader for pages that draw PDF pages
assets/js/target-size.js       target size field with KB/MB switch and quick picks
assets/js/zip.js               small ZIP writer, CRC32 and the "Download all as ZIP" button
core/pdf/                      page logic shared by the PDF tools: one-file flow, PDF checks, page lists, messages
core/image/                    page logic shared by the image tools: file list and batch, format checks, messages
core/redaction/                box editor shared by PDF Redaction and Image Redaction: zoom, touch, pen, mouse and keyboard
tools/pdf-password-remover/    tool page, UI script and decrypt worker
tools/pdf-password-adder/      tool page, UI script and encrypt worker
tools/pdf-size-reducer/        tool page, UI script and compress worker
tools/pdf-target-size/         tool page, UI script and target size worker
tools/pdf-to-images/           tool page and UI script (pdf.js on the page, no worker of its own)
tools/pdf-image-extractor/     tool page, UI script and image extract worker
tools/bank-statement/          tool page, UI script, statement parser and balance check, Excel and CSV writer
tools/pdf-merge-split/         tool page, UI script and merge/split worker
tools/pdf-form-filler/         tool page, UI script, form view, text layout and form worker
tools/pdf-page-organizer/      tool page, UI script and organize worker
tools/pdf-sign/                tool page, UI script, signing worker, and ink, paper removal and placement helpers
tools/pdf-metadata-editor/     tool page, UI script and metadata worker
tools/pdf-safety-check/        tool page, UI script and safety check worker
tools/images-to-pdf/           tool page, UI script and convert worker
tools/whatsapp-chat-pdf/       tool page, UI script, chat worker, export parser, ZIP reader, text shapes and PDF layout
tools/image-size-reducer/      tool page, UI script and compress worker
tools/image-target-size/       tool page, UI script and target size worker
tools/image-converter/         tool page, UI script and convert worker
tools/passport-photo-sheet/    tool page, UI script, size list, framing, sheet layout and decode worker
tools/image-crop-rotate/       tool page and UI script (canvas only, no worker)
tools/exam-photo/              tool page, UI script, form presets, frame geometry, JPG size and check helpers, HEIC worker
tools/document-scanner/        tool page, UI script, scan worker, geometry/cleanup engine and PDF builder
tools/image-metadata/          tool page and UI script (no worker)
tools/extract-text/            tool page, UI script, OCR loader, Tesseract, photo mode and PDF text layer workers
tools/extract-text/models/     PaddleOCR detection and recognition models (ONNX) used by photo mode
tools/qr-code/                 tool page, UI script, QR encoder, content checks and reader worker
tools/pdf-to-word/             PDF to editable DOCX
tools/bank-statement-analyser/  bank statement analysis
tools/credit-card-statement-analyser/ credit card statement analysis and annotations
tools/fill-any-pdf/            text and marks on ordinary PDFs
tools/pdf-form-creator/        creates editable PDF form fields
tools/pdf-print-layout/        page arrangements for printing
tools/pdf-redaction/           tool page, word picking, text-keeping worker, result checks and picture mode
tools/image-redaction/         image masking and export
tests/check.mjs                dependency-free checks (node tests/check.mjs)
tests/bank-statements.mjs      made-up bank statements for the checks
tests/image-redaction.mjs      mask bounds, first view, mask drawing and input validation
tests/pdf-redaction.mjs        picture mode: fresh PDF output and geometry
tests/pdf-redaction-text.mjs   text-keeping mode on the real engines, including a worker broken on purpose
tests/pdf-redaction-touch.mjs  zoom, simulated touch, word picking and result messages
tests/pdf-print-layout.mjs     sheet geometry and booklet order
tests/pdf-to-word.mjs          DOCX packaging and text extraction
tests/pdf-form-creator.mjs     real qpdf AcroForm tests
tests/statement-analysers.mjs  synthetic bank/card parsing and annotation export
tests/credit-card-workspace.mjs  card history, local storage, filtering, editing and export
tests/card-issuer-layouts.mjs  synthetic issuer layout and reconciliation checks
tests/fixtures/                small JPG, PNG and WebP files carrying EXIF and GPS data
```

Each tool lives in its own folder under `tools/`, gets a card in `index.html` and a section in this README. Page logic that several tools of one type share lives in `core/pdf/` or `core/image/`, and the editor both redaction tools use is in `core/redaction/`.

## License

The code in this repository is released under the [MIT License](LICENSE).

## Third-party licenses

All of these are loaded unmodified from jsDelivr: qpdf (Apache-2.0), pdf.js (Apache-2.0), jSquash codecs (Apache-2.0), image-q (MIT), libheif-js (LGPL-3.0), tesseract.js and its language data (Apache-2.0), ONNX Runtime Web (MIT), @embedpdf/pdfium (MIT, with PDFium inside under Apache-2.0) and zxing-wasm (MIT, built from zxing-cpp, Apache-2.0).

The PaddleOCR models in `tools/extract-text/models/` (Apache-2.0, license file alongside them) are unchanged copies from the Sdcb.SimdPaddleOCR model packages. `models/SOURCES.md` lists where each file came from and its hash. The searchable PDF embeds the GlyphLessFont from Tesseract (Apache-2.0).
