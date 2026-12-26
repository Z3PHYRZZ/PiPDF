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
  /** Document core properties carried over from the PDF metadata. */
  title?: string
  author?: string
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

function isRtlText(text: string): boolean {
  const rtl = (text.match(/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/g) ?? []).length
  const letters = (text.match(/\p{L}/gu) ?? []).length
  return letters > 0 && rtl / letters > 0.5
}

function textRun(docx: DocxModule, span: Span) {
  return new docx.TextRun({
    text: span.text,
    // Only claim the Latin slots: writing the same family into eastAsia/cs
    // forces CJK/Arabic glyphs into a font that may not have them and
    // blocks Word's script fallback.
    font: { ascii: span.font, hAnsi: span.font },
    size: Math.max(2, Math.round(span.size * 2)),
    bold: span.bold || undefined,
    italics: span.italic || undefined,
    color: hex(span.color),
    superScript: span.superScript || undefined,
    subScript: span.subScript || undefined,
    underline: span.underline || span.link ? {} : undefined,
    strike: span.strike || undefined,
    rightToLeft: isRtlText(span.text) || undefined,
  })
}

/** Paragraph children: linked spans become hyperlinks, matched footnote
 *  markers become real Word footnote references (marker text replaced). */
function spanChildren(docx: DocxModule, spans: Span[], footnoteIds?: Map<Span, number>) {
  return spans.map((span) => {
    const footnoteId =
      span.footnoteSpans?.length && span.text.trim() ? footnoteIds?.get(span) : undefined
    if (footnoteId !== undefined) {
      // Id-based reference: a content-carrying FootnoteReferenceRun is
      // duplicated when the packer writes the document twice internally.
      return new docx.FootnoteReferenceRun(footnoteId)
    }
    return span.link && /^(https?:|mailto:)/i.test(span.link)
      ? new docx.ExternalHyperlink({ children: [textRun(docx, span)], link: span.link })
      : textRun(docx, span)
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

function paragraphBlock(docx: DocxModule, block: ParagraphBlock, availableWidthPt: number, footnoteIds?: Map<Span, number>) {
  const heading = block.heading ?? 0
  // Word line spacing: AUTO expects a multiple in 240ths of a line; EXACT expects twips.
  // Use an exact line pitch derived from the PDF baselines so Word keeps the layout.
  const lineTwips = Math.max(1, Math.round(block.lineHeight * TWIPS_PER_PT))
  // Defence in depth: indents are column-relative in the layout model, but
  // never let them consume the containing column/page width. Page-relative
  // indents inside a Word column once squeezed text to a character per line.
  let leftIndent = Math.min(block.leftIndent ?? 0, availableWidthPt * 0.6)
  let rightIndent = Math.min(block.rightIndent ?? 0, availableWidthPt * 0.6)
  if (leftIndent + rightIndent > availableWidthPt * 0.75) {
    const scale = (availableWidthPt * 0.75) / (leftIndent + rightIndent)
    leftIndent *= scale
    rightIndent *= scale
  }
  const indent: Record<string, number> = {}
  if (leftIndent > 0.5) indent.left = Math.round(leftIndent * TWIPS_PER_PT)
  if (rightIndent > 0.5) indent.right = Math.round(rightIndent * TWIPS_PER_PT)
  if (block.firstLineIndent && block.firstLineIndent > 0.5) indent.firstLine = Math.round(block.firstLineIndent * TWIPS_PER_PT)
  if (block.firstLineIndent && block.firstLineIndent < -0.5) indent.hanging = Math.round(-block.firstLineIndent * TWIPS_PER_PT)
  return new docx.Paragraph({
    children: spanChildren(docx, block.spans, footnoteIds),
    heading: heading ? (`Heading${heading}` as 'Heading1' | 'Heading2' | 'Heading3') : undefined,
    alignment: alignmentOf(docx, block.align),
    spacing: {
      before: Math.max(0, Math.round(block.spaceBefore * TWIPS_PER_PT)),
      after: Math.max(0, Math.round(block.spaceAfter * TWIPS_PER_PT)),
      line: lineTwips,
      lineRule: docx.LineRuleType.EXACT,
    },
    indent: Object.keys(indent).length ? indent : undefined,
    // Pagination is owned by section breaks (see buildDocx): a redundant
    // pageBreakBefore on top of a next-page section can add a blank page
    // in Word, and table-first pages never got one at all.
    pageBreakBefore: undefined,
    numbering: block.list
      ? { reference: block.list === 'bullet' ? 'pipdf-bullet' : 'pipdf-number', level: 0 }
      : undefined,
    bidirectional: isRtlText(block.spans.map((sp) => sp.text).join('')) || undefined,
  })
}

function imageParagraph(
  docx: DocxModule,
  image: ImageBlock,
  floating: boolean,
  maxWidthPt: number,
  marginLeftPt = 0,
  pageWidthPt = 0,
) {
  // Inline images wider than their column/page shrink to fit (aspect kept);
  // floating images are anchored to the page and keep their size.
  const scale = !floating && image.width > maxWidthPt ? maxWidthPt / image.width : 1
  const widthPx = Math.round(image.width * scale * PX_PER_PT)
  const heightPx = Math.round(image.height * scale * PX_PER_PT)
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
  // Inline images keep their horizontal position instead of always being
  // centred: left-edge figures stay left (with indent), right-edge stay
  // right, only genuinely centred figures are centred.
  const leftGap = image.x - marginLeftPt
  const rightGap = pageWidthPt ? pageWidthPt - marginLeftPt - maxWidthPt - leftGap - image.width * scale : 0
  const alignment =
    floating || Math.abs(leftGap - rightGap) <= 12
      ? docx.AlignmentType.CENTER
      : leftGap < rightGap
        ? docx.AlignmentType.LEFT
        : docx.AlignmentType.RIGHT
  return new docx.Paragraph({
    children: [run],
    alignment,
    indent:
      !floating && alignment === docx.AlignmentType.LEFT && leftGap > 2
        ? { left: Math.round(Math.min(leftGap, maxWidthPt * 0.6) * TWIPS_PER_PT) }
        : undefined,
    spacing: { before: 0, after: 0 },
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

function cellParagraphs(docx: DocxModule, cell: TableCellModel, footnoteIds?: Map<Span, number>) {
  const paragraphs: import('docx').Paragraph[] = []
  const lines = cell.lines.length ? cell.lines : [[]]
  for (const line of lines) {
    paragraphs.push(
      new docx.Paragraph({
        children: spanChildren(docx, line, footnoteIds),
        alignment:
          cell.align === 'right'
            ? docx.AlignmentType.RIGHT
            : cell.align === 'center'
              ? docx.AlignmentType.CENTER
              : undefined,
        spacing: { before: 20, after: 20, line: 240, lineRule: docx.LineRuleType.AUTO },
      }),
    )
  }
  return paragraphs
}

function tableBlock(docx: DocxModule, table: TableModel, maxWidthPt: number, indentPt = 0, footnoteIds?: Map<Span, number>) {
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
          height: heightPt ? { value: Math.max(1, Math.round(heightPt * TWIPS_PER_PT)), rule: docx.HeightRule.ATLEAST } : undefined,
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
              children: cellParagraphs(docx, cell, footnoteIds),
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
                    children: spanChildren(docx, cell, footnoteIds),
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
  // A table wider than its Word column/page scales down proportionally
  // instead of overflowing the column.
  const widthsSum = table.columnWidths.reduce((a, b) => a + b, 0)
  const scale = Math.min(1, maxWidthPt / Math.max(table.width, widthsSum, 1))
  const indent = Math.max(0, Math.min(indentPt, maxWidthPt * 0.5))
  return [
    ...spacer,
    new docx.Table({
      rows,
      columnWidths: table.columnWidths.map((w) => Math.round(w * scale * TWIPS_PER_PT)),
      width: { size: Math.round(Math.max(table.width, widthsSum) * scale * TWIPS_PER_PT), type: docx.WidthType.DXA },
      indent: indent > 2 ? { size: Math.round(indent * TWIPS_PER_PT), type: docx.WidthType.DXA } : undefined,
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
  // Assign footnote ids up front (paragraph and table-cell spans).
  const footnoteIds = new Map<Span, number>()
  const footnoteContents: Record<string, { children: import('docx').Paragraph[] }> = {}
  for (const layout of pages) {
    const allSpans: Span[] = []
    for (const block of layout.blocks) {
      if (block.kind === 'paragraph') allSpans.push(...block.spans)
      else if (block.kind === 'table') {
        for (const cell of block.model ?? []) for (const line of cell.lines) allSpans.push(...line)
        for (const row of block.cells) for (const cell of row) allSpans.push(...cell)
      }
    }
    for (const span of allSpans) {
      if (!span.footnoteSpans?.length || !span.text.trim() || footnoteIds.has(span)) continue
      const id = footnoteIds.size + 1
      footnoteIds.set(span, id)
      footnoteContents[String(id)] = {
        children: [
          new docx.Paragraph({
            children: span.footnoteSpans.map((sp) => textRun(docx, sp)),
            spacing: { before: 0, after: 0 },
          }),
        ],
      }
    }
  }
  const sections: import('docx').ISectionOptions[] = []
  let pageIndex = 0
  let prevWasVisual = false
  for (const layout of pages) {
    const isFirstPage = pageIndex++ === 0
    const page = layout.page
    const strategy = options.strategies[page.page] ?? layout.analysis.strategy
    const contentWidthPt = Math.max(72, page.width - layout.margins.left - layout.margins.right)
    const columnSpacePt = layout.columnSpace ?? 20
    const columnWidthPt = Math.max(48, (contentWidthPt - columnSpacePt * (layout.columns - 1)) / Math.max(1, layout.columns))
    const columnProperties =
      layout.columns > 1
        ? {
            count: layout.columns,
            space: Math.round(columnSpacePt * TWIPS_PER_PT),
            ...(layout.columnWidths && layout.columnWidths.length === layout.columns
              ? {
                  equalWidth: false,
                  children: (() => {
                    const total = layout.columnWidths.reduce((a, b) => a + b, 0)
                    const available = contentWidthPt - columnSpacePt * (layout.columns - 1)
                    return layout.columnWidths.map(
                      (w, i) =>
                        new docx.Column({
                          width: Math.round((w / total) * available * TWIPS_PER_PT),
                          space: i < layout.columns - 1 ? Math.round(columnSpacePt * TWIPS_PER_PT) : 0,
                        }),
                    )
                  })(),
                }
              : {}),
          }
        : undefined
    const sectionProperties = (
      columns: boolean,
      continuous: boolean,
      marginOverride?: { top: number; right: number; bottom: number; left: number },
    ) => ({
      type: continuous ? docx.SectionType.CONTINUOUS : undefined,
      page: {
        size: {
          width: Math.round(page.width * TWIPS_PER_PT),
          height: Math.round(page.height * TWIPS_PER_PT),
          orientation: page.width > page.height ? docx.PageOrientation.LANDSCAPE : docx.PageOrientation.PORTRAIT,
        },
        margin: {
          top: Math.round((marginOverride?.top ?? layout.margins.top) * TWIPS_PER_PT),
          right: Math.round((marginOverride?.right ?? layout.margins.right) * TWIPS_PER_PT),
          bottom: Math.round((marginOverride?.bottom ?? layout.margins.bottom) * TWIPS_PER_PT),
          left: Math.round((marginOverride?.left ?? layout.margins.left) * TWIPS_PER_PT),
          header: 0,
          footer: 0,
        },
      },
      column: columns ? columnProperties : undefined,
    })

    if (strategy === 'visual') {
      const visual = options.visualPages[page.page]
      if (!visual) throw new Error(`Missing rendered page ${page.page} for ${strategy} fallback.`)
      // Full-page image in a zero-margin section, sized to the page (a
      // hair under full height so the paragraph mark cannot spill it onto
      // a second page). Inside text margins it overflowed/clipped.
      sections.push({
        properties: sectionProperties(false, false, { top: 0, right: 0, bottom: 0, left: 0 }),
        children: [
          new docx.Paragraph({
            spacing: { before: 0, after: 0, line: 20, lineRule: docx.LineRuleType.EXACT },
            children: [
              new docx.ImageRun({
                type: 'png',
                data: visual.png,
                transformation: {
                  width: Math.round(page.width * PX_PER_PT),
                  height: Math.round((page.height - 1) * PX_PER_PT),
                },
              }),
            ],
          }),
        ],
      })
      prevWasVisual = true
      continue
    }
    const afterVisual = prevWasVisual
    prevWasVisual = false

    // Group blocks into full-width and two-column runs. A full-width title
    // above two columns gets its own single-column section, then a
    // continuous two-column section holds the column flow, so the title is
    // not squeezed into one column and column indents stay column-relative.
    type Group = { columns: boolean; children: (import('docx').Paragraph | import('docx').Table)[] }
    const groups: Group[] = []
    const groupFor = (columns: boolean): Group => {
      const last = groups[groups.length - 1]
      if (last && last.columns === columns) return last
      const group: Group = { columns, children: [] }
      groups.push(group)
      return group
    }
    // OCR pages emit the recognised text only. Layering visible black
    // paragraphs over the scan produced unaligned double text ("ghosting");
    // the page image remains available via the Image strategy, and the
    // result note says so.
    // Word flows down column 1 before column 2 and does not reliably
    // balance a continuous section, so when the PDF's left column does not
    // already fill the page height, a column break before the first
    // right-column block keeps it in column 2 as in the PDF. When the left
    // column does fill the height, natural flow reaches column 2 and a
    // break would wrongly push the right column to the next page.
    const availableHeightPt = Math.max(72, page.height - layout.margins.top - layout.margins.bottom)
    const isColumnBlock = (b: (typeof layout.blocks)[number] | undefined) =>
      !!b && !!b.column && b.column !== 'full'
    const needsColumnBreak = new Set<number>()
    if (layout.columns > 1) {
      let runStart = 0
      for (let i = 0; i <= layout.blocks.length; i++) {
        if (i === layout.blocks.length || !isColumnBlock(layout.blocks[i])) {
          const run = layout.blocks.slice(runStart, i)
          // A break before each subsequent column's first block, unless the
          // previous column already fills the page height (natural flow
          // then reaches the next column and a break would spill it).
          let regionStart = 0
          for (let j = 1; j <= run.length; j++) {
            if (j === run.length || run[j].column !== run[regionStart].column) {
              if (j < run.length) {
                const prevBlocks = run.slice(regionStart, j)
                const prevSpan =
                  Math.max(...prevBlocks.map((b) => b.y + b.height)) -
                  Math.min(...prevBlocks.map((b) => b.y))
                const beforeSpan = layout.blocks
                  .slice(0, runStart)
                  .reduce((sum, b) => sum + b.height, 0)
                if (prevSpan + beforeSpan < availableHeightPt * 0.9) {
                  needsColumnBreak.add(runStart + j)
                }
              }
              regionStart = j
            }
          }
          runStart = i + 1
        }
      }
    }
    let first = true
    layout.blocks.forEach((block, blockIndex) => {
      const inColumns = layout.columns > 1 && isColumnBlock(block)
      const available = inColumns ? columnWidthPt : contentWidthPt
      const group = groupFor(inColumns)
      if (needsColumnBreak.has(blockIndex)) {
        group.children.push(
          new docx.Paragraph({
            children: [new docx.ColumnBreak()],
            spacing: { before: 0, after: 0, line: 20, lineRule: docx.LineRuleType.EXACT },
          }),
        )
      }
      if (block.kind === 'paragraph') {
        group.children.push(paragraphBlock(docx, block, available, footnoteIds))
      } else if (block.kind === 'image') {
        group.children.push(imageParagraph(docx, block.image, block.floating, available, layout.margins.left, page.width))
      } else if (block.kind === 'table') {
        group.children.push(...(tableBlock(docx, block, available, inColumns ? 0 : block.x - layout.margins.left, footnoteIds) as (import('docx').Paragraph | import('docx').Table)[]))
      }
      first = false
    })
    if (!groups.length) groups.push({ columns: false, children: [new docx.Paragraph({ text: '' })] })
    groups.forEach((group, i) => {
      if (!group.children.length) group.children.push(new docx.Paragraph({ text: '' }))
      sections.push({
        // Groups after the page's first begin with a continuous section
        // break (the type describes how a section begins) so columns or
        // full-width blocks start in place instead of on a new page.
        // One Word page per PDF page is the next-page section break; with
        // it off, pages flow continuously (reflow) instead of each section
        // still forcing a new page.
        properties: sectionProperties(group.columns, i > 0 || (!options.pageBreak && !isFirstPage && !afterVisual)),
        children: group.children,
      })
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
    // Never install a bold/italic face as the regular face: regular runs
    // would render bold. A family with no regular program is left to
    // Word's font fallback instead of embedding the wrong face.
    const regular = rec.regular
    if (!regular) continue
    fonts.push({
      name,
      data: regular as unknown as Buffer,
      bold: rec.bold ? (rec.bold as unknown as Buffer) : undefined,
      italic: rec.italic ? (rec.italic as unknown as Buffer) : undefined,
      boldItalic: rec.boldItalic ? (rec.boldItalic as unknown as Buffer) : undefined,
    })
  }

  // Default font from the document itself (the family/size carrying the
  // most characters), not Times New Roman 11 regardless of source (L2).
  const fontChars = new Map<string, { font: string; size: number; chars: number }>()
  for (const layout of pages) {
    for (const block of layout.blocks) {
      if (block.kind !== 'paragraph') continue
      for (const sp of block.spans) {
        const key = `${sp.font}|${Math.round(sp.size)}`
        const rec = fontChars.get(key) ?? { font: sp.font, size: Math.round(sp.size), chars: 0 }
        rec.chars += sp.text.length
        fontChars.set(key, rec)
      }
    }
  }
  const dominant = [...fontChars.values()].sort((a, b) => b.chars - a.chars)[0]
  const defaultFont = dominant?.font || 'Times New Roman'
  const defaultSize = Math.max(16, Math.min(28, (dominant?.size || 11) * 2))

  const doc = new docx.Document({
    footnotes: footnoteIds.size ? footnoteContents : undefined,
    title: options.title || undefined,
    creator: options.author || undefined,
    lastModifiedBy: options.author || undefined,
    fonts: fonts.length ? fonts : undefined,
    numbering: {
      config: [
        {
          reference: 'pipdf-bullet',
          levels: [
            {
              level: 0,
              format: docx.LevelFormat.BULLET,
              text: '\u2022',
              alignment: docx.AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 720, hanging: 360 } } },
            },
          ],
        },
        {
          reference: 'pipdf-number',
          levels: [
            {
              level: 0,
              format: docx.LevelFormat.DECIMAL,
              text: '%1.',
              alignment: docx.AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 720, hanging: 360 } } },
            },
          ],
        },
      ],
    },
    sections,
    styles: {
      default: {
        document: {
          run: { font: { ascii: defaultFont, hAnsi: defaultFont }, size: defaultSize },
        },
      },
    },
  })
  const blob = await docx.Packer.toBlob(doc)
  return new Uint8Array(await blob.arrayBuffer())
}
