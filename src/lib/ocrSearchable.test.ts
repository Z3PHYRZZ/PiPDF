import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFName, PDFString, StandardFonts, degrees, rgb } from 'pdf-lib'
import {
  addSearchableTextLayer,
  displayToUserSpace,
  textAngleForRotation,
  type OcrWord,
} from './ocrSearchable'

const word = (text: string, x0: number, y0: number, x1: number, y1: number): OcrWord => ({
  text,
  bbox: { x0, y0, x1, y1 },
})

/** Original: real text, a link annotation, metadata, offset CropBox. */
async function originalPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle('Quarterly Scan')
  doc.setAuthor('Nyot')
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([612, 792])
  page.setCropBox(36, 36, 540, 720)
  page.drawText('Original born-digital line', { x: 72, y: 700, size: 12, font })
  const link = doc.context.flateStream('', {
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [72, 690, 300, 712],
    Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/report') },
  })
  page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(link)]))
  const page2 = doc.addPage([612, 792])
  page2.setRotation(degrees(90))
  page2.drawText('Rotated page', { x: 72, y: 700, size: 12, font })
  return doc.save()
}

async function extractedText(bytes: Uint8Array): Promise<string> {
  const mupdf = await import('mupdf')
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf')
  let text = ''
  for (let i = 0; i < doc.countPages(); i++) {
    text += (doc.loadPage(i) as import('mupdf').PDFPage)
      .toStructuredText('preserve-whitespace')
      .asText()
  }
  return text
}

describe('displayToUserSpace', () => {
  const crop = { x: 36, y: 36, width: 540, height: 720 }
  it('maps display points through CropBox origin for each rotation', () => {
    // Display top-left corner of the crop box.
    expect(displayToUserSpace(0, 0, crop, 0)).toEqual({ x: 36, y: 756 })
    expect(displayToUserSpace(0, 0, crop, 90)).toEqual({ x: 36, y: 36 })
    expect(displayToUserSpace(0, 0, crop, 180)).toEqual({ x: 576, y: 36 })
    expect(displayToUserSpace(0, 0, crop, 270)).toEqual({ x: 576, y: 756 })
    // Display bottom-right.
    expect(displayToUserSpace(540, 720, crop, 0)).toEqual({ x: 576, y: 36 })
    expect(displayToUserSpace(720, 540, crop, 90)).toEqual({ x: 576, y: 756 })
    expect(displayToUserSpace(540, 720, crop, 180)).toEqual({ x: 36, y: 756 })
    expect(displayToUserSpace(720, 540, crop, 270)).toEqual({ x: 36, y: 36 })
  })

  it('gives the text angle that reads left-to-right in display space', () => {
    expect([0, 90, 180, 270].map(textAngleForRotation)).toEqual([0, 90, 180, 270])
    expect(textAngleForRotation(-90)).toBe(270)
  })
})

describe('addSearchableTextLayer', () => {
  it('preserves original text, link, metadata, CropBox and rotation', async () => {
    const original = await originalPdf()
    const out = await addSearchableTextLayer(original, [
      [word('searchable', 36, 60, 140, 78), word('layer', 150, 60, 200, 78)],
      [word('sideways', 40, 40, 140, 58)],
    ])
    expect(out.placedWords).toBe(3)
    expect(out.skippedWords).toBe(0)

    const doc = await PDFDocument.load(out.bytes)
    expect(doc.getPageCount()).toBe(2)
    expect(doc.getTitle()).toBe('Quarterly Scan')
    expect(doc.getAuthor()).toBe('Nyot')
    expect(doc.getPage(0).getCropBox()).toEqual({ x: 36, y: 36, width: 540, height: 720 })
    expect(doc.getPage(0).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 })
    expect(doc.getPage(1).getRotation().angle).toBe(90)
    const annots = doc.getPage(0).node.Annots()
    expect(annots?.size()).toBe(1)

    const text = await extractedText(out.bytes)
    expect(text).toContain('Original born-digital line')
    expect(text).toContain('searchable')
    expect(text).toContain('layer')
    expect(text).toContain('Rotated page')
    expect(text).toContain('sideways')
  })

  it('does not rebuild pages as images (no image XObjects added)', async () => {
    const original = await originalPdf()
    const out = await addSearchableTextLayer(original, [[word('hello', 10, 10, 60, 24)], []])
    const text = Buffer.from(out.bytes).toString('latin1')
    expect(text).not.toContain('/DCTDecode')
    expect(out.emptyPages).toEqual([2])
  })

  it('counts unencodable words instead of dropping them silently, de-accents what it can', async () => {
    const original = await originalPdf()
    const out = await addSearchableTextLayer(original, [
      [
        word('你好', 10, 10, 60, 24), // CJK: cannot encode
        word('Kuala', 70, 10, 120, 24),
        word('ābc', 130, 10, 170, 24), // de-accents to abc
      ],
      [],
    ])
    expect(out.placedWords).toBe(2)
    expect(out.skippedWords).toBe(1)
    expect(out.deaccentedWords).toBe(1)
    const text = await extractedText(out.bytes)
    expect(text).toContain('Kuala')
    expect(text).toContain('abc')
  })

  it('leaves the document intact when nothing is recognized', async () => {
    const original = await originalPdf()
    const out = await addSearchableTextLayer(original, [[], []])
    expect(out.placedWords).toBe(0)
    expect(out.emptyPages).toEqual([1, 2])
    const text = await extractedText(out.bytes)
    expect(text).toContain('Original born-digital line')
  })
})
