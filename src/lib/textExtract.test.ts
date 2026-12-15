import { describe, expect, it } from 'vitest'
import { bodyFontSize, isHeading, toParagraphs, type PdfText, type TextLine } from './textExtract'

function line(partial: Partial<TextLine> & { text: string }): TextLine {
  return {
    page: 1,
    size: 11,
    x: 60,
    y: 700,
    width: partial.text.length * 5,
    bold: false,
    ...partial,
  }
}

describe('isHeading', () => {
  it('treats a much larger line as a heading', () => {
    expect(isHeading(line({ text: 'Chapter One', size: 22 }), 11)).toBe(true)
  })

  it('treats a short sentence without terminal punctuation as a heading', () => {
    expect(isHeading(line({ text: 'Introduction', size: 13.5 }), 11)).toBe(true)
  })

  it('does not treat a normal sentence as a heading', () => {
    expect(isHeading(line({ text: 'This line ends with a full stop.', size: 11 }), 11)).toBe(false)
  })

  it('does not promote a long line even when slightly larger', () => {
    const long = 'x'.repeat(90)
    expect(isHeading(line({ text: long, size: 13.5 }), 11)).toBe(false)
  })
})

describe('bodyFontSize', () => {
  it('picks the size carrying the most characters', () => {
    const text: PdfText = {
      totalChars: 100,
      hasText: true,
      pages: [
        {
          page: 1,
          width: 595,
          height: 842,
          lines: [
            line({ text: 'Title', size: 24 }),
            line({ text: 'a'.repeat(80), size: 12 }),
            line({ text: 'b'.repeat(40), size: 11 }),
          ],
        },
      ],
    }
    expect(bodyFontSize(text)).toBe(12)
  })
})

describe('toParagraphs', () => {
  it('joins wrapped lines into one paragraph', () => {
    const lines = [
      line({ text: 'The first half of a sentence', y: 700 }),
      line({ text: 'and the second half of it.', y: 686 }),
    ]
    const paragraphs = toParagraphs(lines, 11)
    expect(paragraphs).toHaveLength(1)
    expect(paragraphs[0]).toEqual(['The first half of a sentence', 'and the second half of it.'])
  })

  it('starts a new paragraph after a large vertical gap', () => {
    const lines = [
      line({ text: 'End of section one.', y: 700 }),
      line({ text: 'Start of section two.', y: 640 }),
    ]
    expect(toParagraphs(lines, 11)).toHaveLength(2)
  })

  it('splits a heading into its own paragraph', () => {
    const lines = [
      line({ text: 'Chapter 3', size: 20, y: 700 }),
      line({ text: 'Body text follows here.', size: 11, y: 660 }),
    ]
    const paragraphs = toParagraphs(lines, 11)
    expect(paragraphs[0]).toEqual(['Chapter 3'])
    expect(paragraphs[1]).toEqual(['Body text follows here.'])
  })
})
