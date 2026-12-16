# PiPDF — Summary

## Goal
Client-side PDF tool web app (mypdf.my equivalent), deployable to any free static host, for personal + friends use.

## Key paths
- Project: `D:\GitHub\PiPDF`
- Repo: https://github.com/Z3PHYRZZ/PiPDF
- Design doc: `docs/specs/2026-12-09-pipdf-design.md`
- Plan: `PLAN.md`

## Stack
Vite 6 + React 18 + TS + Tailwind v4, pdf-lib, pdf.js, @jspawn/qpdf-wasm, JSZip. No backend.

## Status
- [x] Phase 0: scaffold, manifest, ToolShell, home, worker infra
- [x] Phase 1: 20 tools built and building clean
- [x] Verified: pdf-lib merge/reorder/crop/nup/watermark/metadata/toc round-trips; qpdf AES-256 encrypt+decrypt
- [x] Phase 2: 13 tools added (fill form, create form, annotate, sign, booklet, poster, bates, compare, sanitize, repair, scan, OCR)
- [x] Phase 3: PDF to Word, PDF to PowerPoint, verified redaction, PDF to Markdown, Markdown to PDF, AI Summarize. 39 tools total
- [ ] Redact deferred: pdf-lib cannot remove text from the content stream; needs mupdf-wasm
- [ ] Phase 3: office conversion, AI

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
- `src/lib/ai.ts` + AI Summarize tool: OpenAI-compatible chat-completions via fetch, provider presets (OpenAI, OpenRouter, Groq, custom), key in localStorage only, 5 task modes, truncation at 60k chars.
- Tests: 25 total (5 new for Markdown parsing/conversion). Verified mock-endpoint request shape and 401 error surfacing.
- Still omitted by design: Office to PDF (needs a layout engine), PDF to DWG.

## Verified commands
- `npm run build` → clean, dist produced
- `npm run dev` → local dev

## Notes
- Main chunk 1.76 MB (482 KB gz) because pdf-lib + pdf.js are eager. Split later via manualChunks if needed.
- `vercel.json` sets COOP/COEP for WASM.

## Next
Deploy to Vercel, run real-file smoke test in browser, then Phase 2.
