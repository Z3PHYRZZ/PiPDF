import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { extractPdf } from './extract'

async function mixedFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const p = doc.addPage([595, 842])
  const times = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  const italic = await doc.embedFont(StandardFonts.TimesRomanItalic)
  p.drawText('Report Title', { x: 50, y: 780, size: 24, font: bold, color: rgb(0.8, 0.1, 0.1) })
  p.drawText('Body text with ', { x: 50, y: 740, size: 11, font: times })
  p.drawText('bold', { x: 50 + times.widthOfTextAtSize('Body text with ', 11), y: 740, size: 11, font: bold })
  p.drawText(' and ', { x: 50 + times.widthOfTextAtSize('Body text with bold', 11), y: 740, size: 11, font: times })
  p.drawText('italic', { x: 50 + times.widthOfTextAtSize('Body text with bold and ', 11), y: 740, size: 11, font: italic })
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGM4YWREEmIY1TCqYfhqAAAUBCwQ4b89uwAAAABJRU5ErkJggg==',
    'base64',
  )
  const img = await doc.embedPng(png)
  p.drawImage(img, { x: 50, y: 500, width: 80, height: 60 })
  const p2 = doc.addPage([842, 595])
  p2.drawText('Landscape page', { x: 50, y: 500, size: 12, font: times })
  return new Uint8Array(await doc.save())
}

describe('extractPdf', () => {
  it('recovers spans with font, size, colour, bold and italic', async () => {
    const pages = await extractPdf(await mixedFixture())
    expect(pages).toHaveLength(2)
    const [first, second] = pages
    expect(first.width).toBeCloseTo(595, 0)
    expect(first.height).toBeCloseTo(842, 0)
    expect(second.width).toBeCloseTo(842, 0)
    expect(second.height).toBeCloseTo(595, 0)
    const title = first.lines.find((l) => l.text === 'Report Title')
    expect(title).toBeDefined()
    expect(title!.spans[0].bold).toBe(true)
    expect(title!.spans[0].size).toBeCloseTo(24, 0)
    expect(title!.spans[0].color[0]).toBeGreaterThan(0.7)
    const body = first.lines.find((l) => l.text.includes('Body'))
    expect(body).toBeDefined()
    const fonts = body!.spans.map((s) => s.text).join('')
    expect(fonts).toContain('bold')
    expect(fonts).toContain('italic')
    expect(body!.spans.some((s) => s.bold)).toBe(true)
    expect(body!.spans.some((s) => s.italic)).toBe(true)
  })
  it('extracts embedded images with PNG bytes and geometry', async () => {
    const pages = await extractPdf(await mixedFixture())
    expect(pages[0].images).toHaveLength(1)
    const img = pages[0].images[0]
    expect(img.width).toBeCloseTo(80, 0)
    expect(img.height).toBeCloseTo(60, 0)
    expect(img.png).toBeInstanceOf(Uint8Array)
    expect(img.png.length).toBeGreaterThan(50)
  })
  it('keeps words separated inside one line', async () => {
    const pages = await extractPdf(await mixedFixture())
    const body = pages[0].lines.find((l) => l.text.includes('Body'))
    expect(body!.text).toMatch(/Body text with bold and italic/)
  })
})

describe('extractEmbeddedFonts', () => {
  it('extracts an embedded font program and normalizes its family name', async () => {
    const { PDFName, PDFRawStream } = await import('pdf-lib')
    type PDFDict = import('pdf-lib').PDFDict
    const { extractEmbeddedFonts } = await import('./extract')
    const doc = await PDFDocument.create()
    const p = doc.addPage([400, 300])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    p.drawText('Hello', { x: 20, y: 200, size: 12, font: f })
    const ctx = doc.context
    const fake = new Uint8Array(512)
    fake.set([0, 1, 0, 0, 0, 0, 0, 0])
    const stream = PDFRawStream.of(ctx.obj({ Type: 'FontFile2', Length: fake.length, Length1: fake.length }), fake)
    const fd = ctx.obj({
      Type: 'FontDescriptor', FontName: 'FakeFont-Bold', Flags: 32, FontBBox: [0, 0, 100, 100],
      ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile2: ctx.register(stream),
    })
    const fontDict = ctx.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'FakeFont-Bold', FontDescriptor: ctx.register(fd) })
    const res = ctx.lookup(p.node.Resources()) as PDFDict
    const fontRes = ctx.lookup(res.get(PDFName.of('Font'))) as PDFDict
    fontRes.set(PDFName.of('F9'), ctx.register(fontDict))
    const fonts = await extractEmbeddedFonts(new Uint8Array(await doc.save()))
    expect(fonts).toHaveLength(1)
    expect(fonts[0].name).toBe('Fake Font')
    expect(fonts[0].bold).toBe(true)
    expect(fonts[0].italic).toBe(false)
    expect(fonts[0].data.length).toBe(512)
  })
})
