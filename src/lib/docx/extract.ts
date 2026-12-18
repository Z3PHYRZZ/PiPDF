/**
 * PDF object extraction via mupdf-wasm.
 *
 * Produces a structured, style-complete model of each page: text lines broken
 * into spans (font, size, colour, bold, italic), embedded image blocks with
 * PNG bytes, and page geometry. No layout decisions are made here.
 */
import type { Font, Page, PDFPage, PDFObject } from 'mupdf'
import type { EmbeddedFont, FillRect, ImageBlock, PageModel, Rgb, Span, SpanStyle, StrokeSegment, TextLine } from './types'

const STEXT_OPTIONS = 'preserve-whitespace,preserve-spans,preserve-images'

/** Normalize a PDF font name like "BCDEEE+TimesNewRomanPS-BoldMT" to "Times New Roman". */
export function normalizeFontFamily(name: string): string {
  const rawBase = name.split('+').pop() ?? name
  let base = rawBase.split('-')[0]
  // Strip common PostScript / platform suffixes (e.g. "TimesNewRomanPSMT").
  if (base.length > 3 && /PSMT$/i.test(base)) base = base.slice(0, -4)
  if (rawBase.includes('-') && base.length > 3 && /PS$/i.test(base)) base = base.slice(0, -2)
  if (base.length < 2) base = rawBase.split('-')[0]
  const family = base
  // Split CamelCase font names without breaking acronyms poorly.
  const spaced = family
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim()
  const known: Record<string, string> = {
    'Times New Roman': 'Times New Roman',
    TimesNewRoman: 'Times New Roman',
    Times: 'Times New Roman',
    Helvetica: 'Arial',
    ArialMT: 'Arial',
    Arial: 'Arial',
    Calibri: 'Calibri',
    Cambria: 'Cambria',
    Georgia: 'Georgia',
    Verdana: 'Verdana',
    Tahoma: 'Tahoma',
    Courier: 'Courier New',
    CourierNew: 'Courier New',
    Symbol: 'Symbol',
    Wingdings: 'Wingdings',
    Garamond: 'Garamond',
    Consolas: 'Consolas',
    SegoeUI: 'Segoe UI',
    LiberationSans: 'Liberation Sans',
    LiberationSerif: 'Liberation Serif',
  }
  const compact = spaced.replace(/ /g, '')
  if (known[spaced]) return known[spaced]
  if (known[compact]) return known[compact]
  return spaced || base
}

/** Resolve a possibly indirect PDFObject value. */
function resolveObj(obj: PDFObject | null | undefined): PDFObject | null {
  if (!obj) return null
  try {
    if (obj.isNull?.()) return null
    if (obj.isIndirect?.()) {
      const r = obj.resolve()
      return r && !r.isNull?.() ? r : null
    }
    return obj
  } catch {
    return null
  }
}

/** Extract embedded font programs from a page's resources. */
export function extractPageFonts(page: PDFPage, found?: Map<string, EmbeddedFont>): EmbeddedFont[] {
  const out: EmbeddedFont[] = []
  try {
    const res = page.getObject().getInheritable('Resources')
    const fonts = resolveObj(res?.get('Font'))
    if (!fonts || !fonts.isDictionary?.()) return out
    fonts.forEach((rawFont) => {
      try {
        const font = resolveObj(rawFont)
        if (!font || !font.isDictionary?.()) return
        const baseFont = resolveObj(font.get('BaseFont'))?.asName?.() ?? resolveObj(font.get('Name'))?.asName?.() ?? ''
        const isBold = /bold|heavy|black|semibold|demibold/i.test(baseFont)
        const isItalic = /italic|oblique/i.test(baseFont)
        const family = normalizeFontFamily(baseFont)

        // Type0 fonts keep descriptors on descendant CIDFonts.
        const descendants = resolveObj(font.get('DescendantFonts'))
        const containers: PDFObject[] = [font]
        if (descendants && descendants.isArray?.()) {
          const first = resolveObj(descendants.get(0))
          if (first) containers.push(first)
        }
        let data: Uint8Array | null = null
        for (const c of containers) {
          const fd = resolveObj(c.get('FontDescriptor'))
          if (!fd || !fd.isDictionary?.()) continue
          for (const key of ['FontFile2', 'FontFile3', 'FontFile']) {
            const rawStream = fd.get(key)
            if (!rawStream || rawStream.isNull?.()) continue
            // FontFile3 subtypes: Type1C / CIDFontType0C (CFF) are unsupported by Word font embedding.
            if (key === 'FontFile3') {
              const subtype = resolveObj(rawStream.get('Subtype'))?.asName?.() ?? ''
              if (/Type1C|CIDFontType0C/i.test(subtype)) continue
            }
            const bytes = new Uint8Array(rawStream.readStream().asUint8Array())
            if (bytes.length > 64) {
              data = bytes
              break
            }
          }
          if (data) break
        }
        if (!data) return
        // Skip fonts that are not TTF/OTF containers.
        const magic = Array.from(data.slice(0, 4))
        const okMagic =
          (magic[0] === 0 && magic[1] === 1 && magic[2] === 0 && magic[3] === 0) ||
          (magic[0] === 0x4f && magic[1] === 0x54 && magic[2] === 0x54 && magic[3] === 0x4f) ||
          (magic[0] === 0x74 && magic[1] === 0x72 && magic[2] === 0x75 && magic[3] === 0x65)
        if (!okMagic) return
        const key = `${family}|${isBold}|${isItalic}`
        const existing = found?.get(key)
        if (!existing) {
          const rec: EmbeddedFont = { name: family, data, bold: isBold, italic: isItalic }
          found?.set(key, rec)
          out.push(rec)
        } else if (data.length > existing.data.length) {
          existing.data = data
        }
      } catch {
        // ignore one bad font entry
      }
    })
  } catch {
    // ignore pages without readable resources
  }
  return out
}

let mupdfModule: typeof import('mupdf') | null = null

/** Collect straight horizontal/vertical stroke segments and rectangle fills from the page content. */
function extractStrokesAndFills(
  page: Page,
  width: number,
  height: number,
): { strokes: StrokeSegment[]; fills: FillRect[]; glyphPaths: number } {
  void width
  const mupdf = mupdfModule
  if (!mupdf) return { strokes: [], fills: [], glyphPaths: 0 }
  const strokes: StrokeSegment[] = []
  const fills: FillRect[] = []
  let glyphPaths = 0
  try {
    // Identity matrix keeps device callbacks in PDF user space (origin bottom-left).
    // The structured-text walker uses the same space, so both stay consistent.
    const dev = new mupdf.Device({
      strokePath(
        path: InstanceType<typeof mupdf.Path>,
        stroke: InstanceType<typeof mupdf.StrokeState>,
        ctm: [number, number, number, number, number, number],
        _cs: unknown,
        color: number[],
      ) {
        const lineWidth = stroke.getLineWidth()
        const strokeColor = toRgb(color)
        const m = ctm
        let cx = 0
        let cy = 0
        let started = false
        path.walk({
          moveTo(x: number, y: number) {
            cx = x * m[0] + y * m[2] + m[4]
            cy = x * m[1] + y * m[3] + m[5]
            started = true
          },
          lineTo(x: number, y: number) {
            if (!started) return
            const px = x * m[0] + y * m[2] + m[4]
            const py = x * m[1] + y * m[3] + m[5]
            if (Math.abs(cy - py) <= 1.0 && Math.abs(cx - px) >= 1.5) {
              strokes.push({
                dir: 'h',
                pos: Number(((cy + py) / 2).toFixed(2)),
                start: Number(Math.min(cx, px).toFixed(2)),
                end: Number(Math.max(cx, px).toFixed(2)),
                width: Number(lineWidth.toFixed(2)),
                color: strokeColor,
              })
            } else if (Math.abs(cx - px) <= 1.0 && Math.abs(cy - py) >= 1.5) {
              strokes.push({
                dir: 'v',
                pos: Number(((cx + px) / 2).toFixed(2)),
                start: Number(Math.min(cy, py).toFixed(2)),
                end: Number(Math.max(cy, py).toFixed(2)),
                width: Number(lineWidth.toFixed(2)),
                color: strokeColor,
              })
            }
            cx = px
            cy = py
          },
        })
      },
      fillPath(
        path: InstanceType<typeof mupdf.Path>,
        _eo: boolean,
        ctm: [number, number, number, number, number, number],
        _cs: unknown,
        color: number[],
      ) {
        const m = ctm
        const pts: [number, number][] = []
        path.walk({
          moveTo(x: number, y: number) {
            pts.push([x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]])
          },
          lineTo(x: number, y: number) {
            pts.push([x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]])
          },
        })
        glyphPaths += pts.length >= 4 ? 1 : 0
        if (pts.length < 4) return
        const xs = pts.map((p) => p[0])
        const ys = pts.map((p) => p[1])
        const x0 = Math.min(...xs)
        const x1 = Math.max(...xs)
        const y0 = Math.min(...ys)
        const y1 = Math.max(...ys)
        const w = x1 - x0
        const h = y1 - y0
        if (w < 2 || h < 2) return
        const fillColor = toRgb(color)
        if (fillColor[0] > 0.98 && fillColor[1] > 0.98 && fillColor[2] > 0.98) return
        // Coordinates already include the page CTM (top-left origin).
        fills.push({
          x: Number(x0.toFixed(2)),
          y: Number(y0.toFixed(2)),
          width: Number(w.toFixed(2)),
          height: Number(h.toFixed(2)),
          color: fillColor,
        })
      },
      fillText() {},
      clipPath() {},
      clipStrokePath() {},
      fillShade() {},
    })
    page.run(dev, mupdf.Matrix.identity)
  } catch {
    // ignore vector extraction failures; text extraction still proceeds
  }
  return { strokes, fills, glyphPaths }
}

function toRgb(color: unknown): Rgb {
  // mupdf reports colour in the page's colour space: gray (1), rgb (3) or cmyk (4).
  const arr = Array.isArray(color) ? (color as number[]) : [0, 0, 0]
  if (arr.length === 1) return [arr[0], arr[0], arr[0]]
  if (arr.length >= 4) {
    const k = arr[3]
    return [(1 - arr[0]) * (1 - k), (1 - arr[1]) * (1 - k), (1 - arr[2]) * (1 - k)]
  }
  if (arr.length === 3) return [arr[0], arr[1], arr[2]]
  return [0, 0, 0]
}

function styleOf(font: Font, size: number, color: Rgb): SpanStyle {
  const rawName = font.getName()
  const name = normalizeFontFamily(rawName)
  return {
    font: name,
    size: Number(size.toFixed(2)),
    color,
    bold: font.isBold() || /bold|heavy|black|semibold|demibold/i.test(rawName),
    italic: font.isItalic() || /italic|oblique/i.test(rawName),
    serif: font.isSerif(),
  }
}

type CharRec = {
  c: string
  x: number
  right: number
  top: number
  bottom: number
  baseline: number
  style: SpanStyle
}

function buildSpans(chars: CharRec[]): { spans: Span[]; text: string } {
  const spans: Span[] = []
  let full = ''
  for (const ch of chars) {
    full += ch.c
    const last = spans[spans.length - 1]
    const same =
      last &&
      last.font === ch.style.font &&
      Math.abs(last.size - ch.style.size) < 0.05 &&
      last.bold === ch.style.bold &&
      last.italic === ch.style.italic &&
      Math.abs(last.color[0] - ch.style.color[0]) < 0.01 &&
      Math.abs(last.color[1] - ch.style.color[1]) < 0.01 &&
      Math.abs(last.color[2] - ch.style.color[2]) < 0.01
    if (same) {
      last.text += ch.c
      last.width = ch.right - last.x
    } else {
      spans.push({ ...ch.style, text: ch.c, x: ch.x, width: Math.max(0, ch.right - ch.x) })
    }
  }
  return { spans, text: spans.map((s) => s.text).join('').replace(/\s+/g, ' ').trim() }
}

function lineFromChars(chars: CharRec[]): TextLine | null {
  if (!chars.length) return null
  const { spans, text } = buildSpans(chars)
  if (!text) return null
  const x = Math.min(...chars.map((c) => c.x))
  const right = Math.max(...chars.map((c) => c.right))
  const top = Math.min(...chars.map((c) => c.top))
  const bottom = Math.max(...chars.map((c) => c.bottom))
  // Dominant size = the size carrying the most characters.
  const sizeCounts = new Map<number, number>()
  for (const c of chars) sizeCounts.set(c.style.size, (sizeCounts.get(c.style.size) ?? 0) + c.c.length)
  let size = 10
  let best = -1
  for (const [s, n] of sizeCounts) {
    if (n > best) {
      best = n
      size = s
    }
  }
  return {
    spans,
    x: Number(x.toFixed(2)),
    y: Number(top.toFixed(2)),
    width: Number((right - x).toFixed(2)),
    height: Number((bottom - top).toFixed(2)),
    size,
    baseline: Number(chars[0].baseline.toFixed(2)),
    // Spans keep their surrounding spaces so adjacent fragments merge cleanly.
    text: spans.map((s) => s.text).join('').trim(),
  }
}

/** Extract a single page's text lines and images via the structured-text walker. */
export function extractPageModel(page: Page, pageNumber: number, fontStore?: Map<string, EmbeddedFont>): PageModel {
  const bounds = page.getBounds()
  const width = Number((bounds[2] - bounds[0]).toFixed(2))
  const height = Number((bounds[3] - bounds[1]).toFixed(2))

  const lines: TextLine[] = []
  const images: ImageBlock[] = []
  let current: CharRec[] = []

  const flush = () => {
    const line = lineFromChars(current)
    if (line) lines.push(line)
    current = []
  }

  const st = page.toStructuredText(STEXT_OPTIONS)
  st.walk({
    beginLine() {
      current = []
    },
    onChar(c, origin, font, size, quad, color) {
      const xs = [quad[0], quad[2], quad[4], quad[6]]
      const ys = [quad[1], quad[3], quad[5], quad[7]]
      const left = Math.min(...xs)
      const right = Math.max(...xs)
      const top = Math.min(...ys)
      const bottom = Math.max(...ys)
      const style = styleOf(font, size, toRgb(color))
      if (!c.trim()) {
        // Keep the space glyph, including a leading one: it is the only signal
        // that separates two adjacent spans on the same visual line.
        current.push({ c: ' ', x: left, right: Math.max(right, left + 0.1), top, bottom, baseline: origin[1], style })
        return
      }
      current.push({ c, x: left, right, top, bottom, baseline: origin[1], style })
    },
    endLine() {
      flush()
    },
    endTextBlock() {
      flush()
    },
    onImageBlock(bbox, _transform, image) {
      if (image.getImageMask()) return
      const w = bbox[2] - bbox[0]
      const h = bbox[3] - bbox[1]
      if (w < 4 || h < 4) return
      const pxW = image.getWidth()
      const pxH = image.getHeight()
      if (pxW < 8 || pxH < 8) return
      let png: Uint8Array
      try {
        png = new Uint8Array(image.toPixmap().asPNG())
      } catch {
        return
      }
      images.push({
        x: Number(bbox[0].toFixed(2)),
        y: Number(bbox[1].toFixed(2)),
        width: Number(w.toFixed(2)),
        height: Number(h.toFixed(2)),
        png,
        pxWidth: pxW,
        pxHeight: pxH,
      })
    },
  })
  flush()

  // mupdf's walker starts a new line per font change, so a single visual line
  // with mixed styles arrives as several fragments on the same baseline.
  const merged = mergeBaselineFragments(lines)
  merged.sort((a, b) => a.y - b.y || a.x - b.x)
  const charCount = merged.reduce((sum, l) => sum + l.text.length, 0)
  const { strokes, fills, glyphPaths } = extractStrokesAndFills(page, width, height)
  // Extract embedded font programs when a document-level store is supplied.
  const pdfPage = page as PDFPage
  if (fontStore && typeof pdfPage.getObject === 'function') {
    extractPageFonts(pdfPage, fontStore)
  }
  return { page: pageNumber, width, height, lines: merged, images, strokes, fills, glyphPaths, charCount }
}

/** Merges line fragments that share a baseline and are horizontally adjacent. */
function mergeBaselineFragments(lines: TextLine[]): TextLine[] {
  const sorted = [...lines].sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  const out: TextLine[] = []
  for (const line of sorted) {
    const prev = out[out.length - 1]
    const sameBaseline = prev && Math.abs(prev.baseline - line.baseline) <= Math.max(1.5, Math.max(prev.size, line.size) * 0.35)
    const gap = prev ? line.x - (prev.x + prev.width) : Infinity
    if (prev && sameBaseline && gap <= Math.max(prev.size, line.size) * 1.5) {
      const lastSpan = prev.spans[prev.spans.length - 1]
      const firstSpan = line.spans[0]
      const needsSpace =
        lastSpan &&
        firstSpan &&
        !/\s$/.test(lastSpan.text) &&
        !/^\s/.test(firstSpan.text) &&
        gap > Math.max(1, lastSpan.size * 0.15)
      if (lastSpan && firstSpan && needsSpace) {
        prev.spans.push({ ...lastSpan, text: ' ', width: gap })
      }
      prev.spans.push(...line.spans)
      prev.text = prev.spans.map((s) => s.text).join('').replace(/\s+/g, ' ').trim()
      const right = Math.max(prev.x + prev.width, line.x + line.width)
      const bottom = Math.max(prev.y + prev.height, line.y + line.height)
      prev.width = Number((right - prev.x).toFixed(2))
      prev.height = Number((bottom - prev.y).toFixed(2))
      continue
    }
    out.push({ ...line, spans: [...line.spans] })
  }
  return out
}

/** Extract every page of a PDF. Throws on password-protected input. */
export async function extractPdf(
  bytes: Uint8Array | ArrayBuffer,
  onProgress?: (message: string) => void,
): Promise<PageModel[]> {
  // Dynamic import keeps the ~10 MB mupdf chunk out of the initial payload.
  const mupdf = await import('mupdf')
  mupdfModule = mupdf
  const doc = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf')
  if (doc.needsPassword()) throw new Error('This PDF is password protected. Unlock it first.')
  const pages: PageModel[] = []
  const count = doc.countPages()
  for (let i = 0; i < count; i++) {
    onProgress?.(`Analysing page ${i + 1} / ${count}`)
    const page = doc.loadPage(i) as PDFPage
    pages.push(extractPageModel(page, i + 1))
  }
  return pages
}

/** Extract all unique embedded font programs from the PDF. */
export async function extractEmbeddedFonts(bytes: Uint8Array | ArrayBuffer): Promise<EmbeddedFont[]> {
  const mupdf = await import('mupdf')
  mupdfModule = mupdf
  const doc = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf')
  if (doc.needsPassword()) throw new Error('This PDF is password protected. Unlock it first.')
  const found = new Map<string, EmbeddedFont>()
  const count = doc.countPages()
  for (let i = 0; i < count; i++) {
    try {
      extractPageFonts(doc.loadPage(i) as PDFPage, found)
    } catch {
      // page-level font extraction failure is non-fatal
    }
  }
  return [...found.values()]
}
