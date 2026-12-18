/**
 * Pipeline orchestrator: PDF bytes -> extracted pages -> layout -> strategies ->
 * DOCX + preview HTML. Keeps the tool component thin.
 */
import { analyzePage } from './analyze'
import { buildDocx } from './build'
import { extractEmbeddedFonts, extractPdf } from './extract'
import { layoutPage } from './layout'
import { layoutToPreviewHtml } from './preview'
import type { DocxPreviewPage, PageLayout, PageModel, PageStrategy, Span, TextLine } from './types'
import { loadPdfJs, renderPageToBlob } from '../pdf'

export type ConvertOptions = {
  ocr: boolean
  pageBreak: boolean
  /** OCR language for scanned pages (tesseract code, e.g. "eng"). */
  ocrLang?: string
  overrides?: Record<number, PageStrategy>
}

export type ConvertResult = {
  docx: Uint8Array
  previews: DocxPreviewPage[]
  layouts: PageLayout[]
  strategy: Record<number, PageStrategy>
  notes: string[]
}

function ocrWordsToModel(
  words: { text: string; x0: number; y0: number; x1: number; y1: number }[],
  page: number,
  width: number,
  height: number,
): PageModel {
  const lines: TextLine[] = []
  let current: typeof words = []
  let currentY = 0
  const flush = () => {
    if (!current.length) return
    current.sort((a, b) => a.x0 - b.x0)
    const spans: Span[] = []
    let x = 0
    for (let i = 0; i < current.length; i++) {
      const w = current[i]
      const h = w.y1 - w.y0
      if (i > 0) {
        spans.push({ ...spans[spans.length - 1], text: ' ', width: 2 })
      } else {
        x = w.x0
      }
      spans.push({
        font: 'Helvetica',
        size: Number((h * 0.85).toFixed(2)),
        color: [0, 0, 0],
        bold: false,
        italic: false,
        serif: false,
        text: w.text,
        x: w.x0,
        width: w.x1 - w.x0,
      })
    }
    const text = spans.map((s) => s.text).join('')
    const top = Math.min(...current.map((w) => w.y0))
    const bottom = Math.max(...current.map((w) => w.y1))
    const left = Math.min(...current.map((w) => w.x0))
    const right = Math.max(...current.map((w) => w.x1))
    const sizes = current.map((w) => w.y1 - w.y0).filter((n) => n > 0)
    lines.push({
      spans,
      x: Number(left.toFixed(2)),
      y: Number(top.toFixed(2)),
      width: Number((right - left).toFixed(2)),
      height: Number((bottom - top).toFixed(2)),
      size: Number(((sizes.reduce((a, b) => a + b, 0) / Math.max(1, sizes.length)) * 0.85).toFixed(2)),
      baseline: Number(bottom.toFixed(2)),
      text,
    })
    current = []
  }
  for (const w of words) {
    const midY = (w.y0 + w.y1) / 2
    if (current.length && Math.abs(midY - currentY) > (w.y1 - w.y0) * 0.8) flush()
    if (!current.length) currentY = midY
    current.push(w)
  }
  flush()
  lines.sort((a, b) => a.y - b.y || a.x - b.x)
  return {
    page,
    width,
    height,
    lines,
    images: [],
    strokes: [],
    fills: [],
    charCount: lines.reduce((s, l) => s + l.text.length, 0),
  }
}

export async function convertPdfToDocx(
  input: Uint8Array | ArrayBuffer,
  options: ConvertOptions,
  onProgress?: (message: string) => void,
): Promise<ConvertResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  onProgress?.('Extracting text, styles and images...')
  const models = await extractPdf(bytes, onProgress)
  onProgress?.('Extracting embedded fonts...')
  let embeddedFonts: import('./types').EmbeddedFont[] = []
  try {
    embeddedFonts = await extractEmbeddedFonts(bytes)
  } catch {
    // font embedding is best-effort; text still converts with font names
  }

  // Strategy per page.
  const analyses = models.map((m) => analyzePage(m, { ocr: options.ocr, overrides: options.overrides }))
  const strategies: Record<number, PageStrategy> = {}
  analyses.forEach((a, i) => (strategies[i + 1] = a.strategy))

  // OCR pages: run tesseract and rebuild the page model from word boxes.
  const needsOcr = analyses.some((a) => a.strategy === 'ocr')
  const pdfjs = needsOcr || analyses.some((a) => a.strategy === 'visual') ? await loadPdfJs(bytes) : null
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
        if (analyses[i].strategy !== 'ocr') continue
        const model = models[i]
        const pageNo = model.page
        const pdfPage = await pdfjs!.getPage(pageNo)
        const viewport = pdfPage.getViewport({ scale: 2 })
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(viewport.width)
        canvas.height = Math.round(viewport.height)
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Canvas unavailable.')
        await pdfPage.render({ canvasContext: ctx, viewport }).promise
        onProgress?.(`OCR page ${pageNo}...`)
        const { data } = await worker.recognize(canvas, {}, { blocks: true })
        const words: { text: string; x0: number; y0: number; x1: number; y1: number }[] = []
        for (const block of data.blocks ?? []) {
          for (const para of block.paragraphs) {
            for (const line of para.lines) {
              for (const word of line.words) {
                if (!word.text.trim()) continue
                const { x0, y0, x1, y1 } = word.bbox
                words.push({ text: word.text, x0: x0 / 2, y0: y0 / 2, x1: x1 / 2, y1: y1 / 2 })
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
        if (ocrModel.charCount >= 40) {
          ocrModels.set(pageNo, ocrModel)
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
    if (analyses[i].strategy !== 'visual') continue
    const model = models[i]
    const blob = await renderPageToBlob(pdfjs!, model.page, 2, 'image/png')
    visualPages[model.page] = {
      png: new Uint8Array(await blob.arrayBuffer()),
      width: model.width,
      height: model.height,
    }
  }

  // Layout each page. OCR pages use the OCR-derived text model when available.
  const layouts: PageLayout[] = models.map((model, i) => {
    const analysis = analyses[i]
    const effective = ocrModels.get(model.page) ?? model
    const layout = layoutPage(effective)
    return { ...layout, analysis }
  })

  onProgress?.('Building DOCX...')
  const docx = await buildDocx(layouts, {
    pageBreak: options.pageBreak,
    strategies,
    visualPages,
    fonts: embeddedFonts,
  })

  const previews: DocxPreviewPage[] = layouts.map((layout) => {
    const strategy = strategies[layout.page.page]
    const visual = visualPages[layout.page.page]
    let html: string
    if (strategy === 'visual' || strategy === 'ocr') {
      const img = visual ? `data:image/png;base64,${bytesToBase64(visual.png)}` : ''
      const text =
        strategy === 'ocr' && ocrModels.has(layout.page.page)
          ? `<div style="position:absolute;left:36pt;top:36pt;right:36pt;font:10pt sans-serif;color:#111;">${layout.blocks
              .filter((b) => b.kind === 'paragraph')
              .map((b) => (b.kind === 'paragraph' ? b.spans.map((s) => s.text).join('') : ''))
              .map((t) => `<p style="margin:0 0 6pt 0;">${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`)
              .join('')}</div>`
          : ''
      html = `<div class="pipdf-preview-page" style="position:relative;width:${layout.page.width}pt;height:${layout.page.height}pt;background:#fff;overflow:hidden;">${
        img ? `<img src="${img}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:fill;" />` : ''
      }${text}</div>`
    } else {
      html = layoutToPreviewHtml(layout, {
        imageSrc: (image) => `data:image/png;base64,${bytesToBase64(image.png)}`,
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

  const notes = analyses
    .map((a, i) => ({ a, page: i + 1 }))
    .filter(({ a }) => a.strategy !== 'object')
    .map(({ a, page }) => `Page ${page}: ${a.strategy === 'ocr' ? 'OCR text layer' : 'page image'} (${a.reason})`)

  return { docx, previews, layouts, strategy: strategies, notes }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}
