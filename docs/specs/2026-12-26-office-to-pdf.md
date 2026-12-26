# Office to PDF — Spec

Date: 2026-12-26
Status: shipped

## What

A new Convert tool converts Word (`.docx`), Excel (`.xlsx`) and PowerPoint (`.pptx`) files to PDF entirely in the browser. Several files can be dropped at once:

- **One combined PDF**: all files in drop order, merged into a single PDF.
- **Separate PDFs (ZIP)**: one PDF per source file, packed into a ZIP.

No upload, no backend — same privacy contract as every other PiPDF tool.

## Why now

The original design listed Office→PDF as deliberately absent because browsers have no Office layout engine. The request is best-effort conversion of common office documents in one batch, accepting simplified layout. Shipped as an honest approximation, with the limits stated in the UI and README.

## Scope

| Format | Rebuilt from the OOXML zip | Not reproduced |
|---|---|---|
| DOCX | headings, paragraphs with bold/italic/underline/size/colour, alignment, lists (numbered and bullet, incl. style-inherited numbering), tables with spans and header shading, inline PNG/JPEG images, page breaks, paper size and margins | columns, text boxes, headers/footers, footnotes, charts, embedded objects |
| PPTX | slide size and order, text boxes (wrapping, alignment, bullets, size/weight/colour), shape fills and outlines, group transforms, pictures, tables, solid backgrounds | slide masters/layouts with no shape geometry, charts, SmartArt, animations, gradients beyond the first stop |
| XLSX | visible sheets as paginated landscape tables: shared strings, inline strings, numbers, dates, booleans, bold headers, merges, row-number gutter, column/row pagination | charts, images, pivot tables, conditional formatting, uncached formulas |

## Limits (kept honest)

- Standard PDF fonts only (Helvetica/Courier, WinAnsi). Characters outside Latin-1/WinAnsi render as `?`; CJK, Arabic, etc. are not shaped.
- Formula cells use the cached value stored in the file; formulas are not evaluated when the cache is absent.
- Office's layout engine is not reproduced: resulting pages are simpler than the source.

## Acceptance

- Tool reachable at `/tool/office-to-pdf`; registry entry, icon, home dropzone routes Office files to it.
- Single file → `name.pdf`; several files with One combined PDF → `office-files.pdf`; Separate PDFs → `office-files.zip` with `name.pdf` entries.
- Errors name the failing file.
- `npm run typecheck`, `npm test` and `npm run build` pass; browser smoke run on real DOCX/PPTX/XLSX files.
