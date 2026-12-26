# Office to PDF — Implementation Plan

Spec: [2026-12-26-office-to-pdf.md](../specs/2026-12-26-office-to-pdf.md). Status: **shipped.**

## 1. Approach

No new dependency: OOXML files are zips of XML (JSZip is already in the bundle). A small XML parser and one zip/relationships helper feed three format converters built on pdf-lib.

| Module | Job |
|---|---|
| `src/lib/office/xml.ts` | minimal XML parser + local-name query helpers |
| `src/lib/office/ooxml.ts` | zip open, part reads, relationship lookup and path resolution |
| `src/lib/office/render.ts` | fonts, WinAnsi-safe text, styled-run wrapping/measuring, line drawing, image embedding |
| `src/lib/office/docx.ts` | `docxToPdf`: body walk (paragraphs, lists, tables, images, breaks) |
| `src/lib/office/pptx.ts` | `pptxToPdf`: sldIdLst order, slide size, shapes/groups/pictures/tables, top-down → PDF coordinates |
| `src/lib/office/xlsx.ts` | `xlsxToPdf`: workbook → sheets → column widths, row heights, merges, pagination |
| `src/lib/office/convert.ts` | extension dispatch, `mergePdfs` |
| `src/tools/OfficeToPdfTool.tsx` | drop many files, combine or ZIP output, per-file progress |

## 2. Layout decisions

- All text goes through `wrapRuns`, which measures with real pdf-lib font metrics and splits per character when a word cannot fit. Every draw passes `safeText` so unsupported code points become `?` instead of throwing.
- DOCX flow is a top-down cursor in PDF coordinates (`y = pageH - marginTop`, decreasing), so headers align with the existing Markdown→PDF engine.
- PPTX boxes are EMU at top-left; text positions convert once (`pageH - y`) and tables/pictures convert at draw time.
- XLSX builds a page grid: column widths from content, row heights from wrapped lines, merged cells drawn only when the merge is fully inside the current page slice; wide sheets split into column chunks.

## 3. Steps

1. XML + OOXML helpers.
2. Render helpers.
3. DOCX converter (styles, numbering, tables, images), PPTX converter (shapes, groups, tables, pictures), XLSX converter.
4. Dispatcher, tool UI, registry entry, icon, home dropzone routing.
5. Tests: hand-built OOXML fixtures for all three converters + merge/kind helpers (`src/lib/office/office.test.ts`, 9 tests).
6. Real-file smoke: Python-generated `report.docx`, `deck.pptx`, `book.xlsx`; combined 8-page PDF and ZIP checked in browser; pages rendered through mupdf.
7. Docs: README, CONTEXT, invariants, journal.

## 4. Verification

- `npm run typecheck` — clean
- `npm test` — 64 tests pass (12 files)
- `npm run build` — clean, `OfficeToPdfTool` chunk ~30 kB
- Browser run: 3 files → 8 pages combined; ZIP with 3 PDFs; single file → `report.pdf`
