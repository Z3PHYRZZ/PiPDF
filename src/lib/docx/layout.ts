/**
 * Layout reconstruction: turns extracted page lines and images into editable
 * blocks (headings, paragraphs with style spans, tables, anchored images).
 *
 * Heuristics work on geometry only:
 * - body size = character-weighted mode of line size
 * - headings = size >= 1.35x body (or 1.15x + short + no terminal punctuation)
 * - paragraphs split on vertical gaps, indents and headings
 * - tables = explicit stroke grids (possibly several per page), then runs of
 *   same-baseline row fragments whose column edges align (also several)
 * - columns = two distinct left-edge clusters with lines that never cross.
 *   Column paragraphs carry column-relative (near-zero) indents because the
 *   builder emits a real Word two-column section; page-relative indents
 *   inside a Word column would squeeze text to a character per line.
 *   Reading order is full-width blocks above, then the whole left column,
 *   then the whole right column, then full-width blocks below.
 */
import type { Block, ImageBlock, ImageLayoutBlock, PageModel, PageLayout, ParagraphBlock, Span, TableModel, TextLine } from './types'
import { buildLatticeTables, buildStreamTables, applyStrokeBorders } from './tables'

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
  // Length/punctuation guards (audit M3): a long large-print paragraph is
  // body text however big it is set, not a heading.
  if (line.text.length > 140) return 0
  const sentenceLike = line.text.length > 70 && /[.!?]$/.test(line.text.trim())
  if (sentenceLike) return 0
  if (line.size >= bodySize * 2) return 1
  if (line.size >= bodySize * 1.6) return 2
  if (line.size >= bodySize * 1.35) return 3
  if (line.size >= bodySize * 1.15 && line.text.length < 70 && !/[.,;:]$/.test(line.text)) return 3
  return 0
}

/** Caption line ("Figure 1: ...") that must not merge into body paragraphs. */
export function isCaptionLine(text: string): boolean {
  return /^\s*(?:figure|fig\.|table|chart|plate)\s+\d+\s*[:.]/i.test(text)
}

/** Horizontal extent a paragraph lives in: page margins, or one Word column. */
type RegionBounds = { left: number; right: number }

export type ListKind = 'bullet' | 'number'

/** Bullet/number marker at the start of a line, with its character length. */
export function listMarker(text: string): { kind: ListKind; length: number } | null {
  const bullet = text.match(/^\s*[\u2022\u00b7\u25aa\u25e6\u2023\u2219*]\s+/)
  if (bullet) return { kind: 'bullet', length: bullet[0].length }
  const numbered = text.match(/^\s*\d{1,3}[.)]\s+/)
  if (numbered) return { kind: 'number', length: numbered[0].length }
  return null
}

function toParagraph(
  lines: TextLine[],
  bodySize: number,
  bounds: RegionBounds,
  column: ParagraphBlock['column'],
  list?: ListKind,
): ParagraphBlock {
  const first = lines[0]
  const spans: Span[] = []
  lines.forEach((line, i) => {
    let lineSpans = line.spans
    if (i === 0 && list) {
      // The marker becomes Word numbering, so strip it from the text.
      const marker = listMarker(line.text)
      if (marker) {
        let remaining = marker.length
        lineSpans = []
        for (const sp of line.spans) {
          if (remaining >= sp.text.length) { remaining -= sp.text.length; continue }
          lineSpans.push(remaining > 0 ? { ...sp, text: sp.text.slice(remaining) } : sp)
          remaining = 0
        }
      }
    }
    if (i > 0) {
      const prevLine = lines[i - 1]
      const endsSpace = /\s$/.test(prevLine.text)
      const startsSpace = /^\s/.test(line.text)
      if (prevLine.text.endsWith('-') && /^[a-z]/.test(line.text.trimStart())) {
        // Hyphenated word split across lines ("exam-" / "ple"): rejoin it
        // instead of keeping "exam-ple" in the editable text.
        const last = spans[spans.length - 1]
        if (last && last.text.endsWith('-')) spans[spans.length - 1] = { ...last, text: last.text.slice(0, -1) }
      } else if (!endsSpace && !startsSpace && !prevLine.text.endsWith('-')) {
        const last = spans[spans.length - 1]
        if (last) spans.push({ ...last, text: ' ', width: last.size * 0.28, footnoteSpans: undefined })
      }
    }
    spans.push(...lineSpans)
  })
  const minX = Math.min(...lines.map((l) => l.x))
  const maxRight = Math.max(...lines.map((l) => l.x + l.width))
  const top = Math.min(...lines.map((l) => l.y))
  const bottom = Math.max(...lines.map((l) => l.y + l.height))
  const heading = isHeadingLine(first, bodySize)

  // Alignment is judged against the containing region (column or page), not
  // the whole page: a left-column paragraph is left-aligned in its column
  // even though it ends near the middle of the page.
  const width = maxRight - minX
  const colLeft = bounds.left
  const colRight = bounds.right
  const colWidth = Math.max(24, colRight - colLeft)
  const dLeft = minX - colLeft
  const dRight = colRight - maxRight
  const dCenter = Math.abs(dLeft - dRight)
  const lefts = lines.map((l) => l.x)
  const rights = lines.map((l) => l.x + l.width)
  const centers = lines.map((l) => l.x + l.width / 2)
  const spread = (arr: number[]) => Math.max(...arr) - Math.min(...arr)
  const leftAligned = spread(lefts) <= Math.max(1.0, bodySize * 0.1)
  const rightAligned = spread(rights) <= Math.max(1.0, bodySize * 0.1)
  // Uniform lines filling the column have identical centres too: centred
  // text must actually be inset from the left edge (or narrower than the
  // column), and justified text must actually fill the measure.
  const centerAligned =
    spread(centers) <= Math.max(2.0, bodySize * 0.2) && (dLeft > bodySize * 0.5 || width < colWidth * 0.85)
  const fillsMeasure = width > colWidth * 0.7 && dRight < Math.max(bodySize * 1.5, colWidth * 0.12)
  let align: ParagraphBlock['align'] = 'left'
  if (heading) {
    align = centerAligned && lines.length > 1 ? 'center' : dCenter < 2 ? 'center' : 'left'
  } else if (centerAligned && dCenter < 2) {
    align = 'center'
  } else if (dLeft <= 0 && dRight <= 0 && fillsMeasure) {
    align = 'justify'
  } else if (dLeft <= 0 && rightAligned && fillsMeasure) {
    align = 'justify'
  } else if (dLeft <= 0.25 * width && dCenter < 2) {
    align = 'center'
  } else if (dLeft <= 0.25 * width) {
    align = leftAligned ? 'left' : 'justify'
  } else if (dRight <= 0.25 * width && rightAligned) {
    align = 'right'
  } else if (dCenter < 2 && width < colWidth * 0.6) {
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
    if (Math.abs(delta) > 0.5) {
      // Positive = first-line indent, negative = hanging indent.
      firstLineIndent = Math.round(delta * 100) / 100
      leftIndent = Math.max(0, Math.round((lines[1].x - colLeft) * 100) / 100)
    }
  }
  let rightIndent = Math.max(0, Math.round((colRight - maxRight) * 100) / 100)
  // Indents must never double-count the alignment: a short left-aligned
  // paragraph does not get a huge right indent (that would squeeze its Word
  // column to the exact text width), a right-aligned one no huge left
  // indent, and a centred one neither. A genuine inset block (blockquote,
  // inset from both sides) keeps both.
  const insetBothSides = dLeft > bodySize && dRight > bodySize && width < colWidth * 0.85
  if (align === 'center') {
    leftIndent = 0
    rightIndent = 0
  } else if (align === 'right') {
    if (!insetBothSides) leftIndent = 0
  } else if (!insetBothSides) {
    rightIndent = 0
  }
  // Hard caps: whatever the geometry, the remaining text area stays usable.
  leftIndent = Math.min(leftIndent, colWidth * 0.6)
  rightIndent = Math.min(rightIndent, colWidth * 0.6)
  // The remaining text area must stay close to the block's own width, or
  // every line rewraps (the extreme case was one character per line).
  const maxTotalIndent = Math.max(0, colWidth - Math.min(width * 1.02, colWidth * 0.9))
  if (leftIndent + rightIndent > Math.min(colWidth * 0.75, maxTotalIndent) && leftIndent + rightIndent > 0) {
    const target = Math.min(colWidth * 0.75, maxTotalIndent)
    const scale = target / (leftIndent + rightIndent)
    leftIndent *= scale
    rightIndent *= scale
  }
  firstLineIndent = Math.max(-colWidth * 0.5, Math.min(firstLineIndent, colWidth * 0.5))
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
    firstLineIndent,
    leftIndent: leftIndent > 1 ? Math.round(leftIndent * 100) / 100 : undefined,
    rightIndent: rightIndent > 1 ? Math.round(rightIndent * 100) / 100 : undefined,
    column,
    list,
  }
}

function paragraphsFromLines(
  lines: TextLine[],
  bodySize: number,
  bounds: RegionBounds,
  column: ParagraphBlock['column'],
): ParagraphBlock[] {
  const sorted = [...lines].sort((a, b) => a.y - b.y || a.x - b.x)
  const groups: { lines: TextLine[]; list?: ListKind }[] = []
  let current: TextLine[] = []
  let currentList: ListKind | undefined
  let previous: TextLine | null = null
  const flush = () => {
    if (current.length) groups.push({ lines: current, list: currentList })
    current = []
    currentList = undefined
  }
  for (const line of sorted) {
    const heading = isHeadingLine(line, bodySize)
    const marker = heading ? null : listMarker(line.text)
    const gap = previous ? line.y - (previous.y + previous.height) : 0
    // Indent split judged against the paragraph's own measure (audit M4):
    // a short last line followed by an indented line is a new paragraph,
    // but an indented continuation after a full-width line is not, and
    // behaviour no longer depends on a fixed 60-character count.
    const measure = current.length ? Math.max(...current.map((l) => l.width)) : 0
    const previousShort = previous !== null && measure > 0 && previous.width < measure * 0.82
    const indentSplit =
      !currentList &&
      previous !== null &&
      current.length > 0 &&
      Math.abs(line.x - current[0].x) > bodySize * 0.8 &&
      previousShort
    // Each list item is its own paragraph; wrapped continuation lines join
    // the item they belong to instead of merging items into one paragraph.
    // Captions likewise stand alone instead of merging into body text.
    const newParagraph =
      heading ||
      !!marker ||
      isCaptionLine(line.text) ||
      (previous !== null && isCaptionLine(previous.text) && gap > bodySize * 0.35) ||
      !previous ||
      gap > Math.max(bodySize, line.size) * 0.9 ||
      indentSplit
    if (newParagraph) flush()
    if (marker) currentList = marker.kind
    current.push(line)
    if (heading) {
      flush()
      previous = null
      continue
    }
    previous = line
  }
  flush()
  return groups.map((g) => toParagraph(g.lines, bodySize, bounds, column, g.list))
}

/**
 * Remove running headers/footers repeated across pages (same text in the
 * top/bottom band on at least half the pages, page numbers normalised).
 * They otherwise repeat as body text on every page and distort margins.
 * Returns the number of lines removed. Single-page documents are untouched.
 */
export function stripRunningHeadersFooters(models: PageModel[]): number {
  if (models.length < 2) return 0
  const norm = (t: string) => t.trim().replace(/\d+/g, '#').toLowerCase()
  const counts = new Map<string, number>()
  for (const model of models) {
    const seen = new Set<string>()
    for (const line of model.lines) {
      const inBand = line.y < model.height * 0.09 || line.y + line.height > model.height * 0.91
      if (!inBand || line.text.trim().length > 90) continue
      const key = `${line.y < model.height * 0.5 ? 't' : 'b'}:${norm(line.text)}`
      if (!seen.has(key)) { seen.add(key); counts.set(key, (counts.get(key) ?? 0) + 1) }
    }
  }
  const repeated = new Set(
    [...counts.entries()].filter(([, n]) => n >= Math.max(2, Math.ceil(models.length / 2))).map(([k]) => k),
  )
  if (!repeated.size) return 0
  let removed = 0
  for (const model of models) {
    const before = model.lines.length
    model.lines = model.lines.filter((line) => {
      const inBand = line.y < model.height * 0.09 || line.y + line.height > model.height * 0.91
      if (!inBand) return true
      const key = `${line.y < model.height * 0.5 ? 't' : 'b'}:${norm(line.text)}`
      return !repeated.has(key)
    })
    removed += before - model.lines.length
    model.charCount = model.lines.reduce((sum, l) => sum + l.text.length, 0)
  }
  return removed
}

type ColumnRegion = {
  name: 'left' | 'right' | 'col0' | 'col1' | 'col2'
  lines: TextLine[]
  bounds: RegionBounds
}

type ColumnDetection = {
  columns: number
  /** Full-width lines above the columns, in reading order. */
  before: TextLine[]
  regions: ColumnRegion[]
  /** Full-width lines below the columns. */
  after: TextLine[]
  gutter: number
  colTop: number
  colBottom: number
  notes: string[]
}

function modalShare(values: number[], tol = 3): number {
  if (!values.length) return 0
  let best = 0
  for (const v of values) {
    best = Math.max(best, values.filter((o) => Math.abs(o - v) <= tol).length)
  }
  return best / values.length
}

function medianOf(values: number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

type Split = { at: number; left: TextLine[]; right: TextLine[]; crossing: TextLine[]; gutter: number }

/**
 * Is this side of a split a prose column, rather than an address block, a
 * contents page's page numbers, a signature block or a poem (audit M9)?
 * Prose columns have several lines, real text volume, a usable measure and
 * a consistent edge.
 */
function isProseColumn(lines: TextLine[], pageWidth: number): boolean {
  if (lines.length < 4) return false
  const chars = lines.reduce((sum, l) => sum + l.text.trim().length, 0)
  if (chars < 100) return false
  if (medianOf(lines.map((l) => l.width)) < 70) return false
  const left = Math.min(...lines.map((l) => l.x))
  const right = Math.max(...lines.map((l) => l.x + l.width))
  if (right - left < pageWidth * 0.14) return false
  const edgeShare = Math.max(
    modalShare(lines.map((l) => l.x)),
    modalShare(lines.map((l) => l.x + l.width)),
  )
  if (edgeShare < 0.45) return false
  // Table-of-contents rows: dot leaders or a trailing page number on most
  // lines is a contents list, not two columns of prose.
  const tocLike = lines.filter((l) => /\.{3,}/.test(l.text) || /\s\d{1,4}$/.test(l.text.trim())).length
  if (tocLike > lines.length * 0.6) return false
  return true
}

function findSplit(lines: TextLine[], pageWidth: number): Split | null {
  const candidates = new Set<number>()
  for (const l of lines) {
    candidates.add(l.x - 6)
    candidates.add(l.x + l.width + 6)
  }
  let best: Split | null = null
  let bestScore = -Infinity
  for (const at of candidates) {
    if (at < pageWidth * 0.14 || at > pageWidth * 0.86) continue
    const crossing = lines.filter((l) => l.x < at - 4 && l.x + l.width > at + 4)
    if (crossing.length > Math.max(3, lines.length * 0.25)) continue
    const left = lines.filter((l) => !crossing.includes(l) && l.x + l.width <= at + 4)
    const right = lines.filter((l) => !crossing.includes(l) && l.x >= at - 4)
    if (left.length + right.length + crossing.length !== lines.length) continue
    if (!isProseColumn(left, pageWidth) || !isProseColumn(right, pageWidth)) continue
    const leftRight = Math.max(...left.map((l) => l.x + l.width))
    const rightLeft = Math.min(...right.map((l) => l.x))
    const gutter = rightLeft - leftRight
    if (gutter < 10) continue
    const leftWidth = leftRight - Math.min(...left.map((l) => l.x))
    const rightWidth = Math.max(...right.map((l) => l.x + l.width)) - rightLeft
    if (Math.max(leftWidth, rightWidth) / Math.max(1, Math.min(leftWidth, rightWidth)) > 3.5) continue
    // The columns must run side by side, not diagonally.
    const top = (ls: TextLine[]) => Math.min(...ls.map((l) => l.y))
    const bottom = (ls: TextLine[]) => Math.max(...ls.map((l) => l.y + l.height))
    const overlap = Math.min(bottom(left), bottom(right)) - Math.max(top(left), top(right))
    const smallerSpan = Math.min(bottom(left) - top(left), bottom(right) - top(right))
    if (overlap < smallerSpan * 0.4) continue
    const score =
      Math.min(left.length, right.length) * 10 - crossing.length * 15 + Math.min(gutter, 40) * 0.1
    if (score > bestScore) {
      bestScore = score
      best = { at, left, right, crossing, gutter }
    }
  }
  return best
}

/**
 * Detect a multi-column region: prose columns separated by a real gutter
 * the lines never cross. The gutter is searched, not assumed to be the
 * page midline, so asymmetric sidebar layouts work; a second split gives
 * three columns. Full-width (crossing) lines become before/after blocks.
 */
function detectColumns(
  lines: TextLine[],
  width: number,
  bodySize: number,
  pageBounds: RegionBounds,
): ColumnDetection {
  const single: ColumnDetection = {
    columns: 1,
    before: lines,
    regions: [],
    after: [],
    gutter: 0,
    colTop: 0,
    colBottom: 0,
    notes: [],
  }
  if (lines.length < 8) return single
  const split = findSplit(lines, width)
  if (!split) return single

  // Try to split one side again for a three-column page.
  let groups: TextLine[][] = [split.left, split.right]
  let crossing = split.crossing
  let gutter = split.gutter
  for (const side of [0, 1] as const) {
    const sub = findSplit(groups[side], width)
    if (sub && sub.crossing.length === 0) {
      groups = side === 0 ? [sub.left, sub.right, groups[1]] : [groups[0], sub.left, sub.right]
      gutter = Math.min(gutter, sub.gutter)
      break
    }
  }
  groups.sort((a, b) => Math.min(...a.map((l) => l.x)) - Math.min(...b.map((l) => l.x)))

  const top = (ls: TextLine[]) => Math.min(...ls.map((l) => l.y))
  const bottom = (ls: TextLine[]) => Math.max(...ls.map((l) => l.y + l.height))
  const colTop = Math.min(...groups.map(top))
  const colBottom = Math.max(...groups.map(bottom))
  const notes: string[] = []
  const before: TextLine[] = []
  const after: TextLine[] = []
  for (const line of crossing) {
    if (line.y + line.height <= colTop + bodySize) before.push(line)
    else if (line.y >= colBottom - bodySize) after.push(line)
    else {
      // Full-width block in the middle of the columns: it cannot stay in
      // place in a flowing Word column section, so it moves to the nearer
      // end and the page is flagged for review instead of silently moving.
      notes.push('A full-width block inside a multi-column page was moved outside the columns; check its position.')
      if (line.y < colTop + (colBottom - colTop) / 2) before.push(line)
      else after.push(line)
    }
  }
  // A heading sitting above the other columns (e.g. a short left-aligned
  // title over the whole page) is full-width, not part of its column.
  const names: ColumnRegion['name'][] =
    groups.length === 2 ? ['left', 'right'] : ['col0', 'col1', 'col2']
  const regions: ColumnRegion[] = []
  groups.forEach((group, gi) => {
    const otherTop = Math.min(...groups.filter((_, i) => i !== gi).map(top))
    const kept: TextLine[] = []
    for (const line of group) {
      if (
        isHeadingLine(line, bodySize) &&
        line.y + line.height <= otherTop + bodySize &&
        line.y < top(group) + bodySize
      ) {
        before.push(line)
      } else kept.push(line)
    }
    if (kept.length < 4) return
    regions.push({
      name: names[gi],
      lines: kept,
      bounds: {
        // Modal left edge: a stray indented line must not widen the column.
        left: kept
          .map((l) => l.x)
          .sort(
            (a, b) =>
              kept.filter((o) => Math.abs(o.x - b) <= 2).length -
              kept.filter((o) => Math.abs(o.x - a) <= 2).length,
          )[0],
        right: Math.max(...kept.map((l) => l.x + l.width)),
      },
    })
  })
  if (regions.length !== groups.length) return single

  return {
    columns: regions.length,
    before: before.sort((a, b) => a.y - b.y || a.x - b.x),
    regions,
    after: after.sort((a, b) => a.y - b.y || a.x - b.x),
    gutter,
    colTop,
    colBottom,
    notes,
  }
}

function overlapsImage(line: TextLine, img: ImageBlock): boolean {
  return line.x < img.x + img.width && line.x + line.width > img.x && line.y < img.y + img.height && line.y + line.height > img.y
}

/**
 * Distribute vertical gaps between consecutive blocks in reading order.
 * When the flow moves to a new region (left column -> right column, or into
 * full-width blocks below), spacing restarts instead of measuring the gap
 * from the previous column's bottom.
 */
function applyVerticalSpacing(blocks: Block[], margins: { top: number }): void {
  let refBottom = margins.top
  let prev: Block | null = null
  let prevRegion: string | undefined
  for (const block of blocks) {
    const region = block.column ?? 'full'
    if (prev && region !== prevRegion) {
      // First block of a new flow region starts at its top: no space before,
      // whatever its PDF y was relative to the previous region.
      refBottom = block.y
    }
    const gap = Math.max(0, block.y - refBottom)
    if (block.kind === 'paragraph') {
      block.spaceBefore = prev && region === prevRegion ? (gap > 0.5 ? gap : 0) : prev ? 0 : Math.min(gap, 144)
      block.spaceAfter = 0
    } else if (block.kind === 'table') {
      if (prev && prev.kind === 'paragraph' && region === prevRegion) {
        prev.spaceAfter = gap > 0.5 ? gap : 0
      } else if (prev && prev.kind === 'table' && region === prevRegion) {
        // DOCX cannot space two adjacent tables: an empty spacer paragraph is
        // inserted in the builder when table.spaceBefore > 0.
        block.spaceBefore = Math.max(1, gap)
      } else {
        block.spaceBefore = 0
      }
    } else if (block.kind === 'image') {
      block.spaceBefore = prev && region === prevRegion && gap > 0.5 ? gap : 0
    }
    refBottom = Math.max(block.y + block.height, region === prevRegion || !prev ? refBottom : block.y + block.height)
    prev = block
    prevRegion = region
  }
}

export type LayoutOptions = {
  /** Document-level body size (audit M3): a title-only or table-only page
   *  must not invent its own body size and lose/promote every heading. */
  bodySize?: number
}

export function layoutPage(model: PageModel, options: LayoutOptions = {}): PageLayout {
  const bodySize = options.bodySize && options.bodySize > 0 ? options.bodySize : bodySizeOf(model.lines)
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
      floating: !overlapping && img.width > model.width * 0.15,
    }
  })

  // Margins from content extents, but robustly: a lone footer/page number
  // or a centred title must not collapse or inflate them, and a page whose
  // content ends halfway down must not get a half-page bottom margin (the
  // Word text area would be exactly the original content box and any font
  // substitution would spill). Side margins use the modal text edge (the
  // edge most lines share); top/bottom use a low percentile of extents
  // outside the header/footer bands, capped to a usable range.
  const modalEdge = (values: number[], fallback: number): number => {
    if (!values.length) return fallback
    let best = values[0]
    let bestCount = -1
    for (const v of values) {
      const count = values.filter((o) => Math.abs(o - v) <= 3).length
      if (count > bestCount) { bestCount = count; best = v }
    }
    // Only trust the mode when a real share of lines sits on it.
    return bestCount >= Math.max(2, values.length * 0.25) ? best : Math.min(...values)
  }
  const percentile = (values: number[], q: number, fallback: number): number => {
    if (!values.length) return fallback
    const sorted = [...values].sort((a, b) => a - b)
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  }
  const bodyLines = model.lines.filter(
    (l) => l.y >= model.height * 0.06 && l.y + l.height <= model.height * 0.94,
  )
  const marginSource = bodyLines.length >= 3 ? bodyLines : model.lines
  const leftEdges = marginSource.map((l) => l.x)
  const rightEdges = marginSource.map((l) => model.width - (l.x + l.width))
  const imageLeft = model.images.length ? Math.min(...model.images.map((i) => i.x)) : Infinity
  const imageRight = model.images.length ? Math.min(...model.images.map((i) => model.width - (i.x + i.width))) : Infinity
  const marginLeft = Math.min(90, Math.max(18, Math.min(modalEdge(leftEdges, 36), imageLeft)))
  const marginRight = Math.min(90, Math.max(18, Math.min(modalEdge(rightEdges, 36), imageRight)))
  const topExtents = [
    ...marginSource.map((l) => l.y),
    ...model.images.map((i) => i.y),
  ]
  const bottomExtents = [
    ...marginSource.map((l) => model.height - (l.y + l.height)),
    ...model.images.map((i) => model.height - (i.y + i.height)),
  ]
  const marginTop = Math.min(72, Math.max(18, percentile(topExtents, 0.05, 36)))
  const marginBottom = Math.min(72, Math.max(18, percentile(bottomExtents, 0.05, 36)))
  const pageBounds: RegionBounds = { left: marginLeft, right: model.width - marginRight }

  // Explicit lattice tables first (possibly several), then stream
  // (borderless) tables on the remaining lines (also possibly several),
  // then paragraphs. Bounded so a pathological page cannot loop.
  const tableBlocks: TableModel[] = []
  const used = new Set<TextLine>()
  for (const lattice of buildLatticeTables(model.strokes, model.fills, model.lines, model.width, model.height)) {
    if (tableBlocks.length >= 12) break
    tableBlocks.push(lattice.block)
    for (const l of lattice.used) used.add(l)
  }
  const streamCandidates = model.lines.filter((l) => !used.has(l))
  for (const stream of buildStreamTables(streamCandidates, bodySize, model.width, 12 - tableBlocks.length)) {
    applyStrokeBorders(stream.block, model.strokes, model.fills)
    tableBlocks.push(stream.block)
    for (const l of stream.used) used.add(l)
  }
  let remainingLines = model.lines.filter((l) => !used.has(l))

  // Footnotes: small text under a short rule at the page foot whose marker
  // matches exactly one superscript span in the body becomes a real Word
  // footnote anchored at that marker. Unmatched footnote text stays in
  // place as small paragraphs and is disclosed (the conservative path).
  const footnoteNotes: string[] = []
  const rule = model.strokes
    .filter(
      (st) =>
        st.dir === 'h' &&
        st.pos > model.height * 0.72 &&
        st.end - st.start > model.width * 0.08 &&
        st.end - st.start < model.width * 0.6,
    )
    .sort((a, b) => a.pos - b.pos)[0]
  if (rule) {
    const below = remainingLines
      .filter((l) => l.y > rule.pos && l.size <= bodySize * 0.98 && l.text.trim().length > 3)
      .sort((a, b) => a.y - b.y || a.x - b.x)
    const markerOf = (text: string) => text.trim().match(/^(\d{1,3}|[*†‡])\s*[.)]?\s+/)?.[1]
    type FootnoteGroup = { marker: string; lines: TextLine[] }
    const groups: FootnoteGroup[] = []
    for (const l of below) {
      const marker = markerOf(l.text)
      if (marker) groups.push({ marker, lines: [l] })
      else if (groups.length) groups[groups.length - 1].lines.push(l)
    }
    const bodyLines = remainingLines.filter((l) => !below.includes(l))
    let reconstructed = 0
    let unmatched = 0
    for (const group of groups) {
      const refs = bodyLines.flatMap((l) =>
        l.spans.filter((sp) => sp.superScript && sp.text.trim() === group.marker),
      )
      if (refs.length !== 1) {
        unmatched++
        continue
      }
      // Footnote body spans, marker stripped from the first line.
      const spans: Span[] = []
      group.lines.forEach((l, li) => {
        if (li > 0) {
          const last = spans[spans.length - 1]
          if (last && !/\s$/.test(last.text)) spans.push({ ...last, text: ' ' })
        }
        let lineSpans = l.spans
        if (li === 0) {
          const markerText = l.text.trim().match(/^(\d{1,3}|[*†‡])\s*[.)]?\s+/)?.[0] ?? ''
          let remaining = markerText.length + (l.text.length - l.text.trimStart().length)
          lineSpans = []
          for (const sp of l.spans) {
            if (remaining >= sp.text.length) {
              remaining -= sp.text.length
              continue
            }
            lineSpans.push(remaining > 0 ? { ...sp, text: sp.text.slice(remaining) } : sp)
            remaining = 0
          }
        }
        spans.push(...lineSpans)
      })
      refs[0].footnoteSpans = spans
      remainingLines = remainingLines.filter((l) => !group.lines.includes(l))
      reconstructed++
    }
    if (reconstructed) {
      footnoteNotes.push(
        `${reconstructed} footnote${reconstructed > 1 ? 's were' : ' was'} reconstructed as Word footnotes.`,
      )
    }
    if (unmatched) {
      footnoteNotes.push(
        'Footnote text without a matching reference marker was kept at the end of the page as small paragraphs, not as Word footnotes.',
      )
    }
  }

  const detected = detectColumns(remainingLines, model.width, bodySize, pageBounds)
  const columns = detected.columns
  const notes = [...detected.notes, ...footnoteNotes, ...(model.warnings ?? [])]
  // Honest disclosure for content object reconstruction cannot reproduce
  // (audit H3/H6) instead of silent success.
  if (model.annotationCount) {
    notes.push(`${model.annotationCount} annotation${model.annotationCount > 1 ? 's/comments were' : '/comment was'} not carried over.`)
  }
  if (model.internalLinks) {
    notes.push(`${model.internalLinks} internal link${model.internalLinks > 1 ? 's were' : ' was'} not reproduced as Word hyperlinks.`)
  }
  if (model.formFields?.length) {
    notes.push(`${model.formFields.length} form field value${model.formFields.length > 1 ? 's were' : ' was'} included as plain text (not fillable fields).`)
  }
  if (model.droppedImages) {
    notes.push(`${model.droppedImages} very small or masked image${model.droppedImages > 1 ? 's were' : ' was'} not reproduced.`)
  }
  if (model.suspiciousChars) {
    notes.push(
      `${model.suspiciousChars} character${model.suspiciousChars > 1 ? 's' : ''} could not be decoded (broken font encoding in the PDF) and may show as placeholders.`,
    )
  }
  const fillArea = model.fills
    .filter((f) => !tableBlocks.some((t) => f.x >= t.x - 2 && f.y >= t.y - 2 && f.x + f.width <= t.x + t.width + 2 && f.y + f.height <= t.y + t.height + 2))
    .reduce((sum, f) => sum + f.width * f.height, 0)
  const strayStrokeLength = model.strokes
    .filter((st) => !tableBlocks.some((t) => {
      const cx = st.dir === 'h' ? (st.start + st.end) / 2 : st.pos
      const cy = st.dir === 'h' ? st.pos : (st.start + st.end) / 2
      return cx >= t.x - 3 && cx <= t.x + t.width + 3 && cy >= t.y - 3 && cy <= t.y + t.height + 3
    }))
    .reduce((sum, st) => sum + (st.end - st.start), 0)
  if (fillArea > model.width * model.height * 0.02 || strayStrokeLength > model.width * 2.5) {
    notes.push('Vector graphics (charts, diagrams, shaded boxes or rules) are not reproduced as editable objects; check this page against the original.')
  }

  let blocks: Block[]
  let columnWidths: number[] | undefined
  let columnSpace: number | undefined
  if (columns > 1) {
    // Classify tables/images into the region they sit in.
    const classify = (block: TableModel | ImageLayoutBlock): ParagraphBlock['column'] => {
      const centre = block.x + block.width / 2
      const region = detected.regions.find(
        (r) => centre >= r.bounds.left - 4 && centre <= r.bounds.right + 4,
      )
      const crossesGutter = detected.regions.some(
        (r, i) =>
          i > 0 &&
          block.x < r.bounds.left - 4 &&
          block.x + block.width > detected.regions[i - 1].bounds.right + 4,
      )
      if (!region || crossesGutter || block.width > (region.bounds.right - region.bounds.left) * 1.25) {
        if (block.y > detected.colTop + bodySize && block.y + block.height < detected.colBottom - bodySize) {
          notes.push('A full-width table or image inside a multi-column page was moved outside the columns; check its position.')
        }
        return 'full'
      }
      return region.name
    }
    for (const table of tableBlocks) table.column = classify(table)
    for (const image of images) image.column = classify(image)

    const beforeParas = paragraphsFromLines(detected.before, bodySize, pageBounds, 'full')
    const regionParas = detected.regions.map((r) =>
      paragraphsFromLines(r.lines, bodySize, r.bounds, r.name),
    )
    const afterParas = paragraphsFromLines(detected.after, bodySize, pageBounds, 'full')

    // Reading order: full-width above, each column whole in turn, then
    // full-width below. Never re-sort by y across columns, which would
    // interleave the columns row by row. Tables/images join the region
    // they were classified into, ordered by y within it.
    const inRegion = (region: ParagraphBlock['column'], above?: boolean) =>
      [...tableBlocks, ...images]
        .filter((b) => b.column === region)
        .filter((b) => above === undefined || (above ? b.y + b.height <= detected.colTop + bodySize * 2 : b.y + b.height > detected.colTop + bodySize * 2))
        .sort((a, b) => a.y - b.y || a.x - b.x)
    const byY = (list: Block[]) => [...list].sort((a, b) => a.y - b.y || a.x - b.x)
    blocks = [
      ...byY([...beforeParas, ...inRegion('full', true)]),
      ...detected.regions.flatMap((r, i) => byY([...regionParas[i], ...inRegion(r.name)])),
      ...byY([...afterParas, ...inRegion('full', false)]),
    ]
    columnWidths = detected.regions.map((r) => r.bounds.right - r.bounds.left)
    columnSpace = Math.max(12, Math.min(48, detected.gutter))
  } else {
    const paras = paragraphsFromLines(remainingLines, bodySize, pageBounds, 'full')
    blocks = [...images, ...paras, ...tableBlocks].sort((a, b) => a.y - b.y || a.x - b.x)
  }
  applyVerticalSpacing(blocks, { top: marginTop })

  return {
    page: model,
    analysis: {
      strategy: 'object',
      review: notes.length > 0,
      reason: notes.join(' '),
      charCount: model.charCount,
      imageArea: model.images.reduce((s, i) => s + i.width * i.height, 0) / Math.max(1, model.width * model.height),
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
    columnWidths,
    columnSpace,
    notes: notes.length ? notes : undefined,
  }
}
