import type JSZip from 'jszip'
import { PDFDocument } from '../pdf'
import type { PDFImage, PDFPage } from 'pdf-lib'
import { attr, child, childrenOf, descendant, descendants, localName, textOf, type XmlNode } from './xml'
import {
  findOfficeDocumentPath,
  openOoxml,
  readPartBytes,
  readRels,
  readXml,
  EMU_PER_PT,
  type Rel,
} from './ooxml'
import {
  BORDER,
  HEADER_FILL,
  INK,
  drawLine,
  drawLines,
  embedImageBytes,
  fitContain,
  hexColor,
  lineHeight,
  linesHeight,
  loadOfficeFonts,
  safeText,
  wrapRuns,
  type Align,
  type OfficeFonts,
  type Run,
  type TextLine,
} from './render'

const DEFAULT_PAGE_W = 595.28
const DEFAULT_PAGE_H = 841.89
const HEADING_SIZES = [0, 22, 17, 14, 12.5, 12, 11.5]
const TABLE_FONT = 9.5

type StyleInfo = {
  name: string
  basedOn?: string
  outline?: number
  size?: number
  bold?: boolean
  numId?: string
  ilvl?: number
}

type ResolvedStyle = { heading: number; size?: number; bold: boolean; numId?: string; ilvl?: number }

function parseStyles(xml: XmlNode | null): { styles: Map<string, StyleInfo>; defaultSize: number } {
  const styles = new Map<string, StyleInfo>()
  let defaultSize = 11
  if (!xml) return { styles, defaultSize }

  const rPrDefault = descendant(xml, 'rPrDefault')
  const sz = Number(attr(child(child(rPrDefault, 'rPr'), 'sz'), 'val'))
  if (Number.isFinite(sz) && sz > 0) defaultSize = sz / 2

  const root = child(xml, 'styles') ?? xml
  for (const st of childrenOf(root, 'style')) {
    const type = attr(st, 'type')
    if (type && type !== 'paragraph') continue
    const id = attr(st, 'styleId')
    if (!id) continue
    const name = attr(child(st, 'name'), 'val') ?? id
    const basedOn = attr(child(st, 'basedOn'), 'val')
    const pPr = child(st, 'pPr')
    const outlineRaw = attr(child(pPr, 'outlineLvl'), 'val')
    const styleNumPr = child(pPr, 'numPr')
    const styleNumId = attr(child(styleNumPr, 'numId'), 'val')
    const styleIlvlRaw = attr(child(styleNumPr, 'ilvl'), 'val')
    const rPr = child(st, 'rPr')
    const stSize = Number(attr(child(rPr, 'sz'), 'val'))
    const b = child(rPr, 'b')
    styles.set(id, {
      name,
      basedOn,
      outline: outlineRaw !== undefined ? Number(outlineRaw) : undefined,
      size: Number.isFinite(stSize) && stSize > 0 ? stSize / 2 : undefined,
      bold: b ? !['0', 'false', 'none'].includes(attr(b, 'val') ?? '') : undefined,
      numId: styleNumId,
      ilvl: styleIlvlRaw !== undefined ? Number(styleIlvlRaw) : undefined,
    })
  }
  return { styles, defaultSize }
}

function resolveStyle(id: string, styles: Map<string, StyleInfo>, depth = 0): ResolvedStyle {
  if (!id || depth > 12) return { heading: 0, bold: false }
  const st = styles.get(id)
  if (!st) {
    const m = /^heading\s*(\d+)$/i.exec(id)
    return { heading: m ? Math.min(6, Number(m[1])) : 0, bold: !!m }
  }
  const parent = resolveStyle(st.basedOn ?? '', styles, depth + 1)
  let heading = st.outline !== undefined && st.outline >= 0 && st.outline < 9 ? st.outline + 1 : 0
  if (!heading) {
    const m = /^heading\s*(\d+)$/i.exec(st.name)
    if (m) heading = Math.min(6, Number(m[1]))
    else if (/^title$/i.test(st.name)) heading = 1
    else if (/^subtitle$/i.test(st.name)) heading = 2
    else heading = parent.heading
  }
  return {
    heading,
    size: st.size ?? parent.size,
    bold: st.bold ?? parent.bold,
    numId: st.numId ?? parent.numId,
    ilvl: st.ilvl ?? parent.ilvl,
  }
}

function parseNumbering(xml: XmlNode | null): (numId: string, ilvl: number) => boolean {
  const abstractFmts = new Map<string, Map<number, string>>()
  const numToAbstract = new Map<string, string>()
  if (xml) {
    for (const abs of childrenOf(child(xml, 'numbering') ?? xml, 'abstractNum')) {
      const id = attr(abs, 'abstractNumId')
      if (id === undefined) continue
      const lvls = new Map<number, string>()
      for (const lvl of childrenOf(abs, 'lvl')) {
        const ilvl = Number(attr(lvl, 'ilvl') ?? '0')
        lvls.set(ilvl, attr(child(lvl, 'numFmt'), 'val') ?? 'decimal')
      }
      abstractFmts.set(id, lvls)
    }
    for (const num of childrenOf(child(xml, 'numbering') ?? xml, 'num')) {
      const id = attr(num, 'numId')
      const absId = attr(child(num, 'abstractNumId'), 'val')
      if (id !== undefined && absId !== undefined) numToAbstract.set(id, absId)
    }
  }
  return (numId, ilvl) => {
    const abs = numToAbstract.get(numId)
    const fmt = (abs !== undefined ? abstractFmts.get(abs)?.get(ilvl) : undefined) ?? 'decimal'
    return fmt !== 'bullet' && fmt !== 'none'
  }
}

type InlineItem =
  | { kind: 'run'; run: Run }
  | { kind: 'break'; page: boolean }
  | { kind: 'image'; rid: string; w: number; h: number }

function isOn(node: XmlNode | undefined): boolean {
  return !!node && !['0', 'false', 'none'].includes(attr(node, 'val') ?? '')
}

function collectInlines(node: XmlNode, base: { size: number; bold: boolean }, out: InlineItem[]) {
  for (const c of node.children) {
    const name = localName(c.name)
    if (name === 'r') {
      const rPr = child(c, 'rPr')
      const sz = Number(attr(child(rPr, 'sz'), 'val'))
      const runBase = {
        bold: isOn(child(rPr, 'b')) || base.bold,
        italic: isOn(child(rPr, 'i')),
        underline: isOn(child(rPr, 'u')),
        size: Number.isFinite(sz) && sz > 0 ? sz / 2 : base.size,
      }
      for (const rc of c.children) {
        const rn = localName(rc.name)
        if (rn === 't') {
          const text = textOf(rc)
          if (text) out.push({ kind: 'run', run: { text, ...runBase } })
        } else if (rn === 'tab') {
          out.push({ kind: 'run', run: { text: '\t', ...runBase } })
        } else if (rn === 'br') {
          out.push({ kind: 'break', page: attr(rc, 'type') === 'page' })
        } else if (rn === 'cr') {
          out.push({ kind: 'run', run: { text: '\n', ...runBase } })
        } else if (rn === 'noBreakHyphen') {
          out.push({ kind: 'run', run: { text: '-', ...runBase } })
        } else if (rn === 'sym') {
          const code = parseInt(attr(rc, 'char') ?? '', 16)
          if (Number.isFinite(code)) out.push({ kind: 'run', run: { text: String.fromCharCode(code), ...runBase } })
        } else if (rn === 'drawing' || rn === 'pict') {
          const extent = descendant(rc, 'extent')
          const w = Number(attr(extent, 'cx') ?? '0') / EMU_PER_PT
          const h = Number(attr(extent, 'cy') ?? '0') / EMU_PER_PT
          for (const blip of descendants(rc, 'blip')) {
            const rid = attr(blip, 'embed')
            if (rid) out.push({ kind: 'image', rid, w: w || 180, h: h || 120 })
          }
          const imagedata = descendant(rc, 'imagedata')
          const oldRid = imagedata ? attr(imagedata, 'id') : undefined
          if (oldRid) out.push({ kind: 'image', rid: oldRid, w: w || 180, h: h || 120 })
        }
      }
    } else if (
      name === 'hyperlink' ||
      name === 'ins' ||
      name === 'smartTag' ||
      name === 'customXml' ||
      name === 'moveTo' ||
      name === 'fldSimple'
    ) {
      collectInlines(c, base, out)
    } else if (name === 'sdt') {
      const content = child(c, 'sdtContent')
      if (content) collectInlines(content, base, out)
    }
  }
}

export async function docxToPdf(bytes: Uint8Array): Promise<{ bytes: Uint8Array; pages: number }> {
  const zip = await openOoxml(bytes)
  let documentPath = 'word/document.xml'
  let docXml = await readXml(zip, documentPath)
  if (!docXml) {
    const alt = await findOfficeDocumentPath(zip)
    if (alt) {
      documentPath = alt
      docXml = await readXml(zip, alt)
    }
  }
  if (!docXml) throw new Error('This .docx file is missing its main document part.')
  const body = descendant(docXml, 'body')
  if (!body) throw new Error('This .docx file has no document body.')

  const { styles, defaultSize } = parseStyles(await readXml(zip, 'word/styles.xml'))
  const isOrderedNumbering = parseNumbering(await readXml(zip, 'word/numbering.xml'))
  const rels: Map<string, Rel> = await readRels(zip, documentPath)

  // Page geometry from the body-level section properties.
  const sect = childrenOf(body, 'sectPr').pop()
  const pgSz = child(sect, 'pgSz')
  const pgMar = child(sect, 'pgMar')
  const tw = (v: string | undefined) => (v !== undefined ? Number(v) / 20 : NaN)
  const pageW = tw(attr(pgSz, 'w')) || DEFAULT_PAGE_W
  const pageH = tw(attr(pgSz, 'h')) || DEFAULT_PAGE_H
  const marginTop = tw(attr(pgMar, 'top')) || 72
  const marginBottom = tw(attr(pgMar, 'bottom')) || 72
  const marginLeft = tw(attr(pgMar, 'left')) || 72
  const marginRight = tw(attr(pgMar, 'right')) || 72
  const contentWidth = Math.max(120, pageW - marginLeft - marginRight)

  const doc = await PDFDocument.create()
  const fonts: OfficeFonts = await loadOfficeFonts(doc)

  let page: PDFPage = doc.addPage([pageW, pageH])
  let pageCount = 1
  let y = pageH - marginTop

  const newPage = () => {
    page = doc.addPage([pageW, pageH])
    pageCount++
    y = pageH - marginTop
  }
  const ensureSpace = (h: number) => {
    if (y - h < marginBottom) newPage()
  }

  const imageCache = new Map<string, Promise<PDFImage | null>>()
  const loadImage = (rid: string): Promise<PDFImage | null> => {
    let p = imageCache.get(rid)
    if (!p) {
      p = (async () => {
        const rel = rels.get(rid)
        if (!rel) return null
        const data = await readPartBytes(zip, rel.target)
        if (!data) return null
        return await embedImageBytes(doc, data)
      })()
      imageCache.set(rid, p)
    }
    return p
  }

  const counters = new Map<string, number>()

  const renderBodyParagraph = async (p: XmlNode) => {
    const pPr = child(p, 'pPr')
    const styleId = attr(child(pPr, 'pStyle'), 'val') ?? ''
    const resolved = resolveStyle(styleId, styles)
    const outlineRaw = attr(child(pPr, 'outlineLvl'), 'val')
    let heading = resolved.heading
    if (!heading && outlineRaw !== undefined) {
      const n = Number(outlineRaw)
      if (n >= 0 && n < 9) heading = n + 1
    }
    const baseSize = heading ? HEADING_SIZES[Math.min(6, heading)] : (resolved.size ?? defaultSize)
    const baseBold = heading > 0 || resolved.bold

    const jc = attr(child(pPr, 'jc'), 'val') ?? 'left'
    const align: Align = jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : 'left'

    const numPr = child(pPr, 'numPr')
    const numId = attr(child(numPr, 'numId'), 'val') ?? resolved.numId ?? ''
    const ilvl = Number(attr(child(numPr, 'ilvl'), 'val') ?? resolved.ilvl ?? '0') || 0
    const isList = numId !== '' && numId !== '0'

    const ind = child(pPr, 'ind')
    const indRaw = attr(ind, 'left') ?? attr(ind, 'start') ?? attr(ind, 'hanging')
    const paraIndent = indRaw ? Number(indRaw) / 20 : 0
    const leftIndent = Math.max(0, paraIndent) + (isList ? 18 + ilvl * 16 : 0)

    const spacing = child(pPr, 'spacing')
    const beforeRaw = attr(spacing, 'before')
    const afterRaw = attr(spacing, 'after')
    const before = beforeRaw !== undefined ? Number(beforeRaw) / 20 : heading ? 10 : 0
    const after = afterRaw !== undefined ? Number(afterRaw) / 20 : heading ? 6 : 5

    const items: InlineItem[] = []
    collectInlines(p, { size: baseSize, bold: baseBold }, items)

    if (before > 0) {
      ensureSpace(before + baseSize)
      y -= before
    }

    if (!items.length) {
      ensureSpace(baseSize * 1.3)
      y -= baseSize * 1.3
      y -= after
      return
    }

    let marker = ''
    if (isList) {
      if (isOrderedNumbering(numId, ilvl)) {
        for (const key of [...counters.keys()]) {
          const [nid, lvl] = key.split(':')
          if (nid === numId && Number(lvl) > ilvl) counters.delete(key)
        }
        const key = `${numId}:${ilvl}`
        const n = (counters.get(key) ?? 0) + 1
        counters.set(key, n)
        marker = `${n}.`
      } else {
        marker = '•'
      }
    }

    let pending: Run[] = []
    let firstLine = true

    const flush = () => {
      if (!pending.length) return
      const runs = pending
      pending = []
      const lines = wrapRuns(runs, contentWidth - leftIndent, fonts, { size: baseSize })
      for (const line of lines) {
        const lh = lineHeight(line, baseSize)
        if (y - lh < marginBottom) newPage()
        if (firstLine && marker) {
          page.drawText(safeText(marker), {
            x: marginLeft + Math.max(0, leftIndent - 14),
            y: y - baseSize * 0.92,
            size: baseSize,
            font: fonts.regular,
            color: INK,
          })
        }
        drawLine(page, line, marginLeft + leftIndent, y, align, contentWidth - leftIndent)
        y -= lh
        firstLine = false
      }
    }

    for (const item of items) {
      if (item.kind === 'run') {
        pending.push(item.run)
        continue
      }
      if (item.kind === 'break') {
        flush()
        if (item.page) {
          newPage()
        } else {
          ensureSpace(baseSize * 1.3)
          y -= baseSize * 1.34
        }
        continue
      }
      flush()
      const img = await loadImage(item.rid)
      if (!img) continue
      const maxH = pageH - marginTop - marginBottom - 4
      const fit = fitContain(item.w, item.h, contentWidth - leftIndent, maxH)
      if (fit.w <= 0 || fit.h <= 0) continue
      ensureSpace(fit.h + 4)
      let x = marginLeft + leftIndent
      if (align === 'center') x = marginLeft + (contentWidth - fit.w) / 2
      else if (align === 'right') x = marginLeft + contentWidth - fit.w
      page.drawImage(img, { x, y: y - fit.h, width: fit.w, height: fit.h })
      y -= fit.h + 4
      firstLine = false
    }
    flush()
    y -= after
  }

  type CellLayout = { col: number; span: number; lines: TextLine[]; h: number; align: Align }

  const renderTable = async (tbl: XmlNode) => {
    const grid = child(tbl, 'tblGrid')
    let colWidths = childrenOf(grid, 'gridCol')
      .map((g) => Number(attr(g, 'w') ?? '0') / 20)
      .filter((w) => w > 0)
    if (!colWidths.length) {
      const firstRow = childrenOf(tbl, 'tr')[0]
      if (firstRow) {
        colWidths = childrenOf(firstRow, 'tc').map((tc) => {
          const tcW = child(child(tc, 'tcPr'), 'tcW')
          return Number(attr(tcW, 'w') ?? '0') / 20
        })
        colWidths = colWidths.filter((w) => w > 0)
      }
    }
    if (!colWidths.length) return

    const tblW = child(child(tbl, 'tblPr'), 'tblW')
    const tblWType = attr(tblW, 'type') ?? 'auto'
    const tblWVal = Number(attr(tblW, 'w') ?? '0')
    const natural = colWidths.reduce((a, b) => a + b, 0)
    let targetWidth = natural
    if (tblWType === 'pct' && tblWVal > 0) targetWidth = (contentWidth * tblWVal) / 5000
    else if (tblWType === 'dxa' && tblWVal > 0) targetWidth = tblWVal / 20
    else if (natural >= contentWidth * 0.95) targetWidth = contentWidth
    const scale = targetWidth / natural
    colWidths = colWidths.map((w) => w * scale)

    const colX = (col: number) => marginLeft + colWidths.slice(0, col).reduce((a, b) => a + b, 0)
    const colSpanW = (col: number, span: number) =>
      colWidths.slice(col, col + span).reduce((a, b) => a + b, 0)

    const rows = childrenOf(tbl, 'tr')
    for (let r = 0; r < rows.length; r++) {
      const isHeader = r === 0
      const cells: CellLayout[] = []
      let c = 0
      for (const tc of childrenOf(rows[r], 'tc')) {
        const tcPr = child(tc, 'tcPr')
        const span = Math.max(1, Number(attr(child(tcPr, 'gridSpan'), 'val') ?? '1') || 1)
        const vMerge = child(tcPr, 'vMerge')
        const w = colSpanW(c, span) || colWidths[c] || contentWidth
        let cellLines: TextLine[] = []
        let cellAlign: Align = 'left'

        if (!(vMerge && (attr(vMerge, 'val') ?? 'continue') === 'continue')) {
          const paras = childrenOf(tc, 'p')
          for (const para of paras) {
            const pPr = child(para, 'pPr')
            const jc = attr(child(pPr, 'jc'), 'val')
            if (jc === 'center') cellAlign = 'center'
            else if (jc === 'right' || jc === 'end') cellAlign = 'right'
            const items: InlineItem[] = []
            collectInlines(para, { size: TABLE_FONT, bold: isHeader }, items)
            const runs = items.filter((it): it is Extract<InlineItem, { kind: 'run' }> => it.kind === 'run').map((it) => it.run)
            if (!runs.length) {
              cellLines.push({ pieces: [], width: 0, size: TABLE_FONT })
              continue
            }
            cellLines.push(...wrapRuns(runs, w - 8, fonts, { size: TABLE_FONT }))
          }
          if (!cellLines.length) cellLines.push({ pieces: [], width: 0, size: TABLE_FONT })
        } else {
          cellLines.push({ pieces: [], width: 0, size: TABLE_FONT })
        }

        const h = Math.max(18, linesHeight(cellLines, TABLE_FONT) + 8)
        cells.push({ col: c, span, lines: cellLines, h, align: cellAlign })
        c += span
      }

      const rowH = Math.max(18, ...cells.map((x) => x.h))
      if (y - rowH < marginBottom && y < pageH - marginTop + 0.5) newPage()
      const top = y
      for (const cell of cells) {
        const x0 = colX(cell.col)
        const cw = colSpanW(cell.col, cell.span)
        if (isHeader) {
          page.drawRectangle({ x: x0, y: top - rowH, width: cw, height: rowH, color: HEADER_FILL })
        }
        page.drawRectangle({ x: x0, y: top - rowH, width: cw, height: rowH, borderColor: BORDER, borderWidth: 0.6 })
        drawLines(page, cell.lines, x0 + 4, top - 4, cw - 8, cell.align)
      }
      y -= rowH
    }
    y -= 8
  }

  const walkBody = async (container: XmlNode) => {
    for (const node of container.children) {
      const name = localName(node.name)
      if (name === 'p') await renderBodyParagraph(node)
      else if (name === 'tbl') await renderTable(node)
      else if (name === 'sdt') {
        const content = child(node, 'sdtContent')
        if (content) await walkBody(content)
      } else if (name === 'customXml' || name === 'ins' || name === 'moveTo') {
        await walkBody(node)
      }
    }
  }

  await walkBody(body)
  if (y < marginBottom && pageCount === 0) newPage()

  return { bytes: await doc.save({ useObjectStreams: true }), pages: pageCount }
}
