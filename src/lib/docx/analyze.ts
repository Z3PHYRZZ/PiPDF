/**
 * Per-page conversion strategy selection.
 *
 * A page is reconstructed as editable objects when it has a real text layer.
 * Pages with no extractable text fall back to OCR (when enabled) or to a
 * high-resolution page image. The strategy is decided per page, not per file.
 *
 * Routing is based on coverage, not absolute character counts:
 * - Short real text (a note, a heading page) stays editable; it is never
 *   discarded for OCR guesses or a picture just for being short.
 * - A page dominated by an image whose text is only a caption is a scan:
 *   it goes to OCR/visual and is flagged for review however long the
 *   caption is.
 * - Blank pages stay blank editable pages.
 * - Text drawn as vector outlines goes to OCR/visual only when there is no
 *   real text to lose; mixed pages keep their real text editable and are
 *   flagged, because OCR would replace exact text with guesses.
 */
import type { PageAnalysis, PageModel, PageStrategy } from './types'

export type AnalyzeOptions = {
  /** Allow OCR for scanned pages (strategy 'ocr' instead of 'visual'). */
  ocr: boolean
  /** Force a strategy for specific pages, keyed by 1-based page number. */
  overrides?: Record<number, PageStrategy>
}

export function analyzePage(model: PageModel, options: AnalyzeOptions): PageAnalysis {
  const natural = analyzeNatural(model, options)
  const override = options.overrides?.[model.page]
  if (!override || override === natural.strategy) return natural
  // A manual override that changes the strategy is a degradation risk, not
  // a clean success: forcing OCR on a text page discards the exact text
  // layer, forcing editable on a scan keeps an unrecognised image, and so
  // on. Flag it with what the automatic choice would have been.
  const warning =
    override === 'ocr' && natural.strategy === 'object'
      ? 'OCR was forced on a page with a real text layer: recognised text replaces the exact text layer.'
      : override === 'object' && natural.strategy !== 'object'
        ? 'Editable reconstruction was forced on a page that looks scanned/outlined: text inside the image will not be recognised.'
        : override === 'visual' && natural.strategy === 'object'
          ? 'Page image was forced: this page will not be editable.'
          : `Strategy manually set to ${override} (automatic choice: ${natural.strategy}).`
  return { ...natural, strategy: override, review: true, reason: `${warning} ${natural.reason}` }
}

function analyzeNatural(model: PageModel, options: AnalyzeOptions): PageAnalysis {
  const area = Math.max(1, model.width * model.height)
  const imageArea = model.images.reduce((sum, img) => sum + img.width * img.height, 0) / area
  const largestImageArea = model.images.reduce((mx, img) => Math.max(mx, (img.width * img.height) / area), 0)
  const imageCount = model.images.length
  const charCount = model.charCount
  // Meaningful text: what the lines actually contain, when lines exist.
  const lineChars = model.lines.reduce((sum, l) => sum + l.text.trim().length, 0)
  const textChars = model.lines.length ? lineChars : charCount
  const textCoverage = Math.min(
    1,
    model.lines.reduce((sum, l) => sum + Math.min(l.width, model.width) * l.height, 0) / area,
  )
  const glyphPaths = model.glyphPaths ?? 0
  // Outlined glyphs show up as many small filled paths; chart bars and
  // table shading are large fills. Only small fills count as outline text.
  const smallFills = model.fills.filter((f) => f.width <= 40 && f.height <= 40 && f.height >= 3).length
  const largeFillArea =
    model.fills.filter((f) => f.width > 40 || f.height > 40).reduce((sum, f) => sum + f.width * f.height, 0) / area

  // Complexity: how many layout features may break a naive paragraph flow.
  let complexity = 0
  if (imageCount > 0) complexity += Math.min(2, imageCount * 0.5)
  if (imageArea > 0.4) complexity += 1.5
  const maxSpans = model.lines.reduce((mx, l) => Math.max(mx, l.spans.length), 0)
  if (maxSpans >= 4) complexity += 1
  if (model.lines.length < 3 && imageCount > 0) complexity += 1

  const base = { charCount, imageArea, imageCount, columnCount: 1, complexity, textCoverage }

  const imageDominated = largestImageArea >= 0.5 || imageArea >= 0.6
  // Caption-like text: too little, too few lines, or covering too little of
  // the page to be the page's body text.
  const captionOnly = textChars < 200 || model.lines.length <= 3 || textCoverage < 0.03
  const outlineEvidence =
    glyphPaths >= 30 && (smallFills >= 20 || (textChars < 20 && glyphPaths >= 60))

  // Blank page: no text, no image, no outline/vector content. Keep it as an
  // empty editable page instead of OCR-ing or picturing nothing.
  if (textChars === 0 && imageCount === 0 && glyphPaths < 10 && model.fills.length < 10 && model.strokes.length < 10) {
    return {
      ...base,
      strategy: 'object',
      review: false,
      reason: 'Blank page: kept as an empty editable page.',
      complexity: 0,
    }
  }

  // Vector-outline text with essentially no real text layer to lose.
  if (outlineEvidence && textChars < 20 && !imageDominated) {
    return {
      ...base,
      strategy: options.ocr ? 'ocr' : 'visual',
      vectorText: true,
      review: true,
      reason: options.ocr
        ? 'Text appears drawn as vector outlines (no text layer). OCR will try to recognise the page.'
        : 'Text appears drawn as vector outlines (no text layer). Kept as a page image (not editable).',
      complexity: complexity + 1,
    }
  }

  // Image-dominated page. With only caption text this is a scan whose body
  // lives in the image: OCR/visual, flagged, however long the caption is.
  // With substantial text coverage it has a real text layer (or a photo
  // with an article around it): keep it editable, but flag it, because the
  // image may also contain text that will not be recognised.
  if (imageDominated) {
    if (captionOnly) {
      return {
        ...base,
        strategy: options.ocr ? 'ocr' : 'visual',
        review: true,
        reason: options.ocr
          ? textChars > 0
            ? 'Page is mostly a scanned image with only caption text: OCR will recognise the scanned body.'
            : 'No text layer: scanned or image-only page. OCR will recognise the text.'
          : textChars > 0
            ? 'Page is mostly a scanned image with only caption text. Kept as a page image (not editable).'
            : 'No text layer: scanned or image-only page. Kept as a page image (not editable).',
      }
    }
    return {
      ...base,
      strategy: 'object',
      review: true,
      reason:
        'Page is mostly image but has a substantial text layer: kept editable. Check for duplicated or unrecognised text inside the image.',
    }
  }

  // No text at all, but a sizeable image: a scan/photo page. OCR when
  // enabled (convert falls back to a page image if OCR finds nothing),
  // otherwise a page image. A small image alone (logo, figure) is kept as
  // an editable image block instead.
  if (textChars === 0 && imageCount > 0) {
    if (imageArea >= 0.25) {
      return {
        ...base,
        strategy: options.ocr ? 'ocr' : 'visual',
        review: true,
        reason: options.ocr
          ? 'No text layer: scanned or image-only page. OCR will recognise the text.'
          : 'No text layer: scanned or image-only page. Kept as a page image (not editable).',
      }
    }
    return {
      ...base,
      strategy: 'object',
      review: false,
      reason: 'Image-only page: kept as an editable image.',
    }
  }

  // No text and no image, but vector content: a diagram/chart, or outlined
  // text below the OCR threshold. Keep it as a page image so the drawing
  // is not silently dropped; OCR cannot reproduce a diagram.
  if (textChars === 0 && imageCount === 0) {
    return {
      ...base,
      strategy: 'visual',
      vectorText: glyphPaths >= 10 || undefined,
      review: true,
      reason: 'Page contains vector graphics but no text layer. Kept as a page image (not editable).',
    }
  }

  // Real text present. It stays editable however short it is. Degradations
  // are flagged for review rather than silently accepted:
  // - outline evidence alongside real text (some text may be outlines and
  //   will not be editable; OCR would discard the exact text layer)
  // - a large image that may contain unrecognised text
  // - large vector graphics (charts) that object reconstruction drops
  const notes: string[] = []
  let vectorText: boolean | undefined
  // Many small filled paths alongside real text: some of the page's text
  // is likely outlined (e.g. an outlined heading over a real body).
  if (glyphPaths >= 60 && smallFills >= 40 && smallFills >= glyphPaths * 0.5) {
    vectorText = true
    notes.push(
      'Some text may be drawn as vector outlines and will not be editable; the real text layer was kept instead of OCR.',
    )
  }
  if (!vectorText && glyphPaths >= 60 && glyphPaths > textChars) {
    // Many filled paths but the small-fill evidence is missing (e.g. white
    // fills are not recorded): still flag rather than silently succeed.
    notes.push('Page contains many vector paths (outlined text or graphics) that may not be reproduced as editable objects.')
  }
  if (imageArea >= 0.25 && textChars < 200) {
    notes.push('A large image may contain text that was not recognised; check it against the original.')
  }
  if (largeFillArea >= 0.15 && textChars < 300) {
    notes.push('Page contains large vector graphics (e.g. a chart) that are not reproduced as editable objects.')
  }
  const review = notes.length > 0 || complexity >= 3.5
  return {
    ...base,
    strategy: 'object',
    vectorText,
    review,
    reason: notes.length
      ? notes.join(' ')
      : complexity >= 3.5
        ? 'Complex layout: review the reconstruction carefully.'
        : 'Editable text reconstruction.',
  }
}
