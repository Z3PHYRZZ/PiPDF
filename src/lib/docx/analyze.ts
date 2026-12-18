/**
 * Per-page conversion strategy selection.
 *
 * A page is reconstructed as editable objects when it has a real text layer.
 * Pages with no extractable text fall back to OCR (when enabled) or to a
 * high-resolution page image. The strategy is decided per page, not per file.
 */
import type { PageAnalysis, PageModel, PageStrategy } from './types'

export type AnalyzeOptions = {
  /** Allow OCR for scanned pages (strategy 'ocr' instead of 'visual'). */
  ocr: boolean
  /** Force a strategy for specific pages, keyed by 1-based page number. */
  overrides?: Record<number, PageStrategy>
}

export function analyzePage(model: PageModel, options: AnalyzeOptions): PageAnalysis {
  const area = model.width * model.height
  const imageArea = model.images.reduce((sum, img) => sum + img.width * img.height, 0) / Math.max(1, area)
  const imageCount = model.images.length
  const charCount = model.charCount

  // Complexity: how many layout features may break a naive paragraph flow.
  let complexity = 0
  if (imageCount > 0) complexity += Math.min(2, imageCount * 0.5)
  if (imageArea > 0.4) complexity += 1.5
  const maxSpans = model.lines.reduce((mx, l) => Math.max(mx, l.spans.length), 0)
  if (maxSpans >= 4) complexity += 1
  // Line-count density: a near-empty page with an image is likely a scan.
  if (model.lines.length < 3 && imageCount > 0) complexity += 1

  const override = options.overrides?.[model.page]
  if (override) {
    return {
      strategy: override,
      review: false,
      reason: 'Manually selected.',
      charCount,
      imageArea,
      imageCount,
      columnCount: 1,
      complexity,
    }
  }

  const noText = charCount < 40
  const imageDominated = imageCount > 0 && imageArea > 0.6
  // Text drawn as vector outlines: many small filled paths but almost no text layer.
  const glyphPaths = model.glyphPaths ?? 0
  const vectorText = glyphPaths >= 30 && charCount < glyphPaths * 0.5 && charCount < 120
  if (vectorText) {
    return {
      strategy: options.ocr ? 'ocr' : 'visual',
      vectorText: true,
      review: true,
      reason: options.ocr
        ? 'Text appears drawn as vector outlines (no text layer). OCR will try to recognise the page.'
        : 'Text appears drawn as vector outlines (no text layer). Kept as a page image (not editable).',
      charCount,
      imageArea,
      imageCount,
      columnCount: 1,
      complexity: complexity + 1,
    }
  }
  if (noText && imageDominated) {
    if (options.ocr) {
      return {
        strategy: 'ocr',
        review: true,
        reason: 'No text layer: scanned or image-only page. OCR will recognise the text.',
        charCount,
        imageArea,
        imageCount,
        columnCount: 1,
        complexity,
      }
    }
    return {
      strategy: 'visual',
      review: true,
      reason: 'No text layer: scanned or image-only page. Kept as a page image (not editable).',
      charCount,
      imageArea,
      imageCount,
      columnCount: 1,
      complexity,
    }
  }
  if (noText) {
    return {
      strategy: options.ocr ? 'ocr' : 'visual',
      review: true,
      reason: options.ocr
        ? 'Very little text: OCR will try to recognise the page.'
        : 'Very little text: kept as a page image (not editable).',
      charCount,
      imageArea,
      imageCount,
      columnCount: 1,
      complexity,
    }
  }
  return {
    strategy: 'object',
    review: complexity >= 3.5,
    reason: complexity >= 3.5 ? 'Complex layout: review the reconstruction carefully.' : 'Editable text reconstruction.',
    charCount,
    imageArea,
    imageCount,
    columnCount: 1,
    complexity,
  }
}
