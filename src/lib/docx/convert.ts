/**
 * Pipeline orchestrator: PDF bytes -> extracted pages -> layout -> strategies ->
 * DOCX + preview HTML. Keeps the tool component thin.
 */
import { analyzePage } from './analyze'
import { buildDocx } from './build'
import { extractPdfDocument } from './extract'
import { bodySizeOf, layoutPage, stripRunningHeadersFooters } from './layout'
import { layoutToPreviewHtml } from './preview'
import type { DocxPreviewPage, PageLayout, PageModel, PageStrategy, Span, TextLine } from './types'
import { loadPdfJs, renderPageToBlob } from '../pdf'

export type ConvertOptions = {
  ocr: boolean
  pageBreak: boolean
  /** OCR language for scanned pages (tesseract code, e.g. "eng"). */
  ocrLang?: string
  overrides?: Record<number, PageStrategy>
  signal?: AbortSignal
}

/** Above this many pages the in-memory model + previews risk the tab. */
export const DOCX_MAX_PAGES = 1000
/** Above this, previews omit embedded image copies (DOCX is unaffected). */
export const DOCX_PREVIEW_IMAGE_PAGE_LIMIT = 150

export type ConvertResult = {
  docx: Uint8Array
  previews: DocxPreviewPage[]
  layouts: PageLayout[]
  strategy: Record<number, PageStrategy>
  notes: string[]
}

export type OcrWord = {
  text: string
  x0: number
  y0: number
  x1: number
  y1: number
  confidence?: number
}

/**
 * Rebuild a page model from OCR word boxes. Words are grouped by geometry
 * (not Tesseract's return order): rows by vertical overlap, segments split
 * at large horizontal gaps, and a consistent split across rows is treated
 * as two columns ordered column-by-column, so two-column scans do not merge
 * across the gutter. Very low-confidence words are dropped as garbage.
 */
export function ocrWordsToModel(
  inputWords: OcrWord[],
  page: number,
  width: number,
  height: number,
): PageModel & { meanConfidence?: number } {
  const words = inputWords.filter((w) => w.text.trim() && (w.confidence === undefined || w.confidence >= 25))
  const meanConfidence = words.length
    ? words.reduce((sum, w) => sum + (w.confidence ?? 100), 0) / words.length
    : undefined
  type Seg = { words: OcrWord[]; x: number; right: number; top: number; bottom: number }
  const sorted = [...words].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0)
  const rows: Seg[][] = []
  for (const w of sorted) {
    const midY = (w.y0 + w.y1) / 2
    const h = Math.max(1, w.y1 - w.y0)
    let row = rows.find((r) => {
      const top = Math.min(...r.flatMap((seg) => seg.words.map((x) => x.y0)))
      const bottom = Math.max(...r.flatMap((seg) => seg.words.map((x) => x.y1)))
      return midY >= top - h * 0.4 && midY <= bottom + h * 0.4
    })
    if (!row) {
      row = []
      rows.push(row)
    }
    const seg = row.find((sg) => w.x0 - sg.right <= Math.max(24, h * 2) && sg.x - w.x1 <= Math.max(24, h * 2))
    if (seg) {
      seg.words.push(w)
      seg.x = Math.min(seg.x, w.x0)
      seg.right = Math.max(seg.right, w.x1)
      seg.top = Math.min(seg.top, w.y0)
      seg.bottom = Math.max(seg.bottom, w.y1)
    } else {
      row.push({ words: [w], x: w.x0, right: w.x1, top: w.y0, bottom: w.y1 })
    }
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x)
  rows.sort((a, b) => Math.min(...a.map((s2) => s2.top)) - Math.min(...b.map((s2) => s2.top)))

  // Consistent split position across rows = two columns.
  const boundaries: number[] = []
  for (const row of rows) {
    for (let i = 1; i < row.length; i++) {
      if (row[i - 1].right - row[i - 1].x >= 60 && row[i].right - row[i].x >= 60) {
        boundaries.push((row[i - 1].right + row[i].x) / 2)
      }
    }
  }
  let gutter: number | null = null
  if (boundaries.length >= 2) {
    let best: number[] = []
    for (const b of boundaries) {
      const cluster = boundaries.filter((o) => Math.abs(o - b) <= 36)
      if (cluster.length > best.length) best = cluster
    }
    if (best.length >= 2 && best.length >= boundaries.length * 0.5) {
      gutter = best.reduce((sum, b) => sum + b, 0) / best.length
    }
  }

  const segments: (Seg & { column: number })[] = rows.flatMap((row) =>
    row.map((seg) => ({ ...seg, column: gutter !== null && seg.x >= gutter ? 1 : 0 })),
  )
  segments.sort((a, b) => a.column - b.column || a.top - b.top || a.x - b.x)

  const lines: TextLine[] = segments.map((seg) => {
    const segWords = [...seg.words].sort((a, b) => a.x0 - b.x0)
    const heights = segWords.map((w) => w.y1 - w.y0).filter((n) => n > 0).sort((a, b) => a - b)
    const medianH = heights.length ? heights[Math.floor(heights.length / 2)] : 12
    const size = Number((medianH * 0.85).toFixed(2))
    const spans: Span[] = []
    segWords.forEach((w, i) => {
      if (i > 0) {
        const prev = spans[spans.length - 1]
        spans.push({ ...prev, text: ' ', width: Math.max(2, w.x0 - segWords[i - 1].x1) })
      }
      spans.push({
        font: 'Helvetica',
        size,
        color: [0, 0, 0],
        bold: false,
        italic: false,
        serif: false,
        text: w.text,
        x: w.x0,
        width: w.x1 - w.x0,
      })
    })
    return {
      spans,
      x: Number(seg.x.toFixed(2)),
      y: Number(seg.top.toFixed(2)),
      width: Number((seg.right - seg.x).toFixed(2)),
      height: Number((seg.bottom - seg.top).toFixed(2)),
      size,
      baseline: Number(seg.bottom.toFixed(2)),
      text: spans.map((sp) => sp.text).join(''),
    }
  })
  return {
    page,
    width,
    height,
    lines,
    images: [],
    strokes: [],
    fills: [],
    charCount: lines.reduce((sum, l) => sum + l.text.length, 0),
    meanConfidence,
  }
}

export async function convertPdfToDocx(
  input: Uint8Array | ArrayBuffer,
  options: ConvertOptions,
  onProgress?: (message: string) => void,
): Promise<ConvertResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const checkCancelled = () => {
    if (options.signal?.aborted) throw new Error('Cancelled.')
  }
  checkCancelled()
  onProgress?.('Extracting text, styles, images and fonts...')
  // One mupdf pass for pages + fonts + metadata (was three parses, M1).
  const extracted = await extractPdfDocument(bytes, onProgress, options.signal)
  const models = extracted.pages
  if (models.length > DOCX_MAX_PAGES) {
    throw new Error(
      `This PDF has ${models.length} pages. PDF-to-Word keeps every page in memory, so documents over ${DOCX_MAX_PAGES} pages are refused rather than crashing the tab: split it first, then convert the parts.`,
    )
  }
  const embeddedFonts = extracted.fonts
  const strippedHeaders = stripRunningHeadersFooters(models)

  // Strategy per page.
  const analyses = models.map((m) => analyzePage(m, { ocr: options.ocr, overrides: options.overrides }))
  const strategies: Record<number, PageStrategy> = {}
  analyses.forEach((a, i) => (strategies[i + 1] = a.strategy))

  // OCR pages: run tesseract and rebuild the page model from word boxes.
  const needsOcr = analyses.some((a) => a.strategy === 'ocr')
  const pdfjs = needsOcr || analyses.some((a) => a.strategy === 'visual') ? await loadPdfJs(bytes) : null
  try {
  return await finishConvert()
  } finally {
    await pdfjs?.destroy().catch(() => {})
  }

  async function finishConvert(): Promise<ConvertResult> {
  const visualPages: Record<number, { png: Uint8Array; width: number; height: number }> = {}
  const ocrModels = new Map<number, PageModel>()
  if (needsOcr) {
    onProgress?.('Loading OCR engine...')
    const Tesseract = await import('tesseract.js')
    const worker = await Tesseract.createWorker(options.ocrLang ?? 'eng', 1, {
      logger: (m: { status: string; progress?: number }) => {
        if (m.status === 'recognizing text' && typeof m.progress === 'number') {
          onProgress?.(`OCR... ${(m.progress * 100).toFixed(0)}%`)
        }
      },
    })
    try {
      for (let i = 0; i < analyses.length; i++) {
        checkCancelled()
        if (analyses[i].strategy !== 'ocr') continue
        const model = models[i]
        const pageNo = model.page
        const pdfPage = await pdfjs!.getPage(pageNo)
        const OCR_SCALE = 3 // 216dpi: 144dpi was weak for small print
        const viewport = pdfPage.getViewport({ scale: OCR_SCALE })
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(viewport.width)
        canvas.height = Math.round(viewport.height)
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Canvas unavailable.')
        await pdfPage.render({ canvasContext: ctx, viewport }).promise
        onProgress?.(`OCR page ${pageNo}...`)
        const { data } = await worker.recognize(canvas, {}, { blocks: true })
        const words: OcrWord[] = []
        for (const block of data.blocks ?? []) {
          for (const para of block.paragraphs) {
            for (const line of para.lines) {
              for (const word of line.words) {
                if (!word.text.trim()) continue
                const { x0, y0, x1, y1 } = word.bbox
                words.push({
                  text: word.text,
                  x0: x0 / OCR_SCALE,
                  y0: y0 / OCR_SCALE,
                  x1: x1 / OCR_SCALE,
                  y1: y1 / OCR_SCALE,
                  confidence: word.confidence,
                })
              }
            }
          }
        }
        const ocrModel = ocrWordsToModel(words, pageNo, model.width, model.height)
        if (analyses[i].vectorText) {
          const blob = await renderPageToBlob(pdfjs!, pageNo, 2, 'image/png')
          visualPages[pageNo] = {
            png: new Uint8Array(await blob.arrayBuffer()),
            width: model.width,
            height: model.height,
          }
          if (ocrModel.charCount >= 20) {
            // OCR recovered the outlined text content: mark it editable.
            strategies[pageNo] = 'ocr'
            ocrModels.set(pageNo, ocrModel)
          } else {
            strategies[pageNo] = 'visual'
            analyses[i] = {
              ...analyses[i],
              strategy: 'visual',
              reason: 'Text appears drawn as vector outlines and OCR found no text: kept as a page image (not editable).',
            }
          }
          continue
        }
        if (ocrModel.charCount >= 20 && model.charCount >= 40 && ocrModel.charCount < model.charCount) {
          // OCR was forced (or routed) on a page with a real text layer and
          // recovered less than the layer already had: keep the exact text
          // instead of replacing it with worse OCR guesses.
          strategies[pageNo] = 'object'
          analyses[i] = {
            ...analyses[i],
            strategy: 'object',
            review: true,
            reason: 'OCR recovered less text than the existing text layer, so the exact text layer was kept editable.',
          }
        } else if (ocrModel.charCount >= 20) {
          ocrModels.set(pageNo, ocrModel)
          if (ocrModel.meanConfidence !== undefined && ocrModel.meanConfidence < 70) {
            analyses[i] = {
              ...analyses[i],
              review: true,
              reason: `${analyses[i].reason} OCR confidence was low (mean ${Math.round(ocrModel.meanConfidence)}%): proofread this page.`,
            }
          }
        } else {
          // OCR recognised nothing useful: keep the page as an image, and say so.
          strategies[pageNo] = 'visual'
          analyses[i] = {
            ...analyses[i],
            strategy: 'visual',
            reason: 'No text layer and OCR found no text: kept as a page image (not editable).',
          }
        }
        // The image base for the DOCX page.
        const blob = await renderPageToBlob(pdfjs!, pageNo, 2, 'image/png')
        visualPages[pageNo] = {
          png: new Uint8Array(await blob.arrayBuffer()),
          width: model.width,
          height: model.height,
        }
      }
    } finally {
      await worker.terminate()
    }
  }

  // Visual fallback pages: render at 2x.
  for (let i = 0; i < analyses.length; i++) {
    checkCancelled()
    if (analyses[i].strategy !== 'visual') continue
    const model = models[i]
    onProgress?.(`Rendering page ${model.page} as an image...`)
    const blob = await renderPageToBlob(pdfjs!, model.page, 2, 'image/png')
    visualPages[model.page] = {
      png: new Uint8Array(await blob.arrayBuffer()),
      width: model.width,
      height: model.height,
    }
  }

  // Layout each page. OCR pages use the OCR-derived text model when available.
  // Document-level body size: title-only/table-only pages must not invent
  // their own and lose or promote every heading (audit M3).
  const documentBodySize = bodySizeOf(
    models.flatMap((model) => (ocrModels.get(model.page) ?? model).lines),
  )
  onProgress?.('Reconstructing layout...')
  const layouts: PageLayout[] = models.map((model, i) => {
    checkCancelled()
    if (models.length > 20) onProgress?.(`Reconstructing layout, page ${i + 1} / ${models.length}...`)
    const analysis = analyses[i]
    const effective = ocrModels.get(model.page) ?? model
    const layout = layoutPage(effective, { bodySize: documentBodySize })
    // Layout degradations (e.g. a full-width block moved out of a
    // two-column page) must surface as review flags, not silent success.
    const layoutNotes = layout.notes ?? []
    const merged = layoutNotes.length
      ? {
          ...analysis,
          review: true,
          reason: [analysis.reason, ...layoutNotes].filter(Boolean).join(' '),
        }
      : analysis
    return { ...layout, analysis: merged }
  })

  onProgress?.('Building DOCX...')
  checkCancelled()
  const docx = await buildDocx(layouts, {
    pageBreak: options.pageBreak,
    strategies,
    visualPages,
    fonts: embeddedFonts,
    title: extracted.title,
    author: extracted.author,
  })

  onProgress?.('Building preview...')
  // Base64 copies of every image for every page are the memory peak on
  // long documents: past the limit the preview shows placeholders and
  // says so, while the DOCX itself is complete (audit M1).
  const previewImages = layouts.length <= DOCX_PREVIEW_IMAGE_PAGE_LIMIT
  const previews: DocxPreviewPage[] = layouts.map((layout) => {
    const strategy = strategies[layout.page.page]
    const visual = visualPages[layout.page.page]
    let html: string
    if (strategy === 'visual') {
      const img = visual && previewImages ? `data:image/png;base64,${bytesToBase64(visual.png)}` : ''
      html = `<div class="dopdf-preview-page" style="position:relative;width:${layout.page.width}pt;height:${layout.page.height}pt;background:#fff;overflow:hidden;">${
        img ? `<img src="${img}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:fill;" />` : ''
      }</div>`
    } else {
      // OCR pages preview the editable text the DOCX contains, not text
      // ghosted over the scan.
      html = layoutToPreviewHtml(layout, {
        imageSrc: previewImages
          ? (image) => `data:image/png;base64,${bytesToBase64(image.png)}`
          : undefined,
      })
    }
    return {
      page: layout.page.page,
      width: layout.page.width,
      height: layout.page.height,
      strategy,
      review: layout.analysis.review,
      reason: layout.analysis.reason,
      html,
      images: layout.page.images.length,
      tables: layout.blocks.filter((b) => b.kind === 'table').length,
    }
  })

  const notes = layouts
    .map((layout) => ({ a: layout.analysis, page: layout.page.page, strategy: strategies[layout.page.page] }))
    .filter(({ a, strategy }) => strategy !== 'object' || a.review)
    .map(
      ({ a, page, strategy }) =>
        `Page ${page}: ${strategy === 'ocr' ? 'OCR text (page image not retained; use the Image strategy to keep it)' : strategy === 'visual' ? 'page image' : 'review'} (${a.reason})`,
    )
  if (strippedHeaders > 0) {
    notes.push(`Removed ${strippedHeaders} running header/footer line${strippedHeaders > 1 ? 's' : ''} repeated across pages.`)
  }
  if (!previewImages) {
    notes.push(
      `Long document (${layouts.length} pages): preview images are omitted to save memory; the downloaded DOCX is complete.`,
    )
  }
  if (embeddedFonts.length) {
    notes.push(
      'Embedded fonts are subsets from the PDF (only the glyphs it used): typing new characters in those fonts may fall back to a substitute in Word.',
    )
  }

  return { docx, previews, layouts, strategy: strategies, notes }
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}
