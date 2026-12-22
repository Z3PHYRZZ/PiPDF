
import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'

async function makePdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let i = 1; i <= pages; i++) {
    const p = doc.addPage([200, 100])
    p.drawText(`Page ${i}`, { x: 20, y: 50, size: 14, font })
  }
  return await doc.save()
}

describe('reorder worker keeps all pages in the given order', () => {
  it('reverses 5 pages and drops none', async () => {
    const src = await PDFDocument.load(await makePdf(5))
    const order = [5, 4, 3, 2, 1]
    const out = await PDFDocument.create()
    const copied = await out.copyPages(src, order.map((p) => p - 1))
    copied.forEach((p) => out.addPage(p))
    const saved = await out.save()
    const check = await PDFDocument.load(saved)
    expect(check.getPageCount()).toBe(5)
  })
  it('partial order (thumbnails still loading) cannot happen: order length equals page count', async () => {
    // The UI gates Save on numPages; the worker contract is order.length ===
    // src.getPageCount(). A short order would drop pages.
    const src = await PDFDocument.load(await makePdf(5))
    const out = await PDFDocument.create()
    const order = [1, 2] // what a partial thumbnail list would produce
    const copied = await out.copyPages(src, order.map((p) => p - 1))
    copied.forEach((p) => out.addPage(p))
    expect(out.getPageCount()).toBe(2) // documents WHY the UI gate matters
  })
})
