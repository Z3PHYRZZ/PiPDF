/**
 * Table reconstruction from page geometry.
 *
 * Two complementary sources:
 * 1. Explicit vector lattice: horizontal/vertical strokes (plus filled rects)
 *    define the grid, borders, merged cells and shading. Strokes are first
 *    clustered into connected components so separate tables (and stray rules)
 *    on one page never merge into a single mega-grid, and a line is only
 *    consumed when it is actually placed in a cell.
 * 2. Stream layout (borderless tables): runs of non-flow rows (multiple
 *    columns or wide horizontal gaps) whose column edges align. Column
 *    detection votes on left, centre and right edges, so right-aligned
 *    numeric columns and centred columns are found, not just left-aligned
 *    starts. Detection iterates on the remaining lines so a page can yield
 *    several borderless tables.
 */
import type { FillRect, Rgb, Span, StrokeSegment, TableCellModel, TableModel, TextLine } from './types'

const LINE_SEPARATE_THRESHOLD = 5.0

export type TableRegion = {
  block: TableModel
  used: Set<TextLine>
}

type Row = { lines: TextLine[]; top: number; bottom: number }

function median(nums: number[]): number {
  if (!nums.length) return 0
  const s = [...nums].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/** Cluster values that fall within `tol` of the cluster's running mean. */
export function clusterPositions(values: number[], tol: number): { pos: number; items: number[] }[] {
  const sorted = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v)
  const groups: { pos: number; items: number[] }[] = []
  for (const { v, i } of sorted) {
    const g = groups[groups.length - 1]
    if (g && Math.abs(v - g.pos) <= tol) {
      g.items.push(i)
      g.pos = g.items.reduce((s, idx) => s + values[idx], 0) / g.items.length
    } else {
      groups.push({ pos: v, items: [i] })
    }
  }
  return groups
}

/** Physical rows from lines that overlap vertically. */
export function physicalRows(lines: TextLine[], tol = 1.5): Row[] {
  const sorted = [...lines].sort((a, b) => a.y - b.y)
  const rows: Row[] = []
  for (const line of sorted) {
    const last = rows[rows.length - 1]
    const mid = line.y + line.height / 2
    if (last && mid >= last.top - tol && mid <= last.bottom + tol) {
      last.lines.push(line)
      last.top = Math.min(last.top, line.y)
      last.bottom = Math.max(last.bottom, line.y + line.height)
    } else {
      rows.push({ lines: [line], top: line.y, bottom: line.y + line.height })
    }
  }
  for (const r of rows) r.lines.sort((a, b) => a.x - b.x)
  return rows
}

function rowIsFlow(row: Row): boolean {
  if (row.lines.length <= 1) return true
  for (let i = 1; i < row.lines.length; i++) {
    const gap = row.lines[i].x - (row.lines[i - 1].x + row.lines[i - 1].width)
    if (gap >= LINE_SEPARATE_THRESHOLD) return false
  }
  return true
}

/** Spans of one cell from its lines, separated by spaces only at real gaps. */
function cellSpans(cellLines: TextLine[]): { spans: Span[]; lines: Span[][] } {
  const spans: Span[] = []
  const lines: Span[][] = []
  cellLines.forEach((line, li) => {
    if (li > 0) {
      const prev = cellLines[li - 1]
      const last = spans[spans.length - 1]
      if (prev.text.endsWith('-') && /^[a-z]/.test(line.text.trimStart())) {
        if (last && last.text.endsWith('-')) spans[spans.length - 1] = { ...last, text: last.text.slice(0, -1) }
      } else if (last && !/\s$/.test(last.text) && !/^\s/.test(line.text)) {
        spans.push({ ...last, text: ' ', width: Math.max(2, last.size * 0.28) })
      }
    }
    line.spans.forEach((sp, si) => {
      if (si > 0) {
        // A space only where the geometry has a word gap: mid-word style
        // changes ("Hel" + bold "lo") must not become "Hel lo".
        const prevSp = line.spans[si - 1]
        const gap = sp.x - (prevSp.x + prevSp.width)
        const last = spans[spans.length - 1]
        if (
          last &&
          gap > Math.max(1, prevSp.size * 0.15) &&
          !/\s$/.test(last.text) &&
          !/^\s/.test(sp.text) &&
          !sp.superScript &&
          !sp.subScript
        ) {
          spans.push({ ...last, text: ' ', width: gap, footnoteSpans: undefined })
        }
      }
      spans.push(sp)
    })
    lines.push(line.spans)
  })
  return { spans, lines }
}


/**
 * Cell shading from fills: the fill must roughly be the cell (covering most
 * of it without extending far beyond), so a chart bar or logo that happens
 * to sit behind a cell centre does not become shading (audit M5). A fill
 * spanning a whole merged/header row still qualifies for its cells.
 */
function shadingForCell(
  fills: FillRect[],
  xa: number,
  ya: number,
  xb: number,
  yb: number,
): Rgb | undefined {
  const cw = Math.max(1, xb - xa)
  const ch = Math.max(1, yb - ya)
  const fill = fills.find((f) => {
    const overlapW = Math.min(xb, f.x + f.width) - Math.max(xa, f.x)
    const overlapH = Math.min(yb, f.y + f.height) - Math.max(ya, f.y)
    if (overlapW < cw * 0.7 || overlapH < ch * 0.7) return false
    // Not vastly larger than the cell in both dimensions (a page background).
    if (f.width > cw * 3.2 && f.height > ch * 3.2) return false
    return true
  })
  return fill?.color
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/* ------------------------------------------------------------------ *
 * Stream (borderless) tables
 * ------------------------------------------------------------------ */

type AnchorType = 'left' | 'center' | 'right'

type StreamGrid = {
  rows: Row[]
  /** Left edge of each column zone in points. */
  colLefts: number[]
  colWidths: number[]
  colAligns: AnchorType[]
  cells: TextLine[][][]
  x: number
  width: number
  top: number
  bottom: number
  /** Output rows that span all columns (subheaders). */
  spanRows: boolean[]
  rowHeights: number[]
  /** Lines actually placed in the grid (continuations included). */
  usedLines: TextLine[]
}

/**
 * Group non-flow rows into a grid. Returns null when the rows do not form
 * a table (too few rows/columns, or they look like a multi-column layout).
 * When a page holds several borderless tables this returns the largest one;
 * callers iterate on the remaining lines for the rest.
 */
export function detectStreamTable(lines: TextLine[], bodySize: number, pageWidth: number): StreamGrid | null {
  if (lines.length < 2) return null
  const rows = physicalRows(lines, 1.5)
  const isCandidate = (r: Row) => r.lines.length >= 2 && !rowIsFlow(r)
  if (rows.filter(isCandidate).length < 2) return null

  // Split candidate rows into runs. A run breaks on a large vertical gap, or
  // on intervening prose/heading rows set off by paragraph spacing (two
  // tables with text between them must not merge into one). Tight intervening
  // rows (wrapped cell continuations, spanning subheaders) do not break a run.
  const runs: Row[][] = []
  let current: Row[] = []
  let pendingFlow: Row[] = []
  const flush = () => {
    // Tight trailing flow rows are wrapped-cell continuations of the last
    // row; keep them with the run (gridFromRows decides placement and
    // leaves anything it cannot place for paragraphs).
    if (current.length && pendingFlow.length) {
      const last = current[current.length - 1]
      if (pendingFlow[0].top - last.bottom <= Math.max(bodySize, 10) * 0.9) current.push(...pendingFlow)
    }
    if (current.filter(isCandidate).length >= 2) runs.push(current)
    current = []
    pendingFlow = []
  }
  for (const row of rows) {
    if (!isCandidate(row)) {
      if (current.length) pendingFlow.push(row)
      continue
    }
    const prev = [...current].reverse().find(isCandidate)
    if (prev) {
      const gap = row.top - prev.bottom
      let split = gap > 50
      if (!split && pendingFlow.length) {
        const flowTop = pendingFlow[0].top
        const flowBottom = pendingFlow[pendingFlow.length - 1].bottom
        const flowText = pendingFlow.flatMap((r) => r.lines).map((l) => l.text).join(' ').trim()
        const flowHeading = pendingFlow.some((r) => r.lines.some((l) => l.size > bodySize * 1.3))
        // "Set off" means paragraph spacing around the flow rows, judged
        // against the table's own row pitch: a normal row gap (pitch minus
        // line height) must not split a spanning subheader out of its table.
        const candidates = current.filter(isCandidate)
        const rowGap = candidates.length >= 2
          ? candidates[candidates.length - 1].top - candidates[candidates.length - 2].bottom
          : bodySize * 0.5
        const setOffThreshold = Math.max(bodySize * 1.1, rowGap * 1.8)
        const setOff = flowTop - prev.bottom > setOffThreshold && row.top - flowBottom > setOffThreshold
        if ((flowText.length >= 20 && setOff) || (flowHeading && flowText.length >= 3 && setOff)) split = true
      }
      if (split) flush()
      else if (pendingFlow.length) {
        // Tight intervening rows stay with the table: wrapped cell
        // continuations merge into the row above, spanning subheaders
        // become full-width rows, instead of being ejected as paragraphs
        // after the whole table.
        current.push(...pendingFlow)
        pendingFlow = []
      }
    }
    pendingFlow = []
    current.push(row)
  }
  flush()

  let best: StreamGrid | null = null
  for (const run of runs) {
    const grid = gridFromRows(run, bodySize)
    if (!grid) continue
    if (!best || grid.rows.length > best.rows.length) best = grid
  }
  return best
}

type ColumnCandidate = {
  type: AnchorType
  pos: number
  lines: Set<TextLine>
  rows: Set<number>
  /** Representative interval (medians) of the matched lines. */
  repLeft: number
  repRight: number
}

function gridFromRows(allRows: Row[], bodySize: number): StreamGrid | null {
  const rows = allRows.filter((r) => r.lines.length >= 2)
  if (rows.length < 2) return null
  const colTol = Math.max(2, bodySize * 0.5)
  const anchorOf = (line: TextLine, type: AnchorType) =>
    type === 'left' ? line.x : type === 'right' ? line.x + line.width : line.x + line.width / 2

  // Vote on column edges: cluster left, centre and right anchors across rows.
  // A right-aligned numeric column repeats its right edge, a centred column
  // its centre, a left-aligned column its start.
  const candidates: ColumnCandidate[] = []
  for (const type of ['left', 'right', 'center'] as AnchorType[]) {
    const entries = rows.flatMap((row, ri) => row.lines.map((line) => ({ pos: anchorOf(line, type), line, ri })))
    entries.sort((a, b) => a.pos - b.pos)
    let cluster: typeof entries = []
    let clusterPos = 0
    const emit = () => {
      if (!cluster.length) return
      const rowSet = new Set(cluster.map((e) => e.ri))
      // An edge is a column only when it repeats across rows. (A two-row
      // table is allowed a single-row edge, e.g. its header.)
      if (rowSet.size >= 2 || rows.length <= 2) {
        const matched = [...new Set(cluster.map((e) => e.line))]
        candidates.push({
          type,
          pos: clusterPos,
          lines: new Set(matched),
          rows: rowSet,
          repLeft: median(matched.map((l) => l.x)),
          repRight: median(matched.map((l) => l.x + l.width)),
        })
      }
      cluster = []
    }
    for (const e of entries) {
      if (cluster.length && Math.abs(e.pos - clusterPos) <= colTol) {
        cluster.push(e)
        clusterPos = cluster.reduce((s, c) => s + c.pos, 0) / cluster.length
      } else {
        emit()
        cluster = [e]
        clusterPos = e.pos
      }
    }
    emit()
  }

  // Greedily accept the strongest candidates. Two candidates conflict when
  // they claim the same line (its left/centre/right edges), sit on top of
  // each other, or their representative intervals overlap.
  const typeRank: Record<AnchorType, number> = { left: 0, right: 1, center: 2 }
  candidates.sort((a, b) => b.rows.size - a.rows.size || typeRank[a.type] - typeRank[b.type] || a.pos - b.pos)
  const accepted: ColumnCandidate[] = []
  for (const cand of candidates) {
    if (accepted.length >= 10) break
    const conflict = accepted.some(
      (a) =>
        [...cand.lines].some((l) => a.lines.has(l)) ||
        Math.abs(a.pos - cand.pos) <= Math.max(18, colTol * 2) ||
        (cand.repLeft < a.repRight - 4 && a.repLeft < cand.repRight - 4),
    )
    if (!conflict) accepted.push(cand)
  }
  if (accepted.length < 2) return null
  accepted.sort((a, b) => a.repLeft - b.repLeft || a.pos - b.pos)

  const allLines = rows.flatMap((r) => r.lines)
  const x = Math.min(...allLines.map((l) => l.x))
  const right = Math.max(...allLines.map((l) => l.x + l.width))
  // Column zones: boundaries midway between neighbouring representative
  // extents, kept between the two anchors.
  const boundaries: number[] = []
  for (let i = 0; i + 1 < accepted.length; i++) {
    const lo = Math.min(accepted[i].pos, accepted[i + 1].pos)
    const hi = Math.max(accepted[i].pos, accepted[i + 1].pos)
    boundaries.push(clamp((accepted[i].repRight + accepted[i + 1].repLeft) / 2, lo + 4, hi - 4))
  }
  const colLefts = [x, ...boundaries]
  const colRights = [...boundaries, right]
  const colWidths = colLefts.map((left, i) => colRights[i] - left)
  if (colWidths.some((w) => w < 18)) return null

  // Assign every line: by its matched edge when it has one, otherwise by
  // which zone its centre falls in (e.g. a left-aligned header over a
  // right-aligned numeric column).
  const lineColumn = new Map<TextLine, number>()
  accepted.forEach((cand, ci) => {
    for (const line of cand.lines) lineColumn.set(line, ci)
  })
  const cells: TextLine[][][] = []
  const colRowCount = accepted.map(() => new Set<number>())
  for (let ri = 0; ri < rows.length; ri++) {
    const rowCells: TextLine[][] = accepted.map(() => [])
    for (const line of rows[ri].lines) {
      let idx = lineColumn.get(line)
      if (idx === undefined) {
        const centre = line.x + line.width / 2
        idx = boundaries.findIndex((b) => centre < b)
        if (idx < 0) idx = accepted.length - 1
      }
      // Two lines of one row in one column means this is not a clean grid.
      if (rowCells[idx].length) return null
      rowCells[idx].push(line)
      colRowCount[idx].add(ri)
    }
    cells.push(rowCells)
  }
  if (colRowCount.some((s) => s.size < 2 && rows.length > 2)) return null

  // Reject multi-column prose: table cells are sparse relative to their
  // column zone; paragraph columns fill theirs.
  let sparse = 0
  let total = 0
  cells.forEach((rowCells) => {
    rowCells.forEach((cellLines, ci) => {
      for (const line of cellLines) {
        total++
        if (line.width < Math.max(24, colWidths[ci] * 0.62)) sparse++
      }
    })
  })
  if (total === 0 || sparse / total < 0.6) return null

  // Place tight flow rows (wrapped continuations / spanning subheaders)
  // that sat between candidate rows. Anything that does not fit a column
  // zone is left unplaced, so it falls back to a paragraph in order.
  const outRows: Row[] = []
  const outCells: TextLine[][][] = []
  const spanRows: boolean[] = []
  const rowHeights: number[] = []
  const usedLines: TextLine[] = []
  let candidateIdx = -1
  const tableWidth = right - x
  for (let i = 0; i < allRows.length; i++) {
    const row = allRows[i]
    if (row.lines.length >= 2) {
      candidateIdx++
      outRows.push(row)
      outCells.push(cells[candidateIdx])
      spanRows.push(false)
      rowHeights.push(Math.max(...row.lines.map((l) => l.height), 8))
      usedLines.push(...row.lines)
      continue
    }
    const line = row.lines[0]
    if (!line || !outRows.length) continue
    const hasLaterCandidate = allRows.slice(i + 1).some((r) => r.lines.length >= 2)
    if (line.width > tableWidth * 0.55 && hasLaterCandidate && line.x <= x + tableWidth * 0.2) {
      // Spanning subheader row across all columns.
      outRows.push(row)
      outCells.push(accepted.map((_, ci) => (ci === 0 ? [line] : [])))
      spanRows.push(true)
      rowHeights.push(Math.max(line.height, 8))
      usedLines.push(line)
      continue
    }
    // Wrapped continuation of one cell in the row above.
    const centre = line.x + line.width / 2
    let idx = boundaries.findIndex((b) => centre < b)
    if (idx < 0) idx = accepted.length - 1
    const zoneLeft = colLefts[idx]
    const zoneRight = zoneLeft + colWidths[idx]
    if (spanRows[spanRows.length - 1]) continue
    if (line.x < zoneLeft - 6 || line.x + line.width > zoneRight + Math.max(18, colWidths[idx] * 0.35)) continue
    outCells[outCells.length - 1][idx].push(line)
    rowHeights[rowHeights.length - 1] += Math.max(line.height, 8)
    usedLines.push(line)
  }
  if (!outRows.length) return null
  return {
    rows: outRows,
    colLefts,
    colWidths,
    colAligns: accepted.map((c) => c.type),
    cells: outCells,
    x,
    width: right - x,
    top: outRows[0].top,
    bottom: Math.max(...usedLines.map((l) => l.y + l.height)),
    spanRows,
    rowHeights,
    usedLines,
  }
}

function streamTableModel(grid: StreamGrid, pageWidth: number): TableModel {
  const colWidths = grid.colWidths.map((w) => Math.max(24, w))
  const contentRight = grid.x + grid.width
  const tableRight = clamp(contentRight + 6, grid.x + colWidths.reduce((a, b) => a + b, 0), pageWidth)
  const lastExtra = tableRight - (grid.x + colWidths.reduce((a, b) => a + b, 0))
  if (lastExtra > 0) colWidths[colWidths.length - 1] += lastExtra

  const cells: Span[][][] = []
  const models: TableCellModel[] = []
  const rowHeights: number[] = []
  grid.rows.forEach((row, ri) => {
    const rowCells: Span[][] = []
    if (grid.spanRows[ri]) {
      const { spans, lines } = cellSpans(grid.cells[ri][0])
      rowCells.push(spans, ...grid.cells[ri].slice(1).map(() => [] as Span[]))
      models.push({
        row: ri,
        col: 0,
        rowSpan: 1,
        colSpan: grid.colLefts.length,
        lines,
        borderWidths: [0, 0, 0, 0],
        align: 'left',
      })
    } else {
      grid.cells[ri].forEach((cellLines, ci) => {
        const { spans, lines } = cellSpans(cellLines)
        rowCells.push(spans)
        models.push({
          row: ri,
          col: ci,
          rowSpan: 1,
          colSpan: 1,
          lines,
          borderWidths: [0, 0, 0, 0],
          align: grid.colAligns[ci],
        })
      })
    }
    cells.push(rowCells)
    rowHeights.push(grid.rowHeights[ri] ?? Math.max(...row.lines.map((l) => l.height), 8))
  })
  return {
    kind: 'table',
    x: grid.x,
    y: grid.top,
    width: tableRight - grid.x,
    height: grid.bottom - grid.top,
    cols: grid.colLefts.length,
    rows: grid.rows.length,
    columnWidths: colWidths,
    cells,
    model: models,
    rowHeights,
    source: 'stream',
  }
}

export function buildStreamTable(lines: TextLine[], bodySize: number, pageWidth: number): TableRegion | null {
  const grid = detectStreamTable(lines, bodySize, pageWidth)
  if (!grid) return null
  const block = streamTableModel(grid, pageWidth)
  return { block, used: new Set(grid.usedLines) }
}

/**
 * All borderless tables on the page: detect, remove the consumed lines, and
 * repeat on what remains (bounded, and every pass must consume lines).
 */
export function buildStreamTables(lines: TextLine[], bodySize: number, pageWidth: number, maxTables = 8): TableRegion[] {
  const tables: TableRegion[] = []
  let remaining = lines
  while (tables.length < maxTables && remaining.length >= 4) {
    const table = buildStreamTable(remaining, bodySize, pageWidth)
    if (!table || table.used.size === 0) break
    tables.push(table)
    remaining = remaining.filter((l) => !table.used.has(l))
  }
  return tables.sort((a, b) => a.block.y - b.block.y || a.block.x - b.block.x)
}

/* ------------------------------------------------------------------ *
 * Explicit lattice tables (vector strokes)
 * ------------------------------------------------------------------ */

type StrokeGroup = { pos: number; start: number; end: number; width: number; color: Rgb }

/**
 * Merge collinear segments only when they overlap or touch. Disjoint
 * collinear segments (e.g. the left borders of two separate tables) must
 * stay separate, or they fabricate coverage across the gap between them.
 */
function groupStrokes(segments: StrokeSegment[]): { h: StrokeGroup[]; v: StrokeGroup[] } {
  const group = (segs: StrokeSegment[]): StrokeGroup[] => {
    const sorted = [...segs].sort((a, b) => a.pos - b.pos || a.start - b.start)
    const out: StrokeGroup[] = []
    for (const s of sorted) {
      const last = out.find((g) => Math.abs(g.pos - s.pos) <= 2 && s.start <= g.end + 2 && s.end >= g.start - 2)
      if (last) {
        last.start = Math.min(last.start, s.start)
        last.end = Math.max(last.end, s.end)
        last.width = Math.max(last.width, s.width)
      } else {
        out.push({ pos: s.pos, start: s.start, end: s.end, width: s.width, color: s.color })
      }
    }
    return out
  }
  return {
    h: group(segments.filter((s) => s.dir === 'h' && s.end - s.start >= 4)),
    v: group(segments.filter((s) => s.dir === 'v' && s.end - s.start >= 4)),
  }
}

/** Do an h and a v stroke cross or touch (within tolerance)? */
function strokesTouch(h: StrokeGroup, v: StrokeGroup): boolean {
  const tol = 2.5
  return v.pos >= h.start - tol && v.pos <= h.end + tol && h.pos >= v.start - tol && h.pos <= v.end + tol
}

/**
 * Cluster strokes into connected components: strokes that intersect/touch,
 * or collinear strokes that overlap/touch, belong to one component. Two
 * separate ruled tables therefore form two components, and a stray header
 * rule forms its own, instead of everything merging into one mega-grid.
 */
function strokeClusters(h: StrokeGroup[], v: StrokeGroup[]): { h: StrokeGroup[]; v: StrokeGroup[] }[] {
  const all: { seg: StrokeGroup; dir: 'h' | 'v' }[] = [
    ...h.map((seg) => ({ seg, dir: 'h' as const })),
    ...v.map((seg) => ({ seg, dir: 'v' as const })),
  ]
  const parent = all.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i]
      const b = all[j]
      const connected =
        a.dir !== b.dir
          ? strokesTouch(a.dir === 'h' ? a.seg : b.seg, a.dir === 'v' ? a.seg : b.seg)
          : Math.abs(a.seg.pos - b.seg.pos) <= 2 && a.seg.start <= b.seg.end + 2 && b.seg.start <= a.seg.end + 2
      if (connected) union(i, j)
    }
  }
  const byRoot = new Map<number, { h: StrokeGroup[]; v: StrokeGroup[] }>()
  all.forEach((item, i) => {
    const root = find(i)
    let cluster = byRoot.get(root)
    if (!cluster) {
      cluster = { h: [], v: [] }
      byRoot.set(root, cluster)
    }
    cluster[item.dir].push(item.seg)
  })
  return [...byRoot.values()]
}

/** Distinct positions (within tolerance) of a set of stroke groups. */
function distinctPositions(segs: StrokeGroup[]): number[] {
  const positions: number[] = []
  for (const s of [...segs].sort((a, b) => a.pos - b.pos)) {
    if (!positions.some((p) => Math.abs(p - s.pos) <= 2)) positions.push(s.pos)
  }
  return positions
}

type LatticeGrid = {
  hs: StrokeGroup[]
  vs: StrokeGroup[]
  yRows: number[]
  xCols: number[]
}

/**
 * Candidate grid lines for a stroke set: a horizontal line belongs to the
 * grid only when it crosses at least two verticals (and vice versa), so a
 * lone margin rule or underline never becomes a grid line.
 */
function candidateGrid(hs: StrokeGroup[], vs: StrokeGroup[]): LatticeGrid | null {
  const yRows = distinctPositions(hs).filter(
    (y) => vs.filter((v) => hs.some((h) => Math.abs(h.pos - y) <= 2 && strokesTouch(h, v))).length >= 2,
  )
  const xCols = distinctPositions(vs).filter(
    (x) => hs.filter((h) => vs.some((v) => Math.abs(v.pos - x) <= 2 && strokesTouch(h, v))).length >= 2,
  )
  if (yRows.length < 2 || xCols.length < 2) return null
  // A 1x1 box is a boxed paragraph, not a table.
  if (yRows.length - 1 + (xCols.length - 1) < 3) return null
  if (yRows.some((y, i) => i > 0 && y - yRows[i - 1] < 4)) return null
  if (xCols.some((x, i) => i > 0 && x - xCols[i - 1] < 8)) return null
  return { hs, vs, yRows, xCols }
}

/** Does a vertical stroke at `x` cover at least 60% of the band [ya, yb]? */
function vCovers(vs: StrokeGroup[], x: number, ya: number, yb: number): boolean {
  return vs.some((s) => Math.abs(s.pos - x) <= 2 && s.start <= ya + (yb - ya) * 0.4 && s.end >= ya + (yb - ya) * 0.6)
}

function hCovers(hs: StrokeGroup[], y: number, xa: number, xb: number): boolean {
  return hs.some((s) => Math.abs(s.pos - y) <= 2 && s.start <= xa + (xb - xa) * 0.4 && s.end >= xa + (xb - xa) * 0.6)
}

/**
 * Split a candidate grid into valid sub-grids. A row band is valid only when
 * at least two vertical grid lines actually span it (a band created by a
 * rule extending past the table, e.g. a margin rule reaching up beside a
 * heading, is spanned by that one rule only). Invalid bands split the grid,
 * so the heading/prose in them stays outside any table. Column bands are
 * validated the same way. Tall empty bands also split.
 */
function validSubGrids(grid: LatticeGrid, lines: TextLine[], depth = 0): LatticeGrid[] {
  if (depth > 4) return [grid]
  const { hs, vs, yRows, xCols } = grid
  const rowValid = yRows.slice(1).map((yb, i) => {
    const ya = yRows[i]
    const spanning = xCols.filter((x) => vCovers(vs, x, ya, yb)).length
    if (spanning < 2) return false
    if (yb - ya > 44) {
      const hasText = lines.some((l) => {
        const cy = l.y + l.height / 2
        const cx = l.x + l.width / 2
        return cy > ya && cy < yb && cx >= xCols[0] && cx <= xCols[xCols.length - 1]
      })
      if (!hasText) return false
    }
    return true
  })
  if (rowValid.some((ok) => !ok)) {
    const out: LatticeGrid[] = []
    let start = 0
    for (let i = 0; i <= rowValid.length; i++) {
      if (i === rowValid.length || !rowValid[i]) {
        if (i > start) {
          const sub = candidateGrid(
            hs.filter((h) => h.pos >= yRows[start] - 2 && h.pos <= yRows[i] + 2),
            vs,
          )
          if (sub) out.push(...validSubGrids(sub, lines, depth + 1))
        }
        start = i + 1
      }
    }
    return out
  }
  const colValid = xCols.slice(1).map((xb, i) => {
    const xa = xCols[i]
    return yRows.filter((y) => hCovers(hs, y, xa, xb)).length >= 2
  })
  if (colValid.some((ok) => !ok)) {
    const out: LatticeGrid[] = []
    let start = 0
    for (let i = 0; i <= colValid.length; i++) {
      if (i === colValid.length || !colValid[i]) {
        if (i > start) {
          const sub = candidateGrid(
            hs,
            vs.filter((v) => v.pos >= xCols[start] - 2 && v.pos <= xCols[i] + 2),
          )
          if (sub) out.push(...validSubGrids(sub, lines, depth + 1))
        }
        start = i + 1
      }
    }
    return out
  }
  return [grid]
}

/** Build one table model from a validated grid; only placed lines are used. */
function latticeTableFromGrid(grid: LatticeGrid, fills: FillRect[], lines: TextLine[]): TableRegion | null {
  const { hs, vs, yRows, xCols } = grid
  // Bounds come from the grid lines themselves, never from stroke extents:
  // a rule extending past the table must not pull outside text into it.
  const x0 = xCols[0]
  const x1 = xCols[xCols.length - 1]
  const y0 = yRows[0]
  const y1 = yRows[yRows.length - 1]
  const nRows = yRows.length - 1
  const nCols = xCols.length - 1

  const inside = lines.filter((l) => {
    const cx = l.x + l.width / 2
    const cy = l.y + l.height / 2
    if (cx < x0 - 2 || cx > x1 + 2 || cy < y0 - 2 || cy > y1 + 2) return false
    // A line spilling far past the grid is prose over/around the table, not
    // cell text: leave it for a paragraph instead of swallowing it.
    const spill = Math.max(x0 - l.x, l.x + l.width - x1, 0)
    return spill <= Math.max(12, (x1 - x0) * 0.2)
  })
  if (!inside.length) return null

  type CellAcc = { lines: TextLine[]; shading?: Rgb; borders: [boolean, boolean, boolean, boolean]; widths: [number, number, number, number]; colors: [Rgb, Rgb, Rgb, Rgb] }
  const findH = (y: number, xa: number, xb: number) =>
    hs.find((s) => Math.abs(s.pos - y) <= 2 && s.start <= xa + (xb - xa) * 0.4 && s.end >= xa + (xb - xa) * 0.6)
  const findV = (x: number, ya: number, yb: number) =>
    vs.find((s) => Math.abs(s.pos - x) <= 2 && s.start <= ya + (yb - ya) * 0.4 && s.end >= ya + (yb - ya) * 0.6)
  const cellsGrid: CellAcc[][] = Array.from({ length: nRows }, () =>
    Array.from({ length: nCols }, () => ({
      lines: [],
      borders: [false, false, false, false] as [boolean, boolean, boolean, boolean],
      widths: [0, 0, 0, 0] as [number, number, number, number],
      colors: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] as [Rgb, Rgb, Rgb, Rgb],
    })),
  )
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      const ya = yRows[r]
      const yb = yRows[r + 1]
      const xa = xCols[c]
      const xb = xCols[c + 1]
      const stTop = findH(ya, xa, xb)
      const stRight = findV(xb, ya, yb)
      const stBottom = findH(yb, xa, xb)
      const stLeft = findV(xa, ya, yb)
      const cellAcc = cellsGrid[r][c]
      cellAcc.borders = [!!stTop, !!stRight, !!stBottom, !!stLeft]
      cellAcc.widths = [stTop?.width ?? 0, stRight?.width ?? 0, stBottom?.width ?? 0, stLeft?.width ?? 0]
      cellAcc.colors = [stTop?.color ?? [0, 0, 0], stRight?.color ?? [0, 0, 0], stBottom?.color ?? [0, 0, 0], stLeft?.color ?? [0, 0, 0]]
      const shading = shadingForCell(fills, xa, ya, xb, yb)
      if (shading) cellAcc.shading = shading
    }
  }
  // Assign lines to cells by centre. A line that lands in no cell is NOT
  // marked used: it falls back to a paragraph rather than disappearing.
  const placed = new Set<TextLine>()
  for (const line of inside) {
    const cx = line.x + line.width / 2
    const cy = line.y + line.height / 2
    let r = -1
    for (let i = 0; i < nRows; i++) if (cy >= yRows[i] - 2 && cy <= yRows[i + 1] + 2) { r = i; break }
    let c = -1
    for (let j = 0; j < nCols; j++) if (cx >= xCols[j] - 2 && cx <= xCols[j + 1] + 2) { c = j; break }
    if (r >= 0 && c >= 0) {
      cellsGrid[r][c].lines.push(line)
      placed.add(line)
    }
  }
  if (!placed.size) return null

  // Merge cells where the border between them is absent.
  type Merged = { row: number; col: number; rowSpan: number; colSpan: number; lines: TextLine[]; shading?: Rgb; borders: [boolean, boolean, boolean, boolean]; widths: [number, number, number, number]; colors: [Rgb, Rgb, Rgb, Rgb] }
  const owner: (Merged | null)[][] = Array.from({ length: nRows }, () => Array.from({ length: nCols }, () => null as Merged | null))
  const merged: Merged[] = []
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      if (owner[r][c]) continue
      const acc = cellsGrid[r][c]
      let colSpan = 1
      while (
        c + colSpan < nCols &&
        !owner[r][c + colSpan] &&
        !cellsGrid[r][c + colSpan].borders[3] &&
        cellsGrid[r][c].borders[0] === cellsGrid[r][c + colSpan].borders[0] &&
        cellsGrid[r][c].borders[2] === cellsGrid[r][c + colSpan].borders[2]
      ) {
        colSpan++
      }
      let rowSpan = 1
      while (
        r + rowSpan < nRows &&
        Array.from({ length: colSpan }, (_, k) => c + k).every(
          (cc) => !owner[r + rowSpan][cc] && !cellsGrid[r + rowSpan][cc].borders[0],
        ) &&
        cellsGrid[r][c].borders[3] === cellsGrid[r + rowSpan][c].borders[3]
      ) {
        rowSpan++
      }
      const m: Merged = {
        row: r,
        col: c,
        rowSpan,
        colSpan,
        lines: [...acc.lines],
        shading: acc.shading,
        borders: [
          acc.borders[0],
          cellsGrid[r][c + colSpan - 1].borders[1],
          cellsGrid[r + rowSpan - 1][c].borders[2],
          acc.borders[3],
        ],
        widths: [
          acc.widths[0],
          cellsGrid[r][c + colSpan - 1].widths[1],
          cellsGrid[r + rowSpan - 1][c].widths[2],
          acc.widths[3],
        ],
        colors: [
          acc.colors[0],
          cellsGrid[r][c + colSpan - 1].colors[1],
          cellsGrid[r + rowSpan - 1][c].colors[2],
          acc.colors[3],
        ],
      }
      for (let rr = r; rr < r + rowSpan; rr++) {
        for (let cc = c; cc < c + colSpan; cc++) {
          owner[rr][cc] = m
          if (rr === r && cc === c) continue
          m.lines.push(...cellsGrid[rr][cc].lines)
          if (!m.shading && cellsGrid[rr][cc].shading) m.shading = cellsGrid[rr][cc].shading
        }
      }
      m.lines.sort((a, b) => a.y - b.y || a.x - b.x)
      merged.push(m)
    }
  }

  const colWidths = xCols.slice(1).map((x, i) => Math.max(12, x - xCols[i]))
  const rowHeights = yRows.slice(1).map((y, i) => Math.max(8, y - yRows[i]))
  const avgHWidth = hs.length ? hs.reduce((a, s) => a + s.width, 0) / hs.length : 0.5
  const avgVWidth = vs.length ? vs.reduce((a, s) => a + s.width, 0) / vs.length : 0.5
  const black: Rgb = [0, 0, 0]
  const cells: Span[][][] = Array.from({ length: nRows }, () => Array.from({ length: nCols }, () => [] as Span[]))
  const models: TableCellModel[] = []
  for (const m of merged) {
    const { spans, lines: cellLines } = cellSpans(m.lines)
    cells[m.row][m.col] = spans
    models.push({
      row: m.row,
      col: m.col,
      rowSpan: m.rowSpan,
      colSpan: m.colSpan,
      lines: cellLines,
      shading: m.shading,
      borderWidths: [
        m.borders[0] ? Math.max(0.5, m.widths[0] || avgHWidth) : 0,
        m.borders[1] ? Math.max(0.5, m.widths[1] || avgVWidth) : 0,
        m.borders[2] ? Math.max(0.5, m.widths[2] || avgHWidth) : 0,
        m.borders[3] ? Math.max(0.5, m.widths[3] || avgVWidth) : 0,
      ],
      borderColors: m.colors.map((col) => (col && col.length === 3 ? col : black)) as [Rgb, Rgb, Rgb, Rgb],
    })
  }

  return {
    block: {
      kind: 'table',
      x: x0,
      y: y0,
      width: colWidths.reduce((a, b) => a + b, 0),
      height: rowHeights.reduce((a, b) => a + b, 0),
      cols: nCols,
      rows: nRows,
      columnWidths: colWidths,
      cells,
      model: models,
      rowHeights,
      source: 'lattice',
    },
    used: placed,
  }
}

/**
 * All explicit lattice tables on the page: strokes are clustered into
 * connected components, each component is validated as a grid (splitting
 * off bands that are not really enclosed), and every valid grid becomes
 * its own table.
 */
export function buildLatticeTables(
  strokes: StrokeSegment[],
  fills: FillRect[],
  lines: TextLine[],
  // Page size kept in the signature for callers; grid validation is
  // stroke-relative and does not need it.
  _pageWidth: number,
  _pageHeight: number,
): TableRegion[] {
  const { h, v } = groupStrokes(strokes)
  if (h.length < 2 || v.length < 2) return []
  const tables: TableRegion[] = []
  const claimed = new Set<TextLine>()
  for (const cluster of strokeClusters(h, v)) {
    if (cluster.h.length < 2 || cluster.v.length < 2) continue
    const grid = candidateGrid(cluster.h, cluster.v)
    if (!grid) continue
    for (const sub of validSubGrids(grid, lines)) {
      const available = lines.filter((l) => !claimed.has(l))
      const table = latticeTableFromGrid(sub, fills, available)
      if (!table) continue
      tables.push(table)
      for (const l of table.used) claimed.add(l)
    }
  }
  return tables.sort((a, b) => a.block.y - b.block.y || a.block.x - b.block.x)
}

/** First lattice table on the page (kept for single-table callers). */
export function buildLatticeTable(
  strokes: StrokeSegment[],
  fills: FillRect[],
  lines: TextLine[],
  pageWidth: number,
  pageHeight: number,
): TableRegion | null {
  return buildLatticeTables(strokes, fills, lines, pageWidth, pageHeight)[0] ?? null
}

/**
 * Apply explicit horizontal rule strokes (three-line tables) to an existing
 * table: rows whose top/bottom edges coincide with a stroke get a border.
 */
export function applyStrokeBorders(table: TableModel, strokes: StrokeSegment[], fills: FillRect[]): void {
  if (!table.model) return
  const hs = strokes.filter((s) => s.dir === 'h' && Math.abs(s.end - s.start) >= 4)
  const vs = strokes.filter((s) => s.dir === 'v' && Math.abs(s.end - s.start) >= 4)
  const rowEdges: number[] = [table.y]
  const heights = table.rowHeights ?? table.cells.map(() => table.height / Math.max(1, table.rows))
  let acc = table.y
  for (const h of heights) {
    acc += h
    rowEdges.push(acc)
  }
  const colEdges: number[] = [table.x]
  for (const w of table.columnWidths) colEdges.push(colEdges[colEdges.length - 1] + w)
  const tolerance = 3
  let touched = false
  for (const cell of table.model) {
    const xa = colEdges[cell.col] ?? table.x
    const xb = colEdges[Math.min(colEdges.length - 1, cell.col + cell.colSpan)] ?? xa
    const ya = rowEdges[cell.row] ?? table.y
    const yb = rowEdges[Math.min(rowEdges.length - 1, cell.row + cell.rowSpan)] ?? ya
    const widths: [number, number, number, number] = cell.borderWidths ? [...cell.borderWidths] : [0, 0, 0, 0]
    const colors: [Rgb, Rgb, Rgb, Rgb] = cell.borderColors
      ? [...cell.borderColors]
      : [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]
    const strokeWidth = (dir: 'h' | 'v', pos: number, a: number, b: number) => {
      const list = dir === 'h' ? hs : vs
      const s = list.find((st) => Math.abs(st.pos - pos) <= tolerance && st.start <= a + (b - a) * 0.4 && st.end >= a + (b - a) * 0.6)
      return s
    }
    const sides: [number, 'h' | 'v', number, number, number][] = [
      [0, 'h', ya, xa, xb],
      [1, 'v', xb, ya, yb],
      [2, 'h', yb, xa, xb],
      [3, 'v', xa, ya, yb],
    ]
    for (const [idx, dir, pos, a, b] of sides) {
      const st = strokeWidth(dir, pos, a, b)
      if (st) {
        widths[idx] = Math.max(st.width, 0.5)
        colors[idx] = st.color
        touched = true
      }
    }
    cell.borderWidths = widths
    cell.borderColors = colors
    if (!cell.shading) cell.shading = shadingForCell(fills, xa, ya, xb, yb)
  }
  if (touched) table.source = 'stream'
}
