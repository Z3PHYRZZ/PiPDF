import { PDFDocument } from '../pdf'
import type { PDFPage } from 'pdf-lib'
import { attr, attrExact, child, childrenOf, descendants, textOf, type XmlNode } from './xml'
import { findOfficeDocumentPath, openOoxml, readRels, readXml, type Rel } from './ooxml'
import type JSZip from 'jszip'
import {
  BORDER,
  HEADER_FILL,
  INK,
  MUTED,
  drawLine,
  linesHeight,
  loadOfficeFonts,
  safeText,
  wrapRuns,
  type Align,
  type OfficeFonts,
  type TextLine,
} from './render'

const PAGE_W = 841.89
const PAGE_H = 595.28
const MARGIN = 24
const CELL_FONT = 9
const GUTTER = 26

type Cell = { text: string; bold: boolean; numeric: boolean; align?: Align }
type Merge = { r1: number; c1: number; r2: number; c2: number }
type Xf = { numFmtId: number; bold: boolean; align?: Align }
type StyleBook = { xfs: Xf[]; fmts: Map<number, string> }

const BUILTIN_DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57])

function cellRef(ref: string): { r: number; c: number } {
  let letters = 0
  let i = 0
  for (; i < ref.length; i++) {
    const ch = ref.charCodeAt(i)
    if (ch >= 65 && ch <= 90) letters = letters * 26 + (ch - 64)
    else if (ch >= 97 && ch <= 122) letters = letters * 26 + (ch - 96)
    else break
  }
  const row = parseInt(ref.slice(i), 10)
  return { r: Number.isFinite(row) ? Math.max(0, row - 1) : 0, c: Math.max(0, letters - 1) }
}

function parseSharedStrings(xml: XmlNode | null): string[] {
  if (!xml) return []
  const root = child(xml, 'sst') ?? xml
  const out: string[] = []
  for (const si of childrenOf(root, 'si')) {
    let s = ''
    const walk = (n: XmlNode) => {
      for (const c of n.children) {
        const nm = c.name.includes(':') ? c.name.slice(c.name.indexOf(':') + 1) : c.name
        if (nm === 'rPh' || nm === 'phoneticPr') continue
        if (nm === 't') s += textOf(c)
        else walk(c)
      }
    }
    walk(si)
    out.push(s)
  }
  return out
}

function parseStyles(xml: XmlNode | null): StyleBook {
  const xfs: Xf[] = [{ numFmtId: 0, bold: false }]
  const fmts = new Map<number, string>()
  if (!xml) return { xfs, fmts }
  const root = child(xml, 'styleSheet') ?? xml

  for (const nf of childrenOf(child(root, 'numFmts') ?? root, 'numFmt')) {
    const id = Number(attr(nf, 'numFmtId'))
    const code = attr(nf, 'formatCode')
    if (Number.isFinite(id) && code) fmts.set(id, code)
  }
  const fonts = childrenOf(child(root, 'fonts') ?? root, 'font').map((f) => !!child(f, 'b'))
  const parsed = childrenOf(child(root, 'cellXfs') ?? root, 'xf').map((xf) => {
    const numFmtId = Number(attr(xf, 'numFmtId') ?? '0') || 0
    const fontId = Number(attr(xf, 'fontId') ?? '0') || 0
    const alignment = child(xf, 'alignment')
    const h = attr(alignment, 'horizontal')
    const align: Align | undefined =
      h === 'center' || h === 'centerContinuous' ? 'center' : h === 'right' ? 'right' : h === 'left' ? 'left' : undefined
    return { numFmtId, bold: fonts[fontId] ?? false, align }
  })
  if (parsed.length) return { xfs: parsed, fmts }
  return { xfs, fmts }
}

function isDateFormat(xf: Xf, fmts: Map<number, string>): boolean {
  if (BUILTIN_DATE_IDS.has(xf.numFmtId)) return true
  const code = fmts.get(xf.numFmtId)
  if (!code) return false
  const clean = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .toLowerCase()
  return /[ymdhs]/.test(clean)
}

function trimNumber(n: number): string {
  if (Number.isInteger(n)) return String(n)
  return String(Math.round(n * 1e6) / 1e6)
}

function formatNumber(n: number, xf: Xf, fmts: Map<number, string>): string {
  if (!Number.isFinite(n)) return ''
  if (isDateFormat(xf, fmts)) {
    const ms = Math.round((n - 25569) * 86400000)
    const d = new Date(ms)
    if (Number.isNaN(d.getTime())) return trimNumber(n)
    const yyyy = d.getUTCFullYear()
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(d.getUTCDate()).padStart(2, '0')
    const hh = d.getUTCHours()
    const mi = d.getUTCMinutes()
    if (hh || mi) {
      return `${yyyy}-${mm}-${dd} ${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`
    }
    return `${yyyy}-${mm}-${dd}`
  }
  const code = fmts.get(xf.numFmtId) ?? ''
  if (code.includes('%')) return `${trimNumber(n * 100)}%`
  return trimNumber(n)
}

function parseGrid(
  xml: XmlNode,
  shared: string[],
  styles: StyleBook,
): { cells: Map<number, Map<number, Cell>>; merges: Merge[] } {
  const cells = new Map<number, Map<number, Cell>>()
  const root = child(xml, 'worksheet') ?? xml
  const sheetData = child(root, 'sheetData')
  let lastRow = -1
  for (const row of childrenOf(sheetData, 'row')) {
    const rAttr = attr(row, 'r')
    const r = rAttr ? Math.max(0, Number(rAttr) - 1) : lastRow + 1
    lastRow = r
    let cursor = 0
    for (const c of childrenOf(row, 'c')) {
      const ref = attr(c, 'r')
      const pos = ref ? cellRef(ref) : { r, c: cursor }
      cursor = pos.c + 1
      const type = attr(c, 't') ?? 'n'
      const styleIdx = Number(attr(c, 's') ?? '0') || 0
      const xf = styles.xfs[styleIdx] ?? { numFmtId: 0, bold: false }
      const v = textOf(child(c, 'v'))
      let text = ''
      let numeric = false
      if (type === 's') {
        text = shared[Number(v)] ?? ''
      } else if (type === 'inlineStr') {
        text = textOf(child(c, 'is'))
      } else if (type === 'b') {
        text = v === '1' ? 'TRUE' : 'FALSE'
      } else if (type === 'str' || type === 'e') {
        text = v
      } else if (type === 'd') {
        text = v
      } else if (v !== '') {
        const n = Number(v)
        if (Number.isFinite(n)) {
          text = formatNumber(n, xf, styles.fmts)
          numeric = true
        } else {
          text = v
        }
      }
      if (!text && v === '') continue
      if (!text) continue
      let rowMap = cells.get(pos.r)
      if (!rowMap) {
        rowMap = new Map()
        cells.set(pos.r, rowMap)
      }
      rowMap.set(pos.c, { text, bold: xf.bold, numeric, align: xf.align })
    }
  }

  const merges: Merge[] = []
  for (const mc of descendants(xml, 'mergeCell')) {
    const ref = attr(mc, 'ref')
    if (!ref) continue
    const [a, b] = ref.split(':')
    if (!a || !b) continue
    const p1 = cellRef(a)
    const p2 = cellRef(b)
    merges.push({
      r1: Math.min(p1.r, p2.r),
      c1: Math.min(p1.c, p2.c),
      r2: Math.max(p1.r, p2.r),
      c2: Math.max(p1.c, p2.c),
    })
  }
  return { cells, merges }
}

async function renderSheet(
  doc: PDFDocument,
  fonts: OfficeFonts,
  name: string,
  cells: Map<number, Map<number, Cell>>,
  merges: Merge[],
): Promise<number> {
  let pages = 0
  const contentW = PAGE_W - MARGIN * 2
  let maxRow = -1
  let maxCol = -1
  for (const [r, row] of cells) {
    if (r > maxRow) maxRow = r
    for (const c of row.keys()) if (c > maxCol) maxCol = c
  }
  for (const m of merges) {
    if (m.r2 > maxRow) maxRow = m.r2
    if (m.c2 > maxCol) maxCol = m.c2
  }

  const newPage = (): PDFPage => {
    pages++
    return doc.addPage([PAGE_W, PAGE_H])
  }

  if (maxRow < 0 || maxCol < 0) {
    const page = newPage()
    page.drawText(safeText(name), { x: MARGIN, y: PAGE_H - MARGIN - 8, size: 9, font: fonts.bold, color: MUTED })
    page.drawText('This worksheet is empty.', { x: MARGIN, y: PAGE_H - MARGIN - 30, size: 10, font: fonts.regular, color: INK })
    return pages
  }

  const spanOf = (r: number, c: number): Merge | undefined =>
    merges.find((m) => m.r1 === r && m.c1 === c && (m.c2 > c || m.r2 > r))

  // Column widths from the longest text in each column (merged cells share their width).
  const colLen = new Array<number>(maxCol + 1).fill(4)
  for (const [r, row] of cells) {
    for (const [c, cell] of row) {
      const m = spanOf(r, c)
      const cols = m ? m.c2 - m.c1 + 1 : 1
      const need = Math.min(60, Math.max(...cell.text.split('\n').map((s) => s.length))) / cols + 2
      if (need > colLen[c]) colLen[c] = need
    }
  }
  let colWidths = colLen.map((len) => Math.min(340, Math.max(34, len * 5.2 + 12)))
  const totalWidth = colWidths.reduce((a, b) => a + b, 0)
  if (totalWidth < contentW - GUTTER) {
    const factor = Math.min(2.2, (contentW - GUTTER) / totalWidth)
    colWidths = colWidths.map((w) => w * factor)
  }

  const cellWidthFor = (r: number, c: number): number => {
    const m = spanOf(r, c)
    const c2 = m ? m.c2 : c
    return colWidths.slice(c, c2 + 1).reduce((a, b) => a + b, 0)
  }

  const rowHeights = new Array<number>(maxRow + 1).fill(16)
  for (const [r, row] of cells) {
    for (const [c, cell] of row) {
      const w = cellWidthFor(r, c) - 8
      const lines = wrapRuns([{ text: cell.text, size: CELL_FONT, bold: cell.bold }], Math.max(16, w), fonts, {
        size: CELL_FONT,
      })
      const h = Math.max(16, linesHeight(lines, CELL_FONT) + 6)
      if (h > rowHeights[r]) rowHeights[r] = h
    }
  }

  const row0HasBold = [...(cells.get(0)?.values() ?? [])].some((c) => c.bold)

  let colStart = 0
  while (colStart <= maxCol) {
    let colEnd = colStart
    let used = 0
    while (colEnd <= maxCol) {
      const w = colWidths[colEnd]
      if (colEnd > colStart && used + w > contentW - GUTTER) break
      used += w
      colEnd++
    }
    colEnd--

    let r = 0
    while (r <= maxRow) {
      const page = newPage()
      page.drawText(safeText(name), { x: MARGIN, y: PAGE_H - MARGIN - 8, size: 9, font: fonts.bold, color: MUTED })

      const tableTop = PAGE_H - MARGIN - 18
      const startRow = r
      let endRow = r
      let yCursor = tableTop
      while (endRow <= maxRow) {
        const h = rowHeights[endRow] || 16
        if (yCursor - h < MARGIN && endRow > startRow) break
        yCursor -= h
        endRow++
      }

      const mergesHere = merges.filter(
        (m) =>
          (m.c2 > m.c1 || m.r2 > m.r1) &&
          m.c1 >= colStart &&
          m.c2 <= colEnd &&
          m.r1 >= startRow &&
          m.r2 < endRow,
      )
      const covered = new Set<string>()
      const topLeft = new Map<string, Merge>()
      for (const m of mergesHere) {
        topLeft.set(`${m.r1}:${m.c1}`, m)
        for (let rr = m.r1; rr <= m.r2; rr++) {
          for (let cc = m.c1; cc <= m.c2; cc++) {
            if (rr !== m.r1 || cc !== m.c1) covered.add(`${rr}:${cc}`)
          }
        }
      }

      let rowTop = tableTop
      const xBase = MARGIN + GUTTER
      for (let rr = startRow; rr < endRow; rr++) {
        const rh = rowHeights[rr] || 16

        // Row-number gutter.
        page.drawRectangle({
          x: MARGIN,
          y: rowTop - rh,
          width: GUTTER,
          height: rh,
          color: HEADER_FILL,
          borderColor: BORDER,
          borderWidth: 0.5,
        })
        page.drawText(String(rr + 1), {
          x: MARGIN + GUTTER - 4 - fonts.regular.widthOfTextAtSize(String(rr + 1), 7.5),
          y: rowTop - rh + rh / 2 - 2.6,
          size: 7.5,
          font: fonts.regular,
          color: MUTED,
        })

        const rowMap = cells.get(rr)
        const headerRow = rr === 0 && row0HasBold
        for (let cc = colStart; cc <= colEnd; cc++) {
          const key = `${rr}:${cc}`
          if (covered.has(key)) continue
          const merge = topLeft.get(key)
          const c2 = merge ? merge.c2 : cc
          const r2 = merge ? merge.r2 : rr
          const x = xBase + colWidths.slice(colStart, cc).reduce((a, b) => a + b, 0)
          const w = colWidths.slice(cc, c2 + 1).reduce((a, b) => a + b, 0)
          const h = rowHeights.slice(rr, r2 + 1).reduce((a, b) => a + (b || 16), 0) || rh

          page.drawRectangle({
            x,
            y: rowTop - h,
            width: w,
            height: h,
            color: headerRow ? HEADER_FILL : undefined,
            borderColor: BORDER,
            borderWidth: 0.5,
          })

          const cell = cells.get(rr)?.get(cc)
          if (!cell || !cell.text) continue
          const lines: TextLine[] = wrapRuns(
            [{ text: cell.text, size: CELL_FONT, bold: cell.bold || headerRow }],
            Math.max(16, w - 8),
            fonts,
            { size: CELL_FONT },
          )
          const align: Align = cell.align ?? (cell.numeric ? 'right' : 'left')
          let ty = rowTop - 3
          for (const line of lines) ty -= drawLine(page, line, x + 4, ty, align, w - 8)
        }
        rowTop -= rh
      }

      r = endRow
      if (endRow === startRow) break // safety: never loop forever
    }

    colStart = colEnd + 1
  }

  return pages
}

export async function xlsxToPdf(bytes: Uint8Array): Promise<{ bytes: Uint8Array; pages: number }> {
  const zip: JSZip = await openOoxml(bytes)
  let workbookPath = 'xl/workbook.xml'
  let workbook = await readXml(zip, workbookPath)
  if (!workbook) {
    const alt = await findOfficeDocumentPath(zip)
    if (alt) {
      workbookPath = alt
      workbook = await readXml(zip, alt)
    }
  }
  if (!workbook) throw new Error('This .xlsx file is missing its workbook part.')

  const rels: Map<string, Rel> = await readRels(zip, workbookPath)
  const workbookRoot = child(workbook, 'workbook') ?? workbook
  const sheetsRoot = child(workbookRoot, 'sheets') ?? workbookRoot
  const refs: { name: string; rid: string }[] = []
  for (const sheet of childrenOf(sheetsRoot, 'sheet')) {
    const state = attr(sheet, 'state')
    if (state === 'hidden' || state === 'veryHidden') continue
    const name = attr(sheet, 'name') ?? 'Sheet'
    const rid = attrExact(sheet, 'r:id') ?? ''
    refs.push({ name, rid })
  }
  if (!refs.length) throw new Error('This .xlsx file has no visible worksheets.')

  const shared = parseSharedStrings(await readXml(zip, 'xl/sharedStrings.xml'))
  const styles = parseStyles(await readXml(zip, 'xl/styles.xml'))

  const doc = await PDFDocument.create()
  const fonts = await loadOfficeFonts(doc)
  let pages = 0

  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i]
    const target = (ref.rid && rels.get(ref.rid)?.target) || `xl/worksheets/sheet${i + 1}.xml`
    const xml = await readXml(zip, target)
    if (!xml) continue
    const { cells, merges } = parseGrid(xml, shared, styles)
    pages += await renderSheet(doc, fonts, ref.name, cells, merges)
  }

  if (pages === 0) throw new Error('This .xlsx file has no readable worksheets.')
  return { bytes: await doc.save({ useObjectStreams: true }), pages }
}
