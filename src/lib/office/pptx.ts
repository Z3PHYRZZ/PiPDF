import type JSZip from 'jszip'
import { PDFDocument } from '../pdf'
import type { PDFImage, PDFPage, RGB } from 'pdf-lib'
import { attr, attrExact, child, childrenOf, descendant, localName, textOf, type XmlNode } from './xml'
import { EMU_PER_PT, openOoxml, readPartBytes, readRels, readXml, type Rel } from './ooxml'
import {
  BORDER,
  INK,
  drawLine,
  embedImageBytes,
  fitContain,
  hexColor,
  lineHeight,
  loadOfficeFonts,
  safeText,
  wrapRuns,
  type Align,
  type OfficeFonts,
  type Run,
  type TextLine,
} from './render'

type EmuBox = { x: number; y: number; w: number; h: number }
type EmuTransform = { ox: number; oy: number; sx: number; sy: number }

type LinedPara = {
  lines: TextLine[]
  align: Align
  before: number
  after: number
  indent: number
  marker: string
  baseSize: number
}

function xfrmOf(node: XmlNode): XmlNode | undefined {
  const name = localName(node.name)
  if (name === 'grpSp') return child(child(node, 'grpSpPr'), 'xfrm')
  if (name === 'graphicFrame') return child(node, 'xfrm')
  return child(child(node, 'spPr'), 'xfrm') ?? child(node, 'xfrm')
}

function boxFromXfrm(xfrm: XmlNode | undefined, t: EmuTransform): EmuBox | null {
  if (!xfrm) return null
  const off = child(xfrm, 'off')
  const ext = child(xfrm, 'ext')
  if (!off || !ext) return null
  const x = t.ox + Number(attr(off, 'x') ?? 0) * t.sx
  const y = t.oy + Number(attr(off, 'y') ?? 0) * t.sy
  const w = Number(attr(ext, 'cx') ?? 0) * t.sx
  const h = Number(attr(ext, 'cy') ?? 0) * t.sy
  if (!(w > 0) || !(h > 0)) return null
  return { x, y, w, h }
}

function boolAttr(node: XmlNode | undefined, name: string): boolean {
  const v = attr(node, name)
  return v === '1' || v === 'true'
}

function layoutTextBody(txBody: XmlNode, width: number, fonts: OfficeFonts, phType: string): LinedPara[] {
  const out: LinedPara[] = []
  const lstStyle = child(txBody, 'lstStyle')
  const defaultTitles = /title/i.test(phType)
  const fallbackSize = defaultTitles ? 36 : 18
  let autoNumber = 0

  for (const p of childrenOf(txBody, 'p')) {
    const pPr = child(p, 'pPr')
    const algnRaw = attr(pPr, 'algn') ?? 'l'
    const align: Align = algnRaw === 'ctr' ? 'center' : algnRaw === 'r' ? 'right' : 'left'
    const lvl = Math.max(0, Number(attr(pPr, 'lvl') ?? '0') || 0)

    const lvlPr = child(lstStyle, `lvl${lvl + 1}pPr`)
    const defSz = Number(attr(child(lvlPr, 'defRPr'), 'sz'))
    const baseSize = Number.isFinite(defSz) && defSz > 0 ? defSz / 100 : fallbackSize

    const before = Number(attr(child(child(pPr, 'spcBef'), 'spcPts'), 'val') ?? '0') / 100 || 0
    const afterRaw = attr(child(child(pPr, 'spcAft'), 'spcPts'), 'val')
    const after = afterRaw !== undefined ? Number(afterRaw) / 100 : 4

    const runs: Run[] = []
    for (const rc of p.children) {
      const rn = localName(rc.name)
      if (rn === 'r' || rn === 'fld') {
        const rPr = child(rc, 'rPr')
        const sz = Number(attr(rPr, 'sz'))
        const text = textOf(child(rc, 't'))
        if (!text) continue
        runs.push({
          text,
          bold: boolAttr(rPr, 'b'),
          italic: boolAttr(rPr, 'i'),
          underline: attr(rPr, 'u') !== undefined && attr(rPr, 'u') !== 'none',
          size: Number.isFinite(sz) && sz > 0 ? sz / 100 : baseSize,
          color: hexColor(attr(descendant(child(rPr, 'solidFill'), 'srgbClr'), 'val')),
        })
      } else if (rn === 'br') {
        runs.push({ text: '\n', size: baseSize })
      }
    }

    const isBullet = !!child(pPr, 'buChar') || !!child(pPr, 'buAutoNum')
    let marker = ''
    if (isBullet) {
      if (child(pPr, 'buAutoNum')) {
        autoNumber++
        marker = `${autoNumber}.`
      } else {
        marker = '•'
      }
    }
    const indent = isBullet ? 16 + lvl * 16 : lvl * 16
    const wrapped: TextLine[] = runs.length
      ? wrapRuns(runs, Math.max(24, width - indent), fonts, { size: baseSize })
      : [{ pieces: [], width: 0, size: baseSize }]

    out.push({ lines: wrapped, align, before, after, indent, marker, baseSize })
  }
  return out
}

export async function pptxToPdf(bytes: Uint8Array): Promise<{ bytes: Uint8Array; pages: number }> {
  const zip = await openOoxml(bytes)
  const pres = await readXml(zip, 'ppt/presentation.xml')
  if (!pres) throw new Error('This .pptx file is missing its presentation part.')

  const sldSz = descendant(pres, 'sldSz')
  const cx = Number(attr(sldSz, 'cx')) || 12192000
  const cy = Number(attr(sldSz, 'cy')) || 6858000
  const pageW = cx / EMU_PER_PT
  const pageH = cy / EMU_PER_PT

  const presRels = await readRels(zip, 'ppt/presentation.xml')
  const slideRelIds = descendant(pres, 'sldIdLst')
    ? childrenOf(descendant(pres, 'sldIdLst'), 'sldId').map((n) => attrExact(n, 'r:id') ?? '')
    : []

  const doc = await PDFDocument.create()
  const fonts = await loadOfficeFonts(doc)
  let pages = 0

  const slidePaths: string[] = []
  for (const relId of slideRelIds) {
    const rel = presRels.get(relId)
    if (rel) slidePaths.push(rel.target)
  }

  for (const slidePath of slidePaths) {
    const slide = await readXml(zip, slidePath)
    if (!slide) continue
    const rels: Map<string, Rel> = await readRels(zip, slidePath)
    const page: PDFPage = doc.addPage([pageW, pageH])
    pages++

    // Slide background (solid fill only).
    const bg = descendant(slide, 'bgPr')
    const bgColor = hexColor(attr(descendant(bg, 'srgbClr'), 'val'))
    if (bgColor) page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: bgColor })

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

    const drawTxBody = (txBody: XmlNode, box: EmuBox, phType: string) => {
      const bodyPr = child(txBody, 'bodyPr')
      const padL = (Number(attr(bodyPr, 'lIns') ?? 91440) || 91440) / EMU_PER_PT
      const padR = (Number(attr(bodyPr, 'rIns') ?? 91440) || 91440) / EMU_PER_PT
      const padT = (Number(attr(bodyPr, 'tIns') ?? 45720) || 45720) / EMU_PER_PT
      const padB = (Number(attr(bodyPr, 'bIns') ?? 45720) || 45720) / EMU_PER_PT
      const x = box.x / EMU_PER_PT + padL
      const topEdge = pageH - box.y / EMU_PER_PT
      const bottomEdge = pageH - (box.y + box.h) / EMU_PER_PT
      const width = Math.max(24, box.w / EMU_PER_PT - padL - padR)
      const paras = layoutTextBody(txBody, width, fonts, phType)

      let contentH = 0
      for (const para of paras) {
        contentH += para.before
        for (const line of para.lines) contentH += lineHeight(line, para.baseSize)
        contentH += para.after
      }
      const boxH = box.h / EMU_PER_PT
      const anchor = attr(bodyPr, 'anchor') ?? 't'
      let ty = topEdge - padT
      if (contentH < boxH - padT - padB) {
        if (anchor === 'ctr') ty = bottomEdge + padB + (boxH - padT - padB - contentH) / 2 + contentH
        else if (anchor === 'b') ty = bottomEdge + padB + contentH
      }

      for (const para of paras) {
        ty += para.before
        para.lines.forEach((line, i) => {
          if (i === 0 && para.marker) {
            page.drawText(safeText(para.marker), {
              x: x + Math.max(0, para.indent - 14),
              y: ty - para.baseSize * 0.92,
              size: para.baseSize,
              font: fonts.regular,
              color: INK,
            })
          }
          ty -= drawLine(page, line, x + para.indent, ty, para.align, width - para.indent)
        })
        ty += para.after
      }
    }

    const paintShapeFill = (sp: XmlNode, box: EmuBox) => {
      const spPr = child(sp, 'spPr')
      if (!spPr) return
      const fillNode = child(spPr, 'solidFill') ?? child(spPr, 'gradFill')
      const color = hexColor(attr(descendant(fillNode, 'srgbClr'), 'val'))
      if (color) {
        page.drawRectangle({
          x: box.x / EMU_PER_PT,
          y: pageH - (box.y + box.h) / EMU_PER_PT,
          width: box.w / EMU_PER_PT,
          height: box.h / EMU_PER_PT,
          color,
        })
      }
      const ln = child(spPr, 'ln')
      const lineColor = hexColor(attr(descendant(child(ln, 'solidFill'), 'srgbClr'), 'val'))
      if (lineColor) {
        page.drawRectangle({
          x: box.x / EMU_PER_PT,
          y: pageH - (box.y + box.h) / EMU_PER_PT,
          width: box.w / EMU_PER_PT,
          height: box.h / EMU_PER_PT,
          borderColor: lineColor,
          borderWidth: Math.max(0.5, (Number(attr(ln, 'w') ?? '12700') || 12700) / EMU_PER_PT),
        })
      }
    }

    const drawPicture = async (pic: XmlNode, box: EmuBox) => {
      const blip = descendant(child(pic, 'blipFill'), 'blip')
      const rid = attr(blip, 'embed')
      if (!rid) return
      const img = await loadImage(rid)
      if (!img) return
      const bw = box.w / EMU_PER_PT
      const bh = box.h / EMU_PER_PT
      const fit = fitContain(img.width, img.height, bw, bh)
      const x = box.x / EMU_PER_PT + (bw - fit.w) / 2
      const yTop = box.y / EMU_PER_PT + (bh - fit.h) / 2
      page.drawImage(img, { x, y: pageH - yTop - fit.h, width: fit.w, height: fit.h })
    }

    const drawTable = (frame: XmlNode, box: EmuBox) => {
      const tbl = descendant(frame, 'tbl')
      if (!tbl) return
      const grid = child(tbl, 'tblGrid')
      const rawCols = childrenOf(grid, 'gridCol').map((c) => Number(attr(c, 'w') ?? '0'))
      const totalRaw = rawCols.reduce((a, b) => a + b, 0) || 1
      const colW = rawCols.map((w) => (w / totalRaw) * (box.w / EMU_PER_PT))
      const left = box.x / EMU_PER_PT
      let top = box.y / EMU_PER_PT
      const colX = (col: number) => left + colW.slice(0, col).reduce((a, b) => a + b, 0)

      for (const tr of childrenOf(tbl, 'tr')) {
        const specH = Number(attr(tr, 'h') ?? '0') / EMU_PER_PT
        const cells: {
          col: number
          span: number
          lines: TextLine[]
          align: Align
          size: number
          fill?: RGB
        }[] = []
        let col = 0
        for (const tc of childrenOf(tr, 'tc')) {
          const tcPr = child(tc, 'tcPr')
          const span = Math.max(1, Number(attr(tcPr, 'gridSpan') ?? '1') || 1)
          const covered = boolAttr(tc, 'hMerge') || boolAttr(tc, 'vMerge')
          const w = colW.slice(col, col + span).reduce((a, b) => a + b, 0) || colW[col] || box.w / EMU_PER_PT
          let lines: TextLine[] = [{ pieces: [], width: 0, size: 12 }]
          let align: Align = 'left'
          let size = 12
          if (!covered) {
            const txBody = child(tc, 'txBody')
            if (txBody) {
              const paras = layoutTextBody(txBody, w - 8, fonts, 'body')
              lines = []
              for (const para of paras) {
                if (para.align !== 'left') align = para.align
                if (para.baseSize) size = para.baseSize
                lines.push(...para.lines)
              }
              if (!lines.length) lines = [{ pieces: [], width: 0, size: 12 }]
            }
          }
          cells.push({
            col,
            span,
            lines,
            align,
            size,
            fill: hexColor(attr(descendant(child(tcPr, 'solidFill'), 'srgbClr'), 'val')),
          })
          col += span
        }

        let rowH = specH
        for (const cell of cells) {
          let h = 0
          for (const line of cell.lines) h += lineHeight(line, cell.size)
          rowH = Math.max(rowH, h + 8)
        }
        rowH = Math.max(10, rowH)

        for (const cell of cells) {
          const x0 = colX(cell.col)
          const cw = colW.slice(cell.col, cell.col + cell.span).reduce((a, b) => a + b, 0)
          page.drawRectangle({
            x: x0,
            y: pageH - top - rowH,
            width: cw,
            height: rowH,
            color: cell.fill,
            borderColor: BORDER,
            borderWidth: 0.6,
          })
          let ty = pageH - top - 4
          for (const line of cell.lines) {
            ty -= drawLine(page, line, x0 + 4, ty, cell.align, cw - 8)
          }
        }
        top += rowH
      }
    }

    const placeholderBox = (sp: XmlNode): EmuBox | null => {
      const ph = descendant(child(child(sp, 'nvSpPr'), 'nvPr'), 'ph')
      if (!ph) return null
      const type = attr(ph, 'type') ?? 'body'
      const W = pageW * EMU_PER_PT
      const H = pageH * EMU_PER_PT
      if (/title/i.test(type)) {
        return { x: W * 0.06, y: H * 0.05, w: W * 0.88, h: H * 0.2 }
      }
      return { x: W * 0.07, y: H * 0.26, w: W * 0.86, h: H * 0.68 }
    }

    const renderNodes = async (container: XmlNode, t: EmuTransform) => {
      for (const node of container.children) {
        const name = localName(node.name)
        if (name === 'sp') {
          const box = boxFromXfrm(xfrmOf(node), t) ?? placeholderBox(node)
          if (!box) continue
          paintShapeFill(node, box)
          const txBody = child(node, 'txBody')
          if (txBody) {
            const ph = descendant(child(child(node, 'nvSpPr'), 'nvPr'), 'ph')
            drawTxBody(txBody, box, attr(ph, 'type') ?? 'body')
          }
        } else if (name === 'pic') {
          const box = boxFromXfrm(xfrmOf(node), t)
          if (box) await drawPicture(node, box)
        } else if (name === 'graphicFrame') {
          const box = boxFromXfrm(xfrmOf(node), t)
          if (box) drawTable(node, box)
        } else if (name === 'grpSp') {
          const xfrm = xfrmOf(node)
          const box = boxFromXfrm(xfrm, t)
          const chOff = child(xfrm, 'chOff')
          const chExt = child(xfrm, 'chExt')
          if (!xfrm || !box || !chOff || !chExt) continue
          const off = child(xfrm, 'off')
          const ext = child(xfrm, 'ext')
          const offX = Number(attr(off, 'x') ?? 0)
          const offY = Number(attr(off, 'y') ?? 0)
          const extX = Number(attr(ext, 'cx') ?? 0)
          const extY = Number(attr(ext, 'cy') ?? 0)
          const chX = Number(attr(chOff, 'x') ?? 0)
          const chY = Number(attr(chOff, 'y') ?? 0)
          const chW = Number(attr(chExt, 'cx') ?? 0)
          const chH = Number(attr(chExt, 'cy') ?? 0)
          if (!(chW > 0) || !(chH > 0) || !(extX > 0) || !(extY > 0)) continue
          const gsx = (extX / chW) * t.sx
          const gsy = (extY / chH) * t.sy
          const childT: EmuTransform = {
            ox: t.ox + offX * t.sx - chX * gsx,
            oy: t.oy + offY * t.sy - chY * gsy,
            sx: gsx,
            sy: gsy,
          }
          await renderNodes(node, childT)
        }
      }
    }

    const spTree = descendant(slide, 'spTree')
    if (spTree) await renderNodes(spTree, { ox: 0, oy: 0, sx: 1, sy: 1 })
  }

  if (pages === 0) doc.addPage([pageW, pageH])
  return { bytes: await doc.save({ useObjectStreams: true }), pages: Math.max(pages, 1) }
}
