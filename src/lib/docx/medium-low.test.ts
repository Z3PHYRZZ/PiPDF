import { describe, expect, it } from 'vitest'
import {
  PDFDocument,
  StandardFonts,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
} from 'pdf-lib'
import JSZip from 'jszip'
import { extractPdf, extractPdfDocument } from './extract'
import { isHeadingLine, layoutPage } from './layout'
import { buildDocx } from './build'
import { layoutToPreviewHtml } from './preview'
import type { PageModel, Span, TextLine } from './types'
import {
  buildLines,
  countSuspiciousChars,
  normalizeExtractedText,
  outputBaseName,
  toParagraphs,
  type RawTextItem,
  type TextLine as PdfTextLine,
} from '../textExtract'
import { pdfTextToMarkdown } from '../pdfToMarkdown'
import { chooseSlideLayout } from '../pptxSlides'

function span(text: string, x: number, width: number, extra: Partial<Span> = {}): Span {
  return {
    font: 'Helvetica', size: 11, color: [0, 0, 0], bold: false, italic: false, serif: false,
    text, x, width, ...extra,
  }
}
function line(text: string, x: number, y: number, width: number, extra: Partial<TextLine> = {}): TextLine {
  return {
    spans: [span(text, x, width, { size: extra.size ?? 11 })],
    x, y, width, height: 13, size: 11, baseline: y + 11, text, ...extra,
  }
}
function model(lines: TextLine[], extra: Partial<PageModel> = {}): PageModel {
  return {
    page: 1, width: 595, height: 842, lines, images: [], strokes: [], fills: [],
    charCount: lines.reduce((s, l) => s + l.text.length, 0), ...extra,
  }
}
const paraTexts = (m: PageModel, opts?: Parameters<typeof layoutPage>[1]) =>
  layoutPage(m, opts).blocks
    .filter((b) => b.kind === 'paragraph')
    .map((b) => (b.kind === 'paragraph' ? b.spans.map((s) => s.text).join('') : ''))

describe('M3 heading/body-size document model', () => {
  it('uses the document body size on a title-only page', () => {
    const layout = layoutPage(model([line('Annual Results', 50, 60, 220, { size: 22, height: 26 })]), {
      bodySize: 11,
    })
    const block = layout.blocks[0]
    expect(block.kind === 'paragraph' && block.heading).toBeTruthy()
  })

  it('does not promote a long large-print paragraph to a heading', () => {
    const long = line(
      'This large-print paragraph runs on for a whole sentence and then keeps going with more words to fill the measure.',
      50, 60, 480, { size: 16 },
    )
    expect(isHeadingLine(long, 11)).toBe(0)
    const short = line('Quarterly Results', 50, 60, 200, { size: 16 })
    expect(isHeadingLine(short, 11)).toBeGreaterThan(0)
  })
})

describe('M4 paragraph splitting at list/caption boundaries', () => {
  it('keeps an indented continuation with its paragraph when the previous line fills the measure', () => {
    const m = model([
      line('A wrapped paragraph whose first line fills the whole measure of the page', 50, 100, 450),
      line('continues here', 50, 114, 450),
      line('and an indented-looking continuation still belongs to it.', 80, 128, 420),
    ])
    expect(paraTexts(m)).toHaveLength(1)
  })

  it('splits a caption from the paragraph above it', () => {
    const m = model([
      line('Body text describing the chart in some detail for the reader here.', 50, 100, 450),
      line('Figure 1: Quarterly revenue by region.', 50, 114, 260, { size: 9 }),
      line('More body text follows the figure and its caption on the page.', 50, 140, 450),
    ])
    const texts = paraTexts(m)
    expect(texts.some((t) => t.startsWith('Figure 1:'))).toBe(true)
    expect(texts.find((t) => t.startsWith('Body text'))).not.toContain('Figure 1')
  })

  it('splits list items in the textExtract path and keeps Markdown numbering', () => {
    const mk = (text: string, y: number): PdfTextLine => ({
      page: 1, text, size: 11, x: 60, y, width: 300, bold: false,
    })
    const lines = [mk('1. First item', 700), mk('2. Second item', 686), mk('3. Third item', 672)]
    expect(toParagraphs(lines, 11)).toHaveLength(3)
    const md = pdfTextToMarkdown({
      pages: [{ page: 1, width: 595, height: 842, lines }],
      totalChars: 40,
      hasText: true,
    })
    expect(md).toContain('1. First item\n2. Second item\n3. Third item')
  })
})

describe('M9 detectColumns false positives / asymmetric / three-column', () => {
  it('does not call a table of contents two columns', () => {
    const lines: TextLine[] = []
    for (let i = 0; i < 6; i++) {
      lines.push(line(`Chapter ${i + 1} introduction and overview`, 50, 100 + i * 18, 240))
      lines.push(line(`${i * 12 + 3}`, 520, 100 + i * 18, 18))
    }
    expect(layoutPage(model(lines)).columns).toBe(1)
  })

  it('does not call two address blocks two columns', () => {
    const lines = [
      line('Sender Name', 50, 100, 90), line('1 Sender Street', 50, 114, 110), line('Sender Town', 50, 128, 90),
      line('Recipient Name', 340, 100, 110), line('2 Recipient Road', 340, 114, 120), line('Recipient City', 340, 128, 100),
    ]
    expect(layoutPage(model(lines)).columns).toBe(1)
  })

  it('detects an asymmetric sidebar + main column', () => {
    const lines: TextLine[] = []
    for (let i = 0; i < 6; i++) {
      lines.push(line(`Sidebar note ${i + 1} short`, 40, 100 + i * 16, 120))
      lines.push(line(`Main column sentence ${i + 1} with enough words to fill its measure.`, 200, 100 + i * 16, 340))
    }
    const layout = layoutPage(model(lines))
    expect(layout.columns).toBe(2)
    const texts = paraTexts(model(lines))
    expect(texts.join(' ')).toContain('Sidebar note 1')
  })

  it('detects three columns and orders them column by column', () => {
    const lines: TextLine[] = []
    for (let i = 0; i < 5; i++) {
      lines.push(line(`Alpha column line ${i + 1} text`, 40, 100 + i * 16, 150))
      lines.push(line(`Beta column line ${i + 1} text`, 225, 100 + i * 16, 150))
      lines.push(line(`Gamma column line ${i + 1} text`, 410, 100 + i * 16, 150))
    }
    const layout = layoutPage(model(lines))
    expect(layout.columns).toBe(3)
    const joined = layout.blocks
      .filter((b) => b.kind === 'paragraph')
      .map((b) => (b.kind === 'paragraph' ? b.spans.map((s) => s.text).join('') : ''))
      .join(' | ')
    expect(joined.indexOf('Alpha column line 5')).toBeLessThan(joined.indexOf('Beta column line 1'))
    expect(joined.indexOf('Beta column line 5')).toBeLessThan(joined.indexOf('Gamma column line 1'))
  })
})

describe('M8 ligatures / encoding', () => {
  it('normalises ligatures, soft hyphens and zero-width characters', () => {
    expect(normalizeExtractedText('ﬁle ﬂow ﬀect exam\u00adple a\u200bb')).toBe('file flow ffect example ab')
    expect(countSuspiciousChars('clean text')).toBe(0)
    expect(countSuspiciousChars('bad \ue000\ufffd text')).toBe(2)
  })

  it('applies normalisation in buildLines', () => {
    const item: RawTextItem = {
      str: 'The ﬁnal ﬁle', transform: [11, 0, 0, 11, 50, 700], width: 70, height: 11, fontName: 'g_d0_f1',
    }
    expect(buildLines([item], 1)[0].text).toBe('The final file')
  })
})

describe('M2 bold/size/width in buildLines', () => {
  it('a drop cap does not promote the line; bold comes from styles; width spans gaps', () => {
    const items: RawTextItem[] = [
      { str: 'A', transform: [36, 0, 0, 36, 50, 700], width: 24, height: 36, fontName: 'g_d0_f1' },
      { str: 'nnual report body text', transform: [11, 0, 0, 11, 78, 700], width: 130, height: 11, fontName: 'g_d0_f2' },
    ]
    const lines = buildLines(items, 1, { g_d0_f2: { fontFamily: 'Helvetica-Bold' } })
    expect(lines[0].size).toBe(11)
    expect(lines[0].width).toBeCloseTo(158, 0)
  })
})

describe('M5 stroke/fill extraction', () => {
  it('scales stroke width by the CTM and keeps rounded-corner borders', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    // A 1pt rule drawn under a 2x transform is a 2pt rule on the page.
    p.pushOperators(pushGraphicsState(), concatTransformationMatrix(2, 0, 0, 2, 0, 0))
    p.drawLine({ start: { x: 25, y: 350 }, end: { x: 200, y: 350 }, thickness: 1 })
    p.pushOperators(popGraphicsState())
    const [m] = await extractPdf(new Uint8Array(await doc.save()))
    const rule = m.strokes.find((s) => s.dir === 'h' && s.end - s.start > 200)
    expect(rule).toBeDefined()
    expect(rule!.width).toBeCloseTo(2, 1)
  })

  it('only rectangular fills become FillRects (a triangle is not cell shading)', async () => {
    const doc = await PDFDocument.create()
    const p = doc.addPage([595, 842])
    p.drawRectangle({ x: 50, y: 600, width: 120, height: 40, color: rgb(0.85, 0.9, 1) })
    p.drawSvgPath('M 300 200 L 420 200 L 360 120 Z', { color: rgb(1, 0.4, 0.4) })
    const [m] = await extractPdf(new Uint8Array(await doc.save()))
    expect(m.fills.some((f) => Math.abs(f.width - 120) < 2)).toBe(true)
    expect(m.fills.some((f) => f.x > 250)).toBe(false)
  })
})

describe('L2/L4 default font, core properties, filenames', () => {
  it('derives the default font from the document and carries title/author', async () => {
    const layout = layoutPage(model([line('Body text in Helvetica at ten points here.', 50, 100, 300, { size: 10 })]))
    const bytes = await buildDocx([layout], {
      pageBreak: true, strategies: {}, visualPages: {}, title: 'My Report', author: 'Ada',
    })
    const zip = await JSZip.loadAsync(bytes)
    const styles = await zip.file('word/styles.xml')!.async('string')
    expect(styles).toContain('Helvetica')
    const core = await zip.file('docProps/core.xml')!.async('string')
    expect(core).toContain('My Report')
    expect(core).toContain('Ada')
  })

  it('sanitises output base names', () => {
    expect(outputBaseName('.pdf', 'document')).toBe('document')
    expect(outputBaseName('a/b\\c.pdf', 'document')).toBe('c')
    expect(outputBaseName('Report.PDF', 'document')).toBe('Report')
    expect(outputBaseName('  spaced name .pdf', 'document')).toBe('spaced name')
  })
})

describe('M6 PPTX slide geometry', () => {
  it('chooses layout from the majority of pages, not page 1', () => {
    const layout = chooseSlideLayout([
      { width: 842, height: 595 },
      { width: 595, height: 842 },
      { width: 595, height: 842 },
      { width: 595, height: 842 },
    ])
    expect(layout.height).toBeGreaterThan(layout.width)
    expect(layout.mixed).toBe(true)
  })

  it('square pages get a near-square slide, not 16:9 letterbox', () => {
    const layout = chooseSlideLayout([{ width: 600, height: 600 }])
    expect(layout.width / layout.height).toBeLessThan(1.4)
    expect(layout.mixed).toBe(false)
  })
})

describe('footnotes (deferred High item, attempted)', () => {
  it('reconstructs a real Word footnote when the marker matches uniquely', async () => {
    const body = line('The claim needs a source.', 50, 100, 220, {
      spans: [
        span('The claim needs a source', 50, 200),
        span('1', 252, 5, { size: 8, superScript: true }),
        span('.', 258, 4),
      ],
    })
    const m = model(
      [
        body,
        line('1. Smith, J. (2024). A study of claims and their sources.', 50, 760, 320, { size: 9 }),
      ],
      { strokes: [{ dir: 'h', pos: 748, start: 50, end: 190, width: 0.7, color: [0, 0, 0] }] },
    )
    const layout = layoutPage(m, { bodySize: 11 })
    const texts = layout.blocks
      .filter((b) => b.kind === 'paragraph')
      .map((b) => (b.kind === 'paragraph' ? b.spans.map((s) => s.text).join('') : ''))
    expect(texts.join(' ')).not.toContain('Smith')
    const bytes = await buildDocx([layout], { pageBreak: true, strategies: {}, visualPages: {} })
    const zip = await JSZip.loadAsync(bytes)
    const footnotes = await zip.file('word/footnotes.xml')?.async('string')
    expect(footnotes).toContain('Smith')
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml).toContain('footnoteReference')
    expect(layoutToPreviewHtml(layout)).toContain('Smith')
  })
})

describe('M1/M7 single-pass extraction, metadata, cancellation, warnings', () => {
  it('extractPdfDocument returns pages, fonts and metadata in one pass', async () => {
    const doc = await PDFDocument.create()
    doc.setTitle('Quarterly Report')
    doc.setAuthor('Ada Lovelace')
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const p = doc.addPage([595, 842])
    p.drawText('Hello metadata world', { x: 50, y: 780, size: 12, font: f })
    const result = await extractPdfDocument(new Uint8Array(await doc.save()))
    expect(result.pages).toHaveLength(1)
    expect(result.title).toBe('Quarterly Report')
    expect(result.author).toBe('Ada Lovelace')
    expect(Array.isArray(result.fonts)).toBe(true)
  })

  it('honours an abort signal', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([595, 842])
    const bytes = new Uint8Array(await doc.save())
    const controller = new AbortController()
    controller.abort()
    await expect(extractPdfDocument(bytes, undefined, controller.signal)).rejects.toThrow(/cancel/i)
  })

  it('surfaces extraction warnings as layout notes instead of swallowing them', () => {
    const layout = layoutPage(
      model([line('Body text on the page here.', 50, 100, 220)], {
        warnings: ['Vector extraction failed on this page; tables may be missing.'],
      }),
    )
    expect(layout.notes?.join(' ')).toContain('Vector extraction failed')
  })
})

describe('generated-PDF end-to-end (footnote + columns)', () => {
  it('reconstructs a footnote from a real generated PDF', async () => {
    const doc = await PDFDocument.create()
    const f = await doc.embedFont(StandardFonts.Helvetica)
    const p = doc.addPage([595, 842])
    const body =
      'The committee published its findings after a long review of the evidence presented by witnesses.'
    p.drawText(body, { x: 50, y: 760, size: 11, font: f })
    p.drawText('1', { x: 50 + f.widthOfTextAtSize(body, 11) + 1, y: 764, size: 8, font: f })
    p.drawText('Further discussion of the method follows in the next section of this report.', {
      x: 50, y: 742, size: 11, font: f,
    })
    p.drawLine({ start: { x: 50, y: 110 }, end: { x: 190, y: 110 }, thickness: 0.7 })
    p.drawText('1. Committee minutes, March 2024, appendix B.', { x: 50, y: 92, size: 9, font: f })
    const [m] = await extractPdf(new Uint8Array(await doc.save()))
    const layout = layoutPage(m, { bodySize: 11 })
    const bytes = await buildDocx([layout], { pageBreak: true, strategies: {}, visualPages: {} })
    const zip = await JSZip.loadAsync(bytes)
    const footnotes = await zip.file('word/footnotes.xml')?.async('string')
    expect(footnotes).toContain('Committee minutes')
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml.match(/<w:footnoteReference /g)).toHaveLength(1)
    expect(xml).not.toContain('appendix B')
  })
})
