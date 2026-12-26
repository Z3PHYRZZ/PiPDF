# DoPDF — Design

Date: 2026-12-09
Status: awaiting approval

## What

A static client-side PDF web app, clone-in-spirit of mypdf.my. Files never leave the browser, so the app deploys to any free static host (GitHub Pages, Cloudflare Pages, Netlify, Vercel) and costs nothing to run.

## Who

Me and friends. No accounts, no uploads, no watermark, no paywall.

## Why client-side only

Serverless PDF work means no bandwidth bill, no file-retention liability, no scaling problem, and a deploy that is a folder of static files. Tradeoff: tools needing a real office engine (Word/Excel/PPT to PDF) or a big GPU (AI summaries) cannot run natively; they are Phase 3 and use either user-supplied API keys or a WASM fallback.

## Stack

- Vite + React 18 + TypeScript
- Tailwind CSS v4 for styling
- pdf-lib (structural edits, creation, forms, encryption-free saves)
- pdf.js (rendering, text extraction, page rasterization)
- mupdf-wasm (compression, redaction, encryption, where pdf-lib cannot)
- qpdf-wasm (unlock/protect fallback if mupdf encryption is unavailable in build)
- tesseract.js (OCR)
- JSZip + FileSaver (batch download)
- No backend. All work in Web Workers to keep the UI responsive.

## Architecture

```
DoPDF/
  src/
    app/            routes, layout, theme
    tools/          one folder per tool: meta.ts + Component.tsx + worker.ts
    lib/            pdf-lib helpers, pdf.js helpers, wasm loaders, zip/download
    components/     Dropzone, ToolShell, FileList, Progress, ResultCard
    workers/        shared worker entry, per-tool task routing
  docs/specs/
```

Every tool is a self-contained module registered in a manifest. The tool list, category tabs, search, and footer directory all render from that manifest. Adding a tool = one folder + one manifest entry.

## Tools

### Phase 1 (17, all fully client-side)

Organize: Merge, Split, Remove Pages, Extract Pages, Reorder, Rotate, Crop, N-Up
Optimize: Compress (rasterize/re-encode, quality + target-size modes), Flatten, Grayscale
Convert in: JPG/PNG/WebP to PDF
Convert out: PDF to JPG/PNG/WebP, Extract Images, PDF to Text
Edit: Watermark, Page Numbers, Metadata Editor
Security: Protect (password), Unlock

### Phase 2 (12)

Forms (fill, flatten, create), Annotate, Sign, Booklet, Poster, Bates numbering, Table of Contents, Compare, Redact, Sanitize, Repair, Scan-to-PDF (camera capture, client-side)

### Phase 3 (deferred, needs keys or heavy WASM)

OCR (tesseract.js, ships but slow: Phase 2.5), PDF to Markdown, Markdown/HTML/EPUB to PDF, Word/Excel/PPT conversion (requires LibreOffice: either a self-hosted small server or omit), AI summarize / Cornell notes / audio reader (user's own API key, called from browser), PDF to DWG (omit unless demanded).

## UX

- Home: hero, drop zone, category tabs, tool grid from manifest, search.
- Tool page: ToolShell with dropzone, options panel, run button, progress, result card with download + "start over".
- Batch: multi-file tools accept many files and emit one ZIP.
- Workbench (Phase 2): tabbed multi-PDF page arrangement, reusing Phase 1 modules.
- Mobile-first. Tools usable on a phone.
- Dark/light theme, auto from system.

## Non-goals

- No accounts, no cloud storage, no sync, no analytics on file contents.
- No server-side rendering of office documents in Phase 1-2.
- No claim of byte-identical output; visual fidelity is the target for compress/rasterize.

## Risks

1. mupdf/qpdf WASM bundle size (~5-10 MB). Mitigation: lazy-load per tool, so home page stays light.
2. Compression quality: browser cannot match Ghostscript. Mitigation: offer quality presets and honest size estimates.
3. Password encryption support in pdf-lib is absent. Mitigation: qpdf-wasm, verified in Phase 1 spike.
4. Cross-origin isolation needed for SharedArrayBuffer in some WASM builds. Mitigation: avoid SAB, or ship COOP/COEP headers config for each host.

## Success criteria

- All 17 Phase 1 tools work on desktop Chrome, Firefox, Safari and on Android Chrome.
- 50-file merge of 10 MB PDFs completes under 30 s on a mid-range laptop.
- Total initial JS payload under 400 KB gzipped; WASM lazy-loaded.
- Deploy to Vercel (user's account) and verify live URL.
