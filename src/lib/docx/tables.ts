/**
 * Table reconstruction from page geometry.
 *
 * Two complementary sources:
 * 1. Explicit vector lattice: horizontal/vertical strokes (plus filled rects)
 *    define the grid, borders, merged cells and shading.
 * 2. Stream layout (borderless tables): runs of non-flow rows (multiple
 *    columns or wide horizontal gaps) with aligned column starts, following
 *    the pdf2docx stream-table algorithm.
 */
import type { FillRect, Rgb, Span, StrokeSegment, TableCellModel, TableModel, TextLine } from './types'

const PT_TOLERANCE = 1.5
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

function rowHasWideGap(row: Row, bodySize: number): boolean {
  if (row.lines.length < 2) return false
  for (let i = 1; i < row.lines.length; i++) {
    const gap = row.lines[i].x - (row.lines[i - 1].x + row.lines[i - 1].width)
    if (gap > bodySize * 1.5) return true
  }
  return false
}

/** Spans of one cell from its lines, separated by spaces. */
function cellSpans(cellLines: TextLine[]): { spans: Span[]; lines: Span[][] } {
  const spans: Span[] = []
  const lines: Span[][] = []
  cellLines.forEach((line, li) => {
    const pushSpace = () => {
      const last = spans[spans.length - 1]
      if (last) spans.push({ ...last, text: ' ', width: Math.max(2, last.size * 0.28) })
    }
    if (li > 0) pushSpace()
    line.spans.forEach((sp, si) => {
      if (si > 0) pushSpace()
      spans.push(sp)
    })
    lines.push(line.spans)
  })
  return { spans, lines }
}

/* ------------------------------------------------------------------ *
 * Stream (borderless) tables
 * ------------------------------------------------------------------ */

type StreamGrid = {
  rows: Row[]
  colStarts: number[]
  colBoundaries: number[]
  cells: TextLine[][][]
  x: number
  width: number
  top: number
  bottom: number
}

/**
 * Group non-flow rows into a grid. Returns null when the rows do not form
 * a table (too few rows/columns, or they look like a multi-column layout).
 */
export function detectStreamTable(lines: TextLine[], bodySize: number, pageWidth: number): StreamGrid | null {
  if (lines.length < 2) return null
  const rows = physicalRows(lines, 1.5)
  // Candidate rows: non-flow (wide gap). A row with a single spanning line is
  // allowed inside a table (e.g. a merged header) but cannot start one.
  const nonFlow = rows.filter((r) => r.lines.length >= 2 && !rowIsFlow(r))
  if (nonFlow.length < 2) return null

  // Split candidate rows into runs separated by large vertical gaps.
  const runs: Row[][] = []
  let current: Row[] = []
  for (const row of nonFlow) {
    const prev = current[current.length - 1]
    if (prev && row.top - prev.bottom > 50) {
      if (current.length >= 2) runs.push(current)
      current = []
    }
    current.push(row)
  }
  if (current.length >= 2) runs.push(current)

  let best: StreamGrid | null = null
  for (const run of runs) {
    const grid = gridFromRows(run, bodySize, pageWidth)
    if (!grid) continue
    if (!best || grid.rows.length > best.rows.length) best = grid
  }
  return best
}

function gridFromRows(rows: Row[], bodySize: number, pageWidth: number): StreamGrid | null {
  const colTol = Math.max(2, bodySize * 0.5)
  // Column starts must repeat across rows: a start is a column only when it
  // appears in at least two rows (allowing the header row to establish it).
  const startVotes = new Map<number, number>()
  for (const row of rows) {
    for (const line of row.lines) {
      for (const [pos, count] of startVotes) {
        if (Math.abs(pos - line.x) <= colTol) {
          startVotes.set(pos, count + 1)
          break
        }
      }
      if (![...startVotes.keys()].some((p) => Math.abs(p - line.x) <= colTol)) {
        startVotes.set(line.x, 1)
      }
    }
  }
  let colStarts = [...startVotes.entries()]
    .filter(([, count]) => count >= 2 || rows.length <= 3)
    .map(([pos]) => pos)
    .sort((a, b) => a - b)
  // Merge starts that are essentially duplicates.
  colStarts = colStarts.filter((pos, i) => i === 0 || pos - colStarts[i - 1] > colTol)
  if (colStarts.length < 2) return null

  // Reject multi-column prose: every line must be sparse relative to its
  // column pitch (table cells are short; paragraph columns fill the column).
  let sparse = 0
  let total = 0
  for (const row of rows) {
    for (let i = 0; i < row.lines.length; i++) {
      const line = row.lines[i]
      const colIdx = nearestIndex(colStarts, line.x, colTol)
      const pitch = colIdx >= 0 && colIdx + 1 < colStarts.length ? colStarts[colIdx + 1] - colStarts[colIdx] : pageWidth - line.x
      total++
      if (line.width < Math.max(24, pitch * 0.6)) sparse++
    }
  }
  if (total === 0 || sparse / total < 0.6) return null

  // Every row must assign all lines to columns cleanly.
  const cells: TextLine[][][] = []
  for (const row of rows) {
    const rowCells: TextLine[][] = colStarts.map(() => [])
    for (const line of row.lines) {
      // Lines close to the previous column start stay in that column when they
      // do not fit the next one.
      const idx = nearestIndex(colStarts, line.x, colTol)
      if (idx < 0) return null
      rowCells[idx].push(line)
    }
    // Fill merged (empty) cells from their left neighbour when spans cross
    // columns: a line wider than the gap to the next start stays in its column.
    cells.push(rowCells)
  }

  const x = Math.min(...rows.flatMap((r) => r.lines.map((l) => l.x)))
  const right = Math.max(...rows.flatMap((r) => r.lines.map((l) => l.x + l.width)))
  const colBoundaries: number[] = []
  for (let i = 0; i < colStarts.length; i++) {
    if (i === colStarts.length - 1) colBoundaries.push(Math.max(right, colStarts[i] + 20))
    else {
      const mid = (colStarts[i] + colStarts[i + 1]) / 2
      // Prefer the widest gap between column text extents.
      const prevRight = Math.max(...rows.map((r) => Math.max(0, ...r.lines.filter((l) => nearestIndex(colStarts, l.x, colTol) === i).map((l) => l.x + l.width))), colStarts[i])
      colBoundaries.push(Math.max(mid, prevRight + 4))
    }
  }
  return {
    rows,
    colStarts,
    colBoundaries,
    cells,
    x,
    width: right - x,
    top: rows[0].top,
    bottom: rows[rows.length - 1].bottom,
  }
}

function nearestIndex(positions: number[], value: number, tol: number): number {
  let best = -1
  let bestDist = Infinity
  for (let i = 0; i < positions.length; i++) {
    const d = Math.abs(positions[i] - value)
    if (d <= tol && d < bestDist) {
      best = i
      bestDist = d
    }
  }
  return best
}

function streamTableModel(grid: StreamGrid, pageWidth: number): TableModel {
  const colWidths = grid.colStarts.map((start, i) => {
    const next = i + 1 < grid.colStarts.length ? grid.colStarts[i + 1] : Math.max(...grid.rows.flatMap((r) => r.lines.map((l) => l.x + l.width)))
    return Math.max(24, next - start)
  })
  // The right edge of the last column extends to the widest line plus padding.
  const contentRight = Math.max(...grid.rows.flatMap((r) => r.lines.map((l) => l.x + l.width)))
  const tableRight = clamp(contentRight + 6, grid.x + colWidths.reduce((a, b) => a + b, 0), pageWidth)
  const lastExtra = tableRight - (grid.colStarts[grid.colStarts.length - 1] + colWidths[colWidths.length - 1])
  if (lastExtra > 0) colWidths[colWidths.length - 1] += lastExtra

  const cells: Span[][][] = []
  const models: TableCellModel[] = []
  const rowHeights: number[] = []
  grid.rows.forEach((row, ri) => {
    const rowCells: Span[][] = []
    grid.cells[ri].forEach((cellLines) => {
      const { spans, lines } = cellSpans(cellLines)
      rowCells.push(spans)
      models.push({
        row: ri,
        col: models.filter((m) => m.row === ri).length,
        rowSpan: 1,
        colSpan: 1,
        lines,
        borderWidths: [0, 0, 0, 0],
      })
    })
    cells.push(rowCells)
    rowHeights.push(Math.max(...row.lines.map((l) => l.height), 8))
  })
  const x = grid.x
  const y = grid.top
  return {
    kind: 'table',
    x,
    y,
    width: tableRight - x,
    height: grid.bottom - grid.top,
    cols: grid.colStarts.length,
    rows: grid.rows.length,
    columnWidths: colWidths,
    cells,
    model: models,
    rowHeights,
    source: 'stream',
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

export function buildStreamTable(lines: TextLine[], bodySize: number, pageWidth: number): TableRegion | null {
  const grid = detectStreamTable(lines, bodySize, pageWidth)
  if (!grid) return null
  const block = streamTableModel(grid, pageWidth)
  const used = new Set<TextLine>()
  for (const r of grid.rows) for (const l of r.lines) used.add(l)
  return { block, used }
}

/* ------------------------------------------------------------------ *
 * Explicit lattice tables (vector strokes)
 * ------------------------------------------------------------------ */

type StrokeGroup = { pos: number; start: number; end: number; width: number; color: Rgb }

function groupStrokes(segments: StrokeSegment[]): { h: StrokeGroup[]; v: StrokeGroup[] } {
  const group = (segs: StrokeSegment[]): StrokeGroup[] => {
    const sorted = [...segs].sort((a, b) => a.pos - b.pos)
    const out: StrokeGroup[] = []
    for (const s of sorted) {
      const last = out[out.length - 1]
      if (last && Math.abs(last.pos - s.pos) <= 2) {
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
    h: group(segments.filter((s) => s.dir === 'h')),
    v: group(segments.filter((s) => s.dir === 'v')),
  }
}

/** Build a table from explicit horizontal and vertical strokes, when they form a grid. */
export function buildLatticeTable(
  strokes: StrokeSegment[],
  fills: FillRect[],
  lines: TextLine[],
  pageWidth: number,
  pageHeight: number,
): TableRegion | null {
  const { h, v } = groupStrokes(strokes)
  if (h.length < 2 || v.length < 2) return null
  // Table bounds from stroke extents.
  const x0 = Math.min(...v.map((s) => s.pos), ...h.map((s) => s.start))
  const x1 = Math.max(...v.map((s) => s.pos), ...h.map((s) => s.end))
  const y0 = Math.min(...h.map((s) => s.pos), ...v.map((s) => s.start))
  const y1 = Math.max(...h.map((s) => s.pos), ...v.map((s) => s.end))
  // Keep only strokes belonging to this grid.
  const hs = h.filter((s) => s.end >= x0 - 2 && s.start <= x1 + 2 && s.pos >= y0 - 2 && s.pos <= y1 + 2)
  const vs = v.filter((s) => s.end >= y0 - 2 && s.start <= y1 + 2 && s.pos >= x0 - 2 && s.pos <= x1 + 2)
  if (hs.length < 2 || vs.length < 2) return null
  // Must look like a grid: at least 2 rows and 2 columns.
  const yRows = hs.map((s) => s.pos).sort((a, b) => a - b)
  const xCols = vs.map((s) => s.pos).sort((a, b) => a - b)
  if (yRows.length < 2 || xCols.length < 2) return null

  // Only lines within the table area belong to the table.
  const inside = lines.filter(
    (l) =>
      l.x + l.width >= x0 - 1 &&
      l.x <= x1 + 1 &&
      l.y + l.height >= y0 - 1 &&
      l.y <= y1 + 1 &&
      l.x >= x0 - 12 &&
      l.x + l.width <= x1 + 12,
  )
  if (inside.length === 0) return null

  const nRows = yRows.length - 1
  const nCols = xCols.length - 1

  type CellAcc = { lines: TextLine[]; shading?: Rgb; borders: [boolean, boolean, boolean, boolean]; widths: [number, number, number, number]; colors: [Rgb, Rgb, Rgb, Rgb] }
  const findH = (y: number, xa: number, xb: number) =>
    hs.find((s) => Math.abs(s.pos - y) <= 2 && s.start <= xa + (xb - xa) * 0.4 && s.end >= xa + (xb - xa) * 0.6)
  const findV = (x: number, ya: number, yb: number) =>
    vs.find((s) => Math.abs(s.pos - x) <= 2 && s.start <= ya + (yb - ya) * 0.4 && s.end >= ya + (yb - ya) * 0.6)
  const grid: CellAcc[][] = Array.from({ length: nRows }, () =>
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
      // Border presence: a segment spanning at least 60% of the cell side.
      const stTop = findH(ya, xa, xb)
      const stRight = findV(xb, ya, yb)
      const stBottom = findH(yb, xa, xb)
      const stLeft = findV(xa, ya, yb)
      const cellAcc = grid[r][c]
      cellAcc.borders = [!!stTop, !!stRight, !!stBottom, !!stLeft]
      cellAcc.widths = [stTop?.width ?? 0, stRight?.width ?? 0, stBottom?.width ?? 0, stLeft?.width ?? 0]
      cellAcc.colors = [stTop?.color ?? [0, 0, 0], stRight?.color ?? [0, 0, 0], stBottom?.color ?? [0, 0, 0], stLeft?.color ?? [0, 0, 0]]
      // Shading: a fill that covers the cell centre.
      const cx = (xa + xb) / 2
      const cy = (ya + yb) / 2
      const fill = fills.find((f) => cx >= f.x && cx <= f.x + f.width && cy >= f.y && cy <= f.y + f.height)
      if (fill) grid[r][c].shading = fill.color
    }
  }
  // Assign lines to cells by containment.
  for (const line of inside) {
    const cx = line.x + Math.min(line.width, 4)
    const cy = line.y + line.height / 2
    let r = -1
    for (let i = 0; i < nRows; i++) if (cy >= yRows[i] && cy <= yRows[i + 1]) { r = i; break }
    let c = -1
    for (let j = 0; j < nCols; j++) if (cx >= xCols[j] - 2 && cx <= xCols[j + 1] + 2) { c = j; break }
    if (r >= 0 && c >= 0) grid[r][c].lines.push(line)
  }

  // Merge cells horizontally where the vertical border between them is absent.
  type Merged = { row: number; col: number; rowSpan: number; colSpan: number; lines: TextLine[]; shading?: Rgb; borders: [boolean, boolean, boolean, boolean]; widths: [number, number, number, number]; colors: [Rgb, Rgb, Rgb, Rgb] }
  const owner: (Merged | null)[][] = Array.from({ length: nRows }, () => Array.from({ length: nCols }, () => null as Merged | null))
  const merged: Merged[] = []
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      if (owner[r][c]) continue
      const acc = grid[r][c]
      let colSpan = 1
      // Extend right while no vertical border and the horizontal borders align.
      while (
        c + colSpan < nCols &&
        !grid[r][c + colSpan].borders[3] &&
        grid[r][c].borders[0] === grid[r][c + colSpan].borders[0] &&
        grid[r][c].borders[2] === grid[r][c + colSpan].borders[2]
      ) {
        colSpan++
      }
      let rowSpan = 1
      while (
        r + rowSpan < nRows &&
        !grid[r + rowSpan][c].borders[0] &&
        grid[r][c].borders[3] === grid[r + rowSpan][c].borders[3]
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
          grid[r][c + colSpan - 1].borders[1],
          grid[r + rowSpan - 1][c].borders[2],
          acc.borders[3],
        ],
        widths: [
          acc.widths[0],
          grid[r][c + colSpan - 1].widths[1],
          grid[r + rowSpan - 1][c].widths[2],
          acc.widths[3],
        ],
        colors: [
          acc.colors[0],
          grid[r][c + colSpan - 1].colors[1],
          grid[r + rowSpan - 1][c].colors[2],
          acc.colors[3],
        ],
      }
      for (let rr = r; rr < r + rowSpan; rr++) {
        for (let cc = c; cc < c + colSpan; cc++) {
          owner[rr][cc] = m
          if (rr === r && cc === c) continue
          m.lines.push(...grid[rr][cc].lines)
          if (!m.shading && grid[rr][cc].shading) m.shading = grid[rr][cc].shading
        }
      }
      m.lines.sort((a, b) => a.y - b.y || a.x - b.x)
      merged.push(m)
    }
  }
  const allLines = inside
  const top = Math.min(y0, ...allLines.map((l) => l.y)) - 2
  const bottom = Math.max(y1, ...allLines.map((l) => l.y + l.height)) + 2
  const left = Math.min(x0, ...allLines.map((l) => l.x)) - 2
  const right = Math.max(x1, ...allLines.map((l) => l.x + l.width)) + 2

  const colWidths = xCols.slice(1).map((x, i) => Math.max(12, x - xCols[i]))
  const rowHeights = yRows.slice(1).map((y, i) => Math.max(8, y - yRows[i]))
  // Average stroke width/colour per side for borders.
  const avgHWidth = hs.length ? hs.reduce((a, s) => a + s.width, 0) / hs.length : 0.5
  const avgVWidth = vs.length ? vs.reduce((a, s) => a + s.width, 0) / vs.length : 0.5
  const black: Rgb = [0, 0, 0]

  // Build row-major cell matrix for compatibility: legacy `cells` is [row][col]
  // but may be sparse with merged cells; fill with merged content at the anchor.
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
      borderColors: m.colors.map((c) => (c && c.length === 3 ? c : black)) as [Rgb, Rgb, Rgb, Rgb],
    })
  }
  void pageWidth
  void pageHeight
  void x0
  void x1
  void y0
  void y1

  return {
    block: {
      kind: 'table',
      x: Math.max(0, left),
      y: Math.max(0, top),
      width: Math.max(right - Math.max(0, left), colWidths.reduce((a, b) => a + b, 0)),
      height: Math.max(bottom - Math.max(0, top), rowHeights.reduce((a, b) => a + b, 0)),
      cols: nCols,
      rows: nRows,
      columnWidths: colWidths,
      cells,
      model: models,
      rowHeights,
      source: 'lattice',
    },
    used: new Set(inside),
  }
}

export { median }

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
  const hasH = (y: number, xa: number, xb: number) =>
    hs.some((s) => Math.abs(s.pos - y) <= tolerance && s.start <= xa + (xb - xa) * 0.4 && s.end >= xa + (xb - xa) * 0.6)
  const hasV = (x: number, ya: number, yb: number) =>
    vs.some((s) => Math.abs(s.pos - x) <= tolerance && s.start <= ya + (yb - ya) * 0.4 && s.end >= ya + (yb - ya) * 0.6)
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
    // Shading from fills covering the cell centre.
    const cx = (xa + xb) / 2
    const cy = (ya + yb) / 2
    const fill = fills.find((f) => cx >= f.x && cx <= f.x + f.width && cy >= f.y && cy <= f.y + f.height)
    if (fill && !cell.shading) cell.shading = fill.color
  }
  if (touched) table.source = 'stream'
  void hasH
  void hasV
}
