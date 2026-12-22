import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { parseRanges } from './pdf'

async function makePdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let i = 1; i <= pages; i++) {
    const p = doc.addPage([200, 100])
    p.drawText(`Page ${i}`, { x: 20, y: 50, size: 14, font })
  }
  return await doc.save()
}

async function pageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes)
  return doc.getPageCount()
}

describe('reorder keeps every page', () => {
  it('output has the same page count as the input', async () => {
    // Mirrors the worker: copyPages(src, order) must include ALL pages.
    const src = await PDFDocument.load(await makePdf(5))
    const order = [5, 4, 3, 2, 1]
    const out = await PDFDocument.create()
    const copied = await out.copyPages(src, order.map((p) => p - 1))
    copied.forEach((p) => out.addPage(p))
    expect(await pageCount(await out.save())).toBe(5)
  })
})

describe('crop box maps preview Y to PDF Y', () => {
  it('top-half box yields upper-half crop box', async () => {
    const src = await PDFDocument.load(await makePdf(1))
    const page = src.getPage(0)
    const crop = page.getCropBox()
    const vh = crop.height
    const h = 0.5 * vh
    // box drawn at the TOP of the preview (y fraction 0)
    const y = crop.y + (vh - 0 * vh) - h
    page.setCropBox(crop.x, y, crop.width, h)
    page.setMediaBox(crop.x, y, crop.width, h)
    const saved = await src.save()
    const check = await PDFDocument.load(saved)
    const cb = check.getPage(0).getCropBox()
    // crop box occupies the top half: y from vh/2 to vh
    expect(cb.y).toBeCloseTo(vh / 2, 5)
    expect(cb.height).toBeCloseTo(vh / 2, 5)
  })
})

describe('parseRanges bounds', () => {
  it('drops ranges entirely past the last page', () => {
    // "9-12" on 5 pages must not become 5-9 (one-sided clamp bug).
    expect(parseRanges('9-12', 5)).toEqual([])
  })
  it('clamps partially out-of-bounds ranges on both ends', () => {
    expect(parseRanges('4-12', 5)).toEqual([4, 5])
  })
})

describe('split keeps comma ranges as separate parts', () => {
  it('1-2,3-4 parses to two groups', () => {
    const groups: number[][] = []
    const ranges = '1-2,3-4'
    for (const part of ranges.split(',').map((x) => x.trim()).filter(Boolean)) {
      const pages = parseRanges(part, 4)
      if (pages.length) groups.push(pages)
    }
    expect(groups).toEqual([[1, 2], [3, 4]])
  })
})
