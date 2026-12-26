import type JSZip from 'jszip'
import { PDFDocument } from '../pdf'
import { popGraphicsState, pushGraphicsState, rotateDegrees, translate } from 'pdf-lib'
import type { PDFImage, PDFPage, RGB } from 'pdf-lib'
import { attr, attrRelId, child, childrenOf, descendant, descendants as descendantsOf, localName, textOf, type XmlNode } from './xml'
import { EMU_PER_PT, findOfficeDocumentPath, openOoxml, readCoreProps, readPartBytes, readRels, readXml, relByType, type Rel } from './ooxml'
import {
  BORDER,
  INK,
  addLinkAnnotations,
  applyColorModifiers,
  applyMetadata,
  drawImageBox,
  drawLine,
  embedImageBytes,
  hexColor,
  imageFormatName,
  lineHeight,
  loadOfficeFonts,
  prefixSums,
  resetSafeTextStats,
  restoreSafeTextStats,
  safeTextStats,
  rgb255ToHex,
  safeText,
  safeTextWarning,
  setOutline,
  withClip,
  withRotation,
  wrapRuns,
  type Align,
  type LineSpacing,
  type LinkRect,
  type OfficeFonts,
  type OutlineEntry,
  type Run,
  type TextLine,
} from './render'

type EmuBox = { x: number; y: number; w: number; h: number }
type EmuTransform = { ox: number; oy: number; sx: number; sy: number }
type Paint = { color: RGB; opacity?: number }

type LinedPara = {
  lines: TextLine[]
  align: Align
  before: number
  after: number
  indent: number
  marker: string
  markerColor?: RGB
  markerSize: number
  markerIndent: number
  markerMono?: boolean
  baseSize: number
  spacing?: LineSpacing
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

function rotFlipOf(xfrm: XmlNode | undefined): { rotDeg: number; flipH: boolean; flipV: boolean } {
  const rot = Number(attr(xfrm, 'rot') ?? '0')
  return {
    rotDeg: Number.isFinite(rot) ? rot / 60000 : 0,
    flipH: attr(xfrm, 'flipH') === '1' || attr(xfrm, 'flipH') === 'true',
    flipV: attr(xfrm, 'flipV') === '1' || attr(xfrm, 'flipV') === 'true',
  }
}

function boolAttr(node: XmlNode | undefined, name: string): boolean {
  const v = attr(node, name)
  return v === '1' || v === 'true'
}

function isShown(node: XmlNode | undefined): boolean {
  const v = attr(node, 'show')
  return v === undefined || (v !== '0' && v !== 'false')
}

function isHiddenShape(node: XmlNode): boolean {
  for (const nvName of ['nvSpPr', 'nvPicPr', 'nvGraphicFramePr', 'nvGrpSpPr', 'nvCxnSpPr']) {
    const cNvPr = child(child(node, nvName), 'cNvPr')
    if (cNvPr && (boolAttr(cNvPr, 'hidden') || !isShown(cNvPr))) return true
  }
  const spPr = child(node, 'spPr') ?? child(node, 'grpSpPr')
  return !!spPr && (boolAttr(spPr, 'hidden') || !isShown(spPr))
}

// ---------------------------------------------------------------------
// Theme: colour scheme, font scheme, format scheme (fill/line/bg
// style lists that p:style references index into).

type Theme = {
  colors: Map<string, string>
  majorFont?: string
  minorFont?: string
  fillStyles: XmlNode[]
  lineStyles: XmlNode[]
  bgFillStyles: XmlNode[]
}

const DEFAULT_SCHEME: Record<string, string> = {
  dk1: '000000', tx1: '000000', lt1: 'FFFFFF', bg1: 'FFFFFF',
  dk2: '44546A', tx2: '44546A', lt2: 'E7E6E6', bg2: 'E7E6E6',
  accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5',
  accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47',
  hlink: '0563C1', folHlink: '954F72',
}

function parseTheme(xml: XmlNode | null): Theme {
  const theme: Theme = {
    colors: new Map(Object.entries(DEFAULT_SCHEME)),
    fillStyles: [],
    lineStyles: [],
    bgFillStyles: [],
  }
  if (!xml) return theme
  const scheme = descendant(xml, 'clrScheme')
  if (scheme) {
    for (const entry of scheme.children) {
      const hex = attr(child(entry, 'srgbClr'), 'val') ?? attr(child(entry, 'sysClr'), 'lastClr')
      if (hex) theme.colors.set(localName(entry.name), hex)
    }
    // tx/bg aliases follow dk/lt.
    theme.colors.set('tx1', theme.colors.get('dk1') ?? '000000')
    theme.colors.set('bg1', theme.colors.get('lt1') ?? 'FFFFFF')
    theme.colors.set('tx2', theme.colors.get('dk2') ?? '44546A')
    theme.colors.set('bg2', theme.colors.get('lt2') ?? 'E7E6E6')
  }
  const fontScheme = descendant(xml, 'fontScheme')
  theme.majorFont = attr(child(child(fontScheme, 'majorFont'), 'latin'), 'typeface')
  theme.minorFont = attr(child(child(fontScheme, 'minorFont'), 'latin'), 'typeface')
  const fmtScheme = descendant(xml, 'fmtScheme')
  if (fmtScheme) {
    theme.fillStyles = child(fmtScheme, 'fillStyleLst')?.children ?? []
    theme.lineStyles = child(fmtScheme, 'lnStyleLst')?.children ?? []
    theme.bgFillStyles = child(fmtScheme, 'bgFillStyleLst')?.children ?? []
  }
  return theme
}

const PRESET_COLORS: Record<string, string> = {
  black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF',
  yellow: 'FFFF00', cyan: '00FFFF', magenta: 'FF00FF', gray: '808080', grey: '808080',
  orange: 'FFA500', purple: '800080', brown: 'A52A2A', pink: 'FFC0CB', lime: '00FF00',
  navy: '000080', teal: '008080', silver: 'C0C0C0', maroon: '800000', olive: '808000',
  aqua: '00FFFF', fuchsia: 'FF00FF', gold: 'FFD700', coral: 'FF7F50', crimson: 'DC143C',
  indigo: '4B0082', ivory: 'FFFFF0', khaki: 'F0E68C', lavender: 'E6E6FA', salmon: 'FA8072',
  skyBlue: '87CEEB', slateGray: '708090', steelBlue: '4682B4', tan: 'D2B48C', turquoise: '40E0D0',
  violet: 'EE82EE', darkBlue: '00008B', darkGreen: '006400', darkRed: '8B0000', lightBlue: 'ADD8E6',
  lightGreen: '90EE90', lightGray: 'D3D3D3', mediumBlue: '0000CD', royalBlue: '4169E1',
  forestGreen: '228B22', firebrick: 'B22222', chocolate: 'D2691E', tomato: 'FF6347',
}

const paintCache = new WeakMap<XmlNode, Paint | undefined>()

/** Colour element (srgbClr/schemeClr/sysClr/prstClr/scrgbClr/hslClr)
 *  with tint/shade/lumMod/lumOff/satMod/alpha modifiers applied. */
function paintOf(colorEl: XmlNode | undefined, theme: Theme): Paint | undefined {
  if (!colorEl) return undefined
  const cached = paintCache.get(colorEl)
  if (cached !== undefined || paintCache.has(colorEl)) return cached
  let hex: string | undefined
  const name = localName(colorEl.name)
  if (name === 'srgbClr') hex = attr(colorEl, 'val')
  else if (name === 'schemeClr') hex = theme.colors.get(attr(colorEl, 'val') ?? '')
  else if (name === 'sysClr') hex = attr(colorEl, 'lastClr')
  else if (name === 'prstClr') hex = PRESET_COLORS[attr(colorEl, 'val') ?? '']
  else if (name === 'scrgbClr') {
    const pct = (v: string | undefined) => Math.max(0, Math.min(255, ((Number(v ?? '0') || 0) / 100000) * 255))
    hex = rgb255ToHex(pct(attr(colorEl, 'r')), pct(attr(colorEl, 'g')), pct(attr(colorEl, 'b')))
  } else if (name === 'hslClr') {
    const h = ((Number(attr(colorEl, 'hue') ?? '0') || 0) / 60000) % 360
    const sat = (Number(attr(colorEl, 'sat') ?? '0') || 0) / 100000
    const lum = (Number(attr(colorEl, 'lum') ?? '0') || 0) / 100000
    hex = applyColorModifiers('FF0000', { satMod: 0, lumMod: 0, lumOff: lum * 100000 })
    // Rotate hue via a tiny HSL conversion on the base.
    const c = (1 - Math.abs(2 * lum - 1)) * sat
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
    const m = lum - c / 2
    const seg = Math.floor(h / 60) % 6
    const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][seg]
    hex = rgb255ToHex((rgb[0] + m) * 255, (rgb[1] + m) * 255, (rgb[2] + m) * 255)
  }
  let paint: Paint | undefined
  if (hex) {
    const mod = (n: string) => {
      const v = attr(child(colorEl, n), 'val')
      return v !== undefined ? Number(v) : undefined
    }
    const modified = applyColorModifiers(hex, {
      tint: mod('tint'),
      shade: mod('shade'),
      lumMod: mod('lumMod'),
      lumOff: mod('lumOff'),
      satMod: mod('satMod'),
      satOff: mod('satOff'),
    })
    const color = hexColor(modified)
    if (color) {
      const alpha = mod('alpha')
      paint = { color, opacity: alpha !== undefined ? Math.max(0, Math.min(1, alpha / 100000)) : undefined }
    }
  }
  paintCache.set(colorEl, paint)
  return paint
}

const COLOR_ELEMENTS = ['srgbClr', 'schemeClr', 'sysClr', 'prstClr', 'scrgbClr', 'hslClr']

function colorChildOf(node: XmlNode | undefined): XmlNode | undefined {
  if (!node) return undefined
  return node.children.find((c) => COLOR_ELEMENTS.includes(localName(c.name)))
}

type Fill =
  | { kind: 'paint'; paint: Paint }
  | { kind: 'none' }
  | { kind: 'image'; rid: string; crop?: { l: number; t: number; r: number; b: number } }
  | undefined

let gradientApproxCount = 0

/** Fill from a solidFill/gradFill/pattFill/blipFill/noFill element. */
function fillOf(fillNode: XmlNode | undefined, theme: Theme): Fill {
  if (!fillNode) return undefined
  const name = localName(fillNode.name)
  if (name === 'noFill') return { kind: 'none' }
  if (name === 'solidFill') {
    const paint = paintOf(colorChildOf(fillNode), theme)
    return paint ? { kind: 'paint', paint } : undefined
  }
  if (name === 'gradFill') {
    const stops = descendantsOf(fillNode, 'gs')
      .map((gs) => ({ pos: Number(attr(gs, 'pos') ?? '0') || 0, paint: paintOf(colorChildOf(gs), theme) }))
      .filter((s) => s.paint)
      .sort((a, b) => a.pos - b.pos)
    if (!stops.length) return undefined
    gradientApproxCount++
    // Midpoint stop is the closest single-colour approximation.
    const mid = stops.reduce((best, s) => (Math.abs(s.pos - 50000) < Math.abs(best.pos - 50000) ? s : best), stops[0])
    return { kind: 'paint', paint: mid.paint! }
  }
  if (name === 'pattFill') {
    const paint = paintOf(colorChildOf(child(fillNode, 'fgClr')), theme)
      ?? paintOf(colorChildOf(child(fillNode, 'bgClr')), theme)
    return paint ? { kind: 'paint', paint } : undefined
  }
  if (name === 'blipFill') {
    const blip = child(fillNode, 'blip')
    const rid = attr(blip, 'embed') ?? attr(blip, 'link')
    if (!rid) return undefined
    const srcRect = child(fillNode, 'srcRect')
    const frac = (v: string | undefined) => Math.max(0, Math.min(0.99, (Number(v ?? '0') || 0) / 100000))
    return {
      kind: 'image',
      rid,
      crop: srcRect ? { l: frac(attr(srcRect, 'l')), t: frac(attr(srcRect, 't')), r: frac(attr(srcRect, 'r')), b: frac(attr(srcRect, 'b')) } : undefined,
    }
  }
  return undefined
}

function fillChildOf(parent: XmlNode | undefined): XmlNode | undefined {
  if (!parent) return undefined
  return parent.children.find((c) =>
    ['solidFill', 'gradFill', 'pattFill', 'blipFill', 'noFill', 'grpFill'].includes(localName(c.name)),
  )
}

const MONO_FONTS = /courier|consolas|menlo|monaco|mono|typewriter/i
const SERIF_FONTS = /times|georgia|garamond|serif|book antiqua|palatino|cambria|century|baskerville|didot|playfair/i

function autoNumMarker(type: string, n: number): string {
  const roman = (v: number, upper: boolean) => {
    const table: [number, string][] = [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]
    let out = ''
    let rest = v
    for (const [value, glyph] of table) while (rest >= value) { out += glyph; rest -= value }
    return upper ? out : out.toLowerCase()
  }
  const letter = (v: number, upper: boolean) => {
    let out = ''
    let rest = v
    while (rest > 0) { rest--; out = String.fromCharCode(65 + (rest % 26)) + out; rest = Math.floor(rest / 26) }
    return upper ? out : out.toLowerCase()
  }
  if (type.startsWith('romanUc')) return `${roman(n, true)}${type.endsWith('ParenR') ? ')' : '.'}`
  if (type.startsWith('romanLc')) return `${roman(n, false)}${type.endsWith('ParenR') ? ')' : '.'}`
  if (type.startsWith('alphaUc')) return `${letter(n, true)}${type.endsWith('ParenR') ? ')' : '.'}`
  if (type.startsWith('alphaLc')) return `${letter(n, false)}${type.endsWith('ParenR') ? ')' : '.'}`
  if (type.startsWith('arabicParen')) return `(${n})`
  if (type.endsWith('ParenR')) return `${n})`
  if (type === 'arabicPlain') return `${n}`
  return `${n}.`
}

// render.lineHeight's base is 1.34em; PowerPoint single spacing is
// ~1.2em, so pptx spacing factors are scaled by this ratio.
const PPT_LINE_FACTOR = 1.2 / 1.34

type TextContext = {
  theme: Theme
  rels: Map<string, Rel>
  phType: string
  inherited: XmlNode[]
  defaultPaint?: Paint
  fontRefPaint?: Paint
  fontScale?: number
  lineScale?: number
  slideNumber: number
  slideCount: number
}

function layoutTextBody(txBody: XmlNode, width: number, fonts: OfficeFonts, ctx: TextContext): LinedPara[] {
  const out: LinedPara[] = []
  const lstStyle = child(txBody, 'lstStyle')
  const defaultTitles = ctx.phType === 'title' || ctx.phType === 'ctrTitle'
  const fallbackSize = defaultTitles ? 36 : 18
  const counters = new Map<number, number>()
  const fontScale = ctx.fontScale ?? 1

  for (const p of childrenOf(txBody, 'p')) {
    const pPr = child(p, 'pPr')
    const lvl = Math.max(0, Math.min(8, Number(attr(pPr, 'lvl') ?? '0') || 0))
    // Inheritance chain: paragraph lstStyle level, then inherited
    // lstStyles (layout placeholder, master placeholder, master
    // txStyles) in order.
    const lvlPrs = [child(lstStyle, `lvl${lvl + 1}pPr`), ...ctx.inherited.map((n) => child(n, `lvl${lvl + 1}pPr`))]
    const firstAttr = (name: string) =>
      attr(pPr, name) ?? lvlPrs.map((n) => attr(n, name)).find((v) => v !== undefined)
    const algnRaw = firstAttr('algn') ?? 'l'
    const align: Align =
      algnRaw === 'ctr' ? 'center' : algnRaw === 'r' ? 'right' : algnRaw === 'just' || algnRaw === 'dist' ? 'justify' : 'left'
    const marL = Number(firstAttr('marL') ?? '0') / EMU_PER_PT || 0
    const indentAttr = Number(firstAttr('indent') ?? '0') / EMU_PER_PT || 0

    // defRPr: paragraph-level first, then each inherited level.
    const defRPrs = [child(pPr, 'defRPr'), ...lvlPrs.map((n) => child(n, 'defRPr'))]
    const defAttr = (name: string) => defRPrs.map((n) => attr(n, name)).find((v) => v !== undefined)
    const defSz = Number(defAttr('sz'))
    const baseSize = (Number.isFinite(defSz) && defSz > 0 ? defSz / 100 : fallbackSize) * fontScale
    const defPaint =
      defRPrs.map((n) => {
        const f = fillOf(child(n, 'solidFill'), ctx.theme)
        return f?.kind === 'paint' ? f.paint : undefined
      }).find(Boolean) ?? ctx.defaultPaint ?? ctx.fontRefPaint
    const defBold = defAttr('b') !== undefined ? defAttr('b') === '1' || defAttr('b') === 'true' : undefined
    const defItalic = defAttr('i') !== undefined ? defAttr('i') === '1' || defAttr('i') === 'true' : undefined
    const defFontName = defRPrs.map((n) => attr(child(n, 'latin'), 'typeface')).find(Boolean)

    const spacingOf = (name: 'spcBef' | 'spcAft'): number | undefined => {
      const el = child(pPr, name) ?? lvlPrs.map((n) => child(n, name)).find(Boolean)
      if (!el) return undefined
      const pts = attr(child(el, 'spcPts'), 'val')
      if (pts !== undefined) return Number(pts) / 100
      const pct = attr(child(el, 'spcPct'), 'val')
      if (pct !== undefined) return (baseSize * 1.2 * Number(pct)) / 100000
      return undefined
    }
    const before = spacingOf('spcBef') ?? 0
    // No spcAft anywhere in the chain means 0 in PowerPoint; a
    // default of 4pt/para manufactured overflow in dense shapes.
    const after = spacingOf('spcAft') ?? 0

    const lnSpcEl = child(pPr, 'lnSpc') ?? lvlPrs.map((n) => child(n, 'lnSpc')).find(Boolean)
    let spacing: LineSpacing = { factor: PPT_LINE_FACTOR }
    if (lnSpcEl) {
      const pct = attr(child(lnSpcEl, 'spcPct'), 'val')
      const pts = attr(child(lnSpcEl, 'spcPts'), 'val')
      if (pct !== undefined) spacing = { factor: (Number(pct) / 100000) * PPT_LINE_FACTOR }
      else if (pts !== undefined) spacing = { exact: Number(pts) / 100 }
    }
    if (ctx.lineScale !== undefined && ctx.lineScale !== 1) {
      spacing = spacing.exact !== undefined
        ? { exact: spacing.exact * ctx.lineScale }
        : { factor: (spacing.factor ?? PPT_LINE_FACTOR) * ctx.lineScale }
    }

    const runs: Run[] = []
    for (const rc of p.children) {
      const rn = localName(rc.name)
      if (rn === 'r' || rn === 'fld') {
        const rPr = child(rc, 'rPr')
        let text = textOf(child(rc, 't'))
        if (rn === 'fld') {
          const type = attr(rc, 'type') ?? ''
          if (type === 'slidenum') text = String(ctx.slideNumber)
          else if (type === 'datetime' || type.startsWith('datetime')) text = text || new Date().toISOString().slice(0, 10)
        }
        if (!text) continue
        const sz = Number(attr(rPr, 'sz'))
        const runFill = fillOf(child(rPr, 'solidFill'), ctx.theme)
        const paint = runFill?.kind === 'paint' ? runFill.paint : defPaint
        const fontName = attr(child(rPr, 'latin'), 'typeface') ?? defFontName
        const baseline = Number(attr(rPr, 'baseline') ?? '0') || 0
        const size = (Number.isFinite(sz) && sz > 0 ? sz / 100 : baseSize / fontScale) * fontScale
        const hlink = child(rPr, 'hlinkClick')
        const hlinkRid = attrRelId(hlink)
        const hlinkRel = hlinkRid ? ctx.rels.get(hlinkRid) : undefined
        runs.push({
          text,
          bold: attr(rPr, 'b') !== undefined ? boolAttr(rPr, 'b') : defBold,
          italic: attr(rPr, 'i') !== undefined ? boolAttr(rPr, 'i') : defItalic,
          underline: attr(rPr, 'u') !== undefined ? attr(rPr, 'u') !== 'none' : undefined,
          strike: attr(rPr, 'strike') !== undefined && attr(rPr, 'strike') !== 'noStrike',
          size: baseline !== 0 ? size * 0.65 : size,
          dy: baseline > 0 ? size * 0.35 : baseline < 0 ? -size * 0.2 : undefined,
          color: paint?.color,
          opacity: paint?.opacity,
          mono: fontName ? MONO_FONTS.test(fontName) : undefined,
          serif: fontName ? SERIF_FONTS.test(fontName) : undefined,
          link: hlinkRel?.external ? hlinkRel.target : undefined,
        })
      } else if (rn === 'br') {
        runs.push({ text: '\n', size: baseSize })
      }
    }

    // Bullets: explicit pPr wins; buNone anywhere it is the effective
    // setting suppresses; otherwise inherited buChar/buAutoNum.
    const bulletFrom = (node: XmlNode | undefined) =>
      child(node, 'buChar') ?? child(node, 'buAutoNum') ?? child(node, 'buBlip')
    let bulletNode: XmlNode | undefined
    let bulletSuppressed = false
    if (child(pPr, 'buNone')) bulletSuppressed = true
    else if (bulletFrom(pPr)) bulletNode = bulletFrom(pPr)
    else {
      for (const lvlPr of lvlPrs) {
        if (child(lvlPr, 'buNone')) { bulletSuppressed = true; break }
        if (bulletFrom(lvlPr)) { bulletNode = bulletFrom(lvlPr); break }
      }
    }
    let marker = ''
    if (bulletNode && !bulletSuppressed) {
      const bn = localName(bulletNode.name)
      if (bn === 'buAutoNum') {
        const startAt = Number(attr(bulletNode, 'startAt') ?? '1') || 1
        const next = counters.has(lvl) ? counters.get(lvl)! + 1 : startAt
        counters.set(lvl, next)
        for (const key of [...counters.keys()]) if (key > lvl) counters.delete(key)
        marker = autoNumMarker(attr(bulletNode, 'type') ?? 'arabicPeriod', next)
      } else if (bn === 'buBlip') {
        marker = '•'
      } else {
        marker = attr(bulletNode, 'char') ?? '•'
      }
    }
    const buClrEl = child(pPr, 'buClr') ?? lvlPrs.map((n) => child(n, 'buClr')).find(Boolean)
    const buPaint = buClrEl ? paintOf(colorChildOf(buClrEl), ctx.theme) : undefined
    const markerColor = buPaint?.color ?? runs[0]?.color ?? defPaint?.color
    const buSzPct = attr(child(pPr, 'buSzPct'), 'val') ?? lvlPrs.map((n) => attr(child(n, 'buSzPct'), 'val')).find(Boolean)
    const buSzPts = attr(child(pPr, 'buSzPts'), 'val') ?? lvlPrs.map((n) => attr(child(n, 'buSzPts'), 'val')).find(Boolean)
    const markerSize = buSzPts !== undefined
      ? Number(buSzPts) / 100
      : buSzPct !== undefined
        ? (baseSize * Number(buSzPct)) / 100000
        : baseSize

    const indent = marL > 0 ? marL : marker ? 16 + lvl * 16 : lvl * 16
    // indent is the (usually negative) first-line offset: the marker
    // sits at marL + indent, text at marL.
    const markerIndent = Math.max(0, indent + indentAttr)
    const buFontName =
      attr(child(child(pPr, 'buFont'), 'latin'), 'typeface') ??
      lvlPrs.map((n) => attr(child(child(n, 'buFont'), 'latin'), 'typeface')).find(Boolean)
    const wrapped: TextLine[] = runs.length
      ? wrapRuns(runs, Math.max(24, width - indent), fonts, { size: baseSize })
      : [{ pieces: [], width: 0, size: baseSize }]

    out.push({ lines: wrapped, align, before, after, indent, marker, markerColor, markerSize, markerIndent, markerMono: buFontName ? MONO_FONTS.test(buFontName) : undefined, baseSize, spacing })
  }
  return out
}

export async function pptxToPdf(
  bytes: Uint8Array,
): Promise<{ bytes: Uint8Array; pages: number; excludedHidden: number; warnings: string[] }> {
  resetSafeTextStats()
  gradientApproxCount = 0
  const zip = await openOoxml(bytes)
  const warnings: string[] = []
  const dropped = { images: 0, imageFormats: new Set<string>(), objects: 0, overflow: 0, effects: 0 }
  let presPath = 'ppt/presentation.xml'
  let pres = await readXml(zip, presPath, { strict: true, label: 'presentation' })
  if (!pres) {
    const alt = await findOfficeDocumentPath(zip)
    if (alt) {
      presPath = alt
      pres = await readXml(zip, alt, { strict: true, label: 'presentation' })
    }
  }
  if (!pres) throw new Error('This .pptx file is missing its presentation part.')

  const sldSz = descendant(pres, 'sldSz')
  const cx = Number(attr(sldSz, 'cx')) || 12192000
  const cy = Number(attr(sldSz, 'cy')) || 6858000
  const pageW = cx / EMU_PER_PT
  const pageH = cy / EMU_PER_PT

  const presRels = await readRels(zip, presPath)
  let excludedHidden = 0
  const slideRelIds: string[] = []
  for (const n of childrenOf(descendant(pres, 'sldIdLst'), 'sldId')) {
    if (!isShown(n)) {
      excludedHidden++
      continue
    }
    slideRelIds.push(attrRelId(n) ?? '')
  }
  if (!slideRelIds.length && excludedHidden > 0) throw new Error('This .pptx file has no visible slides.')
  if (!slideRelIds.length) throw new Error('This .pptx file has no slides.')

  const slidePaths: string[] = []
  for (const relId of slideRelIds) {
    const rel = relId ? presRels.get(relId) : undefined
    if (!rel) throw new Error('This .pptx file has a slide with a broken relationship and cannot be read.')
    slidePaths.push(rel.target)
  }

  // Table styles (ppt/tableStyles.xml) for a:tblPr tableStyleId.
  type TableStyleDef = { wholeFill?: Fill; firstRowFill?: Fill; bandFill?: Fill; textPaint?: Paint }
  const tableStyles = new Map<string, TableStyleDef>()
  let defaultTableStyleId: string | undefined

  const doc = await PDFDocument.create()
  const fonts = await loadOfficeFonts(doc)
  const coreProps = await readCoreProps(zip)
  const links: LinkRect[] = []
  const outline: OutlineEntry[] = []
  let pages = 0
  let notesSlides = 0

  const imageCache = new Map<string, Promise<PDFImage | null>>()
  const loadImage = (rels: Map<string, Rel>, rid: string): Promise<PDFImage | null> => {
    const rel = rels.get(rid)
    const key = rel ? `${rel.target}|${rel.external ? 'ext' : ''}` : `missing:${rid}`
    let p = imageCache.get(key)
    if (!p) {
      p = (async () => {
        if (!rel || rel.external) {
          dropped.images++
          if (rel?.external) dropped.imageFormats.add('linked (external)')
          return null
        }
        const data = await readPartBytes(zip, rel.target)
        if (!data) {
          dropped.images++
          return null
        }
        const img = await embedImageBytes(doc, data)
        if (!img) {
          dropped.images++
          dropped.imageFormats.add(imageFormatName(data))
        }
        return img
      })()
      imageCache.set(key, p)
    }
    return p
  }

  let hiddenSlideParts = 0
  for (let slideIndex = 0; slideIndex < slidePaths.length; slideIndex++) {
    const slidePath = slidePaths[slideIndex]
    const slide = await readXml(zip, slidePath, { strict: true, label: 'slide' })
    if (!slide) throw new Error('This .pptx file is missing a slide part.')
    if (!isShown(child(slide, 'sld') ?? slide)) {
      excludedHidden++
      hiddenSlideParts++
      continue
    }
    const rels: Map<string, Rel> = await readRels(zip, slidePath)
    if ([...rels.values()].some((r) => r.type.endsWith('/notesSlide'))) notesSlides++

    const layoutRel = [...rels.values()].find((r) => r.type.endsWith('/slideLayout'))
    const layout = layoutRel ? await readXml(zip, layoutRel.target) : null
    if (layoutRel && !layout) warnings.push('a slide layout part is missing; placeholder placement may be wrong')
    const layoutRels = layoutRel ? await readRels(zip, layoutRel.target) : new Map<string, Rel>()
    const masterRel = [...layoutRels.values()].find((r) => r.type.endsWith('/slideMaster'))
      ?? [...presRels.values()].find((r) => r.type.endsWith('/slideMaster'))
    const master = masterRel ? await readXml(zip, masterRel.target) : null
    const masterRels = masterRel ? await readRels(zip, masterRel.target) : new Map<string, Rel>()
    const themeRel = [...masterRels.values()].find((r) => r.type.endsWith('/theme'))
      ?? [...presRels.values()].find((r) => r.type.endsWith('/theme'))
    const theme = parseTheme(themeRel ? await readXml(zip, themeRel.target) : null)

    if (!tableStyles.size) {
      const tableStylesRel = [...presRels.values()].find((r) => r.type.endsWith('/tableStyles'))
      const tableStylesXml = tableStylesRel
        ? await readXml(zip, tableStylesRel.target)
        : await readXml(zip, 'ppt/tableStyles.xml')
      if (tableStylesXml) {
        defaultTableStyleId = attr(descendant(tableStylesXml, 'tableStyleLst'), 'def')
        for (const def of descendantsOf(tableStylesXml, 'tableStyle')) {
          const id = attr(def, 'styleId')
          if (!id) continue
          const fillFrom = (part: string) => {
            const el = child(def, part)
            const fillNode = fillChildOf(child(el, 'tcStyle')) ?? fillChildOf(el)
            return fillOf(fillNode, theme)
          }
          const textEl = descendant(child(def, 'wholeTbl'), 'tcTxStyle')
          tableStyles.set(id, {
            wholeFill: fillFrom('wholeTbl'),
            firstRowFill: fillFrom('firstRow'),
            bandFill: fillFrom('band1H'),
            textPaint: paintOf(colorChildOf(textEl), theme),
          })
        }
      }
    }

    const placeholdersOf = (root: XmlNode | null) => {
      const map = new Map<string, XmlNode>()
      if (!root) return map
      for (const sp of descendantsOf(root, 'sp')) {
        const ph = descendant(child(child(sp, 'nvSpPr'), 'nvPr'), 'ph')
        if (!ph) continue
        const type = attr(ph, 'type') ?? 'body'
        const idx = attr(ph, 'idx')
        if (idx !== undefined) map.set(`${type}|${idx}`, sp)
        if (!map.has(type)) map.set(type, sp)
      }
      return map
    }
    const layoutPh = placeholdersOf(layout)
    const masterPh = placeholdersOf(master)
    const masterTxStyles = master ? descendant(master, 'txStyles') : undefined

    const placeholderFor = (map: Map<string, XmlNode>, sp: XmlNode): XmlNode | undefined => {
      const ph =
        descendant(child(child(sp, 'nvSpPr'), 'nvPr'), 'ph') ??
        descendant(child(child(sp, 'nvPicPr'), 'nvPr'), 'ph')
      if (!ph) return undefined
      const type = attr(ph, 'type') ?? 'body'
      const idx = attr(ph, 'idx')
      return (idx !== undefined ? map.get(`${type}|${idx}`) : undefined) ?? map.get(type)
    }

    const inheritedStyles = (phType: string, layoutSp?: XmlNode, masterSp?: XmlNode): XmlNode[] => {
      const out: XmlNode[] = []
      const layoutLst = layoutSp ? child(child(layoutSp, 'txBody'), 'lstStyle') : undefined
      if (layoutLst) out.push(layoutLst)
      const masterLst = masterSp ? child(child(masterSp, 'txBody'), 'lstStyle') : undefined
      if (masterLst) out.push(masterLst)
      const styleName =
        phType === 'title' || phType === 'ctrTitle' ? 'titleStyle'
        : phType === 'body' || phType === 'subTitle' ? 'bodyStyle'
        : 'otherStyle'
      const masterStyle = child(masterTxStyles, styleName)
      if (masterStyle) out.push(masterStyle)
      return out
    }

    const page: PDFPage = doc.addPage([pageW, pageH])
    pages++

    // Background: slide → layout → master, solid/gradient/image/bgRef.
    const drawBackground = async (root: XmlNode | null, partRels: Map<string, Rel>): Promise<boolean> => {
      if (!root) return false
      const bg = descendant(root, 'bg')
      if (!bg) return false
      const bgPr = child(bg, 'bgPr')
      const bgRef = child(bg, 'bgRef')
      let fill: Fill
      if (bgPr) fill = fillOf(fillChildOf(bgPr), theme)
      else if (bgRef) {
        const idx = Number(attr(bgRef, 'idx') ?? '0') || 0
        if (idx > 0 && theme.bgFillStyles[idx - 1]) {
          fill = fillOf(theme.bgFillStyles[idx - 1], theme)
          if (!fill) {
            const paint = paintOf(colorChildOf(bgRef), theme)
            if (paint) fill = { kind: 'paint', paint }
          }
        } else {
          const paint = paintOf(colorChildOf(bgRef), theme)
          if (paint) fill = { kind: 'paint', paint }
        }
      }
      if (!fill || fill.kind === 'none') return false
      if (fill.kind === 'paint') {
        page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: fill.paint.color, opacity: fill.paint.opacity })
        return true
      }
      const img = await loadImage(partRels, fill.rid)
      if (!img) return false
      drawImageBox(page, img, { x: 0, y: 0, w: pageW, h: pageH }, { crop: fill.crop })
      return true
    }
    if (!(await drawBackground(slide, rels))) {
      if (!(await drawBackground(layout, layoutRels))) {
        await drawBackground(master, masterRels)
      }
    }

    type PartContext = {
      rels: Map<string, Rel>
      kind: 'slide' | 'layout' | 'master'
    }

    const styleRefFill = (sp: XmlNode): Fill => {
      const style = child(sp, 'style')
      const fillRef = child(style, 'fillRef')
      const idx = Number(attr(fillRef, 'idx') ?? '0') || 0
      if (idx <= 0) return { kind: 'none' }
      const styleNode = theme.fillStyles[idx - 1]
      if (!styleNode) return undefined
      // phClr in the style resolves to the fillRef's colour child.
      const fill = fillOf(styleNode, theme)
      if (fill?.kind === 'paint') {
        const scheme = descendant(styleNode, 'schemeClr')
        if (attr(scheme, 'val') === 'phClr') {
          const paint = paintOf(colorChildOf(fillRef), theme)
          if (paint) return { kind: 'paint', paint }
        }
      }
      return fill
    }
    const styleRefLine = (sp: XmlNode): { paint?: Paint; width: number; dash?: number[] } | undefined => {
      const style = child(sp, 'style')
      const lnRef = child(style, 'lnRef')
      const idx = Number(attr(lnRef, 'idx') ?? '0') || 0
      if (idx <= 0) return undefined
      const lnNode = theme.lineStyles[idx - 1]
      if (!lnNode) return undefined
      const fill = fillOf(child(lnNode, 'solidFill'), theme)
      let paint = fill?.kind === 'paint' ? fill.paint : undefined
      const scheme = descendant(lnNode, 'schemeClr')
      if (attr(scheme, 'val') === 'phClr') paint = paintOf(colorChildOf(lnRef), theme) ?? paint
      return { paint, width: Math.max(0.5, (Number(attr(lnNode, 'w') ?? '12700') || 12700) / EMU_PER_PT) }
    }
    const styleRefFontPaint = (sp: XmlNode): Paint | undefined => {
      const fontRef = child(child(sp, 'style'), 'fontRef')
      return paintOf(colorChildOf(fontRef), theme)
    }

    const drawTxBody = (
      txBody: XmlNode,
      box: EmuBox,
      phType: string,
      part: PartContext,
      layoutSp?: XmlNode,
      masterSp?: XmlNode,
      fontRefPaint?: Paint,
      groupScale = 1,
    ) => {
      const bodyPr = child(txBody, 'bodyPr')
      const layoutBodyPr = child(child(layoutSp, 'txBody'), 'bodyPr')
      const masterBodyPr = child(child(masterSp, 'txBody'), 'bodyPr')
      const inset = (name: string, fallback: number) => {
        const raw = attr(bodyPr, name) ?? attr(layoutBodyPr, name) ?? attr(masterBodyPr, name)
        // Explicit 0 is a real inset, not a missing value.
        return (raw !== undefined ? Number(raw) || 0 : fallback) / EMU_PER_PT
      }
      const padL = inset('lIns', 91440)
      const padR = inset('rIns', 91440)
      const padT = inset('tIns', 45720)
      const padB = inset('bIns', 45720)
      const x = box.x / EMU_PER_PT + padL
      const topEdge = pageH - box.y / EMU_PER_PT
      const bottomEdge = pageH - (box.y + box.h) / EMU_PER_PT
      const width = Math.max(24, box.w / EMU_PER_PT - padL - padR)
      // Autofit may be declared on the slide shape or inherited from
      // the layout/master placeholder bodyPr.
      const autofitOf = (bp: XmlNode | undefined) =>
        child(bp, 'normAutofit') ?? child(bp, 'spAutoFit') ?? child(bp, 'noAutofit')
      const autofit = autofitOf(bodyPr) ?? autofitOf(layoutBodyPr) ?? autofitOf(masterBodyPr)
      const autofitKind = autofit ? localName(autofit.name) : undefined
      const storedFontScale =
        autofitKind === 'normAutofit'
          ? Math.max(0.1, Math.min(1, (Number(attr(autofit, 'fontScale') ?? '100000') || 100000) / 100000))
          : 1
      const storedLineScale =
        autofitKind === 'normAutofit'
          ? 1 - Math.max(0, Math.min(0.9, (Number(attr(autofit, 'lnSpcReduction') ?? '0') || 0) / 100000))
          : 1
      const boxH = box.h / EMU_PER_PT
      const availH = Math.max(1, boxH - padT - padB)
      // Trial layouts must not inflate the replaced-character count:
      // only the layout actually drawn contributes to the warning.
      const statsBefore = safeTextStats()
      const layout = (scale: number) => {
        restoreSafeTextStats(statsBefore)
        const paras = layoutTextBody(txBody, width, fonts, {
          theme,
          rels: part.rels,
          phType,
          inherited: inheritedStyles(phType, layoutSp, masterSp),
          fontRefPaint,
          // Grouped shapes are drawn into the scaled box, so glyphs
          // scale with the group transform too.
          fontScale: storedFontScale * scale * groupScale,
          lineScale: storedLineScale,
          slideNumber: pages,
          slideCount: slidePaths.length,
        })
        let contentH = 0
        for (const para of paras) {
          contentH += para.before
          for (const line of para.lines) contentH += lineHeight(line, para.baseSize, para.spacing)
          contentH += para.after
        }
        return { paras, contentH }
      }
      let { paras, contentH } = layout(1)
      if (autofitKind === 'normAutofit' && contentH > availH) {
        // PowerPoint computes the shrink at render time; the stored
        // fontScale is often absent (100%) or stale, and Helvetica is
        // wider than Calibri, so compute the shrink ourselves with
        // the metrics we actually draw with. Binary-search the
        // largest scale that fits, floor 35% like PowerPoint's own
        // practical limit.
        let lo = 0.35
        let hi = 1
        let best = layout(lo)
        if (best.contentH <= availH) {
          for (let i = 0; i < 7; i++) {
            const mid = (lo + hi) / 2
            const trial = layout(mid)
            if (trial.contentH <= availH) {
              best = trial
              lo = mid
            } else {
              hi = mid
            }
          }
        }
        ;({ paras, contentH } = best)
      }
      const anchor = attr(bodyPr, 'anchor') ?? attr(layoutBodyPr, 'anchor') ?? attr(masterBodyPr, 'anchor') ?? 't'
      let ty = topEdge - padT
      if (contentH < availH) {
        if (anchor === 'ctr') ty = bottomEdge + padB + (availH - contentH) / 2 + contentH
        else if (anchor === 'b') ty = bottomEdge + padB + contentH
      }
      const overflow = attr(bodyPr, 'vertOverflow') ?? attr(layoutBodyPr, 'vertOverflow')
      const draw = () => {
        let cy = ty
        for (const para of paras) {
          cy -= para.before
          para.lines.forEach((line, i) => {
            if (i === 0 && para.marker) {
              page.drawText(safeText(para.marker), {
                x: x + (para.markerIndent > 0 ? para.markerIndent : Math.max(0, para.indent - 14)),
                y: cy - para.baseSize * 0.92,
                size: para.markerSize,
                font: fonts.regular,
                color: para.markerColor ?? INK,
              })
            }
            cy -= drawLine(page, line, x + para.indent, cy, para.align, width - para.indent, {
              spacing: para.spacing,
              onLink: (r) => links.push(r),
            })
          })
          cy -= para.after
        }
      }
      const vert = attr(bodyPr, 'vert')
      if (vert === 'eaVert' || vert === 'wordArtVert' || vert === 'mongolianVert') {
        withRotation(page, box.x / EMU_PER_PT + box.w / EMU_PER_PT / 2, pageH - (box.y + box.h / 2) / EMU_PER_PT, 90, draw)
      } else if (overflow === 'clip' || overflow === 'ellipsis') {
        withClip(page, { x: box.x / EMU_PER_PT, y: bottomEdge, w: box.w / EMU_PER_PT, h: boxH }, draw)
      } else {
        // Warn only on genuine, visible overflow: after shrink-to-fit,
        // beyond a small tolerance for metric substitution, and not
        // when the author explicitly asked for spill (vertOverflow).
        if (
          part.kind === 'slide' &&
          overflow !== 'overflow' &&
          contentH > availH + Math.max(2, boxH * 0.04)
        ) {
          dropped.overflow++
        }
        draw()
      }
      return paras
    }

    const shapeGeometry = (sp: XmlNode): string =>
      attr(child(child(sp, 'spPr'), 'prstGeom'), 'prst') ?? 'rect'

    const paintShape = async (sp: XmlNode, box: EmuBox, part: PartContext, layoutSp?: XmlNode) => {
      const spPr = child(sp, 'spPr')
      let fill = fillOf(fillChildOf(spPr), theme)
      if (!fill && layoutSp) fill = fillOf(fillChildOf(child(layoutSp, 'spPr')), theme)
      if (!fill) fill = styleRefFill(sp)
      const x = box.x / EMU_PER_PT
      const yBottom = pageH - (box.y + box.h) / EMU_PER_PT
      const w = box.w / EMU_PER_PT
      const h = box.h / EMU_PER_PT
      const geom = shapeGeometry(sp)
      if (fill?.kind === 'image') {
        const img = await loadImage(part.rels, fill.rid)
        if (img) drawImageBox(page, img, { x, y: yBottom, w, h }, { crop: fill.crop })
      } else if (fill?.kind === 'paint') {
        if (geom === 'ellipse' || geom === 'circle' || geom === 'oval') {
          page.drawEllipse({ x: x + w / 2, y: yBottom + h / 2, xScale: w / 2, yScale: h / 2, color: fill.paint.color, opacity: fill.paint.opacity })
        } else if (geom === 'triangle' || geom === 'rtTriangle' || geom === 'diamond' || geom === 'parallelogram' || geom === 'trapezoid') {
          const pts: Record<string, [number, number][]> = {
            triangle: [[0.5, 0], [1, 1], [0, 1]],
            rtTriangle: [[0, 0], [1, 1], [0, 1]],
            diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
            parallelogram: [[0.25, 0], [1, 0], [0.75, 1], [0, 1]],
            trapezoid: [[0.25, 0], [0.75, 0], [1, 1], [0, 1]],
          }
          const path = pts[geom].map(([px, py], i) => `${i === 0 ? 'M' : 'L'} ${px * w} ${py * h}`).join(' ') + ' Z'
          page.drawSvgPath(path, { x, y: yBottom + h, color: fill.paint.color, opacity: fill.paint.opacity })
        } else {
          page.drawRectangle({ x, y: yBottom, width: w, height: h, color: fill.paint.color, opacity: fill.paint.opacity })
        }
      }
      // Line: direct a:ln, else style lnRef.
      const ln = child(spPr, 'ln')
      let linePaint: Paint | undefined
      let lineWidth = 1
      let dash: number[] | undefined
      if (ln) {
        if (child(ln, 'noFill')) linePaint = undefined
        else {
          const f = fillOf(fillChildOf(ln), theme)
          linePaint = f?.kind === 'paint' ? f.paint : undefined
        }
        lineWidth = Math.max(0.5, (Number(attr(ln, 'w') ?? '12700') || 12700) / EMU_PER_PT)
        const dashStyle = attr(child(ln, 'prstDash'), 'val')
        if (dashStyle && dashStyle !== 'solid') dash = dashStyle.includes('dot') ? [1, 2] : [5, 3]
      } else {
        const ref = styleRefLine(sp)
        linePaint = ref?.paint
        lineWidth = ref?.width ?? 1
      }
      if (linePaint) {
        if (geom === 'ellipse' || geom === 'circle' || geom === 'oval') {
          page.drawEllipse({
            x: x + w / 2, y: yBottom + h / 2, xScale: w / 2, yScale: h / 2,
            borderColor: linePaint.color, borderWidth: lineWidth, borderOpacity: linePaint.opacity,
          })
        } else {
          page.drawRectangle({
            x, y: yBottom, width: w, height: h,
            borderColor: linePaint.color, borderWidth: lineWidth, borderOpacity: linePaint.opacity,
            borderDashArray: dash,
          })
        }
      }
      if (child(spPr, 'effectLst')?.children.length) dropped.effects++
    }

    const drawPicture = async (pic: XmlNode, box: EmuBox, part: PartContext) => {
      const blipFill = child(pic, 'blipFill')
      const blip = child(blipFill, 'blip')
      const rid = attr(blip, 'embed') ?? attr(blip, 'link')
      if (!rid) {
        dropped.images++
        return
      }
      const img = await loadImage(part.rels, rid)
      if (!img) return
      const bw = box.w / EMU_PER_PT
      const bh = box.h / EMU_PER_PT
      const srcRect = child(blipFill, 'srcRect')
      const frac = (v: string | undefined) => Math.max(0, Math.min(0.99, (Number(v ?? '0') || 0) / 100000))
      const crop = srcRect
        ? { l: frac(attr(srcRect, 'l')), t: frac(attr(srcRect, 't')), r: frac(attr(srcRect, 'r')), b: frac(attr(srcRect, 'b')) }
        : undefined
      // a:stretch/a:fillRect insets expand the drawn image beyond the
      // frame (negative insets) or inset it; default fills the frame.
      const fillRect = child(child(blipFill, 'stretch'), 'fillRect')
      const inset = (name: string) => (Number(attr(fillRect, name) ?? '0') || 0) / 100000
      const drawBox = {
        x: box.x / EMU_PER_PT + inset('l') * bw,
        y: pageH - (box.y + box.h) / EMU_PER_PT + inset('b') * bh,
        w: bw * (1 - inset('l') - inset('r')),
        h: bh * (1 - inset('t') - inset('b')),
      }
      const alpha = descendant(blip, 'alphaModFix')
      const opacity = alpha ? Math.max(0, Math.min(1, (Number(attr(alpha, 'amt') ?? '100000') || 100000) / 100000)) : undefined
      if (blip && (descendant(blip, 'duotone') || descendant(blip, 'grayscl') || descendant(blip, 'lum'))) dropped.effects++
      const { rotDeg, flipH, flipV } = rotFlipOf(xfrmOf(pic))
      drawImageBox(page, img, drawBox, { crop, rotDeg, flipH, flipV, opacity })
      const cNvPr = child(child(pic, 'nvPicPr'), 'cNvPr')
      const hlinkRid = attrRelId(child(cNvPr, 'hlinkClick'))
      const hlinkRel = hlinkRid ? part.rels.get(hlinkRid) : undefined
      if (hlinkRel?.external) {
        links.push({ page, x: drawBox.x, y: drawBox.y, width: drawBox.w, height: drawBox.h, uri: hlinkRel.target })
      }
    }

    const drawTable = (frame: XmlNode, box: EmuBox, part: PartContext, groupScale = 1) => {
      const tbl = descendant(frame, 'tbl')
      if (!tbl) {
        dropped.objects++
        return
      }
      const tblPr = child(tbl, 'tblPr')
      const styleId = attr(tblPr, 'tableStyleId') ? textOf(child(tblPr, 'tableStyleId')).trim() : defaultTableStyleId
      const styleDef = styleId ? tableStyles.get(styleId) : undefined
      const firstRow = boolAttr(tblPr, 'firstRow')
      const bandRow = boolAttr(tblPr, 'bandRow')
      const grid = child(tbl, 'tblGrid')
      const rawCols = childrenOf(grid, 'gridCol').map((c) => Number(attr(c, 'w') ?? '0'))
      const totalRaw = rawCols.reduce((a, b) => a + b, 0) || 1
      const colW = rawCols.map((w) => (w / totalRaw) * (box.w / EMU_PER_PT))
      const colPrefix = prefixSums(colW)
      const left = box.x / EMU_PER_PT

      type TableCell = {
        col: number
        span: number
        rowSpan: number
        covered: boolean
        paras: LinedPara[]
        fill?: Paint
        borders: Partial<Record<'lnL' | 'lnR' | 'lnT' | 'lnB', { paint?: Paint; width: number }>>
        anchor: string
        marL: number
        marR: number
      }
      const laidRows: { cells: TableCell[]; height: number }[] = []
      childrenOf(tbl, 'tr').forEach((tr, rowIndex) => {
        const specH = Number(attr(tr, 'h') ?? '0') / EMU_PER_PT
        const cells: TableCell[] = []
        let col = 0
        for (const tc of childrenOf(tr, 'tc')) {
          const tcPr = child(tc, 'tcPr')
          const span = Math.max(1, Number(attr(tc, 'gridSpan') ?? '1') || 1)
          const rowSpan = Math.max(1, Number(attr(tc, 'rowSpan') ?? '1') || 1)
          const hMerge = boolAttr(tc, 'hMerge')
          const vMerge = boolAttr(tc, 'vMerge')
          const covered = hMerge || vMerge
          const w = (colPrefix[Math.min(colW.length, col + span)] ?? 0) - (colPrefix[col] ?? 0) || box.w / EMU_PER_PT
          const marL = (attr(tcPr, 'marL') !== undefined ? Number(attr(tcPr, 'marL')) || 0 : 91440) / EMU_PER_PT
          const marR = (attr(tcPr, 'marR') !== undefined ? Number(attr(tcPr, 'marR')) || 0 : 91440) / EMU_PER_PT
          let paras: LinedPara[] = []
          if (!covered) {
            const txBody = child(tc, 'txBody')
            if (txBody) {
              const cellBodyPr = child(txBody, 'bodyPr')
              const norm = child(cellBodyPr, 'normAutofit')
              const storedScale = norm
                ? Math.max(0.1, Math.min(1, (Number(attr(norm, 'fontScale') ?? '100000') || 100000) / 100000))
                : 1
              const statsBefore = safeTextStats()
              const layoutCell = (scale: number) => {
                restoreSafeTextStats(statsBefore)
                return layoutTextBody(txBody, Math.max(16, w - marL - marR), fonts, {
                  theme,
                  rels: part.rels,
                  phType: 'body',
                  inherited: [],
                  defaultPaint: styleDef?.textPaint,
                  fontScale: storedScale * scale * groupScale,
                  slideNumber: pages,
                  slideCount: slidePaths.length,
                })
              }
              paras = layoutCell(1)
              if (norm && specH > 0) {
                const cellH = (ps: LinedPara[]) =>
                  ps.reduce(
                    (sum, para) =>
                      sum + para.before + para.after +
                      para.lines.reduce((h, line) => h + lineHeight(line, para.baseSize, para.spacing), 0),
                    0,
                  )
                // Shrink dense cells to their specified row height
                // instead of growing the table past its frame.
                let scale = 1
                while (cellH(paras) > specH * rowSpan - 8 && scale > 0.4) {
                  scale = Math.max(0.4, scale * 0.85)
                  paras = layoutCell(scale)
                }
              }
            }
          }
          let fill = fillOf(fillChildOf(tcPr), theme)
          if (!fill && styleDef) {
            if (firstRow && rowIndex === 0) fill = styleDef.firstRowFill
            else if (bandRow && rowIndex % 2 === 1) fill = styleDef.bandFill
            else fill = styleDef.wholeFill
          }
          const borders: TableCell['borders'] = {}
          for (const edge of ['lnL', 'lnR', 'lnT', 'lnB'] as const) {
            const ln = child(tcPr, edge)
            if (!ln) continue
            const f = fillOf(fillChildOf(ln), theme)
            borders[edge] = {
              paint: child(ln, 'noFill') ? undefined : f?.kind === 'paint' ? f.paint : undefined,
              width: Math.max(0.5, (Number(attr(ln, 'w') ?? '12700') || 12700) / EMU_PER_PT),
            }
          }
          cells.push({
            col, span, rowSpan, covered, paras,
            fill: fill?.kind === 'paint' ? fill.paint : undefined,
            borders,
            anchor: attr(tcPr, 'anchor') ?? 't',
            marL, marR,
          })
          col += hMerge ? 0 : span
        }
        let rowH = specH
        for (const cell of cells) {
          if (cell.covered) continue
          let h = 0
          for (const para of cell.paras) {
            h += para.before + para.after
            for (const line of para.lines) h += lineHeight(line, para.baseSize, para.spacing)
          }
          rowH = Math.max(rowH, (h + 8) / cell.rowSpan)
        }
        laidRows.push({ cells, height: Math.max(10, rowH) })
      })
      const rowPrefix = prefixSums(laidRows.map((r) => r.height))
      if (
        part.kind === 'slide' &&
        rowPrefix[rowPrefix.length - 1] > box.h / EMU_PER_PT + Math.max(2, (box.h / EMU_PER_PT) * 0.04)
      ) {
        dropped.overflow++
      }

      laidRows.forEach((row, rowIndex) => {
        const top = box.y / EMU_PER_PT + rowPrefix[rowIndex]
        for (const cell of row.cells) {
          if (cell.covered) continue
          const x0 = left + (colPrefix[cell.col] ?? 0)
          const cw = (colPrefix[Math.min(colW.length, cell.col + cell.span)] ?? 0) - (colPrefix[cell.col] ?? 0)
          const ch = (rowPrefix[Math.min(laidRows.length, rowIndex + cell.rowSpan)] ?? rowPrefix[rowIndex]) - rowPrefix[rowIndex]
          page.drawRectangle({
            x: x0,
            y: pageH - top - ch,
            width: cw,
            height: ch,
            color: cell.fill?.color,
            opacity: cell.fill?.opacity,
            borderColor: BORDER,
            borderWidth: 0.6,
          })
          const edgeLine = (
            spec: { paint?: Paint; width: number } | undefined,
            x1: number, y1: number, x2: number, y2: number,
          ) => {
            if (!spec?.paint) return
            page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: spec.width, color: spec.paint.color, opacity: spec.paint.opacity })
          }
          edgeLine(cell.borders.lnT, x0, pageH - top, x0 + cw, pageH - top)
          edgeLine(cell.borders.lnB, x0, pageH - top - ch, x0 + cw, pageH - top - ch)
          edgeLine(cell.borders.lnL, x0, pageH - top, x0, pageH - top - ch)
          edgeLine(cell.borders.lnR, x0 + cw, pageH - top, x0 + cw, pageH - top - ch)
          let contentH = 0
          for (const para of cell.paras) {
            contentH += para.before + para.after
            for (const line of para.lines) contentH += lineHeight(line, para.baseSize, para.spacing)
          }
          let ty = pageH - top - 4
          if (cell.anchor === 'ctr') ty = pageH - top - Math.max(4, (ch - contentH) / 2)
          else if (cell.anchor === 'b') ty = pageH - top - ch + contentH + 4
          for (const para of cell.paras) {
            ty -= para.before
            para.lines.forEach((line, i) => {
              if (i === 0 && para.marker) {
                page.drawText(safeText(para.marker), {
                  x: x0 + cell.marL + (para.markerIndent > 0 ? para.markerIndent : Math.max(0, para.indent - 14)),
                  y: ty - para.baseSize * 0.92,
                  size: para.markerSize,
                  font: fonts.regular,
                  color: para.markerColor ?? INK,
                })
              }
              ty -= drawLine(page, line, x0 + cell.marL + para.indent, ty, para.align, cw - cell.marL - cell.marR - para.indent, {
                spacing: para.spacing,
                onLink: (r) => links.push(r),
              })
            })
            ty -= para.after
          }
        }
      })
    }

    const placeholderBox = (sp: XmlNode): EmuBox | null => {
      const ph =
        descendant(child(child(sp, 'nvSpPr'), 'nvPr'), 'ph') ??
        descendant(child(child(sp, 'nvPicPr'), 'nvPr'), 'ph')
      if (!ph) return null
      const layoutSp = placeholderFor(layoutPh, sp)
      const layoutBox = layoutSp ? boxFromXfrm(xfrmOf(layoutSp), { ox: 0, oy: 0, sx: 1, sy: 1 }) : null
      if (layoutBox) return layoutBox
      const masterSp = placeholderFor(masterPh, sp)
      const masterBox = masterSp ? boxFromXfrm(xfrmOf(masterSp), { ox: 0, oy: 0, sx: 1, sy: 1 }) : null
      if (masterBox) return masterBox
      const type = attr(ph, 'type') ?? 'body'
      const W = pageW * EMU_PER_PT
      const H = pageH * EMU_PER_PT
      if (type === 'title' || type === 'ctrTitle') return { x: W * 0.06, y: H * 0.05, w: W * 0.88, h: H * 0.2 }
      if (type === 'subTitle') return { x: W * 0.1, y: H * 0.55, w: W * 0.8, h: H * 0.25 }
      return { x: W * 0.07, y: H * 0.26, w: W * 0.86, h: H * 0.68 }
    }

    let slideTitle = ''
    const renderNodes = async (container: XmlNode, t: EmuTransform, part: PartContext): Promise<void> => {
      for (const node of container.children) {
        const name = localName(node.name)
        if (
          (name === 'sp' || name === 'pic' || name === 'graphicFrame' || name === 'grpSp' || name === 'cxnSp') &&
          isHiddenShape(node)
        ) {
          if (part.kind === 'slide') excludedHidden++
          continue
        }
        // Layout/master placeholder shapes are prompts/inheritance
        // sources, not slide content.
        if (part.kind !== 'slide' && name === 'sp') {
          const ph = descendant(child(child(node, 'nvSpPr'), 'nvPr'), 'ph')
          if (ph) continue
        }
        if (name === 'AlternateContent') {
          const choice = child(node, 'Choice')
          const fallback = child(node, 'Fallback')
          const choiceRenderable =
            choice &&
            choice.children.some(
              (c) =>
                ['sp', 'pic', 'cxnSp', 'grpSp'].includes(localName(c.name)) ||
                (localName(c.name) === 'graphicFrame' && !!descendant(c, 'tbl')),
            )
          const branch = choiceRenderable ? choice : (fallback ?? choice)
          if (branch) await renderNodes(branch, t, part)
          continue
        }
        if (name === 'cxnSp') {
          const xfrm = xfrmOf(node)
          const box = boxFromXfrm(xfrm, t)
          if (!box) continue
          const ln = child(child(node, 'spPr'), 'ln')
          const fill = fillOf(fillChildOf(ln), theme)
          const paint = fill?.kind === 'paint' ? fill.paint : undefined
          const { flipH, flipV, rotDeg } = rotFlipOf(xfrm)
          const draw = () => {
            const x1 = (box.x + (flipH ? box.w : 0)) / EMU_PER_PT
            const x2 = (box.x + (flipH ? 0 : box.w)) / EMU_PER_PT
            const y1 = pageH - (box.y + (flipV ? box.h : 0)) / EMU_PER_PT
            const y2 = pageH - (box.y + (flipV ? 0 : box.h)) / EMU_PER_PT
            const dashStyle = attr(child(ln, 'prstDash'), 'val')
            page.drawLine({
              start: { x: x1, y: y1 },
              end: { x: x2, y: y2 },
              thickness: Math.max(0.5, (Number(attr(ln, 'w') ?? '12700') || 12700) / EMU_PER_PT),
              color: paint?.color ?? INK,
              opacity: paint?.opacity,
              dashArray: dashStyle && dashStyle !== 'solid' ? (dashStyle.includes('dot') ? [1, 2] : [5, 3]) : undefined,
            })
            // Arrowheads.
            const angle = Math.atan2(y2 - y1, x2 - x1)
            const head = (hx: number, hy: number, dir: number) => {
              const size = 9
              const a1 = dir + Math.PI * 0.85
              const a2 = dir - Math.PI * 0.85
              const path = `M ${hx} ${-hy} L ${hx + size * Math.cos(a1)} ${-(hy + size * Math.sin(a1))} L ${hx + size * Math.cos(a2)} ${-(hy + size * Math.sin(a2))} Z`
              page.drawSvgPath(path, { x: 0, y: 0, color: paint?.color ?? INK, opacity: paint?.opacity })
            }
            const headEnd = child(ln, 'headEnd')
            const tailEnd = child(ln, 'tailEnd')
            if (headEnd && attr(headEnd, 'type') && attr(headEnd, 'type') !== 'none') head(x1, y1, angle + Math.PI)
            if (tailEnd && attr(tailEnd, 'type') && attr(tailEnd, 'type') !== 'none') head(x2, y2, angle)
          }
          withRotation(page, (box.x + box.w / 2) / EMU_PER_PT, pageH - (box.y + box.h / 2) / EMU_PER_PT, rotDeg, draw)
          const txBody = child(node, 'txBody')
          if (txBody) drawTxBody(txBody, box, 'other', part, undefined, undefined, undefined, Math.abs(t.sy))
          continue
        }
        if (name === 'sp') {
          const box = boxFromXfrm(xfrmOf(node), t) ?? (part.kind === 'slide' ? placeholderBox(node) : null)
          if (!box) continue
          const layoutSp = part.kind === 'slide' ? placeholderFor(layoutPh, node) : undefined
          const masterSp = part.kind === 'slide' ? placeholderFor(masterPh, node) : undefined
          const ph = descendant(child(child(node, 'nvSpPr'), 'nvPr'), 'ph')
          const phType = ph ? (attr(ph, 'type') ?? 'body') : 'other'
          const { rotDeg } = rotFlipOf(xfrmOf(node))
          const drawShape = async () => {
            await paintShape(node, box, part, layoutSp)
            const txBody = child(node, 'txBody')
            if (txBody) {
              const paras = drawTxBody(txBody, box, phType, part, layoutSp, masterSp, styleRefFontPaint(node), Math.abs(t.sy))
              if (part.kind === 'slide' && (phType === 'title' || phType === 'ctrTitle') && !slideTitle) {
                slideTitle = paras
                  .flatMap((para) => para.lines)
                  .map((line) => line.pieces.map((piece) => piece.text).join(''))
                  .join(' ')
                  .trim()
              }
            }
          }
          if (rotDeg) {
            // Rotation wraps synchronous drawing; paintShape may await
            // an image, so rotate around the awaited draw as a whole.
            const cxPt = (box.x + box.w / 2) / EMU_PER_PT
            const cyPt = pageH - (box.y + box.h / 2) / EMU_PER_PT
            page.pushOperators(pushGraphicsState(), translate(cxPt, cyPt), rotateDegrees(-rotDeg), translate(-cxPt, -cyPt))
            try {
              await drawShape()
            } finally {
              page.pushOperators(popGraphicsState())
            }
          } else {
            await drawShape()
          }
          const cNvPr = child(child(node, 'nvSpPr'), 'cNvPr')
          const hlinkRid = attrRelId(child(cNvPr, 'hlinkClick'))
          const hlinkRel = hlinkRid ? part.rels.get(hlinkRid) : undefined
          if (hlinkRel?.external) {
            links.push({
              page,
              x: box.x / EMU_PER_PT,
              y: pageH - (box.y + box.h) / EMU_PER_PT,
              width: box.w / EMU_PER_PT,
              height: box.h / EMU_PER_PT,
              uri: hlinkRel.target,
            })
          }
        } else if (name === 'pic') {
          const box = boxFromXfrm(xfrmOf(node), t) ?? (part.kind === 'slide' ? placeholderBox(node) : null)
          if (box) await drawPicture(node, box, part)
          else dropped.images++
        } else if (name === 'graphicFrame') {
          const box = boxFromXfrm(xfrmOf(node), t)
          if (box) {
            const { rotDeg } = rotFlipOf(xfrmOf(node))
            withRotation(page, (box.x + box.w / 2) / EMU_PER_PT, pageH - (box.y + box.h / 2) / EMU_PER_PT, rotDeg, () =>
              drawTable(node, box, part, Math.abs(t.sy)),
            )
          }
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
          const { flipH, flipV, rotDeg } = rotFlipOf(xfrm)
          const gsx = (extX / chW) * t.sx * (flipH ? -1 : 1)
          const gsy = (extY / chH) * t.sy * (flipV ? -1 : 1)
          const childT: EmuTransform = {
            ox: t.ox + (offX + (flipH ? extX : 0)) * t.sx - chX * gsx,
            oy: t.oy + (offY + (flipV ? extY : 0)) * t.sy - chY * gsy,
            sx: gsx,
            sy: gsy,
          }
          const drawGroup = async () => {
            // Group fill (grpFill) paints the group box.
            const grpPr = child(node, 'grpSpPr')
            const fill = fillOf(fillChildOf(grpPr), theme)
            if (fill?.kind === 'paint') {
              page.drawRectangle({
                x: box.x / EMU_PER_PT,
                y: pageH - (box.y + box.h) / EMU_PER_PT,
                width: box.w / EMU_PER_PT,
                height: box.h / EMU_PER_PT,
                color: fill.paint.color,
                opacity: fill.paint.opacity,
              })
            }
            await renderNodes(node, childT, part)
          }
          if (rotDeg) {
            const cxPt = (box.x + box.w / 2) / EMU_PER_PT
            const cyPt = pageH - (box.y + box.h / 2) / EMU_PER_PT
            page.pushOperators(pushGraphicsState(), translate(cxPt, cyPt), rotateDegrees(-rotDeg), translate(-cxPt, -cyPt))
            try {
              await drawGroup()
            } finally {
              page.pushOperators(popGraphicsState())
            }
          } else {
            await drawGroup()
          }
        }
      }
    }

    // Master/layout non-placeholder shapes sit under slide content,
    // unless showMasterSp="0" turns them off.
    const slideShowMaster = attr(descendant(slide, 'cSld'), 'showMasterSp')
    const layoutShowMaster = layout ? attr(descendant(layout, 'cSld'), 'showMasterSp') : undefined
    if (slideShowMaster !== '0' && slideShowMaster !== 'false') {
      if (master && layoutShowMaster !== '0' && layoutShowMaster !== 'false') {
        const masterTree = descendant(master, 'spTree')
        if (masterTree) await renderNodes(masterTree, { ox: 0, oy: 0, sx: 1, sy: 1 }, { rels: masterRels, kind: 'master' })
      }
      if (layout) {
        const layoutTree = descendant(layout, 'spTree')
        if (layoutTree) await renderNodes(layoutTree, { ox: 0, oy: 0, sx: 1, sy: 1 }, { rels: layoutRels, kind: 'layout' })
      }
    }
    const spTree = descendant(slide, 'spTree')
    if (spTree) await renderNodes(spTree, { ox: 0, oy: 0, sx: 1, sy: 1 }, { rels, kind: 'slide' })
    if (slideTitle) outline.push({ title: slideTitle, level: 1, pageIndex: pages - 1, y: pageH })
  }

  if (pages === 0 && slidePaths.length > 0 && hiddenSlideParts === slidePaths.length) {
    throw new Error('This .pptx file has no visible slides.')
  }
  if (pages === 0) throw new Error('This .pptx file has no readable slides.')
  if (dropped.images > 0) {
    const formats = [...dropped.imageFormats].join(', ')
    warnings.push(
      `${dropped.images} image${dropped.images === 1 ? '' : 's'} could not be embedded${formats ? ` (${formats})` : ''} and ${dropped.images === 1 ? 'was' : 'were'} omitted`,
    )
  }
  if (dropped.objects > 0) {
    warnings.push(`${dropped.objects} chart/SmartArt/object${dropped.objects === 1 ? '' : 's'} not reproduced`)
  }
  if (dropped.overflow > 0) {
    warnings.push(`text overflows its box in ${dropped.overflow} shape${dropped.overflow === 1 ? '' : 's'}`)
  }
  if (dropped.effects > 0) {
    warnings.push(`${dropped.effects} shape/image effect${dropped.effects === 1 ? '' : 's'} not reproduced`)
  }
  if (gradientApproxCount > 0) {
    warnings.push('gradient fills are approximated with a single colour')
  }
  if (notesSlides > 0) {
    warnings.push(`speaker notes on ${notesSlides} slide${notesSlides === 1 ? '' : 's'} not printed`)
  }
  const skippedLinks = addLinkAnnotations(doc, links)
  if (skippedLinks > 0) {
    warnings.push(`${skippedLinks} link${skippedLinks === 1 ? '' : 's'} could not be reproduced (unsafe or unresolved target)`)
  }
  setOutline(doc, outline)
  applyMetadata(doc, coreProps)
  const safeWarning = safeTextWarning()
  if (safeWarning) warnings.push(safeWarning)
  return {
    bytes: await doc.save({ useObjectStreams: true }),
    pages,
    excludedHidden,
    warnings: [...new Set(warnings)],
  }
}
