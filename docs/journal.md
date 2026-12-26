# DoPDF — Journal

Status log, newest entry last. Structure and routing live in [../AGENTS.md](../AGENTS.md) and [../CONTEXT.md](../CONTEXT.md).

## Goal
Client-side PDF tool web app (mypdf.my equivalent), deployable to any free static host, for personal + friends use.

## Key paths
- Project: `D:\GitHub\DoPDF`
- Repo: https://github.com/Z3PHYRZZ/DoPDF
- Design doc: `docs/specs/2026-12-09-dopdf-design.md`
- Phased plan: `_archive/PLAN.md` (all phases shipped)
- Invariants: `../_shared/invariants.md`

## Stack
Vite 6 + React 18 + TS + Tailwind v4, pdf-lib, pdf.js, @jspawn/qpdf-wasm, JSZip. No backend.

## Status
- [x] Phase 0: scaffold, manifest, ToolShell, home, worker infra
- [x] Phase 1: 20 tools built and building clean
- [x] Verified: pdf-lib merge/reorder/crop/nup/watermark/metadata/toc round-trips; qpdf AES-256 encrypt+decrypt
- [x] Phase 2: 13 tools added (fill form, create form, annotate, sign, booklet, poster, bates, compare, sanitize, repair, scan, OCR)
- [x] Phase 3: PDF to Word, PDF to PowerPoint, verified redaction (mupdf-wasm), PDF to Markdown, Markdown to PDF. 38 tools total (AI Summarize removed on request)
- [x] Office to PDF (DOCX, XLSX, PPTX) with batch combine / ZIP output — 39 tools total (2026-12-26)
- [x] PDF-to-DOCX upgrade: tables, font embedding, paragraph flow, preview (2026-12-18)
- Deliberately absent: AI Summarize (removed on request). Office→PDF shipped as an approximate, documented-limit converter on 2026-12-26

## Phase 2 verified
- `src/lib/imposition.test.ts`: 8/8 vitest (booklet order uniqueness/coverage, booklet geometry, poster crop, form create+fill+flatten, sanitize metadata, bates count)
- tsc clean, vite build clean, dev server serves new tools
- OCR via tesseract.js 7 (lazy-loaded, CDN language data, cached)

## Phase 3 notes
- `src/lib/textExtract.ts`: groups pdf.js text runs into visual lines by baseline, derives body font size from the character-weighted mode, rebuilds paragraphs on vertical gaps and indent changes, promotes big/short lines to headings.
- PDF to Word: Auto (text when a text layer exists, else page images), Text, or Page images.
- PDF to PowerPoint: page images (1/2/4 per slide), image + text, or editable text slides.
- docx (195 KB) and pptxgenjs (275 KB) are dynamically imported, so the home page payload is unchanged.
- Verified: generated .docx and .pptx are valid OOXML zips with expected content; 8 new unit tests for heading/paragraph heuristics, 16 tests total.

## Redaction notes
- `src/lib/redact.ts` uses mupdf-wasm: JS regex over page text -> literal `page.search()` per match -> Redact annotations -> `applyRedactions`.
- The verification pass re-extracts text from the saved bytes and throws if any pattern survives, so a partial redaction never reaches the user.
- `page.search()` returns Quad[][]; treating a match as a flat quad array produced `null` rects and made `applyRedactions` wipe the whole page (found and fixed).
- `mupdf` is excluded from Vite dep pre-bundling (its bundle has a top-level `await import("node:fs")`), build target raised to es2022.
- Verified against pdftotext (Independent engine): redacted value gone, untouched content intact.

## Phase 3 remainder
- `src/lib/pdfToMarkdown.ts` + PDF to Markdown tool: headings from size ratio, pages separated by rules.
- `src/lib/markdownToPdf.ts` + Markdown to PDF tool: own block parser and word-wrap over pdf-lib (no extra dependency).
- Tests: 25 total (5 new for Markdown parsing/conversion). Verified mock-endpoint request shape and 401 error surfacing.
- Still omitted by design: PDF to DWG. Office to PDF shipped 2026-12-26 as an approximate converter.

## Verified commands
- `npm run build` → clean, dist produced
- `npm run dev` → local dev

## Notes
- Main chunk 1.76 MB (482 KB gz) because pdf-lib + pdf.js are eager. Split later via manualChunks if needed.
- `vercel.json` sets COOP/COEP for WASM.

## Next
Deploy to Vercel, run real-file smoke test in browser, then Phase 2.

## 2026-12-18 — PDF-to-DOCX upgrade
- New pipeline in `src/lib/docx/`: `extract.ts` (mupdf structured-text walk: styled spans, images, page geometry, vector strokes/fills, embedded font programs), `layout.ts` (headings, paragraphs with alignment/indent/line-spacing, tables, two-column detection, floats, margins), `tables.ts` (lattice tables from vector strokes: borders, shading, merged cells, row heights; stream tables from column alignment of non-flow rows), `analyze.ts` (per-page strategy: object/OCR/visual plus vector-outline-text detection), `build.ts` (docx sections, tables with borders/shading/merges/row heights, images, columns, font embedding), `preview.ts` (HTML reconstruction with model-driven borders/merges), `convert.ts` (orchestrator incl. OCR overlay, visual fallback, embedded-font extraction).
- `PdfToDocxTool.tsx` rewritten: preview page by page with original/reconstruction toggle, per-page strategy badge and manual override, image/OCR count, notes.
- Table reconstruction upgraded: explicit stroke lattices produce bordered tables with cell merging (gridSpan/rowSpan) and shading; borderless stream tables are detected from non-flow rows with aligned column starts; three-line tables get their rules applied from strokes.
- Font embedding: PDF-embedded TrueType/OpenType programs are extracted per page (incl. Type0 descendant fonts), normalized to family names, and embedded in the docx (`word/fonts/*.odttf` + `word/fontTable.xml` with `w:embedRegular/Bold/Italic`). CFF/Type1C fonts fall back to name-only.
- Paragraph flow upgraded per pdf2docx heuristics: alignment (left/centre/right/justify from page-relative and line-consistency geometry), first-line/hanging indents, exact line spacing from baseline deltas, vertical before/after spacing (incl. spacer paragraphs between adjacent tables).
- Vector-outline text pages (many small filled paths, no text layer) are flagged and routed to OCR or page image with a review note.
- Tests: 42 passing across 7 files (new: embedded font extraction, borderless 3-col stream table, lattice table with merged header, vector-outline strategy, docx font embedding, table borders/shading/merges, justify). `tsc` and `npm run build` clean.
- Browser smoke: borderless table fixture, lattice fixture (text page) and a real 10-page student PDF (embedded Times New Roman/Open Sans fonts) all converted editable with correct preview; downloaded docx contains gridSpan, shading and embedded font files.
- Plan/proposal: `docs/plans/2026-12-17-pdf-to-docx-upgrade.md`.

## 2026-12-21 — ICM restructure
- Audited the repo as an ICM workspace (Interpretable Context Methodology). The app itself (src/) was already registry-driven and clean; the docs layer was not: no entry file, four overlapping root docs, a stale plan, and an untracked spec for already-shipped work.
- Changes:
  - `AGENTS.md` (root entry: routing by task) and `CONTEXT.md` (system map: objects, processes, effects index).
  - `_shared/invariants.md`: the "do not regress" facts from HANDOFF (mupdf quirks, redaction verify, textExtract heuristics, docx internals, deliberate absences).
  - `docs/journal.md` (was `SUMMARY.md`): status log, stale checkboxes corrected.
  - `_archive/`: `PLAN.md` (all phases shipped) and `next.odt` (spec for the shipped DOCX upgrade).
  - `HANDOFF.md` content split between `AGENTS.md` (routing/state), `_shared/invariants.md` (facts) and this journal (history); file removed.
  - `_tools/links.py`: link/input checker for the markdown graph.
  - `tsconfig.tsbuildinfo` untracked (already gitignored).
- README links updated to the new paths.
- Verified: `tsc --noEmit` clean, 43/43 vitest pass, `npm run build` clean, `python -I _tools/links.py .` 0 broken.

## 2026-12-26 — Office to PDF (DOCX, XLSX, PPTX) with batch output
- New Convert tool `office-to-pdf`: drop one or many .docx/.pptx/.xlsx files; choose One combined PDF or Separate PDFs (ZIP). Home dropzone routes Office files to it. Registry + icon updated to 39 tools.
- New lazy library `src/lib/office/`: dependency-free XML parser (`xml.ts`), zip/relationships helpers (`ooxml.ts`), WinAnsi-safe rich-text wrap/draw + image embedding (`render.ts`), and converters `docx.ts`, `pptx.ts`, `xlsx.ts`; `convert.ts` dispatches by extension and merges PDFs with pdf-lib. JSZip was already a dependency.
- DOCX: styles/headings (incl. style-inherited list numbering), inline bold/italic/underline/size/colour, numbered/bullet lists, tables with spans and header shading, inline PNG/JPEG images, page breaks, section page size/margins.
- PPTX: slide order from sldIdLst, presentation slide size, text boxes with wrapping/alignment/bullets, solid/gradient-first fills and outlines, group transforms, pictures, tables, placeholder fallback boxes.
- XLSX: visible sheets as paginated landscape tables (shared/inline strings, numbers, dates, booleans, bold headers), merged cells, row-number gutter, wide-sheet column pagination.
- Tests: `src/lib/office/office.test.ts` (9) with hand-built OOXML fixtures; full suite 64/64 pass, tsc + build clean.
- Browser smoke on real Python-generated report.docx / deck.pptx / book.xlsx: 3 files → 8-page combined PDF in ~1s; ZIP mode yields report.pdf/deck.pdf/book.pdf; single file → report.pdf. mupdf page render checked.
- Spec: `docs/specs/2026-12-26-office-to-pdf.md`; plan: `docs/plans/2026-12-26-office-to-pdf.md`.
- Limits: standard PDF fonts only (non-Latin → ?), no Office layout engine (columns/text boxes/headers/footers/charts/SmartArt simplified), XLSX uses cached formula values.

## 2026-12-26 — Rename to DoPDF; qpdf browser fix
- Renamed the project to DoPDF across branding, titles, aria labels, package/lockfile, docs, spec filename (`docs/specs/2026-12-09-dopdf-design.md`), localStorage theme key (`dopdf-theme`), docx numbering/preview identifiers, PPTX layout name, and qpdf temp paths. Logo mark is the D glyph, wordmark is Do + PDF.
- Fixed browser Protect/Unlock/Repair (`createModule is not defined`): `src/lib/qpdf.ts` imports `@jspawn/qpdf-wasm/qpdf.js` directly instead of the `qpdf.mjs` global-exports shim.
- Fixed AES-256 encrypt flags for bundled qpdf 11.0.0: `--annotate=n` / `--form=n` (previously `=disabled`, masked by the loader failure).
- `src/lib/qpdf.real.test.ts` now exercises public `encryptPdf` / `decryptPdf` / `repairPdfWithQpdf` through real WASM (loader options injected because Vitest's environment tries fetch for `?url` assets).
- Verified: `npm run typecheck`, `npm test` (27 files / 311 tests), `npm run build`, `python -I _tools/links.py .` (0 broken), all 39 tool routes in browser, and browser Protect/Unlock/Repair flows.

## 2026-12-26 — Office→PDF fidelity: bold monospace, metafile images, more formats
- **Bold was being lost in monospace runs.** `fontFor` returned `fonts.mono` for every mono run regardless of weight, so bold Courier New/Consolas code and bullet text printed at regular weight. `loadOfficeFonts` now embeds Courier bold/oblique/bold-oblique and `fontForStyle()` is the single selector for DOCX, PPTX and XLSX (it also replaced the duplicated `fontApprox`/`fontForCell` copies).
- **EMF/WMF pictures were dropped.** Office embeds metafiles whose picture is a complete DIB inside a STRETCHDIBITS record; `decodeMetafile` reads the record's declared offsets and decodes 1/4/8/16/24/32bpp bitmaps. Real decks now recover every EMF (Lecture 02: 5 of 6 media; previously 6 disclosed as omitted). One tiled-bitmap WMF mosaic still discloses its omission honestly.
- **Added source formats**: `.rtf` (groups, `\b`/`\i`/`\ul`, `\fs`, `\par`/`\page`, `\uN` escapes, `\pict` payloads), `.odt`/`.odp` (ODF paragraphs, headings, spans, page breaks), and legacy `.ppt`/`.ptt` (OLE2 compound-file reader → PowerPoint record tree → text per slide container). `.doc`/`.xls` remain rejected because their binary text is not recoverable here.
- Validation follows: `.rtf`/`.odt`/`.odp`/`.ppt`/`.ptt` classify as office input, OLE2 and `{\rtf` magic bytes are recognised, and ODF packages are accepted when they carry `content.xml` instead of an OOXML main part.
- Tests: 4 new cases in `src/lib/office/office.test.ts` (mono bold/italic, RTF document, ODT document, new extension mapping); suite 55/55 in that file.
- Audit on 23 real documents/decks: bold words now match source bold (remaining diffs are intentional: disclosure text and injected table headers), images no longer drop without disclosure.
