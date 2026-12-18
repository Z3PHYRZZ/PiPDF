# PDF-to-DOCX Upgrade — Inspection Findings and Implementation Plan

Source spec: `next.odt` (2026-12-17). Status: **proposal, awaiting approval.**

## 1. Inspection of what exists

| Piece | Location | What it does today |
|---|---|---|
| Tool UI | `src/tools/PdfToDocxTool.tsx` (158 lines) | 3 modes: Auto / Text / Page images; page-break toggle; download only, no preview |
| Text extraction | `src/lib/textExtract.ts` (157 lines) | pdf.js runs → visual lines by baseline → char-weighted body size → paragraph grouping → heading heuristic |
| DOCX output | `docx@9.17.0` via dynamic import | Paragraphs, TextRun (bold only), ImageRun (inline page PNGs), PageBreak |
| OCR | `src/tools/OcrTool.tsx`, tesseract.js 7 | separate tool; searchable-PDF mode exists |
| Render | `src/lib/pdf.ts` | pdf.js page → canvas → PNG/JPEG |
| mupdf | `src/lib/redact.ts` (lazy 10 MB chunk) | already loaded for redaction |

### Limitations found

1. **No font data beyond bold.** `textExtract.ts` records one boolean from `fontName`; size, colour, italic, underline, family are dropped. Lines, not runs, are the unit, so a line with two styles collapses to one.
2. **No images from the PDF.** DOCX images are whole-page renders. Embedded photographs never reach the document as objects.
3. **No tables.** Everything is paragraphs.
4. **No multi-column awareness.** Columns are interleaved in DOM order into single-flow paragraphs.
5. **No positional layout.** Only inline flow. Page size is not set per section; docx default Letter.
6. **No preview.** User must download to inspect.
7. **No per-page strategy.** Auto is all-or-nothing per file.
8. **No fallback quality check.** A text layer with 40 chars passes "has text" and can yield a nearly empty docx.

## 2. Capability check for the spec's stack

The spec names PyMuPDF + pdf2docx + python-docx. That is a Python stack; PiPDF is browser-only static (Vercel static output, no server functions). Constraint §10 says explain any backend before implementing.

**Verified in this repo (probe run with `mupdf` 1.28.6, Node):**

- `page.toStructuredText('preserve-whitespace,preserve-spans,preserve-images').asJSON()` returns per-line `{ bbox, x, y, text, font: { name, family, weight, style, size } }` and `image` blocks with `bbox`.
- `structuredText.walk({ onChar, onImageBlock, onVector })` adds what JSON lacks: per-character **colour** (RGB array), font flags (`isSerif/isBold/isItalic`), quad + origin per glyph, image `Image` objects (`toPixmap().asPNG()`), and vector-line bboxes.
- `docx@9.17.0` (already installed) has `Textbox` (absolutely positioned VML container), `ImageRun.floating` (anchored images with wrap), `Table` with explicit `columnWidths`, and per-section `page: { size, margin }`.

Conclusion: **object-based reconstruction equivalent to pdf2docx is achievable fully client-side with libraries already installed.** pdf2docx itself is layout analysis on top of PyMuPDF structured text: this is reimplementing that analysis in TS. That is one new module set, no new dependency, no backend, no loss of "files never leave the browser".

## 3. Proposed architecture

```
src/lib/docx/
  analyze.ts     page metrics -> strategy per page (object | visual | ocr)
  extract.ts     mupdf structured text + images + vectors -> PageModel
  layout.ts      PageModel -> blocks: headings, paragraphs (spans), columns, tables, floats
  build.ts       blocks -> docx (Document, Section, Table, Textbox, floating ImageRun)
  preview.ts     blocks -> HTML page preview (same model the DOCX is built from)
  types.ts       PageModel, Span, Block, TableModel, PageStrategy
src/tools/PdfToDocxTool.tsx   rewritten: options + per-page strategy table + preview
```

### 3.1 Extraction (`extract.ts`)

- `mupdf.Document.openDocument(bytes)` → per page `loadPage`, `toStructuredText(...)`, `walk(...)`.
- Build `Span { text, fontName, family, size, color(rgb), bold, italic, underline }` by merging consecutive `onChar` calls with identical font/size/colour (`delta < 0.01`), preserving spaces via the quad gaps.
- `Line { spans, bbox, baseline }`; `TextBlock { lines, bbox }`.
- `ImageBlock { bbox, pngBytes, width, height, format }` from `onImageBlock` → `toPixmap().asPNG()`; skip masks (`getImageMask()`), images under 16 px.
- `VectorLine { bbox }` from `onVector` → used for table detection only.
- Page box from `page.getBounds()` (CropBox) → points; also `rotation`.

### 3.2 Analysis (`analyze.ts`)

Per page, compute: extracted char count, image count and total area coverage, vector-line count, distinct left-edge clusters (column detection), line-height variance, text/image overlap ratio.

Decision table:

| Condition | Strategy |
|---|---|
| chars < 40 and image covers > 60% | `visual` (render page, optional OCR text layer) |
| chars < 40 and OCR enabled | `ocr` (OCR words → positioned text runs + page image background) |
| chars ≥ 40 and (column count ≥ 2 or vector lines ≥ 6 or images present) | `object`, with tables/columns reconstructed |
| chars ≥ 40 and layout complexity above threshold | `object`, flagged "review" in preview |
| object build fails or output density < 15% of source chars | auto-downgrade to `visual`, marked as such |

`complexity` = weighted sum of: >3 image overlaps, >40 vector lines outside a grid, mixed rotations, spans > 6 per line.

Strategy is per page; the tool exposes a per-page override in the preview list.

### 3.3 Layout (`layout.ts`)

- **Columns**: cluster line left edges (tolerance `2 × bodySize`); two or more clusters with no line spanning both → section with `columns: { count }` (Word-native columns, editable), not textboxes.
- **Headings**: reuse existing heuristic, but on spans: `size ≥ 1.35 × body`, short, no terminal punctuation → `HEADING_1/2/3` by size rank.
- **Paragraphs**: existing gap/indent heuristic, now emitting span arrays instead of strings. Inline bold/italic/colour survive intact.
- **Tables**: detect from vector lines: horizontal runs sharing x-extent, vertical runs sharing y-extent, ≥ 2 rows and ≥ 2 cols → cell grid; text blocks assigned to cells by bbox centre. Emit `TableModel { rows, cols, columnWidthsTwips, cells: Span[][] }`. Merged cells when a text bbox spans adjacent cell boundaries.
- **Floats**: image blocks whose bbox overlaps no text line → `ImageBlock` floated/anchored at its PDF coordinates. Images inside a column flow get emitted inline at their vertical position.
- **Page geometry**: section `page.size` from CropBox in twips, margins from the text bbox inliers (median left/right/top/bottom edges).

### 3.4 Build (`build.ts`)

- One `Section` per page-geometry change (not per page), `pageBreakBefore` per PDF page.
- Paragraph: one `TextRun` per span with `font: { name }, size (half-points), bold, italics, underline, color (hex)`.
- Table: `Table` with `columnWidths` in twips, borders from detected vector lines, `cantSplit` off so rows reflow.
- Images: `ImageRun` with `floating: { horizontalPosition/verticalPosition: { relative: PAGE, offset } }` when positional; inline otherwise. PNG bytes from extraction, natural size scaled by PDF bbox.
- Absolute irregular layouts: `Textbox` per block only when a page has neither columns nor flow (poster-like pages).
- Always emit `docx` valid per OOXML; validate in tests by unzipping and checking `word/document.xml` contains `w:tbl`, `wp:anchor`, expected run properties.

### 3.5 Preview (`preview.ts` + UI)

- Left: pdf.js-rendered original page. Right: HTML reconstruction from the same `Block` model used for the DOCX. Side-by-side, page navigation, zoom.
- Strategy badge per page: `Object`, `OCR`, `Image` (with tooltip why).
- Flags: pages with low confidence (complexity high, image coverage high, few chars) marked "review".
- Detected tables outlined; detected images highlighted.
- Honest labels: a page rendered as an image is labelled as such, never "fully editable".
- Preview is generated during the same run; `docx` pack only on download.

### 3.6 OCR fallback

Reuse tesseract.js path from `OcrTool` (words + boxes at 300 dpi). Words become positioned text runs; the page image becomes the background. Only for pages chosen by `analyze.ts` or by user override. Never replaces extractable text.

## 4. What changes in the repo

| File | Change |
|---|---|
| `src/tools/PdfToDocxTool.tsx` | Rewritten: strategy options, per-page table, preview, download |
| `src/lib/docx/*` (new) | analyze, extract, layout, build, preview, types |
| `src/lib/docxConverter.test.ts` (new) | synthetic PDFs → model + docx assertions |
| `src/lib/textExtract.ts` | kept: PDF→Markdown and PDF→Text still use it; no changes |
| `docs/…`, `README.md`, `SUMMARY.md`, `HANDOFF.md` | update limits and architecture notes |

No new dependencies. `pdf-lib`, `mupdf`, `docx`, `pdfjs-dist`, tesseract.js all already present.

## 5. Testing

Fixtures generated in the test file with pdf-lib (text, colour, image, vector grid) plus committed real PDFs under `tests/fixtures/`:

1. Simple text PDF
2. Academic report with images
3. Multi-table PDF
4. Two-column document
5. Scanned page (image only)
6. Brochure-like multi-block page
7. Mixed content

Assertions: model extraction (spans, colours, image count, table grid), docx XML (`w:tbl` present, run colours, anchors), strategy selection per fixture class, fallback triggers when text density collapses.

Manual: open each output in Word/LibreOffice; check page size, images, table editability, text selection.

## 6. Backend decision

**Not required for this plan.** Everything runs in-browser with existing deps. If, after the fixtures above, object reconstruction proves materially worse than pdf2docx, the optional next step would be a Python helper (`PyMuPDF` + `pdf2docx` + `python-docx`) on a small container host; implications: leaves "files never leave the browser", Vercel static hosting no longer sufficient, adds CORS, cold starts, file size limits, and a paid/free-tier dependency. Recommend only if the browser path measurably fails the acceptance criteria.

## 7. Delivery order

1. `types.ts` + `extract.ts` + probes/tests (text, colour, image, vector) — foundation.
2. `layout.ts` paragraphs/spans/headings + `build.ts` paragraphs → replace Text mode internals.
3. Columns + tables.
4. Floats + image objects.
5. `analyze.ts` strategies + visual fallback + honesty labels.
6. `preview.ts` + tool UI rewrite.
7. OCR page strategy.
8. Fixture suite, manual Word check, docs.

Each step leaves the app building and the older modes working until the new one is default.

## 8. Risks

- `docx` `Textbox` is VML (legacy but valid); use sparingly, prefer sections+columns.
- mupdf chunk is 10 MB lazy; only loaded when the DOCX tool or redact runs. Acceptable; measure.
- Table heuristics misfire on borderless tables. Mitigation: require ≥ 3 unit rects per direction and text assignment > 70%; otherwise fall back to tab-separated paragraph.
- Word column reflow can split an image across a column. Mitigation: inline images in column flow, floats only when layout is irregular.
- CJK fonts: docx font names pass through; no font embedding (Word substitutes). Documented limit.
