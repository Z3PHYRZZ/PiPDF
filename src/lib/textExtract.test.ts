import { beforeAll, describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import {
  analyzeOperators,
  bodyFontSize,
  buildLines,
  filterHiddenItems,
  isHeading,
  toParagraphs,
  type PdfText,
  type RawTextItem,
  type TextLine,
} from './textExtract'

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

function item(text: string, x: number, y: number, width: number, size = 11): RawTextItem {
  return { str: text, transform: [size, 0, 0, size, x, y], width, height: size, fontName: 'g_d0_f1' }
}

describe('buildLines (audit C5)', () => {
  it('inserts a space on a word-sized gap but not inside a word', () => {
    // "Hel" + "lo" adjacent, then an 8pt gap before "World": the old code
    // joined all three with '' and produced "HelloWorld".
    const lines = buildLines(
      [item('Hel', 50, 700, 16.5), item('lo', 66.5, 700, 8.6), item('World', 83.1, 700, 28.7)],
      1,
    )
    expect(lines).toHaveLength(1)
    expect(lines[0].text).toBe('Hello World')
  })

  it('orders two columns instead of interleaving rows', () => {
    const items: RawTextItem[] = []
    for (let i = 0; i < 4; i++) {
      items.push(item(`Left column sentence ${i + 1} ends here.`, 50, 780 - i * 20, 170))
      items.push(item(`Right column sentence ${i + 1} ends.`, 330, 780 - i * 20, 155))
    }
    const lines = buildLines(items, 1)
    expect(lines.map((l) => l.text)).toEqual([
      'Left column sentence 1 ends here.',
      'Left column sentence 2 ends here.',
      'Left column sentence 3 ends here.',
      'Left column sentence 4 ends here.',
      'Right column sentence 1 ends.',
      'Right column sentence 2 ends.',
      'Right column sentence 3 ends.',
      'Right column sentence 4 ends.',
    ])
    expect(lines[0].column).toBe(0)
    expect(lines[4].column).toBe(1)
    const paragraphs = toParagraphs(lines, 11)
    expect(paragraphs[0].join(' ')).toContain('Left column sentence 4')
    expect(paragraphs[0].join(' ')).not.toContain('Right column')
  })

  it('splits a same-baseline row at a large gap even without columns', () => {
    const lines = buildLines(
      [item('Left part of the row', 50, 700, 100), item('Right part', 400, 700, 60)],
      1,
    )
    expect(lines.map((l) => l.text)).toEqual(['Left part of the row', 'Right part'])
  })
})

describe('filterHiddenItems (audit C3)', () => {
  // Fake OPS table: analyzeOperators only needs the mapping.
  const OPS = {
    save: 1,
    restore: 2,
    transform: 3,
    setGState: 4,
    setTextRenderingMode: 5,
    setFillRGBColor: 6,
    setFillGray: 7,
    constructPath: 8,
    fill: 9,
    clip: 10,
    eoClip: 11,
    showText: 12,
    showSpacedText: 13,
    paintImageXObject: 14,
  }
  const glyphs = (text: string) => [[...text].map((unicode) => ({ unicode }))]
  const show = (text: string) => [OPS.showText, glyphs(text)] as const

  it('drops white-on-white, invisible-mode, transparent and covered items', () => {
    const ops: (readonly [number, unknown])[] = [
      [OPS.setFillRGBColor, { 0: 0, 1: 0, 2: 0 }],
      show('Visible text'),
      [OPS.setFillRGBColor, { 0: 255, 1: 255, 2: 255 }],
      show('WhiteSecret'),
      [OPS.setTextRenderingMode, [3]],
      [OPS.setFillRGBColor, { 0: 0, 1: 0, 2: 0 }],
      show('RenderMode3Secret'),
      [OPS.setTextRenderingMode, [0]],
      [OPS.setGState, [[['ca', 0]]]],
      show('AlphaZeroSecret'),
      [OPS.setGState, [[['ca', 1]]]],
      show('CoveredSecret'),
      // Opaque black box painted over the previous line (y 690-720).
      [OPS.constructPath, [[19], [40, 690, 220, 30], [40, 690, 260, 720]]],
      [OPS.fill, null],
      // White text on a black box painted first is visible.
      [OPS.constructPath, [[19], [40, 590, 220, 30], [40, 590, 260, 620]]],
      [OPS.fill, null],
      [OPS.setFillRGBColor, { 0: 255, 1: 255, 2: 255 }],
      show('WhiteOnBlackVisible'),
    ]
    const items = [
      item('Visible text', 50, 780, 70),
      item('WhiteSecret', 50, 740, 65),
      item('RenderMode3Secret', 50, 710, 110),
      item('AlphaZeroSecret', 50, 670, 90),
      item('CoveredSecret', 50, 700, 80),
      item('WhiteOnBlackVisible', 50, 600, 110),
    ]
    const visible = filterHiddenItems(
      items,
      analyzeOperators(
        ops.map(([fn]) => fn),
        ops.map(([, args]) => args),
        OPS,
      ),
    )
    expect(visible.map((i) => i.str)).toEqual(['Visible text', 'WhiteOnBlackVisible'])
  })
})

describe('filterHiddenItems curved fills (ellipse label bug)', () => {
  // Real generator-shaped fixture: pdf-lib shapes (the same calls
  // pptxToPdf makes for slide shapes) read back through the real pdf.js
  // operator list. pdf.js's constructPath minMax ignores curveTo segments,
  // so an ellipse fill used to arrive as a degenerate point and its white
  // label was dropped as white-on-white, while rectangle labels survived.
  let kept: string

  beforeAll(async () => {
    const {
      appendBezierCurve,
      clip,
      endPath,
      moveTo,
      popGraphicsState,
      pushGraphicsState,
      setTextRenderingMode,
      TextRenderingMode,
    } = await import('pdf-lib')
    const doc = await PDFDocument.create()
    const p = doc.addPage([960, 540])
    const bold = await doc.embedFont(StandardFonts.HelveticaBold)
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const white = rgb(1, 1, 1)
    // Slide background, then shape labels in white (slide 5 of the
    // fidelity deck: rectangle / oval / circle at these positions).
    p.drawRectangle({ x: 0, y: 0, width: 960, height: 540, color: white })
    p.drawRectangle({ x: 50.4, y: 309.6, width: 165.6, height: 108, color: rgb(192 / 255, 0, 0) })
    p.drawText('Rectangle', { x: 85.41, y: 360.6, size: 20, font: bold, color: white })
    p.drawEllipse({
      x: 522,
      y: 363.6,
      xScale: 82.8,
      yScale: 54,
      color: rgb(31 / 255, 78 / 255, 121 / 255),
    })
    p.drawText('Oval', { x: 500.52, y: 360.6, size: 20, font: bold, color: white })
    p.drawEllipse({ x: 850, y: 363.6, xScale: 45, yScale: 45, color: rgb(31 / 255, 111 / 255, 61 / 255) })
    p.drawText('Circle', { x: 824, y: 356.6, size: 20, font: bold, color: white })

    // Privacy cases that must stay hidden.
    p.drawEllipse({ x: 150, y: 210, xScale: 90, yScale: 40, color: white })
    p.drawText('WhiteEllipseSecret', { x: 88, y: 205, size: 14, font, color: white })
    p.drawText('EllipseCoveredSecret', { x: 330, y: 205, size: 14, font })
    p.drawEllipse({ x: 420, y: 212, xScale: 110, yScale: 40, color: rgb(0.1, 0.1, 0.4) })
    p.drawText('CoveredSecret', { x: 600, y: 205, size: 14, font })
    p.drawRectangle({ x: 590, y: 195, width: 180, height: 30, color: rgb(0, 0, 0) })
    p.drawText('WhiteSecret', { x: 800, y: 205, size: 14, font, color: white })
    p.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.Invisible))
    p.drawText('RenderMode3Secret', { x: 50, y: 110, size: 14, font })
    p.pushOperators(popGraphicsState())
    p.drawText('AlphaZeroSecret', { x: 300, y: 110, size: 14, font, opacity: 0 })
    p.drawText('VisibleNormal', { x: 550, y: 110, size: 14, font })

    // Ellipse clip path: text inside it is visible, text outside is not.
    const kappa = 0.5523
    p.pushOperators(
      pushGraphicsState(),
      moveTo(80, 45),
      appendBezierCurve(80, 45 - 30 * kappa, 200 - 120 * kappa, 15, 200, 15),
      appendBezierCurve(200 + 120 * kappa, 15, 320, 45 - 30 * kappa, 320, 45),
      appendBezierCurve(320, 45 + 30 * kappa, 200 + 120 * kappa, 75, 200, 75),
      appendBezierCurve(200 - 120 * kappa, 75, 80, 45 + 30 * kappa, 80, 45),
      clip(),
      endPath(),
    )
    p.drawText('ClippedInVisible', { x: 140, y: 40, size: 14, font })
    p.drawText('ClippedOutSecret', { x: 600, y: 40, size: 14, font })
    p.pushOperators(popGraphicsState())

    const bytes = new Uint8Array(await doc.save())
    // The legacy build is the Node-runnable pdf.js; its operator list is
    // the same one extractPdfText replays in the browser.
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs' as string)
    const pdf = await pdfjs.getDocument({ data: bytes }).promise
    try {
      const page = await pdf.getPage(1)
      const content = await page.getTextContent()
      const operators = await page.getOperatorList()
      const items = filterHiddenItems(
        content.items as RawTextItem[],
        analyzeOperators(operators.fnArray, operators.argsArray, pdfjs.OPS as Record<string, number>),
      )
      kept = buildLines(items, 1)
        .map((l) => l.text)
        .join('\n')
    } finally {
      await pdf.destroy()
    }
  })

  it('keeps white labels on ellipse/circle fills, like rectangle labels', () => {
    expect(kept).toContain('Rectangle')
    expect(kept).toContain('Oval')
    expect(kept).toContain('Circle')
    expect(kept).toContain('VisibleNormal')
    expect(kept).toContain('ClippedInVisible')
  })

  it('still drops white-on-white, covered, invisible-mode, transparent and clipped-out text', () => {
    expect(kept).not.toContain('WhiteEllipseSecret')
    expect(kept).not.toContain('EllipseCoveredSecret')
    expect(kept).not.toContain('CoveredSecret')
    expect(kept).not.toContain('WhiteSecret')
    expect(kept).not.toContain('RenderMode3Secret')
    expect(kept).not.toContain('AlphaZeroSecret')
    expect(kept).not.toContain('ClippedOutSecret')
  })
})

describe('analyzeOperators path boxes', () => {
  // Fake OPS table with the real pdf.js DrawOPS path codes.
  const OPS = {
    save: 1,
    restore: 2,
    setFillRGBColor: 6,
    constructPath: 8,
    fill: 9,
    showText: 12,
    moveTo: 13,
    lineTo: 14,
    curveTo: 15,
    curveTo2: 16,
    curveTo3: 17,
    closePath: 18,
    rectangle: 19,
    endPath: 20,
  }
  const glyphs = (text: string) => [[...text].map((unicode) => ({ unicode }))]
  const run = (ops: (readonly [number, unknown])[], items: RawTextItem[]) =>
    filterHiddenItems(
      items,
      analyzeOperators(
        ops.map(([fn]) => fn),
        ops.map(([, args]) => args),
        OPS,
      ),
    ).map((i) => i.str)

  it('credits the painted curve, not its control-point box, as background', () => {
    // Dark curved fill whose control point reaches x=800 while the curve
    // itself only reaches x≈378 (pdf.js minMax for this path is the lone
    // moveTo point). White text centred at x=400 sits on the white page
    // near the shape and must stay hidden; white text over the curve's
    // own box is on the fill and survives.
    const ops: (readonly [number, unknown])[] = [
      [OPS.setFillRGBColor, { 0: 31, 1: 78, 2: 121 }],
      [OPS.constructPath, [[13, 15, 18], [40, 600, 800, 615, 40, 630, 40, 630], [40, 600, 40, 600]]],
      [OPS.fill, null],
      [OPS.setFillRGBColor, { 0: 255, 1: 255, 2: 255 }],
      [OPS.showText, glyphs('OnCurveVisible')],
      [OPS.showText, glyphs('NearCurveSecret')],
    ]
    const items = [item('OnCurveVisible', 180, 610, 40), item('NearCurveSecret', 380, 610, 40)]
    expect(run(ops, items)).toEqual(['OnCurveVisible'])
  })

  it('parses curveTo2/curveTo3 segments into the path box', () => {
    const analysis = analyzeOperators(
      [OPS.setFillRGBColor, OPS.constructPath, OPS.fill],
      [
        { 0: 0, 1: 0, 2: 0 },
        [
          [13, 16, 17, 18],
          [100, 100, 200, 100, 200, 200, 100, 300, 100, 200],
          [100, 100, 100, 100],
        ],
        null,
      ],
      OPS,
    )
    expect(analysis.paints).toHaveLength(1)
    const paint = analysis.paints[0]
    expect(paint.x0).toBeCloseTo(100)
    expect(paint.y0).toBeCloseTo(100)
    expect(paint.x1).toBeCloseTo(200)
    // Second cubic peaks at y = 200 + 300 * 4/27 ≈ 244.4, past its endpoints.
    expect(paint.y1).toBeCloseTo(244.4, 1)
  })

  it('unions path segments built across q/Q and forgets an ended path', () => {
    // One current path built in two constructPath steps (q/Q between, as
    // pdf-lib emits shapes): white text over the second half is on the fill.
    const split: (readonly [number, unknown])[] = [
      [OPS.setFillRGBColor, { 0: 0, 1: 0, 2: 0 }],
      [OPS.constructPath, [[19], [40, 600, 80, 40], [40, 600, 120, 640]]],
      [OPS.save, null],
      [OPS.constructPath, [[19], [120, 600, 80, 40], [120, 600, 200, 640]]],
      [OPS.restore, null],
      [OPS.fill, null],
      [OPS.setFillRGBColor, { 0: 255, 1: 255, 2: 255 }],
      [OPS.showText, glyphs('SecondHalfVisible')],
    ]
    expect(run(split, [item('SecondHalfVisible', 140, 612, 40)])).toEqual(['SecondHalfVisible'])

    // A path discarded with endPath paints nothing, even if a fill follows.
    const ended: (readonly [number, unknown])[] = [
      [OPS.setFillRGBColor, { 0: 0, 1: 0, 2: 0 }],
      [OPS.constructPath, [[19], [40, 600, 160, 40], [40, 600, 200, 640]]],
      [OPS.endPath, null],
      [OPS.fill, null],
      [OPS.setFillRGBColor, { 0: 255, 1: 255, 2: 255 }],
      [OPS.showText, glyphs('PhantomBoxSecret')],
    ]
    expect(run(ended, [item('PhantomBoxSecret', 100, 612, 40)])).toEqual([])
  })
})
