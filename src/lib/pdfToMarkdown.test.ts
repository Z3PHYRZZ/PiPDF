import { describe, expect, it } from 'vitest'
import { pdfTextToMarkdown, escapeMarkdown } from './pdfToMarkdown'
import {
  buildLines,
  pdfTextToPlainText,
  stripRepeatedHeadersFooters,
  type PdfText,
  type TextLine,
} from './textExtract'

function line(partial: Partial<TextLine> & { text: string }): TextLine {
  return { page: 1, size: 11, x: 60, y: 700, width: partial.text.length * 5, bold: false, ...partial }
}
function doc(lines: TextLine[]): PdfText {
  return {
    totalChars: lines.reduce((s, l) => s + l.text.length, 0),
    hasText: true,
    emptyPages: 0,
    pages: [{ page: 1, width: 595, height: 842, lines }],
  }
}
const body = (y: number) =>
  line({ text: 'Body paragraph text that carries the dominant font size for the page.', y, width: 380 })

describe('H7 markdown quality', () => {
  it('judges a repeated heading by its own size, not the first occurrence', () => {
    const md = pdfTextToMarkdown(doc([
      line({ text: 'Results', y: 760 }),
      body(730),
      line({ text: 'Results', size: 20, y: 680, width: 90 }),
      body(640),
    ]))
    expect(md).toContain('# Results')
  })

  it('escapes markdown structure in source text', () => {
    const md = pdfTextToMarkdown(doc([
      body(760),
      line({ text: '*stars* and [brackets] and `code`', y: 720, width: 220 }),
      line({ text: '# not a heading in the source', y: 690, width: 220 }),
    ]))
    expect(md).toContain('\\*stars\\*')
    expect(md).toContain('\\[brackets\\]')
    expect(md).toContain('\\# not a heading')
    expect(escapeMarkdown('1. numbered thing')).toBe('1\\. numbered thing')
  })

  it('repairs hyphenation and joins multi-line headings', () => {
    const md = pdfTextToMarkdown(doc([
      line({ text: 'A Very Long', size: 20, y: 780, width: 140 }),
      line({ text: 'Heading Here', size: 20, y: 752, width: 150 }),
      line({ text: 'This is an exam-', y: 710, width: 300 }),
      line({ text: 'ple of hyphenation in body text that continues on.', y: 696, width: 340 }),
    ]))
    expect(md).toContain('# A Very Long Heading Here')
    expect(md).toContain('example of hyphenation')
    expect(md).not.toContain('exam- ple')
  })

  it('emits lists, tables, links and bold lines', () => {
    const md = pdfTextToMarkdown(doc([
      body(790),
      line({ text: '• First bullet item', y: 750, x: 76, width: 160 }),
      line({ text: '• Second bullet item', y: 734, x: 76, width: 170 }),
      line({ text: 'Name', y: 700, x: 60, width: 40 }),
      line({ text: 'Qty', y: 700, x: 260, width: 30 }),
      line({ text: 'Apple', y: 684, x: 60, width: 40 }),
      line({ text: '3', y: 684, x: 260, width: 8 }),
      line({ text: 'Pear', y: 668, x: 60, width: 34 }),
      line({ text: '5', y: 668, x: 260, width: 8 }),
      line({ text: 'Example documentation', y: 630, width: 180, link: 'https://example.com/docs' }),
      line({ text: 'Important note', y: 600, width: 120, bold: true }),
    ]))
    expect(md).toContain('- First bullet item\n- Second bullet item')
    expect(md).toContain('| Name | Qty |')
    expect(md).toContain('| Apple | 3 |')
    expect(md).toContain('[Example documentation](https://example.com/docs)')
    expect(md).toContain('**Important note**')
  })
})

describe('H8 plain text + textExtract helpers', () => {
  it('plain text is reading-order paragraphs with page headers', () => {
    const text = pdfTextToPlainText(doc([
      line({ text: 'First line of a para-', y: 760, width: 300 }),
      line({ text: 'graph that wraps here.', y: 746, width: 300 }),
    ]))
    expect(text).toContain('--- Page 1 ---')
    expect(text).toContain('First line of a paragraph that wraps here.')
  })

  it('bold comes from pdf.js styles, not the internal font id', () => {
    const lines = buildLines(
      [{ str: 'Bold words', transform: [11, 0, 0, 11, 60, 700], width: 70, height: 11, fontName: 'g_d1_f1' }],
      1,
      { g_d1_f1: { fontFamily: 'Times-Bold' } },
    )
    expect(lines[0].bold).toBe(true)
  })

  it('strips repeated headers/footers in bottom-up coordinates', () => {
    const pages = [1, 2, 3].map((page) => ({
      page,
      width: 595,
      height: 842,
      lines: [
        line({ page, text: 'Quarterly Report', y: 800 }),
        line({ page, text: `Body of page ${page}`, y: 700 }),
        line({ page, text: `Page ${page}`, y: 30 }),
      ],
    }))
    expect(stripRepeatedHeadersFooters(pages)).toBe(6)
    expect(pages[0].lines.map((l) => l.text)).toEqual(['Body of page 1'])
  })
})
