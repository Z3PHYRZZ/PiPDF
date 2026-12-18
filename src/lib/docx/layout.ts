/**
 * Layout reconstruction: turns extracted page lines and images into editable
 * blocks (headings, paragraphs with style spans, tables, anchored images).
 *
 * Heuristics work on geometry only:
 * - body size = character-weighted mode of line size
 * - headings = size >= 1.35x body (or 1.15x + short + no terminal punctuation)
 * - paragraphs split on vertical gaps, indents and headings
 * - tables = runs of same-baseline row fragments whose column starts align
 * - columns = two distinct left-edge clusters with lines that never cross
 */
import type { Block, ImageBlock, ImageLayoutBlock, PageModel, PageLayout, ParagraphBlock, Span, TableModel, TextLine } from './types'
import { buildLatticeTable, buildStreamTable, applyStrokeBorders } from './tables'

export function bodySizeOf(lines: TextLine[]): number {
  const counts = new Map<number, number>()
  for (const l of lines) counts.set(l.size, (counts.get(l.size) ?? 0) + l.text.length)
  let best = 10
  let bestCount = -1
  for (const [size, n] of counts) {
    if (n > bestCount) {
      bestCount = n
      best = size
    }
  }
  return best
}

export function isHeadingLine(line: TextLine, bodySize: number): 0 | 1 | 2 | 3 {
  if (line.size >= bodySize * 2) return 1
  if (line.size >= bodySize * 1.6) return 2
  if (line.size >= bodySize * 1.35) return 3
  if (line.size >= bodySize * 1.15 && line.text.length < 70 && !/[.,;:]$/.test(line.text)) return 3
  return 0
}

function rowGroups(lines: TextLine[], tolerance: number): TextLine[][] {
  const sorted = [...lines].sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  const rows: TextLine[][] = []
  for (const line of sorted) {
    const row = rows[rows.length - 1]
    if (row && Math.abs(row[0].baseline - line.baseline) <= tolerance) row.push(line)
    else rows.push([line])
  }
  return rows
}

function mergeSpansOfRow(row: TextLine[]): Span[] {
  const sorted = [...row].sort((a, b) => a.x - b.x)
  const spans: Span[] = []
  for (let i = 0; i < sorted.length; i++) {
    const line = sorted[i]
    if (i > 0) {
      const prev = sorted[i - 1]
      const gap = line.x - (prev.x + prev.width)
      if (gap > 2) {
        const last = spans[spans.length - 1]
        if (last) spans.push({ ...last, text: ' ', width: gap })
      }
    }
    spans.push(...line.spans)
  }
  return spans
}

function toParagraph(lines: TextLine[], bodySize: number, pageWidth: number, margins: { left: number; right: number }): ParagraphBlock {
  const first = lines[0]
  const spans: Span[] = []
  lines.forEach((line, i) => {
    const lineSpans = line.spans
    if (i > 0) {
      const prevLine = lines[i - 1]
      const endsSpace = /\s$/.test(prevLine.text)
      const startsSpace = /^\s/.test(line.text)
      if (!endsSpace && !startsSpace && !prevLine.text.endsWith('-')) {
        const last = spans[spans.length - 1]
        if (last) spans.push({ ...last, text: ' ', width: last.size * 0.28 })
      }
    }
    spans.push(...lineSpans)
  })
  const minX = Math.min(...lines.map((l) => l.x))
  const maxRight = Math.max(...lines.map((l) => l.x + l.width))
  const top = Math.min(...lines.map((l) => l.y))
  const bottom = Math.max(...lines.map((l) => l.y + l.height))
  const heading = isHeadingLine(first, bodySize)

  // Alignment per pdf2docx _parse_alignment: external (page-relative) first,
  // then internal consistency across the block's lines.
  const width = maxRight - minX
  const colLeft = margins.left
  const colRight = pageWidth - margins.right
  const dLeft = minX - colLeft
  const dRight = colRight - maxRight
  const dCenter = Math.abs(dLeft - dRight)
  const lefts = lines.map((l) => l.x)
  const rights = lines.map((l) => l.x + l.width)
  const centers = lines.map((l) => l.x + l.width / 2)
  const spread = (arr: number[]) => Math.max(...arr) - Math.min(...arr)
  const leftAligned = spread(lefts) <= Math.max(1.0, bodySize * 0.1)
  const rightAligned = spread(rights) <= Math.max(1.0, bodySize * 0.1)
  const centerAligned = spread(centers) <= Math.max(2.0, bodySize * 0.2)
  let align: ParagraphBlock['align'] = 'left'
  if (heading) {
    align = centerAligned ? 'center' : dCenter < 2 ? 'center' : 'left'
  } else if (centerAligned && dCenter < 2) {
    align = 'center'
  } else if (dLeft <= 0 && dRight <= 0) {
    align = 'justify'
  } else if (dLeft <= 0 && rightAligned) {
    align = 'justify'
  } else if (dLeft <= 0.25 * width && dCenter < 2) {
    align = 'center'
  } else if (dLeft <= 0.25 * width) {
    align = leftAligned ? 'left' : 'justify'
  } else if (dRight <= 0.25 * width && rightAligned) {
    align = 'right'
  } else if (dCenter < 2 && width < (colRight - colLeft) * 0.6) {
    align = 'center'
  }

  const lineSpacing =
    lines.length > 1
      ? Math.abs(lines[0].baseline - lines[lines.length - 1].baseline) / (lines.length - 1) / Math.max(1, first.size)
      : undefined
  // Indentation: positive first-line indent (first line starts right of the
  // rest) vs hanging indent (rest starts right of the first line).
  let firstLineIndent = 0
  let leftIndent = Math.max(0, Math.round((minX - colLeft) * 100) / 100)
  if (lines.length > 1) {
    const delta = lines[0].x - lines[1].x
    if (delta > 0.5) {
      firstLineIndent = Math.round(delta * 100) / 100
      leftIndent = Math.max(0, Math.round((lines[1].x - colLeft) * 100) / 100)
    } else if (delta < -0.5) {
      firstLineIndent = Math.round(delta * 100) / 100
      leftIndent = Math.max(0, Math.round((lines[1].x - colLeft) * 100) / 100)
    }
  }
  const rightIndent = Math.max(0, Math.round((colRight - maxRight) * 100) / 100)
  return {
    kind: 'paragraph',
    x: minX,
    y: top,
    width,
    height: bottom - top,
    spans,
    heading: heading || undefined,
    align,
    spaceBefore: first.size * 0.6,
    spaceAfter: first.size * 0.6,
    lineHeight: lines.length > 1 ? Math.abs(lines[0].baseline - lines[lines.length - 1].baseline) / (lines.length - 1) : Math.round(first.size * 1.3),
    lineSpacing: lineSpacing ? Math.max(0.7, Math.min(3, Number(lineSpacing.toFixed(3)))) : undefined,
    firstLineIndent: align === 'justify' ? firstLineIndent : firstLineIndent,
    leftIndent: leftIndent > 1 ? leftIndent : undefined,
    rightIndent: rightIndent > 1 ? rightIndent : undefined,
  }
}

function paragraphsFromLines(
  lines: TextLine[],
  bodySize: number,
  pageWidth: number,
  margins: { left: number; right: number },
): ParagraphBlock[] {
  const sorted = [...lines].sort((a, b) => a.y - b.y || a.x - b.x)
  const groups: TextLine[][] = []
  let current: TextLine[] = []
  let previous: TextLine | null = null
  for (const line of sorted) {
    const heading = isHeadingLine(line, bodySize)
    const gap = previous ? line.y - (previous.y + previous.height) : 0
    const newParagraph =
      heading ||
      !previous ||
      gap > Math.max(bodySize, line.size) * 0.9 ||
      (previous && line.x > previous.x + bodySize * 0.8 && previous.text.length < 60) ||
      (previous && Math.abs(line.x - previous.x) > bodySize * 0.8 && previous.text.length < 60)
    if (newParagraph && current.length) {
      groups.push(current)
      current = []
    }
    current.push(line)
    if (heading) {
      groups.push(current)
      current = []
      previous = null
      continue
    }
    previous = line
  }
  if (current.length) groups.push(current)
  return groups.map((g) => toParagraph(g, bodySize, pageWidth, margins))
}

/** Detect two-column regions: lines whose left edges split into two clusters that do not cross. */
function detectColumns(lines: TextLine[], width: number, bodySize: number): { columns: number; regions: TextLine[][] } {
  const mid = width / 2
  const crossing = lines.filter((l) => l.x < mid - bodySize * 2 && l.x + l.width > mid + bodySize * 2)
  const lefts = lines.filter((l) => l.x < mid && !crossing.includes(l))
  const rights = lines.filter((l) => l.x >= mid && !crossing.includes(l))
  if (lefts.length < 3 || rights.length < 3 || crossing.length > lines.length * 0.25) {
    return { columns: 1, regions: [lines] }
  }
  const topY = Math.max(...lefts.map((l) => l.y), ...rights.map((l) => l.y))
  const topLines = lines.filter((l) => l.y < topY - bodySize * 2 && (l.x < mid - bodySize && l.x + l.width > mid + bodySize || l.width > width * 0.6))
  const colLines = lines.filter((l) => !topLines.includes(l))
  const colLeft = colLines.filter((l) => l.x < mid)
  const colRight = colLines.filter((l) => l.x >= mid)
  if (colLeft.length < 3 || colRight.length < 3) return { columns: 1, regions: [lines] }
  return { columns: 2, regions: [topLines, colLeft, colRight] }
}

function overlapsImage(line: TextLine, img: ImageBlock): boolean {
  return line.x < img.x + img.width && line.x + line.width > img.x && line.y < img.y + img.height && line.y + line.height > img.y
}

/** Distribute vertical gaps between consecutive blocks: table vs text/image per pdf2docx. */
function applyVerticalSpacing(blocks: Block[], pageTop: number, margins: { top: number }): void {
  let refBottom = margins.top
  let prev: Block | null = null
  for (const block of blocks) {
    const gap = Math.max(0, block.y - refBottom)
    if (block.kind === 'paragraph') {
      block.spaceBefore = gap > 0.5 ? gap : 0
      block.spaceAfter = 0
    } else if (block.kind === 'table') {
      if (prev && prev.kind === 'paragraph') {
        prev.spaceAfter = gap > 0.5 ? gap : 0
      } else if (prev && prev.kind === 'table') {
        // DOCX cannot space two adjacent tables: an empty spacer paragraph is
        // inserted in the builder when table.spaceBefore > 0.
        block.spaceBefore = Math.max(1, gap)
      } else {
        block.spaceBefore = 0
      }
    } else if (block.kind === 'image') {
      block.spaceBefore = gap > 0.5 ? gap : 0
    }
    refBottom = Math.max(block.y + block.height, refBottom)
    prev = block
  }
  void pageTop
}

export function layoutPage(model: PageModel): PageLayout {
  const bodySize = bodySizeOf(model.lines)
  const images: ImageLayoutBlock[] = model.images.map((img) => {
    const overlapping = model.lines.some((l) => overlapsImage(l, img))
    return {
      kind: 'image',
      x: img.x,
      y: img.y,
      width: img.width,
      height: img.height,
      image: img,
      spaceBefore: 0,
      floating: !overlapping && img.width > model.width * 0.25,
    }
  })

  // Margins: outer bounds of text and images with a floor so Word has room.
  const xs = model.lines.map((l) => l.x)
  const rights = model.lines.map((l) => l.x + l.width)
  const ys = model.lines.map((l) => l.y)
  const bottoms = model.lines.map((l) => l.y + l.height)
  const marginLeft = xs.length ? Math.max(18, Math.min(...xs)) : 36
  const marginRight = rights.length ? Math.max(18, model.width - Math.max(...rights)) : 36
  const marginTop = ys.length ? Math.max(18, Math.min(...ys)) : 36
  const marginBottom = bottoms.length ? Math.max(18, model.height - Math.max(...bottoms)) : 36

  // Explicit lattice tables first, then stream (borderless) tables, then paragraphs.
  const tableBlocks: TableModel[] = []
  const used = new Set<TextLine>()
  const lattice = buildLatticeTable(model.strokes, model.fills, model.lines, model.width, model.height)
  if (lattice) {
    tableBlocks.push(lattice.block)
    for (const l of lattice.used) used.add(l)
  }
  const streamCandidates = model.lines.filter((l) => !used.has(l))
  const stream = buildStreamTable(streamCandidates, bodySize, model.width)
  if (stream) {
    applyStrokeBorders(stream.block, model.strokes, model.fills)
    tableBlocks.push(stream.block)
    for (const l of stream.used) used.add(l)
  }
  const remainingLines = model.lines.filter((l) => !used.has(l))

  const colResult = detectColumns(remainingLines, model.width, bodySize)
  let columns = colResult.columns
  const blocks: Block[] = []
  blocks.push(...images)
  for (const region of colResult.regions) {
    blocks.push(...paragraphsFromLines(region, bodySize, model.width, { left: marginLeft, right: marginRight }))
  }
  blocks.push(...tableBlocks)
  blocks.sort((a, b) => a.y - b.y)
  applyVerticalSpacing(blocks, marginTop, { top: marginTop })

  return {
    page: model,
    analysis: {
      strategy: 'object',
      review: false,
      reason: '',
      charCount: model.charCount,
      imageArea: model.images.reduce((s, i) => s + i.width * i.height, 0) / (model.width * model.height),
      imageCount: model.images.length,
      columnCount: columns,
      complexity: 0,
    },
    blocks,
    margins: {
      top: Math.round(marginTop),
      right: Math.round(marginRight),
      bottom: Math.round(marginBottom),
      left: Math.round(marginLeft),
    },
    columns,
  }
}
