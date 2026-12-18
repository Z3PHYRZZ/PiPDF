/**
 * DOCX generation from the reconstructed layout model.
 *
 * Uses docx@9: sections with real page size/margins, paragraphs of styled
 * TextRuns, editable Tables (column widths, borders, shading, merged cells,
 * row heights), inline or anchored images, and embedded font programs.
 */
import type { EmbeddedFont, ImageBlock, PageLayout, ParagraphBlock, Rgb, Span, TableCellModel, TableModel } from './types'

export type BuildDocxOptions = {
  /** Render pages marked "visual" as full-page images. */
  pageBreak: boolean
  /** Per-page strategy map, indexed by 1-based page number. */
  strategies: Record<number, 'object' | 'ocr' | 'visual'>
  /** High-resolution page PNGs for visual-fallback pages. */
  visualPages: Record<number, { png: Uint8Array; width: number; height: number }>
  /** Embedded font programs to include in the docx package. */
  fonts?: EmbeddedFont[]
}

type DocxModule = typeof import('docx')

const TWIPS_PER_PT = 20
/** docx image dimensions are in px at 96 dpi; PDF points are 72 dpi. */
const PX_PER_PT = 96 / 72
const EMU_PER_PT = 12700

function hex(color: [number, number, number]): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')
  return `${c(color[0])}${c(color[1])}${c(color[2])}`
}

function textRun(docx: DocxModule, span: Span) {
  return new docx.TextRun({
    text: span.text,
    font: span.font,
    size: Math.max(2, Math.round(span.size * 2)),
    bold: span.bold || undefined,
    italics: span.italic || undefined,
    color: hex(span.color),
  })
}

function alignmentOf(docx: DocxModule, align: ParagraphBlock['align']) {
  switch (align) {
    case 'center':
      return docx.AlignmentType.CENTER
    case 'right':
      return docx.AlignmentType.RIGHT
    case 'justify':
      return docx.AlignmentType.JUSTIFIED
    default:
      return docx.AlignmentType.LEFT
  }
}

function paragraphBlock(docx: DocxModule, block: ParagraphBlock, pageBreakBefore: boolean) {
  const heading = block.heading ?? 0
  // Word line spacing: AUTO expects a multiple in 240ths of a line; EXACT expects twips.
  // Use an exact line pitch derived from the PDF baselines so Word keeps the layout.
  const lineTwips = Math.max(1, Math.round(block.lineHeight * TWIPS_PER_PT))
  const indent: Record<string, number> = {}
  if (block.leftIndent && block.leftIndent > 0.5) indent.left = Math.round(block.leftIndent * TWIPS_PER_PT)
  if (block.rightIndent && block.rightIndent > 0.5) indent.right = Math.round(block.rightIndent * TWIPS_PER_PT)
  if (block.firstLineIndent && block.firstLineIndent > 0.5) indent.firstLine = Math.round(block.firstLineIndent * TWIPS_PER_PT)
  if (block.firstLineIndent && block.firstLineIndent < -0.5) indent.hanging = Math.round(-block.firstLineIndent * TWIPS_PER_PT)
  return new docx.Paragraph({
    children: block.spans.map((s) => textRun(docx, s)),
    heading: heading ? (`Heading${heading}` as 'Heading1' | 'Heading2' | 'Heading3') : undefined,
    alignment: alignmentOf(docx, block.align),
    spacing: {
      before: Math.max(0, Math.round(block.spaceBefore * TWIPS_PER_PT)),
      after: Math.max(0, Math.round(block.spaceAfter * TWIPS_PER_PT)),
      line: lineTwips,
      lineRule: docx.LineRuleType.EXACT,
    },
    indent: Object.keys(indent).length ? indent : undefined,
    pageBreakBefore: pageBreakBefore || undefined,
  })
}

function imageParagraph(docx: DocxModule, image: ImageBlock, floating: boolean, pageBreakBefore: boolean) {
  const widthPx = Math.round(image.width * PX_PER_PT)
  const heightPx = Math.round(image.height * PX_PER_PT)
  const run = new docx.ImageRun({
    type: 'png',
    data: image.png,
    transformation: { width: widthPx, height: heightPx },
    floating: floating
      ? {
          horizontalPosition: { relative: docx.HorizontalPositionRelativeFrom.PAGE, offset: Math.round(image.x * EMU_PER_PT) },
          verticalPosition: { relative: docx.VerticalPositionRelativeFrom.PAGE, offset: Math.round(image.y * EMU_PER_PT) },
          wrap: { type: docx.TextWrappingType.SQUARE },
        }
      : undefined,
  })
  return new docx.Paragraph({
    children: [run],
    alignment: docx.AlignmentType.CENTER,
    pageBreakBefore: pageBreakBefore || undefined,
  })
}

function cellBorder(docx: DocxModule, width: number, color: Rgb) {
  if (!width || width <= 0) return { style: docx.BorderStyle.NONE, size: 0, color: 'FFFFFF' }
  // docx border size is in eighths of a point (min 2, max 96).
  return {
    style: docx.BorderStyle.SINGLE,
    size: Math.max(2, Math.min(96, Math.round(width * 8))),
    color: hex(color),
  }
}

function cellParagraphs(docx: DocxModule, cell: TableCellModel) {
  const paragraphs: import('docx').Paragraph[] = []
  const lines = cell.lines.length ? cell.lines : [[]]
  for (const line of lines) {
    paragraphs.push(
      new docx.Paragraph({
        children: line.map((s) => textRun(docx, s)),
        spacing: { before: 20, after: 20, line: 240, lineRule: docx.LineRuleType.AUTO },
      }),
    )
  }
  return paragraphs
}

function tableBlock(docx: DocxModule, table: TableModel) {
  const modelCells = table.model
  const borderless = table.source === 'stream' || !modelCells
  const tableBorders = borderless
    ? {
        top: { style: docx.BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        bottom: { style: docx.BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        left: { style: docx.BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        right: { style: docx.BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        insideHorizontal: { style: docx.BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        insideVertical: { style: docx.BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      }
    : undefined

  const rows: import('docx').TableRow[] = []
  if (modelCells) {
    for (let r = 0; r < table.rows; r++) {
      const rowCells = modelCells.filter((c) => c.row === r)
      const heightPt = table.rowHeights?.[r]
      rows.push(
        new docx.TableRow({
          height: heightPt ? { value: Math.max(1, Math.round(heightPt * TWIPS_PER_PT)), rule: docx.HeightRule.EXACT } : undefined,
          children: rowCells.map((cell) => {
            const widths = cell.borderWidths ?? [0, 0, 0, 0]
            const colors = cell.borderColors ?? ([[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] as [Rgb, Rgb, Rgb, Rgb])
            const borders =
              widths.some((w) => w > 0) || !borderless
                ? {
                    top: cellBorder(docx, widths[0], colors[0]),
                    right: cellBorder(docx, widths[1], colors[1]),
                    bottom: cellBorder(docx, widths[2], colors[2]),
                    left: cellBorder(docx, widths[3], colors[3]),
                  }
                : undefined
            return new docx.TableCell({
              children: cellParagraphs(docx, cell),
              columnSpan: cell.colSpan > 1 ? cell.colSpan : undefined,
              rowSpan: cell.rowSpan > 1 ? cell.rowSpan : undefined,
              shading: cell.shading
                ? { fill: hex(cell.shading), type: docx.ShadingType.CLEAR, color: 'auto' }
                : undefined,
              borders,
              margins: { top: 20, bottom: 20, left: 60, right: 60 },
            })
          }),
        }),
      )
    }
  } else {
    // Legacy fallback: plain grid from `cells`.
    for (const row of table.cells) {
      rows.push(
        new docx.TableRow({
          children: row.map(
            (cell) =>
              new docx.TableCell({
                children: [
                  new docx.Paragraph({
                    children: cell.map((s) => textRun(docx, s)),
                    spacing: { before: 20, after: 20 },
                  }),
                ],
              }),
          ),
        }),
      )
    }
  }
  const spacer = table.spaceBefore && table.spaceBefore > 0.5
    ? [new docx.Paragraph({ text: '', spacing: { before: 0, after: Math.round(table.spaceBefore * TWIPS_PER_PT), line: 20, lineRule: docx.LineRuleType.EXACT } })]
    : []
  return [
    ...spacer,
    new docx.Table({
      rows,
      columnWidths: table.columnWidths.map((w) => Math.round(w * TWIPS_PER_PT)),
      width: { size: Math.round(table.width * TWIPS_PER_PT), type: docx.WidthType.DXA },
      borders: tableBorders,
    }),
  ]
}

export async function buildDocx(
  pages: PageLayout[],
  options: BuildDocxOptions,
): Promise<Uint8Array> {
  // Dynamic import keeps the docx bundle out of the initial payload.
  const docx = await import('docx')
  const sections: import('docx').ISectionOptions[] = []
  for (const layout of pages) {
    const page = layout.page
    const strategy = options.strategies[page.page] ?? layout.analysis.strategy
    const children: (import('docx').Paragraph | import('docx').Table)[] = []

    if (strategy === 'visual') {
      const visual = options.visualPages[page.page]
      if (!visual) throw new Error(`Missing rendered page ${page.page} for ${strategy} fallback.`)
      children.push(
        new docx.Paragraph({
          children: [
            new docx.ImageRun({
              type: 'png',
              data: visual.png,
              transformation: {
                width: Math.round(page.width * PX_PER_PT),
                height: Math.round(page.height * PX_PER_PT),
              },
            }),
          ],
        }),
      )
    } else {
      if (strategy === 'ocr') {
        // OCR pages keep the page image as a behind-text anchored base, with
        // the recognised text as normal editable paragraphs layered on top.
        const visual = options.visualPages[page.page]
        if (!visual) throw new Error(`Missing rendered page ${page.page} for OCR overlay.`)
        children.push(
          new docx.Paragraph({
            children: [
              new docx.ImageRun({
                type: 'png',
                data: visual.png,
                transformation: {
                  width: Math.round(page.width * PX_PER_PT),
                  height: Math.round(page.height * PX_PER_PT),
                },
                floating: {
                  horizontalPosition: { relative: docx.HorizontalPositionRelativeFrom.PAGE, offset: 0 },
                  verticalPosition: { relative: docx.VerticalPositionRelativeFrom.PAGE, offset: 0 },
                  behindDocument: true,
                  wrap: { type: docx.TextWrappingType.NONE },
                },
              }),
            ],
          }),
        )
      }
      let first = true
      for (const block of layout.blocks) {
        if (block.kind === 'paragraph') {
          children.push(paragraphBlock(docx, block, first && options.pageBreak))
        } else if (block.kind === 'image') {
          children.push(imageParagraph(docx, block.image, block.floating, first && options.pageBreak))
        } else if (block.kind === 'table') {
          children.push(...(tableBlock(docx, block) as (import('docx').Paragraph | import('docx').Table)[]))
        }
        first = false
      }
      if (!children.length) {
        children.push(new docx.Paragraph({ text: '' }))
      }
    }

    sections.push({
      properties: {
        page: {
          size: {
            width: Math.round(page.width * TWIPS_PER_PT),
            height: Math.round(page.height * TWIPS_PER_PT),
            orientation: page.width > page.height ? docx.PageOrientation.LANDSCAPE : docx.PageOrientation.PORTRAIT,
          },
          margin: {
            top: Math.round(layout.margins.top * TWIPS_PER_PT),
            right: Math.round(layout.margins.right * TWIPS_PER_PT),
            bottom: Math.round(layout.margins.bottom * TWIPS_PER_PT),
            left: Math.round(layout.margins.left * TWIPS_PER_PT),
          },
        },
        column: layout.columns > 1 ? { count: layout.columns, space: 400 } : undefined,
      },
      children,
    })
  }

  // Group embedded font faces by family: one FontOptions entry per family.
  const families = new Map<string, { regular?: Uint8Array; bold?: Uint8Array; italic?: Uint8Array; boldItalic?: Uint8Array }>()
  for (const f of options.fonts ?? []) {
    if (!f.data || f.data.length <= 64) continue
    let rec = families.get(f.name)
    if (!rec) {
      rec = {}
      families.set(f.name, rec)
    }
    const slot = f.bold && f.italic ? 'boldItalic' : f.bold ? 'bold' : f.italic ? 'italic' : 'regular'
    const existing = rec[slot]
    if (!existing || f.data.length > existing.length) rec[slot] = f.data
  }
  const fonts: { name: string; data: Buffer; bold?: Buffer; italic?: Buffer; boldItalic?: Buffer }[] = []
  for (const [name, rec] of families) {
    const regular = rec.regular ?? rec.bold ?? rec.italic ?? rec.boldItalic
    if (!regular) continue
    fonts.push({
      name,
      data: regular as unknown as Buffer,
      bold: rec.bold ? (rec.bold as unknown as Buffer) : undefined,
      italic: rec.italic ? (rec.italic as unknown as Buffer) : undefined,
      boldItalic: rec.boldItalic ? (rec.boldItalic as unknown as Buffer) : undefined,
    })
  }

  const doc = new docx.Document({
    fonts: fonts.length ? fonts : undefined,
    sections,
    styles: {
      default: {
        document: {
          run: { font: 'Times New Roman', size: 22 },
        },
      },
    },
  })
  const blob = await docx.Packer.toBlob(doc)
  return new Uint8Array(await blob.arrayBuffer())
}
