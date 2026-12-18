# PiPDF — Handoff

Everything a new agent needs. Read this before touching the repo.

- **Repo:** https://github.com/Z3PHYRZZ/PiPDF — branch `main`, HEAD `70350d3`
- **Local path:** `D:\GitHub\PiPDF`
- **Stack:** Vite 6 + React 18 + TypeScript + Tailwind v4. No backend.
- **Deploy target:** Vercel. Build `npm run build`, output `dist/`.

## What it is

A clone-in-spirit of mypdf.my: 38 PDF tools that all run in the browser. Files are never uploaded; every operation uses local WASM/JS.

## Current state

| Check | Command | Status |
|---|---|---|
| Types | `npx tsc --noEmit` | clean |
| Tests | `npx vitest run` | 42 passing |
| Build | `npm run build` | clean, ~5.5 MB `dist/` |

```bash
npm install
npm run dev      # http://localhost:5173
```

## Architecture

```
src/
  pages/       Home, ToolPage, Shell (header/footer), NotFound
  tools/       one component per tool + registry.ts (the manifest)
  components/  ui.tsx (Dropzone/Button/Field/Segmented), ToolShell, PageSelector
  lib/         pdf.ts, workerClient.ts, qpdf.ts, redact.ts, textExtract.ts,
               pdfToMarkdown.ts, markdownToPdf.ts, zip.ts, *.test.ts
  lib/docx/    extract.ts, layout.ts, tables.ts, analyze.ts, build.ts, preview.ts, convert.ts, types.ts
  workers/     pdfWorker.ts — pdf-lib task router
```

Adding a tool = one component in `src/tools/` + one entry in `registry.ts`. Home grid, category tabs, search and footer all read from that manifest.

### Two execution paths

1. **Web Worker** (`src/workers/pdfWorker.ts`) for pdf-lib structural work. One worker, message-routed by task `type`, keeps the UI responsive during big merges. Client wrapper: `src/lib/workerClient.ts`.
2. **Main thread** for pdf.js rendering (thumbnails, raster), qpdf-wasm and mupdf, because their objects are not transferable. Progress is reported through `setProgress`.

`useToolRun()` in `ToolShell.tsx` standardises running/error/result state and gives you `ResultCard` for downloads.

## Libraries and why

| Library | Used for |
|---|---|
| `pdf-lib` | structural edits, page ops, forms, drawing (text, lines, images) |
| `pdfjs-dist` | rendering, thumbnails, text extraction |
| `@jspawn/qpdf-wasm` | AES-256 encrypt/decrypt, structural repair |
| `mupdf` (WASM) | true redaction only (~10 MB, lazy) |
| `tesseract.js` | OCR (lazy, language data from CDN on first use) |
| `docx`, `pptxgenjs` | Word/PowerPoint output (lazy) |
| `jszip` | multi-file ZIP output |

## The 38 tools

Organize: merge, split, remove-pages, extract-pages, reorder-pages, rotate, crop, booklet, poster, nup
Optimize: compress, flatten, grayscale, repair
Convert: img-to-pdf, pdf-to-images, extract-images, pdf-to-text, pdf-to-docx, pdf-to-pptx, pdf-to-markdown, markdown-to-pdf, scan, ocr
Edit: fill-form, create-form, annotate, sign, bates, watermark, page-numbers, toc, compare, metadata
Security: redact, sanitize, protect, unlock

## Hard-won details — do not regress these

**mupdf `search()` returns `Quad[][]`, not a flat quad.** Reading it flat produced `[null,null,null,null]` rects and `applyRedactions` deleted the whole page. Quads are `[ulx,uly,urx,ury,llx,lly,lrx,lry]`, top-left origin. See `src/lib/redact.ts`.

**mupdf `search()` takes a literal string only** and is case-sensitive. There is no regex support. Pattern matching happens in JS over the extracted page text first, then each concrete match is located.

**Redaction must verify.** `redactPdf` re-extracts all text from the saved bytes and throws if any pattern survives — a partial redaction must never reach the user. Keep that behaviour.

**mupdf needs build configuration:**
- `optimizeDeps.exclude: ['mupdf']` (its bundle has a top-level `await import("node:fs")` that esbuild chokes on)
- `build.target: 'es2022'` (top-level await)

**Booklet 4-up** = two consecutive 2-up sides per sheet. Padding is a multiple of 4 slots for 2-up, 8 for 4-up. `src/lib/imposition.test.ts` asserts every page appears exactly once.

**Text extraction heuristics** (`src/lib/textExtract.ts`): group pdf.js runs into lines by baseline (`|b.y - y| <= size * 0.5`); body size = character-weighted mode; paragraphs break on vertical gap > 1.9× size, an indent, or a heading; headings = ≥1.35× size and short/unpunctuated. PDF-to-Word and PDF-to-Markdown both depend on this.

**`page.search` rects aside, pdf-lib cannot remove text from the content stream.** That is why redaction uses mupdf. A black box over live text is a false promise — do not reimplement redaction with pdf-lib.

## PDF-to-DOCX internals (do not regress)
**Table detection** lives in `src/lib/docx/tables.ts`: `buildLatticeTable` handles explicit stroke grids (borders, cell merging via missing segments, shading from `FillRect`s); `buildStreamTable` handles borderless tables via non-flow rows (wide horizontal gaps) with repeating column starts and a sparse-cell guard (rejects 2-column prose). `applyStrokeBorders` snaps explicit horizontal/vertical rules onto stream tables (three-line tables). `layoutPage` tries lattice first, then stream on remaining lines.
**Embedded fonts**: `extractEmbeddedFonts` reads page resources `Font` dicts -> `FontDescriptor` -> `FontFile2/3/1` stream bytes (handles Type0 `DescendantFonts`; skips CFF Type1C/CIDFontType0C since Word cannot embed them; TTF/OTF magic checked). Names normalized (subset prefix stripped, `PSMT`/`PS` suffix stripped, CamelCase split, common aliases like Helvetica->Arial). `buildDocx` groups faces by family and passes `fonts` to docx `Document` (docx obfuscates to `word/fonts/fontN.odttf` + `w:embedRegular/Bold/Italic`).
**Vector paths**: extract via `page.run(new mupdf.Device({strokePath, fillPath, ...}), mupdf.Matrix.identity)`; callbacks receive PDF user space (bottom-left), same space as structured-text origins, so no Y flip. mupdf `Matrix` is a plain object (use `Matrix.identity` / `Matrix.translate`), not a constructor. `PDFObject.resolve()` throws if the document context was lost: access font streams while the `PDFDocument` is alive (extraction runs inside `extractPdf` / `extractEmbeddedFonts`, not on cached objects).
**Outline text**: `PageModel.glyphPaths` counts filled paths with >=4 points; `analyzePage` flags `vectorText` when glyphPaths>=30 and charCount < glyphPaths*0.5 and charCount<120 -> OCR (if enabled) or visual, with review note. `convert.ts` treats OCR-recovered outline pages as editable when >=20 chars, else visual.
**Paragraph layout**: `toParagraph` computes alignment from page-relative distances (margins) and line spread: justify when both sides reach margins, centre when centred and narrower than page, right when right-aligned, else left; indents: positive first-line delta -> `firstLine`, negative -> `hanging` (docx indent accepts hanging); line spacing uses exact line pitch (`LineRuleType.EXACT`, twips) from baseline deltas.
**Vertical spacing**: `applyVerticalSpacing` gives text/image blocks `spaceBefore` = gap from previous bottom; table after text sets the previous paragraph`s `spaceAfter`; table after table sets `table.spaceBefore` which `build.ts` renders as a spacer paragraph (DOCX has no table spacing). `ParagraphBlock.spaceBefore/After` now override the default 0.6em.
**mupdf structured text + page.run**: one `mupdf` module instance must be initialized before `extractStrokesAndFills` runs; it reads the module-level `mupdfModule` set by `extractPdf`/`extractEmbeddedFonts`.

## Known limits (documented in README)

- Compress rasterises pages (text becomes an image).
- PDF→Word/PPT is a best-effort reconstruction; a PDF has no paragraphs. Page-images mode preserves look but not editability. PDF→Word now rebuilds borderless stream tables, vector lattice tables (borders/shading/merges), embeds TrueType/OTF fonts, infers alignment/indents/spacing, and routes vector-outline text to OCR/visual; limits: CFF/Type1C fonts not embeddable, nested tables and header/footer repetition not reconstructed, paragraph flow still heuristic.
- Office→PDF (Word/Excel/PPT to PDF) is deliberately absent: needs a real layout engine.
- Redaction cannot match text inside scanned images (use OCR first) or text drawn as vector outlines.
- **AI Summarize was built and then removed on request** — do not re-add without being asked.

## Open threads / sensible next work

1. **Never tested with real user files.** All verification is unit tests + synthetic fixtures + a mock AI endpoint. A manual pass with real PDFs (scanned, multi-column, form-heavy) would likely surface issues.
2. **Bundle size.** Home payload is ~482 KB gz; pdf-lib and pdf.js are eager. `manualChunks` would help. mupdf is a 10 MB lazy chunk.
3. **Bold/italic inline markup** in Markdown→PDF is not rendered (falls back to the regular font).
4. **Redact UI is term-based** — no drag-a-box-on-the-page mode.
5. No E2E tests (Playwright would be the next step; unit tests only cover libs).
6. `tsconfig.tsbuildinfo` gets committed; add it to `.gitignore` if it bothers you.

## Git hygiene

Conventional commits, push to `main` directly. The repo has had upstream conflicts twice (README edits and a Vercel Analytics PR) — always `git pull --rebase` before pushing. Vercel Analytics was added upstream (`@vercel/analytics` in `package.json`, `src/App.tsx`); leave it alone.
