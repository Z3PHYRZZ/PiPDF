import { readBytes, loadPdfJs } from './pdf'

export type TextLine = {
  page: number
  text: string
  /** font size in points, from the transform matrix */
  size: number
  /** baseline x/y in PDF user space, origin bottom-left */
  x: number
  y: number
  width: number
  bold: boolean
}

export type PageText = {
  page: number
  width: number
  height: number
  lines: TextLine[]
}

export type PdfText = {
  pages: PageText[]
  totalChars: number
  hasText: boolean
}

type Item = {
  str?: string
  transform?: number[]
  width?: number
  height?: number
  fontName?: string
}

/**
 * Groups a page's text items into visual lines by their baseline, keeping the
 * font size and horizontal extent. pdf.js hands back per-run items, so runs on
 * the same baseline have to be stitched back into lines before anything can
 * treat the page as text.
 */
export async function extractPdfText(file: File): Promise<PdfText> {
  const doc = await loadPdfJs(await readBytes(file))
  const pages: PageText[] = []
  let totalChars = 0

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const items = content.items as Item[]

    type Bucket = { y: number; size: number; items: { x: number; text: string; width: number; bold: boolean }[] }
    const buckets: Bucket[] = []

    for (const item of items) {
      if (typeof item.str !== 'string' || !item.str.trim() || !item.transform) continue
      const size = Math.hypot(item.transform[2], item.transform[3]) || item.height || 10
      const x = item.transform[4]
      const y = item.transform[5]
      // Same visual line when baselines are within half a line height.
      const bucket = buckets.find((b) => Math.abs(b.y - y) <= Math.max(1.5, size * 0.5))
      const bold = /bold|heavy|black/i.test(item.fontName ?? '')
      if (bucket) {
        bucket.items.push({ x, text: item.str, width: item.width ?? 0, bold })
        bucket.size = Math.max(bucket.size, size)
      } else {
        buckets.push({ y, size, items: [{ x, text: item.str, width: item.width ?? 0, bold }] })
      }
    }

    const lines: TextLine[] = buckets
      .sort((a, b) => b.y - a.y)
      .map((b) => {
        const sorted = b.items.sort((l, r) => l.x - r.x)
        const text = sorted
          .map((i) => i.text)
          .join('')
          .replace(/\s+/g, ' ')
          .trim()
        const x = sorted[0]?.x ?? 0
        const width = sorted.reduce((sum, i) => sum + i.width, 0)
        return {
          page: p,
          text,
          size: Number(b.size.toFixed(1)),
          x: Number(x.toFixed(1)),
          y: Number(b.y.toFixed(1)),
          width: Number(width.toFixed(1)),
          bold: sorted.every((i) => i.bold) && sorted.length > 0,
        }
      })
      .filter((l) => l.text.length > 0)

    totalChars += lines.reduce((sum, l) => sum + l.text.length, 0)
    pages.push({ page: p, width: viewport.width, height: viewport.height, lines })
  }

  return { pages, totalChars, hasText: totalChars > 40 }
}

/** Heuristic: a line that is short, big and not ending in punctuation is a heading. */
export function isHeading(line: TextLine, bodySize: number): boolean {
  if (line.size >= bodySize * 1.35) return true
  return line.size >= bodySize * 1.15 && line.text.length < 70 && !/[.,;:]$/.test(line.text)
}

/** Most common font size across the document, used as the body reference. */
export function bodyFontSize(text: PdfText): number {
  const counts = new Map<number, number>()
  for (const page of text.pages) {
    for (const line of page.lines) {
      counts.set(line.size, (counts.get(line.size) ?? 0) + line.text.length)
    }
  }
  let best = 10
  let bestCount = -1
  for (const [size, count] of counts) {
    if (count > bestCount) {
      bestCount = count
      best = size
    }
  }
  return best
}

/** Joins wrapped lines into paragraphs: a new paragraph starts on a gap, indent or heading. */
export function toParagraphs(lines: TextLine[], bodySize: number): string[][] {
  const paragraphs: string[][] = []
  let current: string[] = []
  let previous: TextLine | null = null

  for (const line of lines) {
    const heading = isHeading(line, bodySize)
    const gap = previous ? previous.y - line.y : 0
    const newParagraph =
      heading ||
      !previous ||
      gap > line.size * 1.9 ||
      (line.x > previous.x + 6 && previous.text.length < 60)

    if (newParagraph && current.length) {
      paragraphs.push(current)
      current = []
    }
    current.push(line.text)
    if (heading) {
      paragraphs.push(current)
      current = []
      previous = line
      continue
    }
    previous = line
  }
  if (current.length) paragraphs.push(current)
  return paragraphs
}
