import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib'
import { sanitizePdf } from './sanitize'
import { nup, poster } from '../workers/pdfWorker'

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

  it('poster keeps overlap in the printable page and media box', async () => {
    const src = await makePdf(1)
    const out = await poster(src.slice().buffer,  [1], 2, 2, 18)
    const back = await PDFDocument.load(await out.save())
    expect(back.getPageCount()).toBe(4)
    const tileW = 595 / 2
    const tileH = 842 / 2
    expect(back.getPage(0).getWidth()).toBeCloseTo(tileW + 36, 1)
    expect(back.getPage(0).getHeight()).toBeCloseTo(tileH + 36, 1)
    expect(back.getPage(0).getCropBox().width).toBeCloseTo(tileW + 36, 1)
    expect(back.getPage(0).getCropBox().height).toBeCloseTo(tileH + 36, 1)
  })
  it('nup scales rotated pages to fit their cell', async () => {
    // Landscape source on a portrait sheet (2-up => 1 col, 2 rows).
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    for (let i = 0; i < 2; i++) {
      const page = doc.addPage([842, 595])
      page.drawText('Landscape', { x: 40, y: 40, size: 12, font })
    }
    const src = await doc.save()
    const out = await nup(src.slice().buffer, 2, false, 20)
    const back = await PDFDocument.load(await out.save())
    expect(back.getPage(0).getWidth()).toBe(595)
    expect(back.getPage(0).getHeight()).toBe(842)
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

  it('sanitize clears info dict, dates and XMP metadata', async () => {
    const doc = await PDFDocument.load(await makePdf(2))
    doc.setTitle('Secret')
    doc.setAuthor('Me')
    doc.setCreationDate(new Date('2020-01-01'))
    doc.setModificationDate(new Date('2020-01-02'))
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.stream('<x:xmpmeta/>')))
    const raw = await doc.save()
    const { bytes } = await sanitizePdf(raw, new Set(['metadata']))
    const back = await PDFDocument.load(bytes, { updateMetadata: false })
    expect(back.getTitle() ?? '').toBe('')
    expect(back.getAuthor() ?? '').toBe('')
    expect(back.getCreationDate()).toBeUndefined()
    expect(back.getModificationDate()).toBeUndefined()
    expect(back.catalog.get(PDFName.of('Metadata'))).toBeUndefined()
    const rawText = new TextDecoder().decode(bytes)
    expect(rawText).not.toContain('xmpmeta')
    expect(rawText).not.toContain('Secret')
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
