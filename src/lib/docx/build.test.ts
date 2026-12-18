import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import JSZip from 'jszip'
import { extractPdf } from './extract'
import { layoutPage } from './layout'
import { buildDocx } from './build'
import { analyzePage } from './analyze'

async function fixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const p = doc.addPage([595, 842])
  const f = await doc.embedFont(StandardFonts.Helvetica)
  const b = await doc.embedFont(StandardFonts.HelveticaBold)
  p.drawText('Big Heading', { x: 50, y: 780, size: 24, font: b })
  p.drawText('Body paragraph with some words on it.', { x: 50, y: 740, size: 11, font: f })
  // table
  p.drawText('Name', { x: 50, y: 700, size: 10, font: f })
  p.drawText('Qty', { x: 250, y: 700, size: 10, font: f })
  p.drawText('Apple', { x: 50, y: 680, size: 10, font: f })
  p.drawText('3', { x: 250, y: 680, size: 10, font: f })
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGM4YWREEmIY1TCqYfhqAAAUBCwQ4b89uwAAAABJRU5ErkJggg==',
    'base64',
  )
  const img = await doc.embedPng(png)
  p.drawImage(img, { x: 50, y: 400, width: 120, height: 120 })
  // scanned-like page: image only
  const p2 = doc.addPage([595, 842])
  p2.drawImage(img, { x: 0, y: 0, width: 595, height: 842 })
  return new Uint8Array(await doc.save())
}

describe('buildDocx', () => {
  it('produces a valid OOXML zip with styled text, table and image', async () => {
    const models = await extractPdf(await fixture())
    const layouts = models.map((m) => layoutPage(m))
    expect(layouts[1].blocks.length).toBeGreaterThan(0)
    const bytes = await buildDocx(layouts, { pageBreak: true, strategies: {}, visualPages: {} })
    const zip = await JSZip.loadAsync(bytes)
    const xml = await zip.file('word/document.xml')!.async('string')
    // real text, styled run properties, table and image present
    expect(xml).toContain('Big Heading')
    expect(xml).toContain('Body paragraph')
    expect(xml).toContain('<w:tbl>')
    expect(xml).toContain('Apple')
    expect(xml).toMatch(/<w:b\b/)
    expect(xml).toMatch(/w:tblGrid/)
    expect(xml).toMatch(/<w:drawing>/)
    expect(zip.file('word/media/image1.png')).not.toBeNull()
    // page size is set from the PDF (A4-ish 595x842 pt -> twips)
    expect(xml).toContain('w:w="11900"')
  })
  it('emits a Word-native two-column section for column layouts', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    for (let i = 0; i < 4; i++) {
      p.drawText(`Left column sentence ${i + 1} with enough words.`, { x: 50, y: 720 - i * 16, size: 10, font: f })
      p.drawText(`Right column sentence ${i + 1} with more words.`, { x: 320, y: 720 - i * 16, size: 10, font: f })
    }
    const models = await extractPdf(new Uint8Array(await doc.save()))
    const layouts = models.map((m) => layoutPage(m))
    expect(layouts[0].columns).toBe(2)
    const bytes = await buildDocx(layouts, { pageBreak: true, strategies: {}, visualPages: {} })
    const zip = await JSZip.loadAsync(bytes)
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml).toMatch(/<w:cols[^/]*w:num="2"/)
  })
  it('marks visual-fallback pages as image pages, not editable', async () => {
    const models = await extractPdf(await fixture())
    const layouts = models.map((m) => layoutPage(m))
    const analysis = analyzePage(models[1], { ocr: false })
    expect(analysis.strategy).toBe('visual')
    const visualPng = Uint8Array.from(Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGM4YWREEmIY1TCqYfhqAAAUBCwQ4b89uwAAAABJRU5ErkJggg==',
      'base64',
    ))
    const bytes = await buildDocx(layouts, {
      pageBreak: true,
      strategies: { 1: 'object', 2: 'visual' },
      visualPages: { 2: { png: visualPng, width: 595, height: 842 } },
    })
    const zip = await JSZip.loadAsync(bytes)
    const xml = await zip.file('word/document.xml')!.async('string')
    // Two sections: second is the visual fallback with its own page.
    expect(xml).not.toContain('A scanned line')
    expect((xml.match(/<w:sectPr/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })
})

describe('buildDocx properties', () => {
  it('embeds font programs and references them in fontTable.xml', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    p.drawText('Embedded text', { x: 50, y: 780, size: 12, font: f })
    const models = await extractPdf(new Uint8Array(await doc.save()))
    const layouts = models.map((m) => layoutPage(m))
    // Synthetic TTF program with valid header magic.
    const data = new Uint8Array(512)
    data.set([0, 1, 0, 0, 0, 0, 0, 0], 0)
    const bytes = await buildDocx(layouts, {
      pageBreak: true,
      strategies: {},
      visualPages: {},
      fonts: [{ name: 'Helvetica', data, bold: false, italic: false }],
    })
    const zip = await JSZip.loadAsync(bytes)
    expect(zip.file('word/fonts/font1.odttf')).not.toBeNull()
    const fontTable = await zip.file('word/fontTable.xml')!.async('string')
    expect(fontTable).toContain('w:embedRegular')
    const rels = await zip.file('word/_rels/fontTable.xml.rels')!.async('string')
    expect(rels).toContain('fonts/font1.odttf')
  })
  it('writes table cell borders, shading and merged spans', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    p.drawLine({ start: { x: 50, y: 700 }, end: { x: 400, y: 700 }, thickness: 1 })
    p.drawLine({ start: { x: 50, y: 660 }, end: { x: 400, y: 660 }, thickness: 2 })
    p.drawLine({ start: { x: 50, y: 620 }, end: { x: 400, y: 620 }, thickness: 1 })
    p.drawLine({ start: { x: 50, y: 700 }, end: { x: 50, y: 620 }, thickness: 1 })
    p.drawLine({ start: { x: 400, y: 700 }, end: { x: 400, y: 620 }, thickness: 1 })
    p.drawLine({ start: { x: 225, y: 660 }, end: { x: 225, y: 620 }, thickness: 1 })
    p.drawRectangle({ x: 50, y: 660, width: 350, height: 40, color: rgb(0.85, 0.9, 1) })
    p.drawText('Merged header', { x: 60, y: 675, size: 12, font: f })
    p.drawText('A', { x: 60, y: 640, size: 10, font: f })
    p.drawText('B', { x: 240, y: 640, size: 10, font: f })
    const models = await extractPdf(new Uint8Array(await doc.save()))
    const layouts = models.map((m) => layoutPage(m))
    const bytes = await buildDocx(layouts, { pageBreak: true, strategies: {}, visualPages: {} })
    const zip = await JSZip.loadAsync(bytes)
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml).toContain('<w:gridSpan w:val="2"/>')
    expect(xml).toMatch(/<w:shd[^>]*w:fill="d9e5ff"/i)
    // 2pt stroke -> 16 eighths of a point.
    expect(xml).toContain('w:sz="16"')
  })
  it('justifies fully filled paragraphs and honours page-relative indentation', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const width = 400
    // Two full-width lines (left edge 50, right edge 450) => justify.
    p.drawText('This line fills the whole measure exactly to the right', { x: 50, y: 700, size: 10, font: f })
    p.drawText('and this second line also reaches the right margin edge.', { x: 50 + width - f.widthOfTextAtSize('and this second line also reaches the right margin edge.', 10), y: 684, size: 10, font: f })
    const models = await extractPdf(new Uint8Array(await doc.save()))
    const layouts = models.map((m) => layoutPage(m))
    const para = layouts[0].blocks.find((b) => b.kind === 'paragraph')
    expect(para && para.kind === 'paragraph' ? para.align : null).toBe('justify')
    const bytes = await buildDocx(layouts, { pageBreak: true, strategies: {}, visualPages: {} })
    const zip = await JSZip.loadAsync(bytes)
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml).toContain('w:val="both"')
  })
})
