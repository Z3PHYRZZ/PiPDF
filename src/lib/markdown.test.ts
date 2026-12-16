import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { pdfTextToMarkdown } from './pdfToMarkdown'
import { markdownToPdf, parseMarkdown } from './markdownToPdf'
import { bodyFontSize, type PdfText } from './textExtract'

function page(lines: { text: string; size: number; y: number }[]) {
  return {
    page: 1,
    width: 595,
    height: 842,
    lines: lines.map((l) => ({
      page: 1,
      text: l.text,
      size: l.size,
      x: 60,
      y: l.y,
      width: l.text.length * 5,
      bold: false,
    })),
  }
}

const doc: PdfText = {
  totalChars: 200,
  hasText: true,
  pages: [
    page([
      { text: 'Chapter One', size: 20, y: 760 },
      { text: 'Body text that is long enough to be a paragraph.', size: 11, y: 720 },
      { text: 'It continues on the next line.', size: 11, y: 706 },
    ]),
    page([{ text: 'Second page paragraph.', size: 11, y: 760 }]),
  ],
}

describe('pdfTextToMarkdown', () => {
  it('turns a large line into a heading and keeps body as paragraphs', () => {
    const md = pdfTextToMarkdown(doc)
    expect(md).toMatch(/^# Chapter One/m)
    expect(md).toContain('Body text that is long enough to be a paragraph. It continues on the next line.')
    expect(md).toContain('Second page paragraph.')
  })

  it('separates pages with a horizontal rule by default, or a blank line when off', () => {
    expect(pdfTextToMarkdown(doc)).toContain('---')
    expect(pdfTextToMarkdown(doc, { pageBreaks: false })).not.toContain('\n---\n')
  })

  it('derives body size from character-weighted mode', () => {
    expect(bodyFontSize(doc)).toBe(11)
  })
})

describe('parseMarkdown', () => {
  it('parses headings, lists, code and rules', () => {
    const blocks = parseMarkdown('# Title\n\nSome text.\n\n- one\n- two\n\n1. a\n2. b\n\n```\ncode\n```\n\n---')
    const kinds = blocks.map((b) => b.kind)
    expect(kinds).toEqual(['heading', 'paragraph', 'list', 'list', 'code', 'rule'])
    const firstList = blocks[2] as { kind: 'list'; ordered: boolean; items: string[] }
    expect(firstList.ordered).toBe(false)
    expect(firstList.items).toEqual(['one', 'two'])
  })
})

describe('markdownToPdf', () => {
  it('produces a PDF with the expected number of pages', async () => {
    const md = '# Heading\n\n' + 'word '.repeat(2000)
    const { bytes, pageCount } = await markdownToPdf(md, { pageSize: 'a4', margin: 56, fontSize: 11 })
    expect(bytes.length).toBeGreaterThan(1000)
    expect(pageCount).toBeGreaterThan(1)
    const back = await PDFDocument.load(bytes)
    expect(back.getPageCount()).toBe(pageCount)
    expect(back.getPage(0).getWidth()).toBe(595)
  })
})
