# DoPDF invariants — do not regress

Hard-won facts from building the 39 tools. Every one was a real bug or a deliberate design decision. If your change touches one of these areas, re-read the section and keep the behaviour. Source of truth: this file; historical detail in `docs/plans/` and git log.

## mupdf (redaction, docx pipeline)

- **`search()` returns `Quad[][]`, not a flat quad array.** Reading it flat produced `[null,null,null,null]` rects and `applyRedactions` deleted the whole page. Quads are `[ulx,uly,urx,ury,llx,lly,lrx,lry]`, top-left origin. See `src/lib/redact.ts`.
- **`search()` takes a literal string only, case-sensitive.** No regex. Pattern matching happens in JS over the extracted page text first, then each concrete match is located.
- **Redaction must verify.** `redactPdf` re-extracts all text from the saved bytes and throws if any pattern survives. A partial redaction must never reach the user.
- **mupdf needs build configuration:** `optimizeDeps.exclude: ['mupdf']` (top-level `await import("node:fs")` chokes esbuild) and `build.target: 'es2022'` (top-level await). Both in `vite.config.ts`.
- **One mupdf module instance must be initialized before `extractStrokesAndFills` runs**; it reads the module-level `mupdfModule` set by `extractPdf`/`extractEmbeddedFonts`.
- **`PDFObject.resolve()` throws if the document context was lost.** Access font streams while the `PDFDocument` is alive: extraction runs inside `extractPdf`/`extractEmbeddedFonts`, not on cached objects.
- **`mupdf.Matrix` is a plain object**, use `Matrix.identity` / `Matrix.translate`, not a constructor.
- **Vector-path callbacks receive PDF user space (bottom-left)**, the same space as structured-text origins, so no Y flip.

## pdf-lib limits

- **pdf-lib cannot remove text from the content stream.** Redaction uses mupdf for that reason. A black box over live text is a false promise — do not reimplement redaction with pdf-lib.

## Text extraction heuristics (`src/lib/textExtract.ts`)

Group pdf.js runs into lines by baseline (`|b.y - y| <= size * 0.5`), insert a space when the horizontal gap exceeds ~0.15× font size, split rows at large column gaps and order consistent columns column-by-column; hidden items (render mode 3, alpha ~0, near-background colour, occluded/clipped) are filtered by replaying the operator list. Paint/clip boxes are recomputed from constructPath coordinates including Bézier extrema — pdf.js's own minMax ignores curveTo segments, which made ellipse fills degenerate points and dropped their white labels as white-on-white; the control-point box must not be credited instead, or white-on-white text near a curved shape would be revealed. Body size = character-weighted mode; paragraphs break on vertical gap > 1.9× size, an indent, a heading, or a column change; headings = ≥1.35× size and short/unpunctuated. **PDF-to-Markdown and PDF-to-PowerPoint text depend on this** — changing a threshold changes both tools.

## Imposition

- **Booklet 4-up** = two consecutive 2-up sides per sheet. Padding is a multiple of 4 slots for 2-up, 8 for 4-up. `src/lib/imposition.test.ts` asserts every page appears exactly once.

## PDF-to-DOCX internals (`src/lib/docx/`)

- **Table detection** (`tables.ts`): `buildLatticeTables` clusters strokes into connected grids (a grid line must cross ≥2 perpendiculars; bounds come from grid lines, never stroke extents; a line is only `used` when placed in a cell, else it falls back to a paragraph — never silently dropped). `buildStreamTables` handles borderless tables via non-flow rows voting on left/centre/right column edges (right-aligned numeric columns included) with a sparse-cell guard (rejects 2-column prose), iterating on remaining lines so multiple tables per page work. `applyStrokeBorders` snaps explicit rules onto stream tables (three-line tables). `layoutPage` tries lattice first, then stream on remaining lines.
- **Embedded fonts**: `extractEmbeddedFonts` reads page resources `Font` dicts → `FontDescriptor` → `FontFile2/3/1` stream bytes (handles Type0 `DescendantFonts`; skips CFF Type1C/CIDFontType0C since Word cannot embed them; TTF/OTF magic checked). Names normalized (subset prefix stripped, `PSMT`/`PS` suffix stripped, CamelCase split, aliases like Helvetica→Arial). `buildDocx` groups faces by family and passes `fonts` to docx `Document` (docx obfuscates to `word/fonts/fontN.odttf` + `w:embedRegular/Bold/Italic`).
- **Outline text**: `analyzePage` routes on text coverage vs image area, not absolute char count: short real text and blank pages stay editable; image-dominated pages with caption-only text go OCR/visual + review; substantial text layer over an image stays editable + review; outline text goes OCR/visual only when there is no real text to lose (small-fill evidence, so chart bars don't count). `convert.ts` treats OCR-recovered pages as editable when ≥ 20 chars, else visual.
- **Paragraph layout**: `toParagraph` computes alignment from distances to the containing region (page or column) margins and line spread — indents inside a Word two-column section must be column-relative, never page-relative (that combination exploded 1 page into 29): justify when both sides reach margins, centre when centred and narrower than page, right when right-aligned, else left; indents: positive first-line delta → `firstLine`, negative → `hanging` (docx indent accepts hanging); line spacing uses exact line pitch (`LineRuleType.EXACT`, twips) from baseline deltas.
- **Vertical spacing**: `applyVerticalSpacing` gives text/image blocks `spaceBefore` = gap from previous bottom; table after text sets the previous paragraph's `spaceAfter`; table after table sets `table.spaceBefore` which `build.ts` renders as a spacer paragraph (DOCX has no table spacing). `ParagraphBlock.spaceBefore/After` override the default 0.6em.

## Shared system guardrails

- **qpdf in the browser imports `@jspawn/qpdf-wasm/qpdf.js` directly, never `qpdf.mjs`.** The `.mjs` shim relies on `globalThis.exports` being populated by the UMD build; Vite/Rollup wraps `qpdf.js` as CJS (`module.exports = Module`), so `exports.Module` stays undefined and the browser branch calls an undeclared `createModule`. The bundled qpdf 11.0.0 encrypt flags are also `--annotate=n` / `--form=n` (not `=disabled`).
- **Encrypted PDFs fail early with a route to Unlock.** Shared loaders (`loadPdfLib`, `loadPdfJs`, worker `loadSourcePdf`, sanitize) must not use `ignoreEncryption: true` — owner-password-only files throw pdf-lib's cryptic `PDFDict` error on copy/save. `describeError` (`src/lib/errors.ts`) maps raw engine strings for every tool via `useToolRun`.
- **Dropzone validates by magic bytes**, not just `accept` (`src/lib/validation.ts`): wrong/renamed/empty files are rejected by name, valid batch siblings pass. Guardrails: 250 MB/file, 500 MB/batch, 5000 pages — fail early with a sentence rather than dying mid-conversion.
- **ZIPs never auto-download.** `zipEntries` returns a Blob (deduped, sanitized, STORE); the result card downloads once. `zipAndDownload` is a deprecated alias that no longer downloads.
- **No empty "Done".** Worker `saveChecked`, `runPdfTask` type/empty checks and `useToolRun`'s result check reject 0-byte/zero-page outputs.
- **Runs are token-guarded and cancellable.** `useToolRun` passes an AbortSignal; worker cancellation terminates/recreates the worker. Dropzone/FileChips disable while a run is active (`src/lib/runState.ts`).
- **Home drops hand files to the tool** via `src/lib/pendingFiles.ts`; the destination Dropzone consumes them on mount. Mixed batches ask which group to start with instead of guessing.
- **Worker jobs queue FIFO with an inactivity timeout** (`src/lib/workerClient.ts`): one task at a time, input/result buffers are transferred not cloned, progress messages reset the timeout, cancelling a queued job does not kill the running one, cancelling/timing-out the running job terminates and recreates the worker. Split is one call returning all parts. Do not reuse a task's buffers after `runTask` — they are detached.
- **Every tool gets Cancel + disabled options from the shell**: `ToolLayout` renders the cancel bar and wraps children in a disabled fieldset while a run is active (`src/lib/runState.ts`). Tools must not wire their own cancel buttons. Disclosure notes (replaced characters, truncation) travel via `addRunNote`/worker `note` and are appended to the result note — never sanitize silently.
- **Worker text is WinAnsi-safe** via `src/lib/textEncoding.ts` (`safeTextDetailed`); StandardFonts throw on CJK/emoji. The worker validates every parameter (page lists, opacity, tiles, digits…) — a UI bug must produce a sentence, not a blank PDF.
- **Download names derive from the source file** (`outputName`/`sourceDerivedName` in `src/lib/format.ts`); generic names like `merged.pdf` are rewritten by `useToolRun` using the Dropzone/FileChips source registry, which also powers duplicate detection (name+size+lastModified) across drops.
- **Registry is the input contract**: each tool declares `accepts`; the icon is the tool id (`ToolIcon` PATHS must contain it). Integrity is tested in `src/lib/shared-ml.test.ts`.
- **OOXML subtype is checked inside the ZIP** (`officeSubtype` in `src/lib/validation.ts`, central-directory parse, no unzip): a PPTX renamed `.docx` is rejected at the Dropzone.
- **Thumbnails are capped** (`THUMBNAIL_CAP` in `PageSelector.tsx`, object URLs, pdf.js doc destroyed). Select-all derives from `numPages`, never from the thumbnail list.

## Deliberate absences

- **Office→PDF is an approximation, not a layout engine.** `src/lib/office/` rebuilds DOCX/XLSX/PPTX from OOXML with pdf-lib (spec: `docs/specs/2026-12-26-office-to-pdf.md`). All Office text must pass through `safeText()` (WinAnsi) before `drawText` or pdf-lib throws on unsupported code points; replaced/transliterated characters are counted and disclosed in the result note. `wrapRuns` measures with real font metrics. pptx top-down EMU boxes convert to PDF bottom-up at draw time (`pageH - y`); get this wrong and text lands off-page. Hidden content (rows/columns/sheets/slides/shapes, `w:vanish`, tracked deletions, comments, speaker notes) never prints. Anything unreproducible is rendered approximately and disclosed via the converters' `warnings[]` channel in the result note, never silently dropped. XLSX formulas use cached values, else are calculated (incl. cross-sheet refs and defined names; volatile/unsupported shown as formula text); long empty row/column bands collapse to a marker instead of blank pages; merges cut by a page slice are clip-drawn. DOCX headers/footers/footnotes print; comments do not. PPTX text measurement uses PowerPoint metrics (1.2em single spacing, no default spcAft), normAutofit shrink is computed at render time when the stored fontScale is absent/stale (trial layouts must not inflate the replaced-character count), grouped-shape glyphs scale with the group transform, and the overflow warning fires only for genuine post-shrink overflow. Batch result notes aggregate counted warnings by type via `aggregateWarnings` instead of repeating them per file.
- **Every font family keeps its bold and italic face.** `fontForStyle()` in `src/lib/office/render.ts` is the only font selector for DOCX/PPTX/XLSX. Couriers have real bold/oblique faces; routing mono runs to `fonts.mono` regardless of weight printed bold code blocks and Consolas spans at regular weight.
- **Metafile and SVG media must not be dropped silently.** EMF/WMF pictures are decoded from their embedded DIB (`decodeMetafile`), which recovers the common STRETCHDIBITS record; SVG media always ships a PNG primary blip, so the primary is what renders. Anything still undecodable is counted and disclosed, never skipped quietly.
- **AI Summarize was built and then removed on request.** Do not re-add without being asked.
- **Redaction cannot match text inside scanned images** (run OCR first) or text drawn as vector outlines. Documented limit, not a bug.

## Repo conventions

- Conventional commits, push to `main` directly. `git pull --rebase` before pushing (upstream conflicts have happened twice).
- Vercel Analytics stays (`@vercel/analytics` in `package.json`, `src/App.tsx`).
- `tsconfig.tsbuildinfo` is gitignored; never commit it.
- Deploy target: Vercel static, `dist/` output, COOP/COEP headers from `vercel.json`.
