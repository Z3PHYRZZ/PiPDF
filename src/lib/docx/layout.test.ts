import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { extractPdf } from './extract'
import { bodySizeOf, layoutPage } from './layout'

async function textFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const p = doc.addPage([595, 842])
  const times = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  p.drawText('Annual Report', { x: 50, y: 780, size: 26, font: bold })
  p.drawText('This is the first paragraph of the body. It mentions ', { x: 50, y: 730, size: 11, font: times })
  p.drawText('bold', { x: 50 + times.widthOfTextAtSize('This is the first paragraph of the body. It mentions ', 11), y: 730, size: 11, font: bold })
  p.drawText(' text and continues on the next line to look like a real paragraph in the document.', { x: 50, y: 716, size: 11, font: times })
  p.drawText('Second paragraph starts after a gap and has its own sentence.', { x: 50, y: 670, size: 11, font: times })
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGM4YWREEmIY1TCqYfhqAAAUBCwQ4b89uwAAAABJRU5ErkJggg==',
    'base64',
  )
  const img = await doc.embedPng(png)
  p.drawImage(img, { x: 50, y: 520, width: 160, height: 120 })
  return new Uint8Array(await doc.save())
}

async function tableFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const p = doc.addPage([595, 842])
  const f = await doc.embedFont(StandardFonts.Helvetica)
  p.drawText('Table test', { x: 50, y: 780, size: 18, font: f })
  p.drawText('Name', { x: 50, y: 720, size: 10, font: f })
  p.drawText('Qty', { x: 250, y: 720, size: 10, font: f })
  p.drawText('Price', { x: 400, y: 720, size: 10, font: f })
  p.drawText('Apple', { x: 50, y: 700, size: 10, font: f })
  p.drawText('3', { x: 250, y: 700, size: 10, font: f })
  p.drawText('12.50', { x: 400, y: 700, size: 10, font: f })
  p.drawText('Banana', { x: 50, y: 680, size: 10, font: f })
  p.drawText('7', { x: 250, y: 680, size: 10, font: f })
  p.drawText('8.00', { x: 400, y: 680, size: 10, font: f })
  return new Uint8Array(await doc.save())
}

async function twoColumnFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const p = doc.addPage([595, 842])
  const f = await doc.embedFont(StandardFonts.Helvetica)
  p.drawText('Two Column Document', { x: 50, y: 780, size: 20, font: f })
  for (let i = 0; i < 5; i++) {
    p.drawText(`Left column sentence number ${i + 1} with enough words.`, { x: 50, y: 720 - i * 16, size: 10, font: f })
    p.drawText(`Right column sentence number ${i + 1} with more words.`, { x: 320, y: 720 - i * 16, size: 10, font: f })
  }
  return new Uint8Array(await doc.save())
}

describe('layoutPage', () => {
  it('builds headings and styled paragraphs with spans preserved', async () => {
    const [model] = await extractPdf(await textFixture())
    const layout = layoutPage(model)
    const heading = layout.blocks.find((b) => b.kind === 'paragraph' && b.heading)
    expect(heading).toBeDefined()
    const paras = layout.blocks.filter((b) => b.kind === 'paragraph' && !b.heading)
    expect(paras.length).toBeGreaterThanOrEqual(2)
    const anyBold = paras.some((b) => b.kind === 'paragraph' && b.spans.some((s) => s.bold))
    expect(anyBold).toBe(true)
    const imageBlock = layout.blocks.find((b) => b.kind === 'image')
    expect(imageBlock).toBeDefined()
    expect(layout.margins.left).toBeGreaterThan(10)
  })
  it('derives body size from character-weighted mode', async () => {
    const [model] = await extractPdf(await textFixture())
    expect(bodySizeOf(model.lines)).toBeCloseTo(11, 0)
  })
  it('reconstructs a 3-column table into editable cells', async () => {
    const [model] = await extractPdf(await tableFixture())
    const layout = layoutPage(model)
    const table = layout.blocks.find((b) => b.kind === 'table')
    expect(table).toBeDefined()
    if (table && table.kind === 'table') {
      expect(table.rows).toBeGreaterThanOrEqual(3)
      expect(table.cols).toBe(3)
      const flat = table.cells.flat().map((spans) => spans.map((s) => s.text).join(''))
      expect(flat).toContain('Apple')
      expect(flat).toContain('12.50')
    }
  })
  it('detects two-column layout', async () => {
    const [model] = await extractPdf(await twoColumnFixture())
    const layout = layoutPage(model)
    expect(layout.columns).toBe(2)
  })
})

async function borderlessTableFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const p = doc.addPage([595, 842])
  const f = await doc.embedFont(StandardFonts.Helvetica)
  const rows = [
    ['Item', 'Quantity', 'Unit price'],
    ['Apple', '3', '12.50'],
    ['Banana', '7', '8.00'],
  ]
  rows.forEach((r, ri) => {
    p.drawText(r[0], { x: 50, y: 700 - ri * 20, size: 10, font: f })
    p.drawText(r[1], { x: 260, y: 700 - ri * 20, size: 10, font: f })
    p.drawText(r[2], { x: 420, y: 700 - ri * 20, size: 10, font: f })
  })
  return new Uint8Array(await doc.save())
}

async function latticeTableFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const p = doc.addPage([595, 842])
  const f = await doc.embedFont(StandardFonts.Helvetica)
  // 3 rows, 2 columns; top header row merged across both columns.
  p.drawLine({ start: { x: 50, y: 700 }, end: { x: 400, y: 700 }, thickness: 1 })
  p.drawLine({ start: { x: 50, y: 660 }, end: { x: 400, y: 660 }, thickness: 1 })
  p.drawLine({ start: { x: 50, y: 620 }, end: { x: 400, y: 620 }, thickness: 1 })
  p.drawLine({ start: { x: 50, y: 580 }, end: { x: 400, y: 580 }, thickness: 1 })
  p.drawLine({ start: { x: 50, y: 700 }, end: { x: 50, y: 580 }, thickness: 1 })
  p.drawLine({ start: { x: 400, y: 700 }, end: { x: 400, y: 580 }, thickness: 1 })
  p.drawLine({ start: { x: 225, y: 660 }, end: { x: 225, y: 580 }, thickness: 1 })
  p.drawText('Merged header', { x: 60, y: 675, size: 12, font: f })
  p.drawText('Left 1', { x: 60, y: 640, size: 10, font: f })
  p.drawText('Right 1', { x: 240, y: 640, size: 10, font: f })
  p.drawText('Left 2', { x: 60, y: 600, size: 10, font: f })
  p.drawText('Right 2', { x: 240, y: 600, size: 10, font: f })
  return new Uint8Array(await doc.save())
}

describe('tables', () => {
  it('reconstructs a borderless 3-column stream table with no borders', async () => {
    const [model] = await extractPdf(await borderlessTableFixture())
    const layout = layoutPage(model)
    const table = layout.blocks.find((b) => b.kind === 'table')
    expect(table).toBeDefined()
    if (table && table.kind === 'table') {
      expect(table.source).toBe('stream')
      expect(table.rows).toBe(3)
      expect(table.cols).toBe(3)
      const cells = table.cells.flat().map((spans) => spans.map((s) => s.text).join(''))
      expect(cells).toEqual(['Item', 'Quantity', 'Unit price', 'Apple', '3', '12.50', 'Banana', '7', '8.00'])
      expect(table.model?.every((c) => c.borderWidths?.every((w) => w === 0))).toBe(true)
    }
  })
  it('reconstructs an explicit lattice table and merges spanned header cells', async () => {
    const [model] = await extractPdf(await latticeTableFixture())
    expect(model.strokes.length).toBeGreaterThanOrEqual(7)
    const layout = layoutPage(model)
    const table = layout.blocks.find((b) => b.kind === 'table')
    expect(table).toBeDefined()
    if (table && table.kind === 'table') {
      expect(table.source).toBe('lattice')
      expect(table.rows).toBe(3)
      expect(table.cols).toBe(2)
      const header = table.model?.find((c) => c.row === 0)
      expect(header?.colSpan).toBe(2)
      expect(header?.borderWidths).toEqual([1, 1, 1, 1])
      const content = table.model!.flatMap((c) => c.lines.flat().map((s) => s.text)).join(' ')
      expect(content).toContain('Merged header')
      expect(content).toContain('Right 2')
    }
  })
  it('flags vector-outline pages for OCR/visual fallback', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    for (let i = 0; i < 40; i++) {
      p.drawRectangle({ x: 50 + (i % 20) * 20, y: 700 - Math.floor(i / 20) * 20, width: 6, height: 8, color: rgb(0, 0, 0) })
    }
    const [model] = await extractPdf(new Uint8Array(await doc.save()))
    const { analyzePage } = await import('./analyze')
    const visual = analyzePage(model, { ocr: false })
    expect(visual.strategy).toBe('visual')
    expect(visual.vectorText).toBe(true)
    expect(visual.review).toBe(true)
    expect(visual.reason).toMatch(/vector outlines/i)
    const ocr = analyzePage(model, { ocr: true })
    expect(ocr.strategy).toBe('ocr')
    expect(ocr.vectorText).toBe(true)
  })
})

describe('critical regressions: columns and tables', () => {
  const blockText = (b: ReturnType<typeof layoutPage>['blocks'][number]): string =>
    b.kind === 'paragraph'
      ? b.spans.map((s) => s.text).join('')
      : b.kind === 'table'
        ? b.cells.flat().map((spans) => spans.map((s) => s.text).join('')).join('|')
        : 'image'

  it('C1: two-column page keeps column-relative indents and column reading order', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const b = await doc.embedFont(StandardFonts.HelveticaBold)
    p.drawText('Two Column Document Title Here', { x: 50, y: 780, size: 20, font: b })
    // Left column has its own heading and starts lower than the right
    // column: a y re-sort would interleave the columns row by row.
    p.drawText('Left heading', { x: 50, y: 740, size: 14, font: b })
    for (let i = 0; i < 8; i++) {
      p.drawText(`Left column sentence number ${i + 1} with enough words.`, { x: 50, y: 712 - i * 16, size: 10, font: f })
      p.drawText(`Right column sentence number ${i + 1} with more words.`, { x: 320, y: 740 - i * 16, size: 10, font: f })
    }
    const [model] = await extractPdf(new Uint8Array(await doc.save()))
    const layout = layoutPage(model)
    expect(layout.columns).toBe(2)
    expect(layout.blocks.some((blk) => blk.kind === 'table')).toBe(false)
    const texts = layout.blocks.map(blockText)
    const at = (needle: string) => texts.findIndex((t) => t.includes(needle))
    expect(at('Two Column Document')).toBeLessThan(at('Left heading'))
    expect(at('Left heading')).toBeLessThan(at('Left column sentence number 8'))
    expect(at('Left column sentence number 8')).toBeLessThan(at('Right column sentence number 1'))
    // Indents are relative to the Word column, not the page: nothing may
    // approach the ~270pt page-relative indents that exploded the output.
    for (const blk of layout.blocks) {
      if (blk.kind !== 'paragraph') continue
      expect(blk.leftIndent ?? 0).toBeLessThanOrEqual(12)
      expect(blk.rightIndent ?? 0).toBeLessThanOrEqual(12)
    }
    expect(layout.margins.bottom).toBeLessThanOrEqual(72)
  })

  it('C2: two ruled tables with prose between stay two tables plus prose', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const ruled = (top: number, prefix: string) => {
      for (const y of [top, top - 30, top - 60]) p.drawLine({ start: { x: 50, y }, end: { x: 350, y }, thickness: 1 })
      for (const x of [50, 200, 350]) p.drawLine({ start: { x, y: top }, end: { x, y: top - 60 }, thickness: 1 })
      p.drawText(`${prefix}A`, { x: 60, y: top - 20, size: 10, font: f })
      p.drawText(`${prefix}B`, { x: 210, y: top - 20, size: 10, font: f })
      p.drawText(`${prefix}C`, { x: 60, y: top - 50, size: 10, font: f })
      p.drawText(`${prefix}D`, { x: 210, y: top - 50, size: 10, font: f })
    }
    ruled(720, 'T1')
    p.drawText('Middle text between the tables here.', { x: 50, y: 620, size: 11, font: f })
    ruled(580, 'T2')
    const [model] = await extractPdf(new Uint8Array(await doc.save()))
    const layout = layoutPage(model)
    const tables = layout.blocks.filter((blk) => blk.kind === 'table')
    expect(tables).toHaveLength(2)
    expect(tables.every((t) => t.kind === 'table' && t.source === 'lattice' && t.rows === 2 && t.cols === 2)).toBe(true)
    const texts = layout.blocks.map(blockText)
    expect(texts[0]).toContain('T1A')
    expect(texts[1]).toContain('Middle text between the tables')
    expect(texts[2]).toContain('T2A')
  })

  it('C2: heading above a table survives a margin rule extending past it', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const b = await doc.embedFont(StandardFonts.HelveticaBold)
    p.drawText('Important Heading Above', { x: 60, y: 750, size: 16, font: b })
    p.drawLine({ start: { x: 50, y: 770 }, end: { x: 50, y: 640 }, thickness: 1 })
    for (const y of [700, 670, 640]) p.drawLine({ start: { x: 50, y }, end: { x: 350, y }, thickness: 1 })
    for (const x of [200, 350]) p.drawLine({ start: { x, y: 700 }, end: { x, y: 640 }, thickness: 1 })
    p.drawText('A1', { x: 60, y: 680, size: 10, font: f })
    p.drawText('B1', { x: 210, y: 680, size: 10, font: f })
    p.drawText('A2', { x: 60, y: 650, size: 10, font: f })
    p.drawText('B2', { x: 210, y: 650, size: 10, font: f })
    const [model] = await extractPdf(new Uint8Array(await doc.save()))
    const layout = layoutPage(model)
    const texts = layout.blocks.map(blockText)
    expect(texts[0]).toContain('Important Heading Above')
    expect(texts.some((t) => t.includes('A1') && t.includes('B2'))).toBe(true)
  })

  it('C6: two borderless tables with prose between are both detected', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const rows1 = [['Name', 'Qty'], ['Apple', '3'], ['Pear', '7']]
    rows1.forEach((r, i) => {
      p.drawText(r[0], { x: 50, y: 720 - i * 20, size: 10, font: f })
      p.drawText(r[1], { x: 250, y: 720 - i * 20, size: 10, font: f })
    })
    p.drawText('Some prose between borderless tables.', { x: 50, y: 640, size: 11, font: f })
    const rows2 = [['City', 'Pop'], ['Oslo', '10'], ['Bergen', '20']]
    rows2.forEach((r, i) => {
      p.drawText(r[0], { x: 50, y: 600 - i * 20, size: 10, font: f })
      p.drawText(r[1], { x: 250, y: 600 - i * 20, size: 10, font: f })
    })
    const [model] = await extractPdf(new Uint8Array(await doc.save()))
    const layout = layoutPage(model)
    const tables = layout.blocks.filter((blk) => blk.kind === 'table')
    expect(tables).toHaveLength(2)
    const texts = layout.blocks.map(blockText)
    expect(texts[0]).toContain('Apple')
    expect(texts[1]).toContain('Some prose between')
    expect(texts[2]).toContain('Bergen')
  })

  it('C6: right-aligned numeric column is detected and stays right-aligned', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const rows = [['Item', 'Amount'], ['Apple', '3.00'], ['Banana split', '1,234.50'], ['Cherry', '42.00']]
    rows.forEach((r, i) => {
      p.drawText(r[0], { x: 50, y: 720 - i * 20, size: 10, font: f })
      p.drawText(r[1], { x: 450 - f.widthOfTextAtSize(r[1], 10), y: 720 - i * 20, size: 10, font: f })
    })
    const [model] = await extractPdf(new Uint8Array(await doc.save()))
    const layout = layoutPage(model)
    expect(layout.columns).toBe(1)
    const table = layout.blocks.find((blk) => blk.kind === 'table')
    expect(table).toBeDefined()
    if (table && table.kind === 'table') {
      expect(table.rows).toBe(4)
      expect(table.cols).toBe(2)
      const cells = table.cells.flat().map((spans) => spans.map((s) => s.text).join(''))
      expect(cells).toEqual(['Item', 'Amount', 'Apple', '3.00', 'Banana split', '1,234.50', 'Cherry', '42.00'])
      expect(table.model?.filter((c) => c.col === 1).every((c) => c.align === 'right')).toBe(true)
    }
  })

  it('C6: centred column is detected', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const rows = [['Item', 'Grade'], ['Apple', 'A'], ['Banana', 'Excellent'], ['Cherry', 'B']]
    rows.forEach((r, i) => {
      p.drawText(r[0], { x: 50, y: 720 - i * 20, size: 10, font: f })
      p.drawText(r[1], { x: 350 - f.widthOfTextAtSize(r[1], 10) / 2, y: 720 - i * 20, size: 10, font: f })
    })
    const [model] = await extractPdf(new Uint8Array(await doc.save()))
    const layout = layoutPage(model)
    const table = layout.blocks.find((blk) => blk.kind === 'table')
    expect(table).toBeDefined()
    if (table && table.kind === 'table') {
      expect(table.cols).toBe(2)
      const cells = table.cells.flat().map((spans) => spans.map((s) => s.text).join(''))
      expect(cells).toEqual(['Item', 'Grade', 'Apple', 'A', 'Banana', 'Excellent', 'Cherry', 'B'])
      expect(table.model?.filter((c) => c.col === 1).every((c) => c.align === 'center')).toBe(true)
    }
  })
})
