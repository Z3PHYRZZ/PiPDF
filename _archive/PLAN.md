# DoPDF — Implementation Plan

Design doc: `docs/specs/2026-12-09-dopdf-design.md`
Stack: Vite + React 18 + TS + Tailwind v4 + pdf-lib + pdf.js + mupdf-wasm + qpdf-wasm + tesseract.js
Deploy: Vercel (user's account, already set up). Static output, no server functions needed.

## Phase 0 — Scaffold & spike (gate: deployable skeleton + WASM proof)

1. `npm create vite@latest . -- --template react-ts` inside `D:\GitHub\DoPDF`; add Tailwind v4, react-router.
2. Folder structure: `src/app`, `src/tools`, `src/lib`, `src/components`, `src/workers`. Tool manifest module (id, name, category, description, icon, component loader).
3. Home page: hero, drop zone, category tabs, search, tool grid rendered from manifest.
4. `ToolShell` component: dropzone, options slot, run, progress, result card (download / zip download / start over).
5. Lib modules: `pdfjs.ts` (lazy worker load), `pdf-lib.ts` helpers, `zip.ts` (JSZip + saveAs), `wasm.ts` (lazy import).
6. Spike A: pdf-lib merge + split in a worker, tested on 50-file batch.
7. Spike B: pdf.js render page → canvas → PNG/JPG, quality comparison.
8. Spike C: qpdf-wasm encrypt + decrypt with AES-256; mupdf-wasm save-with-compress. Pick winner per tool, record in `docs/wasm-decisions.md`.
9. Vercel: connect repo (or `vercel deploy` CLI), framework preset Vite, output `dist/`. Verify live URL.
10. Gate check: 3 spikes pass, skeleton deployed.

## Phase 1 — 17 core tools (each: meta + UI + worker + test)

Each tool ships with a fixture PDF under `tests/fixtures/` and a Playwright smoke test (upload fixture, run, assert output).

Organize (pdf-lib only):
1. Merge — multi-file, drag to reorder, output single PDF.
2. Split — by fixed range, every N pages, or custom ranges; multi-output ZIP.
3. Remove Pages — page picker thumbnails, checkbox delete.
4. Extract Pages — page picker, keep selection.
5. Reorder — drag-and-drop thumbnails, save new order.
6. Rotate — per-page or all, 90/180/270.
7. Crop — visual box on rendered page, apply to all/selection.
8. N-Up — 2/4/6/9 per sheet, A4/Letter, margins.

Optimize:
9. Compress — quality preset (low/med/high) + target size mode; rasterize via pdf.js, re-encode JPEG, rebuild via pdf-lib; report before/after size.
10. Flatten — form flatten + annotation flatten via pdf-lib.
11. Grayscale — pdf.js render → grayscale canvas → rebuild.

Convert:
12. JPG/PNG/WebP → PDF — images to pages, fit/rotate, page size options.
13. PDF → JPG/PNG/WebP — per-page raster, DPI option, ZIP output.
14. Extract Images — pull embedded images at native resolution (pdf.js `getOperatorList` or mupdf).
15. PDF → Text — pdf.js text layer, per-page output.

Edit:
16. Watermark — text or image, opacity, rotation, position, all/odd/even pages.
17. Page Numbers — position, format (1, 1/N, Page X of Y), start number, font size.
18. Metadata — view/edit title, author, subject, keywords, dates.

Security:
19. Protect — AES-256 via qpdf-wasm, owner/user password.
20. Unlock — remove password given known password.

Gate: all 20 tools pass Playwright smoke tests; payload budget met; deployed.

## Phase 2 — 12 tools

21. Fill Form — pdf-lib field detection + fill + save.
22. Create Form — add text/checkbox fields by drawing.
23. Annotate — highlight, underline, freehand, note; embed as real PDF annotations.
24. Sign — draw/type/upload signature image, place on page.
25. Booklet — 2-up imposition with folding order.
26. Poster — tile large page across multiple sheets.
27. Bates Numbering — prefix, start, increment, position.
28. Table of Contents — detect headings or manual entries, insert TOC page + links.
29. Compare — pdf.js text diff, side-by-side viewer.
30. Redact — mupdf-wasm true redaction (removes text).
31. Sanitize — strip metadata, JS, embedded files, links.
32. Repair — mupdf-wasm open-and-resave.
33. Scan to PDF — camera capture (getUserMedia), deskew + filter, to PDF.
34. OCR (Phase 2.5) — tesseract.js, per-page, searchable text layer.

## Phase 3 — heavy/AI (optional, decision later)

- Word/Excel/PPT → PDF: requires LibreOffice; options = omit, or tiny self-hosted helper container.
- PDF → Markdown: mupdf structured text → md converter.
- Markdown/HTML/EPUB → PDF: pure JS renderers.
- AI summarize, Cornell notes, audio reader: user API key, direct browser fetch; or local WebLLM.
- PDF to DWG: omit unless explicitly needed.

## Verification per phase

- `npm run build` clean, typecheck clean.
- Playwright: every tool, upload → run → output valid (pdf-lib load roundtrip / image decode).
- Payload check: initial JS < 400 KB gz.
- Live deploy smoke: run one tool on the Vercel URL.

## Suggested git flow

- `main` deployable at all times; feature branches per tool group; conventional commits.
