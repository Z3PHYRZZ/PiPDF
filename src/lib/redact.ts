/**
 * True redaction via mupdf-wasm.
 *
 * A "redaction" that paints a black box over text is not a redaction: the text
 * stays in the content stream and comes straight back out with copy/paste or a
 * text extractor. This module removes the glyphs from the content stream, then
 * proves the removal by re-extracting text from the output and refusing to hand
 * back a file that still contains a target term.
 *
 * mupdf's `search` accepts only a literal string and is case-sensitive, so
 * pattern matching happens in JS (regex against the page text) and mupdf is
 * asked to locate each concrete match.
 */

export type RedactOptions = {
  /** Literal terms or /regex/flags patterns */
  patterns: string[]
  /** Draw a black box where content was removed */
  blackBoxes: boolean
}

export type RedactReport = {
  bytes: Uint8Array
  /** Pattern -> number of located occurrences before redaction */
  found: Record<string, number>
  /** Patterns still present in the output text. Empty, or nothing is returned. */
  remaining: string[]
  pagesTouched: number
  /** Non-whitespace characters left in the output, for a sanity check */
  keptChars: number
}

type Quad = [number, number, number, number, number, number, number, number]

type Matcher = { source: string; regex: RegExp }

/** A `/…/flags` entry is a regex; anything else is a literal term, matched case-insensitively. */
function toMatcher(pattern: string): Matcher {
  const asRegex = pattern.match(/^\/(.+)\/([a-z]*)$/)
  if (asRegex) return { source: pattern, regex: new RegExp(asRegex[1], asRegex[2] || 'g') }
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return { source: pattern, regex: new RegExp(escaped, 'gi') }
}

/** Unique, non-empty matches for a pattern in a block of text. */
function occurrences(matcher: Matcher, text: string): string[] {
  const { regex } = matcher
  regex.lastIndex = 0
  const seen = new Set<string>()
  for (const match of text.matchAll(new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g'))) {
    const value = match[0]?.trim()
    if (value) seen.add(value)
  }
  return [...seen]
}

export async function redactPdf(
  input: Uint8Array,
  options: RedactOptions,
  onProgress?: (message: string) => void,
): Promise<RedactReport> {
  const patterns = options.patterns.map((p) => p.trim()).filter(Boolean)
  if (!patterns.length) throw new Error('Add at least one term to redact.')

  let mupdf: typeof import('mupdf')
  try {
    mupdf = await import('mupdf')
  } catch (e) {
    throw new Error(`mupdf failed to load: ${(e as Error).message}`)
  }

  onProgress?.('Opening document...')
  const doc = mupdf.Document.openDocument(new Uint8Array(input), 'application/pdf')
  if (doc.needsPassword()) throw new Error('This PDF is password protected. Unlock it first.')

  const matchers = patterns.map(toMatcher)
  const found: Record<string, number> = {}
  for (const m of matchers) found[m.source] = 0
  let pagesTouched = 0
  const pageCount = doc.countPages()

  for (let i = 0; i < pageCount; i++) {
    onProgress?.(`Page ${i + 1} / ${pageCount}`)
    // SAFETY: mupdf types loadPage as PDFPage | Page to cover reflowable
    // formats. We opened with the 'application/pdf' magic, so the runtime object
    // always exposes the PDFPage surface (search, createAnnotation,
    // applyRedactions, toStructuredText).
    const page = doc.loadPage(i) as import('mupdf').PDFPage
    const pageText = page.toStructuredText('preserve-whitespace').asText()
    let touched = false

    for (const matcher of matchers) {
      for (const needle of occurrences(matcher, pageText)) {
        // mupdf only takes a literal string; each concrete match is looked up
        // to get its quads.
        const matches: Quad[][] = page.search(needle, {})
        for (const match of matches) {
          // A match is an array of quads, one per text line it covers. A quad is
          // [ulx, uly, urx, ury, llx, lly, lrx, lry] with a top-left origin.
          for (const quad of match as Quad[]) {
            const xs = [quad[0], quad[2], quad[4], quad[6]]
            const ys = [quad[1], quad[3], quad[5], quad[7]]
            const annot = page.createAnnotation('Redact')
            annot.setRect([
              Math.min(...xs) - 1,
              Math.min(...ys) - 1,
              Math.max(...xs) + 1,
              Math.max(...ys) + 1,
            ])
            annot.update()
            found[matcher.source] += 1
            touched = true
          }
        }
      }
    }

    if (touched) {
      // black_boxes, image_method (remove), line_art_method (remove if touched),
      // text_method (remove).
      page.applyRedactions(options.blackBoxes, 1, 2, 0)
      pagesTouched += 1
    }
  }

  const total = Object.values(found).reduce((sum, n) => sum + n, 0)
  if (total === 0) throw new Error('None of those terms were found in the PDF text.')

  onProgress?.('Saving...')
  // SAFETY: saveToBuffer is on PDFDocument; asPDF() is non-null because we
  // opened with the PDF magic.
  const pdfDoc = doc.asPDF()
  if (!pdfDoc) throw new Error('Not a PDF document.')
  const bytes = new Uint8Array(pdfDoc.saveToBuffer('compress').asUint8Array())

  // Proof of work: re-open the output and confirm every pattern is gone.
  onProgress?.('Verifying...')
  const check = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf')
  let allText = ''
  for (let i = 0; i < check.countPages(); i++) {
    const checkPage = check.loadPage(i) as import('mupdf').PDFPage
    allText += checkPage.toStructuredText('preserve-whitespace').asText()
  }
  const remaining: string[] = []
  for (const matcher of matchers) {
    if (occurrences(matcher, allText).length > 0) remaining.push(matcher.source)
  }

  if (remaining.length) {
    throw new Error(
      `Redaction did not remove: ${remaining.join(', ')}. The text may be inside an image (run OCR first) or drawn as vector outlines. Nothing was downloaded.`,
    )
  }

  return {
    bytes,
    found,
    remaining,
    pagesTouched,
    keptChars: allText.replace(/\s+/g, '').length,
  }
}
