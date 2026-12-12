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
- [ ] Redact deferred: pdf-lib cannot remove text from the content stream; needs mupdf-wasm
- [ ] Phase 3: office conversion, AI

## Phase 2 verified
- `src/lib/imposition.test.ts`: 8/8 vitest (booklet order uniqueness/coverage, booklet geometry, poster crop, form create+fill+flatten, sanitize metadata, bates count)
- tsc clean, vite build clean, dev server serves new tools
- OCR via tesseract.js 7 (lazy-loaded, CDN language data, cached)

## Verified commands
- `npm run build` → clean, dist produced
- `npm run dev` → local dev

## Notes
- Main chunk 1.76 MB (482 KB gz) because pdf-lib + pdf.js are eager. Split later via manualChunks if needed.
- `vercel.json` sets COOP/COEP for WASM.

## Next
Deploy to Vercel, run real-file smoke test in browser, then Phase 2.
