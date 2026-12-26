import { describe, expect, it } from 'vitest'
import { analyzePage } from './analyze'
import type { FillRect, ImageBlock, PageModel, TextLine } from './types'

function line(text: string, x = 50, y = 100, width = 300, size = 11): TextLine {
  return {
    spans: [{ font: 'Helvetica', size, color: [0, 0, 0], bold: false, italic: false, serif: false, text, x, width }],
    x,
    y,
    width,
    height: size,
    size,
    baseline: y + size,
    text,
  }
}

function image(width: number, height: number): ImageBlock {
  return { x: 25, y: 25, width, height, png: new Uint8Array(), pxWidth: width, pxHeight: height }
}

function fill(width: number, height: number, x = 50, y = 100): FillRect {
  return { x, y, width, height, color: [0.2, 0.4, 0.8] }
}

function model(over: Partial<PageModel>): PageModel {
  const lines = over.lines ?? []
  return {
    page: 1,
    width: 595,
    height: 842,
    lines,
    images: [],
    strokes: [],
    fills: [],
    charCount: lines.reduce((s, l) => s + l.text.length, 0),
    ...over,
  }
}

describe('analyzePage routing (C8)', () => {
  it('keeps short real text editable instead of discarding it to OCR/visual', () => {
    const m = model({ lines: [line('Dear Ana, meeting moved to 3pm.', 50, 100, 190)] })
    for (const ocr of [true, false]) {
      const a = analyzePage(m, { ocr })
      expect(a.strategy).toBe('object')
      expect(a.review).toBe(false)
    }
  })

  it('keeps a heading-only page and a blank page as editable object pages', () => {
    expect(analyzePage(model({ lines: [line('Chapter 1', 50, 100, 120, 24)] }), { ocr: true }).strategy).toBe('object')
    const blank = analyzePage(model({}), { ocr: true })
    expect(blank.strategy).toBe('object')
    expect(blank.review).toBe(false)
    expect(blank.reason).toMatch(/blank/i)
  })

  it('routes a scan with a caption to OCR/visual and flags it, however long the caption', () => {
    const m = model({
      lines: [line('Figure 1: scanned report page with caption text here', 50, 800, 400)],
      images: [image(545, 770)],
    })
    const ocr = analyzePage(m, { ocr: true })
    expect(ocr.strategy).toBe('ocr')
    expect(ocr.review).toBe(true)
    expect(ocr.reason).toMatch(/caption/i)
    const visual = analyzePage(m, { ocr: false })
    expect(visual.strategy).toBe('visual')
    expect(visual.review).toBe(true)
  })

  it('routes a textless scan to OCR/visual, but keeps a small image-only page editable', () => {
    const scan = model({ images: [image(545, 770)] })
    expect(analyzePage(scan, { ocr: true }).strategy).toBe('ocr')
    expect(analyzePage(scan, { ocr: false }).strategy).toBe('visual')
    const logo = analyzePage(model({ images: [image(100, 100)] }), { ocr: true })
    expect(logo.strategy).toBe('object')
    expect(logo.review).toBe(false)
  })

  it('keeps an image-dominated page with a substantial text layer editable but flagged', () => {
    const lines = Array.from({ length: 24 }, (_, i) =>
      line(`Body text line ${i + 1} with enough words to be a real text layer.`, 50, 60 + i * 16, 450),
    )
    const a = analyzePage(model({ lines, images: [image(545, 770)] }), { ocr: true })
    expect(a.strategy).toBe('object')
    expect(a.review).toBe(true)
    expect(a.reason).toMatch(/image/i)
  })

  it('does not send a chart with real labels to OCR; flags the graphics instead', () => {
    const m = model({
      lines: [
        line('Sales by quarter', 50, 50, 160, 14),
        line('Q1 Q2 Q3 Q4 values in millions', 50, 700, 260),
      ],
      // Bar-chart bars: large fills, many filled paths, real labels.
      fills: Array.from({ length: 8 }, (_, i) => fill(48, 180 + i * 30, 70 + i * 60, 420 - i * 30)),
      glyphPaths: 80,
    })
    const a = analyzePage(m, { ocr: true })
    expect(a.strategy).toBe('object')
    expect(a.review).toBe(true)
    expect(a.reason).toMatch(/graphics|chart/i)
  })

  it('routes outlined text with no text layer to OCR/visual', () => {
    const m = model({
      fills: Array.from({ length: 120 }, (_, i) => fill(7, 10, 50 + (i % 30) * 14, 100 + Math.floor(i / 30) * 18)),
      glyphPaths: 120,
    })
    const ocr = analyzePage(m, { ocr: true })
    expect(ocr.strategy).toBe('ocr')
    expect(ocr.vectorText).toBe(true)
    expect(ocr.review).toBe(true)
    expect(analyzePage(m, { ocr: false }).strategy).toBe('visual')
  })

  it('keeps real text editable when outlined text is mixed in, and flags it', () => {
    const lines = Array.from({ length: 10 }, (_, i) =>
      line(`Real paragraph line ${i + 1} that must not be replaced by OCR guesses.`, 50, 300 + i * 16, 450),
    )
    const m = model({
      lines,
      fills: Array.from({ length: 160 }, (_, i) => fill(8, 12, 50 + (i % 32) * 14, 80 + Math.floor(i / 32) * 20)),
      glyphPaths: 200,
    })
    const a = analyzePage(m, { ocr: true })
    expect(a.strategy).toBe('object')
    expect(a.review).toBe(true)
    expect(a.vectorText).toBe(true)
    expect(a.reason).toMatch(/outlines/i)
  })

  it('flags a large photo with only a caption for review without discarding the caption', () => {
    const m = model({
      lines: [line('A photograph caption that is fairly long and descriptive text', 50, 700, 450)],
      images: [image(495, 400)],
    })
    const a = analyzePage(m, { ocr: true })
    expect(a.strategy).toBe('object')
    expect(a.review).toBe(true)
  })

  it('leaves a normal text page unflagged', () => {
    const lines = Array.from({ length: 30 }, (_, i) =>
      line(`Normal paragraph text line with several words in it ${i + 1}.`, 50, 80 + i * 15, 450),
    )
    const a = analyzePage(model({ lines }), { ocr: true })
    expect(a.strategy).toBe('object')
    expect(a.review).toBe(false)
    expect(a.textCoverage).toBeGreaterThan(0.05)
  })
})
