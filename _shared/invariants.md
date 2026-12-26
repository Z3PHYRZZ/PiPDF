# PiPDF invariants — do not regress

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

Group pdf.js runs into lines by baseline (`|b.y - y| <= size * 0.5`); body size = character-weighted mode; paragraphs break on vertical gap > 1.9× size, an indent, or a heading; headings = ≥1.35× size and short/unpunctuated. **PDF-to-Word and PDF-to-Markdown both depend on this** — changing a threshold changes two tools.

## Imposition

- **Booklet 4-up** = two consecutive 2-up sides per sheet. Padding is a multiple of 4 slots for 2-up, 8 for 4-up. `src/lib/imposition.test.ts` asserts every page appears exactly once.

## PDF-to-DOCX internals (`src/lib/docx/`)

- **Table detection** (`tables.ts`): `buildLatticeTable` handles explicit stroke grids (borders, cell merging via missing segments, shading from `FillRect`s); `buildStreamTable` handles borderless tables via non-flow rows (wide horizontal gaps) with repeating column starts and a sparse-cell guard (rejects 2-column prose). `applyStrokeBorders` snaps explicit rules onto stream tables (three-line tables). `layoutPage` tries lattice first, then stream on remaining lines.
- **Embedded fonts**: `extractEmbeddedFonts` reads page resources `Font` dicts → `FontDescriptor` → `FontFile2/3/1` stream bytes (handles Type0 `DescendantFonts`; skips CFF Type1C/CIDFontType0C since Word cannot embed them; TTF/OTF magic checked). Names normalized (subset prefix stripped, `PSMT`/`PS` suffix stripped, CamelCase split, aliases like Helvetica→Arial). `buildDocx` groups faces by family and passes `fonts` to docx `Document` (docx obfuscates to `word/fonts/fontN.odttf` + `w:embedRegular/Bold/Italic`).
- **Outline text**: `PageModel.glyphPaths` counts filled paths with ≥4 points; `analyzePage` flags `vectorText` when glyphPaths ≥ 30 and charCount < glyphPaths×0.5 and charCount < 120 → OCR (if enabled) or visual, with review note. `convert.ts` treats OCR-recovered outline pages as editable when ≥ 20 chars, else visual.
- **Paragraph layout**: `toParagraph` computes alignment from page-relative distances (margins) and line spread: justify when both sides reach margins, centre when centred and narrower than page, right when right-aligned, else left; indents: positive first-line delta → `firstLine`, negative → `hanging` (docx indent accepts hanging); line spacing uses exact line pitch (`LineRuleType.EXACT`, twips) from baseline deltas.
- **Vertical spacing**: `applyVerticalSpacing` gives text/image blocks `spaceBefore` = gap from previous bottom; table after text sets the previous paragraph's `spaceAfter`; table after table sets `table.spaceBefore` which `build.ts` renders as a spacer paragraph (DOCX has no table spacing). `ParagraphBlock.spaceBefore/After` override the default 0.6em.

## Deliberate absences

- **Office→PDF is an approximation, not a layout engine.** `src/lib/office/` rebuilds DOCX/XLSX/PPTX from OOXML with pdf-lib (spec: `docs/specs/2026-12-26-office-to-pdf.md`). All Office text must pass through `safeText()` (WinAnsi) before `drawText` or pdf-lib throws on unsupported code points. `wrapRuns` measures with real font metrics. pptx top-down EMU boxes convert to PDF bottom-up at draw time (`pageH - y`); get this wrong and text lands off-page. XLSX merged cells are only drawn when the merge sits fully inside the current page slice; formulas use cached values.
- **AI Summarize was built and then removed on request.** Do not re-add without being asked.
- **Redaction cannot match text inside scanned images** (run OCR first) or text drawn as vector outlines. Documented limit, not a bug.

## Repo conventions

- Conventional commits, push to `main` directly. `git pull --rebase` before pushing (upstream conflicts have happened twice).
- Vercel Analytics stays (`@vercel/analytics` in `package.json`, `src/App.tsx`).
- `tsconfig.tsbuildinfo` is gitignored; never commit it.
- Deploy target: Vercel static, `dist/` output, COOP/COEP headers from `vercel.json`.
