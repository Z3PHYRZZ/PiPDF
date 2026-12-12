import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'

export function bookletOrder(total: number, perSheet: 2 | 4): number[][] {
  // 2-up needs a multiple of 4 pages; 4-up prints two 2-up sides per sheet, so
  // it needs a multiple of 8.
  const slots = perSheet === 2 ? 4 : 8
  const padded = total + ((slots - (total % slots)) % slots)
  // Saddle-stitch sides: sheet i front is [last-2i, first+2i], back is the
  // mirror pair.
  const sides: number[][] = []
  for (let i = 0; i < padded / 4; i++) {
    sides.push([padded - 2 * i, 1 + 2 * i], [2 + 2 * i, padded - 1 - 2 * i])
  }
  if (perSheet === 2) return sides
  // 4-up: two consecutive 2-up sides share one sheet, to be cut in half.
  const sheets: number[][] = []
  for (let i = 0; i < sides.length; i += 2) {
    sheets.push([...sides[i], ...(sides[i + 1] ?? [])])
  }
  return sheets
}

describe('booklet imposition', () => {
  it('pads 6 pages to 8 slots and produces 4 two-up sides', () => {
    const order = bookletOrder(6, 2)
    expect(order).toHaveLength(4)
    expect(order.flat().filter((n) => n >= 1 && n <= 6)).toHaveLength(6)
    // Saddle-stitch: first sheet front is [last, first]
    expect(order[0]).toEqual([8, 1])
    expect(order[1]).toEqual([2, 7])
  })

  it('produces 8 sides for 4-up with 6 pages', () => {
    const order = bookletOrder(6, 4)
    expect(order).toHaveLength(2)
    order.forEach((side) => expect(side).toHaveLength(4))
  })

  it('keeps page numbers unique and covers every original page', () => {
    for (const total of [4, 5, 6, 7, 8, 20]) {
      for (const perSheet of [2, 4] as const) {
        const flat = bookletOrder(total, perSheet).flat().filter((n) => n >= 1 && n <= total)
        expect(new Set(flat).size).toBe(total)
        expect(flat.sort((a, b) => a - b)).toEqual(Array.from({ length: total }, (_, i) => i + 1))
      }
    }
  })
})

describe('pdf-lib round trips', () => {
  async function makePdf(pages = 6): Promise<Uint8Array> {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    for (let i = 1; i <= pages; i++) {
      const p = doc.addPage([595, 842])
      p.drawText(`Page ${i}`, { x: 60, y: 760, size: 24, font, color: rgb(0, 0, 0) })
    }
    return await doc.save()
  }

  it('booklet output is landscape and loads back', async () => {
    const src = await PDFDocument.load(await makePdf(6))
    const out = await PDFDocument.create()
    for (const group of bookletOrder(6, 2)) {
      const page = out.addPage([842, 595])
      let i = 0
      for (const num of group) {
        if (num < 1 || num > 6) {
          i++
          continue
        }
        const emb = await out.embedPage(src.getPage(num - 1))
        const cellW = 421
        const scale = Math.min(cellW / emb.width, 595 / emb.height)
        const col = i % 2
        page.drawPage(emb, {
          x: col * cellW + (cellW - emb.width * scale) / 2,
          y: (595 - emb.height * scale) / 2,
          width: emb.width * scale,
          height: emb.height * scale,
        })
        i++
      }
    }
    const bytes = await out.save()
    const back = await PDFDocument.load(bytes)
    expect(back.getPageCount()).toBe(4)
    expect(back.getPage(0).getWidth()).toBe(842)
    expect(back.getPage(0).getHeight()).toBe(595)
  })

  it('poster crop box equals tile size', async () => {
    const src = await PDFDocument.load(await makePdf(1))
    const source = src.getPage(0)
    const out = await PDFDocument.create()
    const tilesX = 2
    const tilesY = 2
    const overlap = 18
    const { width, height } = source.getSize()
    const tileW = width / tilesX
    const tileH = height / tilesY
    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        const page = out.addPage([tileW + overlap * 2, tileH + overlap * 2])
        const emb = await out.embedPage(source)
        page.drawPage(emb, { x: overlap - tx * tileW, y: overlap - ty * tileH, width, height })
        page.setCropBox(overlap, overlap, tileW, tileH)
      }
    }
    const back = await PDFDocument.load(await out.save())
    expect(back.getPageCount()).toBe(4)
    expect(back.getPage(0).getCropBox().width).toBeCloseTo(tileW, 1)
    expect(back.getPage(0).getCropBox().height).toBeCloseTo(tileH, 1)
  })

  it('form create + fill + flatten round trips', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595, 842])
    const form = doc.getForm()
    form.createTextField('name').addToPage(page, { x: 50, y: 700, width: 300, height: 20 })
    form.createCheckBox('agree').addToPage(page, { x: 50, y: 650, width: 16, height: 16 })
    const dd = form.createDropdown('color')
    dd.addOptions(['Red', 'Green'])
    dd.addToPage(page, { x: 50, y: 600, width: 120, height: 20 })
    const reloaded = await PDFDocument.load(await doc.save())
    const rf = reloaded.getForm()
    expect(rf.getFields().map((f) => f.getName()).sort()).toEqual(['agree', 'color', 'name'])
    rf.getTextField('name').setText('Ada Lovelace')
    rf.getCheckBox('agree').check()
    rf.getDropdown('color').select('Green')
    rf.flatten()
    expect(rf.getFields()).toHaveLength(0)
  })

  it('sanitize blanks metadata', async () => {
    const doc = await PDFDocument.load(await makePdf(2))
    doc.setTitle('Secret')
    doc.setAuthor('Me')
    const clean = await PDFDocument.load(await doc.save())
    clean.setTitle('')
    clean.setAuthor('')
    const bytes = await clean.save()
    const back = await PDFDocument.load(bytes)
    expect(back.getTitle() ?? '').toBe('')
    expect(back.getAuthor() ?? '').toBe('')
  })

  it('bates numbering keeps page count', async () => {
    const doc = await PDFDocument.load(await makePdf(6))
    const font = await doc.embedFont(StandardFonts.Helvetica)
    doc.getPages().forEach((p, i) => {
      const label = 'ABC-' + String(1 + i).padStart(6, '0')
      const { width } = p.getSize()
      p.drawText(label, { x: width - 24 - font.widthOfTextAtSize(label, 9), y: 24, size: 9, font })
    })
    const back = await PDFDocument.load(await doc.save())
    expect(back.getPageCount()).toBe(6)
  })
})
