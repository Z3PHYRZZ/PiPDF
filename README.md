# DoPDF

Every PDF tool you need, in one place. Everything runs in your browser: files are read into the tab, processed locally, and downloaded from memory. Nothing is uploaded to a server, and there is no account, watermark or paywall.

Live: deployable as static files to any host. No backend, no database, no API keys.

## Tools

39 tools across five categories.

**Organize**
- Merge PDF: combine files in your order
- Split PDF: ranges, every N pages, or single pages (ZIP output)
- Remove Pages: pick pages to delete
- Extract Pages: keep only the selected pages
- Reorder Pages: move thumbnails left or right
- Rotate PDF: 90, 180 or 270 degrees, all or selected pages
- Crop PDF: drag a box on the first page, apply to any selection
- N-Up Pages: 2, 4, 6 or 9 pages per sheet
- Booklet Creator: saddle-stitch imposition, 2-up and 4-up
- Poster PDF: tile pages across sheets with glue overlap

**Optimize**
- Compress PDF: quality presets or a target file size (binary search)
- Flatten PDF: bake form fields into the page
- Grayscale PDF: render each page to black and white

**Convert**
- Images to PDF: JPG, PNG or WebP to PDF pages
- PDF to Images: render pages as JPG, PNG or WebP at a chosen DPI
- Extract Images: pull embedded raster images at native size
- PDF to Word: convert to an editable `.docx` with formatting, tables, images, columns and a page-by-page preview
- PDF to PowerPoint: build `.pptx` slides from page images, image plus text, or editable text
- PDF to Markdown: convert to Markdown, with heading levels from font size
- Markdown to PDF: render Markdown (headings, lists, code, quotes) to a clean PDF
- Office to PDF: convert Word (`.docx`, `.rtf`, `.odt`), Excel (`.xlsx`) and PowerPoint (`.pptx`, `.odp`, legacy `.ppt`/`.ptt`) files to PDF — drop several at once to combine them into one PDF or download separate PDFs as a ZIP
- PDF to Text: extract the text layer to a `.txt` file
- Scan to PDF: camera capture with contrast stretch, grey or black/white
- OCR PDF: add a searchable invisible text layer, or export plain text

**Edit**
- Fill PDF Form: fill existing fields, optional flatten
- Create PDF Form: add text fields, checkboxes, radios and dropdowns
- Annotate PDF: highlight, underline, freehand ink and text notes
- Sign PDF: draw with a pointer or type a name, then place it
- Add Watermark: text or image, nine positions, odd/even/all pages
- Page Numbers: position, format, start number, margin
- Bates Numbering: prefix, zero-padded counter, six positions
- Add Table of Contents: insert a contents page listing chapters
- Edit Metadata: title, author, subject, keywords, creator, producer
- Compare PDFs: text-level diff with changes-only view and diff download
- Repair PDF: rewrite a damaged file to rebuild its cross-reference table

**Security**
- Protect PDF: AES-256 password encryption
- Unlock PDF: remove a password you already know
- Redact PDF: permanently delete text from the content stream, with a verification pass that re-extracts the output and refuses to hand back a file where a term survived
- Sanitize PDF: strip metadata, annotations, JavaScript, attachments and thumbnails

## Privacy

There is no server component. The app is a static bundle; every operation uses browser APIs:

- `pdf-lib` reads and rewrites the PDF object graph
- `pdf.js` renders pages and extracts text
- `qpdf-wasm` encrypts, decrypts and repairs
- `tesseract.js` runs OCR in a Web Worker

To check for yourself: open DevTools, go to the Network tab, then run any tool. The file never appears in a request.

## Stack

- Vite 6, React 18, TypeScript, Tailwind CSS v4
- `pdf-lib` for structural edits, forms and drawing
- `pdfjs-dist` for rendering, thumbnails and text extraction
- `@jspawn/qpdf-wasm` for encryption, decryption and structural repair
- `tesseract.js` for OCR (lazy-loaded)
- `docx` and `pptxgenjs` for Word and PowerPoint output (lazy-loaded)
- `mupdf` (WASM) for true redaction (lazy-loaded, ~10 MB)
- `jszip` for multi-file outputs

All PDF mutation runs in a Web Worker (`src/workers/pdfWorker.ts`) so the UI stays responsive during large merges.

## Development

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static bundle in dist/
npm run preview    # serve the production build
npm run typecheck  # tsc --noEmit
npm test           # vitest
```

## Project layout

```
src/
  pages/         Home, ToolPage, Shell (header/footer), 404
  tools/         one component per tool + registry.ts manifest
  components/    Dropzone, ToolShell, PageSelector, UI primitives
  lib/           pdf helpers, worker client, qpdf wrapper, zip, tests
  workers/       pdfWorker.ts: pdf-lib task router
docs/specs/      design docs (what and why)
docs/plans/      implementation plans per feature
docs/journal.md  status log, newest entry last
AGENTS.md        agent entry: routing by task
CONTEXT.md       system map: objects, processes, effects
_shared/         invariants that must not regress
```

Adding a tool means one component in `src/tools/` plus one entry in `src/tools/registry.ts`. The home grid, category tabs, search and footer directory all read from that manifest.

## Limits
These are honest capability limits, not missing polish:
- **Compression** re-encodes pages as JPEG, so text becomes raster. It cannot match Ghostscript for vector-preserving compression.
- **Redaction** removes glyphs from the content stream via mupdf, then re-extracts all text from the result and refuses to deliver the file if any target term survived. It cannot match text inside scanned images (run OCR first) or text drawn as vector outlines. Keep your original until you have opened the output once.
- **PDF to Word** rebuilds each page from the PDF's object model via mupdf: styled text spans (font, size, colour, bold, italic), editable tables (vector lattice grids with borders, shading and merged cells, plus borderless stream tables reconstructed from column alignment), embedded font programs (TrueType/OpenType embedded as `.odttf`), embedded images, Word-native columns, real page size/margins. Paragraphs infer alignment (left, centre, right, justify), indents (first-line and hanging), line spacing and vertical gaps. Pages whose text is drawn as vector outlines are detected and routed to OCR (or a page image) instead of being silently dropped. Scanned pages fall back to OCR or a page image, decided per page. **Preview** shows the reconstruction page-by-page with the original PDF beside it, so each page's strategy is inspectable before export.
- **Office to PDF**: rebuilds Word, Excel and PowerPoint files from their XML contents rather than running Office's layout engine, and flattens RTF, OpenDocument and legacy PowerPoint decks the same way. Headings, paragraphs with inline styling, lists, tables (merged cells, header shading), images (PNG, JPEG, GIF, BMP, TIFF and the bitmap inside EMF/WMF metafiles), page breaks, slide text/shapes and multi-sheet tables convert; complex layout (charts, SmartArt, embedded objects) is simplified and anything dropped is named in the result note. Hidden content (rows, columns, sheets, slides, shapes, hidden text, tracked deletions, comments) never prints. Formulas use the cached value Excel saved, or are calculated when no cached value exists. Text uses standard PDF fonts, each family with its real bold and italic face; Greek/Cyrillic are transliterated and other non-Latin scripts render as `?`, counted in the result note.
- **OCR** downloads language data (about 10-25 MB) on first use, then the browser caches it. Searchable mode adds an invisible text layer onto the original pages, preserving links, annotations and metadata.
## Status
- Phase 0: scaffold, manifest, worker infrastructure — done
- Phase 1: 20 core tools, verified — done
- Phase 2: 13 more tools, verified by unit tests covering imposition, forms, sanitize and numbering — done
- Phase 3: PDF to Word, PDF to PowerPoint, and verified redaction — done
- Office to PDF: DOCX, XLSX and PPTX, single or batch (combined PDF or ZIP) — done
- In flight: last 10-audit finding set (reorder, crop geometry, selection reset, OCR script gating, ink strokes, split ranges, PPTX layout, ZIP download, worker recovery, SPA fallback) plus button fixes and README cleanup — done
See [docs/journal.md](docs/journal.md) for the current state and [CONTEXT.md](CONTEXT.md) for the system map.
## License
Personal project, no license file yet. Ask before redistributing.
