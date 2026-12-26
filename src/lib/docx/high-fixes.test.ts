import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts, PDFName, PDFString, PDFArray, PDFNumber, rgb } from 'pdf-lib'
import JSZip from 'jszip'
import { extractPdf, normalizeFontFamily } from './extract'
import { layoutPage, stripRunningHeadersFooters } from './layout'
import { buildDocx } from './build'
import { analyzePage } from './analyze'
import { buildStreamTables } from './tables'
import { layoutToPreviewHtml } from './preview'
import { ocrWordsToModel } from './convert'
import type { PageModel, Span, TextLine } from './types'

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII='

function span(text: string, x: number, width: number, extra: Partial<Span> = {}): Span {
  return {
    font: 'Helvetica', size: 11, color: [0, 0, 0], bold: false, italic: false, serif: false,
    text, x, width, ...extra,
  }
}
function line(text: string, x: number, y: number, width: number, spans?: Span[]): TextLine {
  return {
    spans: spans ?? [span(text, x, width)],
    x, y, width, height: 13, size: 11, baseline: y + 11, text,
  }
}
function model(lines: TextLine[], extra: Partial<PageModel> = {}): PageModel {
  return {
    page: 1, width: 595, height: 842, lines, images: [], strokes: [], fills: [],
    charCount: lines.reduce((s, l) => s + l.text.length, 0), ...extra,
  }
}
async function docxXml(layouts: ReturnType<typeof layoutPage>[], options: Parameters<typeof buildDocx>[1]) {
  const bytes = await buildDocx(layouts, options)
  const zip = await JSZip.loadAsync(bytes)
  return { zip, xml: await zip.file('word/document.xml')!.async('string') }
}

describe('H9 font-name normalisation', () => {
  it('does not invent families', () => {
    expect(normalizeFontFamily('Calibri,Bold')).toBe('Calibri')
    expect(normalizeFontFamily('MS-Gothic')).toBe('MS Gothic')
    expect(normalizeFontFamily('SimSun')).toBe('SimSun')
    expect(normalizeFontFamily('ABCDEE+TimesNewRomanPS-BoldMT')).toBe('Times New Roman')
    expect(normalizeFontFamily('HelveticaNeue')).toBe('Helvetica Neue')
    expect(normalizeFontFamily('ArialBold')).toBe('Arial')
    expect(normalizeFontFamily('MicrosoftYaHei')).toBe('Microsoft YaHei')
  })
})

describe('H4 superscript/subscript', () => {
  it('keeps raised/lowered glyphs in place and tags them', async () => {
    const doc = await PDFDocument.create()
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const p = doc.addPage([595, 842])
    p.drawText('E = mc', { x: 50, y: 780, size: 12, font: f })
    const supX = 50 + f.widthOfTextAtSize('E = mc', 12)
    p.drawText('2', { x: supX, y: 786, size: 8, font: f })
    p.drawText(' and H', { x: supX + 6, y: 780, size: 12, font: f })
    const subX = supX + 6 + f.widthOfTextAtSize(' and H', 12)
    p.drawText('2', { x: subX, y: 777, size: 8, font: f })
    p.drawText('O water', { x: subX + 6, y: 780, size: 12, font: f })
    const models = await extractPdf(new Uint8Array(await doc.save()))
    const text = models[0].lines.map((l) => l.text).join(' ')
    expect(text).toContain('E = mc2 and H2O water')
    const spans = models[0].lines.flatMap((l) => l.spans)
    expect(spans.some((s) => s.superScript && s.text === '2')).toBe(true)
    expect(spans.some((s) => s.subScript && s.text === '2')).toBe(true)
    const { xml } = await docxXml([layoutPage(models[0])], { pageBreak: true, strategies: {}, visualPages: {} })
    expect(xml).toContain('w:vertAlign w:val="superscript"')
    expect(xml).toContain('w:vertAlign w:val="subscript"')
  })
})

describe('H1/H2 visual, OCR and reflow geometry', () => {
  it('visual pages use zero margins and fit the page', async () => {
    const layout = layoutPage(model([line('Hello world body text', 50, 50, 200)]))
    const { xml } = await docxXml([layout], {
      pageBreak: true,
      strategies: { 1: 'visual' },
      visualPages: { 1: { png: Uint8Array.from(Buffer.from(PNG_1PX, 'base64')), width: 595, height: 842 } },
    })
    expect(xml).toContain('<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0"')
    const ext = xml.match(/<a:ext cx="(\d+)" cy="(\d+)"/)!
    expect(Number(ext[1])).toBeLessThanOrEqual(595 * 12700)
    expect(Number(ext[2])).toBeLessThanOrEqual(842 * 12700)
  })

  it('OCR pages do not ghost text over the scan image', async () => {
    const layout = layoutPage(model([line('Recognised scan text here', 50, 50, 220)]))
    const { zip, xml } = await docxXml([layout], {
      pageBreak: true,
      strategies: { 1: 'ocr' },
      visualPages: { 1: { png: Uint8Array.from(Buffer.from(PNG_1PX, 'base64')), width: 595, height: 842 } },
    })
    expect(xml).toContain('Recognised scan text')
    expect(zip.file('word/media/image1.png')).toBeNull()
  })

  it('pageBreak off reflows with continuous sections and no pageBreakBefore', async () => {
    const layouts = [1, 2].map((page) =>
      layoutPage({ ...model([line(`Page ${page} body text`, 50, 50, 200)]), page }),
    )
    const reflow = await docxXml(layouts, { pageBreak: false, strategies: {}, visualPages: {} })
    expect(reflow.xml).toContain('w:val="continuous"')
    expect(reflow.xml).not.toContain('pageBreakBefore')
    const paged = await docxXml(layouts, { pageBreak: true, strategies: {}, visualPages: {} })
    expect(paged.xml).not.toContain('pageBreakBefore')
  })

  it('a footer page number does not collapse the bottom margin', () => {
    const lines = Array.from({ length: 20 }, (_, i) =>
      line(`Body line number ${i} with enough text`, 60, 80 + i * 16, 420),
    )
    lines.push(line('7', 290, 812, 8))
    const layout = layoutPage(model(lines))
    expect(layout.margins.bottom).toBeGreaterThan(36)
    expect(layout.margins.left).toBe(60)
  })
})

describe('H3 small images and vector disclosure', () => {
  it('keeps a 3pt icon', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const img = await doc.embedPng(Uint8Array.from(Buffer.from(PNG_1PX, 'base64')))
    p.drawImage(img, { x: 50, y: 700, width: 3, height: 3 })
    const models = await extractPdf(new Uint8Array(await doc.save()))
    expect(models[0].images).toHaveLength(1)
  })

  it('notes vector graphics instead of silently dropping them', () => {
    const m = model([line('Chart title and labels here', 60, 60, 220)], {
      fills: [{ x: 60, y: 120, width: 300, height: 220, color: [0.2, 0.4, 0.9] }],
    })
    const layout = layoutPage(m)
    expect(layout.notes?.join(' ')).toMatch(/Vector graphics/)
  })
})

describe('H5 table cells', () => {
  it('no spurious space for mid-word style change; wrapped line stays in cell', () => {
    const lines = [
      line('Name', 50, 100, 40),
      line('Value', 250, 100, 40),
      line('Hello', 50, 122, 34, [span('Hel', 50, 18), span('lo', 68, 16, { bold: true })]),
      line('42', 250, 122, 16),
      line('wrapped part', 50, 136, 70),
      line('Other', 50, 158, 40),
      line('7', 250, 158, 8),
    ]
    const tables = buildStreamTables(lines, 11, 595)
    expect(tables).toHaveLength(1)
    const cells = tables[0].block.cells.flat().map((c) => c.map((s) => s.text).join(''))
    expect(cells).toContain('Hello wrapped part')
    expect(cells.join(' ')).not.toContain('Hel lo')
  })

  it('spanning subheader becomes a merged row', () => {
    const lines = [
      line('Name', 50, 100, 40),
      line('Value', 250, 100, 40),
      line('Apple', 50, 122, 40),
      line('3', 250, 122, 8),
      line('Section subheader spanning wide', 50, 144, 300),
      line('Pear', 50, 166, 40),
      line('5', 250, 166, 8),
    ]
    const tables = buildStreamTables(lines, 11, 595)
    expect(tables).toHaveLength(1)
    const spanCell = tables[0].block.model?.find((c) => c.colSpan > 1)
    expect(spanCell).toBeTruthy()
    expect(spanCell!.lines.flat().map((s) => s.text).join('')).toContain('subheader')
  })

  it('row heights are at-least, not exact', async () => {
    const lines = [
      line('Name', 50, 100, 40), line('Value', 250, 100, 40),
      line('Apple', 50, 122, 40), line('3', 250, 122, 8),
      line('Pear', 50, 144, 40), line('5', 250, 144, 8),
    ]
    const layout = layoutPage(model(lines))
    const { xml } = await docxXml([layout], { pageBreak: true, strategies: {}, visualPages: {} })
    expect(xml).toContain('w:hRule="atLeast"')
    expect(xml).not.toContain('w:hRule="exact"')
  })
})

describe('H6 links, forms, annotations, lists, headers', () => {
  it('extracts link target, form value and comment count; builds hyperlink', async () => {
    const doc = await PDFDocument.create()
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const p = doc.addPage([595, 842])
    p.drawText('Visit the example site for details', { x: 50, y: 780, size: 12, font: f })
    const ctx = doc.context
    const link = ctx.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [50, 775, 260, 795],
      A: ctx.obj({ Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/docs') }),
    })
    const comment = ctx.obj({
      Type: 'Annot', Subtype: 'Text', Rect: [400, 775, 420, 795],
      Contents: PDFString.of('reviewer note'),
    })
    const annots = PDFArray.withContext(ctx)
    annots.push(ctx.register(link))
    annots.push(ctx.register(comment))
    p.node.set(PDFName.of('Annots'), annots)
    const form = doc.getForm()
    const field = form.createTextField('answer')
    field.setText('Filled answer')
    field.addToPage(p, { x: 50, y: 700, width: 200, height: 20, font: f })
    void PDFNumber
    const models = await extractPdf(new Uint8Array(await doc.save()))
    expect(models[0].links?.[0].uri).toBe('https://example.com/docs')
    expect(models[0].lines.flatMap((l) => l.spans).some((s) => s.link)).toBe(true)
    expect(models[0].formFields?.some((fld) => fld.value === 'Filled answer')).toBe(true)
    expect(models[0].annotationCount).toBe(1)
    const layout = layoutPage(models[0])
    expect(layout.notes?.join(' ')).toMatch(/annotation/)
    const { zip, xml } = await docxXml([layout], { pageBreak: true, strategies: {}, visualPages: {} })
    expect(xml).toContain('<w:hyperlink')
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string')
    expect(rels).toContain('https://example.com/docs')
  })

  it('bullets become Word list paragraphs without the literal glyph', async () => {
    const lines = [
      line('• First item here', 70, 100, 180),
      line('• Second item here', 70, 122, 180),
      line('1. Numbered item', 70, 160, 180),
    ]
    const layout = layoutPage(model(lines))
    const paras = layout.blocks.filter((b) => b.kind === 'paragraph')
    expect(paras.map((b) => (b.kind === 'paragraph' ? b.list : undefined))).toEqual(['bullet', 'bullet', 'number'])
    const { zip, xml } = await docxXml([layout], { pageBreak: true, strategies: {}, visualPages: {} })
    expect(xml).toContain('First item here')
    expect(xml).not.toContain('• First')
    expect(zip.file('word/numbering.xml')).not.toBeNull()
  })

  it('strips repeated running headers/footers across pages', () => {
    const pages = [1, 2, 3].map((page) => ({
      ...model([
        line('Quarterly Report', 60, 24, 160),
        line(`Body of page ${page} with real content`, 60, 120, 320),
        line(`Page ${page}`, 270, 806, 40),
      ]),
      page,
    }))
    const removed = stripRunningHeadersFooters(pages)
    expect(removed).toBe(6)
    expect(pages[0].lines.map((l) => l.text)).toEqual(['Body of page 1 with real content'])
  })

  it('underline stroke tags the span', async () => {
    const doc = await PDFDocument.create()
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const p = doc.addPage([595, 842])
    p.drawText('underlined words', { x: 50, y: 780, size: 12, font: f })
    const w = f.widthOfTextAtSize('underlined words', 12)
    p.drawLine({ start: { x: 50, y: 778 }, end: { x: 50 + w, y: 778 }, thickness: 0.7, color: rgb(0, 0, 0) })
    const models = await extractPdf(new Uint8Array(await doc.save()))
    expect(models[0].lines.flatMap((l) => l.spans).some((s) => s.underline)).toBe(true)
  })
})

describe('H9 embedding guard + script fonts', () => {
  it('does not install a bold-only face as regular; no eastAsia claim', async () => {
    const layout = layoutPage(model([line('Some body text here', 50, 50, 180)]))
    const data = new Uint8Array(600).fill(7)
    const { zip, xml } = await docxXml([layout], {
      pageBreak: true, strategies: {}, visualPages: {},
      fonts: [{ name: 'Helvetica', data, bold: true, italic: false }],
    })
    expect(zip.file('word/fonts/font1.odttf')).toBeNull()
    expect(xml).not.toMatch(/w:eastAsia="Helvetica"/)
  })
})

describe('H10 preview safety', () => {
  it('sanitises PDF-supplied font names in CSS', () => {
    const evil = span('hello', 60, 60, { font: 'x; } body { display:none' })
    const layout = layoutPage(model([line('hello', 60, 60, 60, [evil])]))
    const html = layoutToPreviewHtml(layout)
    expect(html).not.toContain('display:none')
    expect(html).not.toContain('body {')
  })
})

describe('H11 OCR routing/grouping', () => {
  it('override differing from natural strategy flags review', () => {
    const m = model([line('Real text layer with plenty of content here', 60, 100, 380)])
    const a = analyzePage(m, { ocr: true, overrides: { 1: 'ocr' } })
    expect(a.strategy).toBe('ocr')
    expect(a.review).toBe(true)
    expect(a.reason).toMatch(/forced/)
  })

  it('two-column OCR words order column-by-column; low confidence dropped', () => {
    const word = (text: string, x0: number, y0: number, confidence = 95) => ({
      text, x0, y0, x1: x0 + text.length * 7, y1: y0 + 12, confidence,
    })
    const words = [
      word('Left', 50, 100), word('one', 90, 100), word('Right', 340, 100), word('one', 385, 100),
      word('Left', 50, 124), word('two', 90, 124), word('Right', 340, 124), word('two', 385, 124),
      word('Left', 50, 148), word('three', 90, 148), word('Right', 340, 148), word('three', 385, 148),
      word('garbage', 50, 200, 5),
    ]
    // Widen segments so they count as prose columns.
    for (const w of words) w.x1 = w.x0 + 55
    const m = ocrWordsToModel(words, 1, 595, 842)
    const texts = m.lines.map((l) => l.text)
    expect(texts.join(' ')).not.toContain('garbage')
    expect(texts.indexOf('Left three')).toBeLessThan(texts.indexOf('Right one'))
  })
})
