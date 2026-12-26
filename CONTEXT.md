# DoPDF — system map

The app is a registry-driven tool suite. One manifest drives the home grid, category tabs, search and footer; one component per tool; shared shells and libraries below. This map answers "what is this" and "what else moves" without slurping the tree.

## Objects

| Object | Path | What it is |
|---|---|---|
| Tool registry | `src/tools/registry.ts` | the manifest: id, name, category, lazy component loader. Single source of truth for the tool list |
| Tool component | `src/tools/<Name>Tool.tsx` | one per tool (39). Options UI + run call + result card |
| Tool shell | `src/components/ToolShell.tsx` | standard run/error/result state (`useToolRun`), download card |
| UI primitives | `src/components/ui.tsx` | Dropzone, Button, Field, Segmented |
| Page selector | `src/components/PageSelector.tsx` | thumbnail page picker shared by page-oriented tools |
| Worker router | `src/workers/pdfWorker.ts` | pdf-lib task router, message-typed (`WorkerTask` union) |
| Worker client | `src/lib/workerClient.ts` | `runTask(task, transfer)` promise wrapper |
| pdf helpers | `src/lib/pdf.ts` | pdf.js render, download, formatBytes |
| qpdf wrapper | `src/lib/qpdf.ts` | AES-256 protect/unlock/repair |
| redaction | `src/lib/redact.ts` | mupdf true redaction + verify pass |
| sanitize | `src/lib/sanitize.ts` | strip metadata/JS/attachments |
| text extraction | `src/lib/textExtract.ts` | pdf.js runs → lines → paragraphs → headings |
| markdown pair | `src/lib/pdfToMarkdown.ts`, `src/lib/markdownToPdf.ts` | PDF↔MD converters |
| docx pipeline | `src/lib/docx/` | extract → analyze → layout → tables → build → preview → convert |
| office pipeline | `src/lib/office/` | OOXML → PDF: XML parser, zip/rels helpers, rich-text wrap, docx/pptx/xlsx converters, merge |
| imposition | `src/lib/imposition.test.ts` | booklet/poster/n-up geometry + tests |

## Processes

| Process | Steps | Check |
|---|---|---|
| Add a tool | 1. component in `src/tools/` 2. entry in `registry.ts` | `npm run typecheck` + `npm test` pass; tool reachable at `/tool/<id>` |
| Change PDF internals | 1. edit lib module 2. keep invariants ([_shared/invariants.md](_shared/invariants.md)) 3. update the module's test | tests pass, including the module's own |
| New feature | 1. `docs/specs/<date>-<slug>.md` 2. `docs/plans/<date>-<slug>.md` 3. implement 4. journal entry in `docs/journal.md` | plan approved in the doc; typecheck + tests + `npm run build` clean |
| Release | `npm run build` → `dist/` → Vercel | build clean; live URL runs one tool |

## Effects index

| If you change… | …these move |
|---|---|
| `src/tools/registry.ts` | Home grid, category tabs, search, footer directory |
| `src/workers/pdfWorker.ts` task types | `src/lib/workerClient.ts`, every tool using that task |
| `src/lib/textExtract.ts` heuristics | PDF-to-Word, PDF-to-Markdown |
| `src/lib/docx/*` | `PdfToDocxTool.tsx` preview and output |
| `src/lib/office/*` | `OfficeToPdfTool.tsx` only (lazy chunk; no other tool imports it) |
| `src/lib/redact.ts` | Redact tool only; keep the verify pass |
| `src/lib/pdf.ts` | every tool's download/render path |
| `vite.config.ts` build target | mupdf lazy chunk (top-level await needs `es2022`) |

## Status

Current state and history: [docs/journal.md](docs/journal.md). Facts that must not regress: [_shared/invariants.md](_shared/invariants.md).
