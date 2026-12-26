import type JSZip from 'jszip'
import { PDFDocument } from '../pdf'
import type { PDFImage, PDFPage, RGB } from 'pdf-lib'
import { attr, attrRelId, child, childrenOf, descendant, descendants, localName, textOf, type XmlNode } from './xml'
import {
  findOfficeDocumentPath,
  openOoxml,
  readCoreProps,
  readPartBytes,
  readRels,
  readXml,
  relByType,
  EMU_PER_PT,
  type Rel,
} from './ooxml'
import {
  BORDER,
  HEADER_FILL,
  INK,
  addLinkAnnotations,
  applyMetadata,
  drawImageBox,
  drawLine,
  drawLines,
  embedImageBytes,
  fitContain,
  hexColor,
  imageFormatName,
  lineHeight,
  linesHeight,
  loadOfficeFonts,
  prefixSums,
  resetSafeTextStats,
  safeText,
  safeTextWarning,
  setOutline,
  withClip,
  wrapRuns,
  type Align,
  type LineSpacing,
  type LinkRect,
  type OfficeFonts,
  type OutlineEntry,
  type Run,
  type TextLine,
} from './render'

const DEFAULT_PAGE_W = 595.28
const DEFAULT_PAGE_H = 841.89
/** Fallback only, when a heading style carries no size of its own. */
const HEADING_SIZES = [0, 22, 17, 14, 12.5, 12, 11.5]
const TABLE_FONT = 9.5

function isOn(node: XmlNode | undefined): boolean {
  return !!node && !['0', 'false', 'none'].includes(attr(node, 'val') ?? '')
}

/** Theme (word/theme/theme1.xml): colour scheme + font scheme. */
type Theme = { colors: Map<string, string>; majorFont?: string; minorFont?: string }
type ThemeColors = Map<string, string>

function parseTheme(xml: XmlNode | null): Theme {
  const theme: Theme = { colors: new Map() }
  if (!xml) return theme
  const scheme = descendant(xml, 'clrScheme')
  if (scheme) {
    for (const entry of scheme.children) {
      const name = localName(entry.name)
      const hex = attr(child(entry, 'srgbClr'), 'val') ?? attr(child(entry, 'sysClr'), 'lastClr')
      if (hex) theme.colors.set(name, hex)
    }
  }
  const fontScheme = descendant(xml, 'fontScheme')
  theme.majorFont = attr(child(child(fontScheme, 'majorFont'), 'latin'), 'typeface')
  theme.minorFont = attr(child(child(fontScheme, 'minorFont'), 'latin'), 'typeface')
  return theme
}

const THEME_COLOR_ALIASES: Record<string, string> = {
  text1: 'dk1',
  background1: 'lt1',
  text2: 'dk2',
  background2: 'lt2',
  hyperlink: 'hlink',
  followedHyperlink: 'folHlink',
}

function applyTintShade(hex: string, tint: string | undefined, shade: string | undefined): string {
  const m = /^([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  let [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16))
  // themeTint/themeShade are hex bytes: 00 = full effect, FF = none.
  if (tint !== undefined) {
    const t = 1 - parseInt(tint, 16) / 255
    if (Number.isFinite(t)) {
      r += (255 - r) * t
      g += (255 - g) * t
      b += (255 - b) * t
    }
  }
  if (shade !== undefined) {
    const s = parseInt(shade, 16) / 255
    if (Number.isFinite(s)) {
      r *= s
      g *= s
      b *= s
    }
  }
  return [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')
}

/** Colour from a w:color element (direct hex, or theme reference). */
function colorOf(colorEl: XmlNode | undefined, theme: ThemeColors): RGB | undefined {
  if (!colorEl) return undefined
  const val = attr(colorEl, 'val')
  if (val && val.toLowerCase() !== 'auto') return hexColor(val)
  const themeColor = attr(colorEl, 'themeColor')
  if (themeColor) {
    const hex = theme.get(THEME_COLOR_ALIASES[themeColor] ?? themeColor)
    if (hex) return hexColor(applyTintShade(hex, attr(colorEl, 'themeTint'), attr(colorEl, 'themeShade')))
  }
  return undefined
}

/** Colour from a w:shd element (fill hex or themeFill). */
function shadingColor(shd: XmlNode | undefined, theme: ThemeColors): RGB | undefined {
  if (!shd) return undefined
  const fill = attr(shd, 'fill')
  if (fill && fill.toLowerCase() !== 'auto') return hexColor(fill)
  const themeFill = attr(shd, 'themeFill')
  if (themeFill) {
    const hex = theme.get(THEME_COLOR_ALIASES[themeFill] ?? themeFill)
    if (hex) return hexColor(applyTintShade(hex, attr(shd, 'themeFillTint'), attr(shd, 'themeFillShade')))
  }
  return undefined
}

const HIGHLIGHT_COLORS: Record<string, string> = {
  black: '000000', blue: '0000FF', cyan: '00FFFF', green: '00FF00', magenta: 'FF00FF',
  red: 'FF0000', yellow: 'FFFF00', white: 'FFFFFF', darkBlue: '000080', darkCyan: '008080',
  darkGray: '808080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000',
  darkYellow: '808000', lightGray: 'C0C0C0',
}

const MONO_FONTS = /courier|consolas|menlo|monaco|mono|typewriter/i
const SERIF_FONTS =
  /times|georgia|garamond|serif|book antiqua|palatino|cambria|century|baskerville|didot|playfair/i

type RunProps = {
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: RGB
  vanish?: boolean
  mono?: boolean
  serif?: boolean
  vertAlign?: string
  highlight?: RGB
  caps?: boolean
  smallCaps?: boolean
}

type TabStop = { pos: number; val: string; leader?: string }

type ParaProps = {
  jc?: string
  indLeft?: number
  indRight?: number
  firstLine?: number
  hanging?: number
  spaceBefore?: number
  spaceAfter?: number
  keepNext?: boolean
  keepLines?: boolean
  pageBreakBefore?: boolean
  outline?: number
  numId?: string
  ilvl?: number
  spacing?: LineSpacing
  tabs?: TabStop[]
  contextualSpacing?: boolean
  shading?: RGB
  borderBottom?: boolean
}

export type BorderSpec = { style: string; width: number; color?: RGB; space?: number }
export type BorderSet = Partial<Record<'top' | 'left' | 'bottom' | 'right' | 'insideH' | 'insideV', BorderSpec>>

type TableProps = {
  borders?: BorderSet
  cellMargins?: Partial<Record<'top' | 'left' | 'bottom' | 'right', number>>
  jc?: string
  indent?: number
  shading?: RGB
  vAlign?: string
  look?: Record<string, boolean>
}

type ConditionalTableProps = {
  run: RunProps
  para: ParaProps
  tcShading?: RGB
  tcBorders?: BorderSet
  vAlign?: string
}

type StyleInfo = {
  name: string
  type?: string
  isDefault?: boolean
  basedOn?: string
  run: RunProps
  para: ParaProps
  tbl?: TableProps
  conditional?: Map<string, ConditionalTableProps>
}

function parseRunProps(rPr: XmlNode | undefined, theme: Theme): RunProps {
  const out: RunProps = {}
  if (!rPr) return out
  const sz = Number(attr(child(rPr, 'sz'), 'val'))
  if (Number.isFinite(sz) && sz > 0) out.size = sz / 2
  // Toggle properties: presence with val="false" is an explicit off
  // and must win over an inherited on.
  const toggle = (name: string, key: 'bold' | 'italic' | 'strike' | 'vanish') => {
    const el = child(rPr, name)
    if (el) out[key] = isOn(el)
  }
  toggle('b', 'bold')
  toggle('i', 'italic')
  toggle('strike', 'strike')
  toggle('vanish', 'vanish')
  const u = child(rPr, 'u')
  if (u) out.underline = (attr(u, 'val') ?? 'single') !== 'none'
  const color = colorOf(child(rPr, 'color'), theme.colors)
  if (color) out.color = color
  const vertAlign = attr(child(rPr, 'vertAlign'), 'val')
  if (vertAlign) out.vertAlign = vertAlign
  const highlight = attr(child(rPr, 'highlight'), 'val')
  if (highlight && highlight !== 'none') out.highlight = hexColor(HIGHLIGHT_COLORS[highlight])
  if (!out.highlight) out.highlight = shadingColor(child(rPr, 'shd'), theme.colors)
  const caps = child(rPr, 'caps')
  if (caps) out.caps = isOn(caps)
  const smallCaps = child(rPr, 'smallCaps')
  if (smallCaps) out.smallCaps = isOn(smallCaps)
  const fonts = child(rPr, 'rFonts')
  // asciiTheme/hAnsiTheme reference the theme font scheme
  // (majorHAnsi = headings font, minorHAnsi = body font).
  const themeFont = attr(fonts, 'asciiTheme') ?? attr(fonts, 'hAnsiTheme')
  const fontName =
    attr(fonts, 'ascii') ??
    attr(fonts, 'hAnsi') ??
    (themeFont?.startsWith('major') ? theme.majorFont : themeFont ? theme.minorFont : undefined)
  if (fontName) {
    if (MONO_FONTS.test(fontName)) out.mono = true
    else if (SERIF_FONTS.test(fontName)) out.serif = true
    else { out.mono = false; out.serif = false }
  }
  return out
}

function parseParaProps(pPr: XmlNode | undefined, theme?: Theme): ParaProps {
  const out: ParaProps = {}
  if (!pPr) return out
  const jc = attr(child(pPr, 'jc'), 'val')
  if (jc) out.jc = jc
  const ind = child(pPr, 'ind')
  const twips = (v: string | undefined) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) / 20 : undefined)
  // Only assign defined values: spreading undefined keys would erase
  // inherited style properties (a pPr carrying only pStyle is the
  // common real-world shape).
  const assign = <K extends keyof ParaProps>(key: K, value: ParaProps[K] | undefined) => {
    if (value !== undefined) out[key] = value
  }
  assign('indLeft', twips(attr(ind, 'left') ?? attr(ind, 'start')))
  assign('indRight', twips(attr(ind, 'right') ?? attr(ind, 'end')))
  assign('firstLine', twips(attr(ind, 'firstLine')))
  assign('hanging', twips(attr(ind, 'hanging')))
  const spacing = child(pPr, 'spacing')
  assign('spaceBefore', twips(attr(spacing, 'before')))
  assign('spaceAfter', twips(attr(spacing, 'after')))
  // Line spacing: line is in 240ths of a line for lineRule=auto, in
  // twentieths of a point for exact/atLeast.
  const lineRaw = attr(spacing, 'line')
  if (lineRaw !== undefined && Number.isFinite(Number(lineRaw))) {
    const lineRule = attr(spacing, 'lineRule') ?? 'auto'
    const line = Number(lineRaw)
    if (lineRule === 'exact') out.spacing = { exact: line / 20 }
    else if (lineRule === 'atLeast') out.spacing = { atLeast: line / 20 }
    else if (line > 0) out.spacing = { factor: line / 240 }
  }
  const tabs = childrenOf(child(pPr, 'tabs'), 'tab')
    .map((t) => ({ pos: (Number(attr(t, 'pos')) || 0) / 20, val: attr(t, 'val') ?? 'left', leader: attr(t, 'leader') }))
    .filter((t) => t.pos > 0)
  if (tabs.length) out.tabs = tabs
  const keepLines = child(pPr, 'keepLines')
  if (keepLines) out.keepLines = isOn(keepLines)
  const contextual = child(pPr, 'contextualSpacing')
  if (contextual) out.contextualSpacing = isOn(contextual)
  if (theme) out.shading = shadingColor(child(pPr, 'shd'), theme.colors)
  const pBdr = child(pPr, 'pBdr')
  if (pBdr && child(pBdr, 'bottom') && attr(child(pBdr, 'bottom'), 'val') !== 'none') out.borderBottom = true
  const keepNext = child(pPr, 'keepNext')
  if (keepNext) out.keepNext = isOn(keepNext)
  const pageBreakBefore = child(pPr, 'pageBreakBefore')
  if (pageBreakBefore) out.pageBreakBefore = isOn(pageBreakBefore)
  const outlineRaw = attr(child(pPr, 'outlineLvl'), 'val')
  if (outlineRaw !== undefined) out.outline = Number(outlineRaw)
  const numPr = child(pPr, 'numPr')
  const numId = attr(child(numPr, 'numId'), 'val')
  if (numId !== undefined) out.numId = numId
  const ilvlRaw = attr(child(numPr, 'ilvl'), 'val')
  if (ilvlRaw !== undefined) out.ilvl = Number(ilvlRaw)
  return out
}


function parseBorder(el: XmlNode | undefined, theme: Theme): BorderSpec | undefined {
  if (!el) return undefined
  const style = attr(el, 'val') ?? 'single'
  if (style === 'none' || style === 'nil') return { style: 'none', width: 0 }
  const sz = Number(attr(el, 'sz') ?? '4') // eighths of a point
  const colorHex = attr(el, 'color')
  let color = colorHex && colorHex.toLowerCase() !== 'auto' ? hexColor(colorHex) : undefined
  if (!color) {
    const themeColor = attr(el, 'themeColor')
    if (themeColor) {
      const hex = theme.colors.get(THEME_COLOR_ALIASES[themeColor] ?? themeColor)
      if (hex) color = hexColor(applyTintShade(hex, attr(el, 'themeTint'), attr(el, 'themeShade')))
    }
  }
  return { style, width: Math.max(0.25, (Number.isFinite(sz) ? sz : 4) / 8), color, space: Number(attr(el, 'space') ?? '0') || 0 }
}

function parseBorders(el: XmlNode | undefined, theme: Theme): BorderSet | undefined {
  if (!el) return undefined
  const out: BorderSet = {}
  for (const edge of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'] as const) {
    const spec = parseBorder(child(el, edge), theme)
    if (spec) out[edge] = spec
  }
  return Object.keys(out).length ? out : undefined
}

function parseCellMargins(el: XmlNode | undefined): TableProps['cellMargins'] {
  if (!el) return undefined
  const out: NonNullable<TableProps['cellMargins']> = {}
  for (const edge of ['top', 'left', 'bottom', 'right'] as const) {
    const mar = child(el, edge)
    const w = Number(attr(mar, 'w'))
    if (mar && Number.isFinite(w) && (attr(mar, 'type') ?? 'dxa') === 'dxa') out[edge] = w / 20
  }
  return Object.keys(out).length ? out : undefined
}

function parseTableProps(tblPr: XmlNode | undefined, theme: Theme): TableProps {
  const out: TableProps = {}
  if (!tblPr) return out
  out.borders = parseBorders(child(tblPr, 'tblBorders'), theme)
  out.cellMargins = parseCellMargins(child(tblPr, 'tblCellMar'))
  out.jc = attr(child(tblPr, 'jc'), 'val')
  const ind = Number(attr(child(tblPr, 'tblInd'), 'w'))
  if (Number.isFinite(ind)) out.indent = ind / 20
  out.shading = shadingColor(child(tblPr, 'shd'), theme.colors)
  const look = child(tblPr, 'tblLook')
  if (look) {
    out.look = {}
    for (const key of ['firstRow', 'lastRow', 'firstColumn', 'lastColumn', 'noHBand', 'noVBand']) {
      const v = attr(look, key)
      if (v !== undefined) out.look[key] = v === '1' || v === 'true'
    }
    // Legacy bitmask in w:val: 0x20 firstRow, 0x40 lastRow, 0x80
    // firstColumn, 0x100 lastColumn, 0x200 noHBand, 0x400 noVBand.
    const bits = parseInt(attr(look, 'val') ?? '', 16)
    if (Number.isFinite(bits) && bits > 0) {
      const map: [number, string][] = [[0x20,'firstRow'],[0x40,'lastRow'],[0x80,'firstColumn'],[0x100,'lastColumn'],[0x200,'noHBand'],[0x400,'noVBand']]
      for (const [bit, key] of map) if (out.look[key] === undefined) out.look[key] = !!(bits & bit)
    }
  }
  return out
}

type StyleBook = {
  styles: Map<string, StyleInfo>
  /** docDefaults run/paragraph properties (the bottom of the chain). */
  defaultRun: RunProps
  defaultPara: ParaProps
  defaultParaStyleId?: string
  defaultCharStyleId?: string
  defaultTableStyleId?: string
}

function parseStyles(xml: XmlNode | null, theme: Theme): StyleBook {
  const styles = new Map<string, StyleInfo>()
  const book: StyleBook = { styles, defaultRun: { size: 11 }, defaultPara: {} }
  if (!xml) return book

  const rPrDefault = descendant(xml, 'rPrDefault')
  book.defaultRun = { size: 11, ...parseRunProps(child(rPrDefault, 'rPr'), theme) }
  const pPrDefault = descendant(xml, 'pPrDefault')
  book.defaultPara = parseParaProps(child(pPrDefault, 'pPr'), theme)

  const root = child(xml, 'styles') ?? xml
  for (const st of childrenOf(root, 'style')) {
    const type = attr(st, 'type')
    if (type && type !== 'paragraph' && type !== 'character' && type !== 'table') continue
    const id = attr(st, 'styleId')
    if (!id) continue
    const isDefault = ['1', 'true'].includes(attr(st, 'default') ?? '')
    if (isDefault && type === 'paragraph') book.defaultParaStyleId = id
    if (isDefault && type === 'character') book.defaultCharStyleId = id
    if (isDefault && type === 'table') book.defaultTableStyleId = id
    const info: StyleInfo = {
      name: attr(child(st, 'name'), 'val') ?? id,
      type,
      isDefault,
      basedOn: attr(child(st, 'basedOn'), 'val'),
      run: parseRunProps(child(st, 'rPr'), theme),
      para: parseParaProps(child(st, 'pPr'), theme),
    }
    if (type === 'table') {
      info.tbl = parseTableProps(child(st, 'tblPr'), theme)
      const tcPr = child(st, 'tcPr')
      if (tcPr) {
        info.tbl.shading = info.tbl.shading ?? shadingColor(child(tcPr, 'shd'), theme.colors)
        info.tbl.borders = info.tbl.borders ?? parseBorders(child(tcPr, 'tcBorders'), theme)
        info.tbl.vAlign = attr(child(tcPr, 'vAlign'), 'val')
        info.tbl.cellMargins = info.tbl.cellMargins ?? parseCellMargins(child(tcPr, 'tcMar'))
      }
      info.conditional = new Map()
      for (const cond of childrenOf(st, 'tblStylePr')) {
        const condType = attr(cond, 'type')
        if (!condType) continue
        const condTcPr = child(cond, 'tcPr')
        info.conditional.set(condType, {
          run: parseRunProps(child(cond, 'rPr'), theme),
          para: parseParaProps(child(cond, 'pPr'), theme),
          tcShading: shadingColor(child(condTcPr, 'shd'), theme.colors),
          tcBorders: parseBorders(child(condTcPr, 'tcBorders'), theme),
          vAlign: attr(child(condTcPr, 'vAlign'), 'val'),
        })
      }
    }
    styles.set(id, info)
  }
  return book
}

/** Resolves a table style's basedOn chain (parent first). */
function resolveTableStyle(
  id: string,
  styles: Map<string, StyleInfo>,
  depth = 0,
): { tbl: TableProps; run: RunProps; para: ParaProps; conditional: Map<string, ConditionalTableProps> } {
  const empty = { tbl: {}, run: {}, para: {}, conditional: new Map<string, ConditionalTableProps>() }
  if (!id || depth > 12) return empty
  const st = styles.get(id)
  if (!st) return empty
  const parent = resolveTableStyle(st.basedOn ?? '', styles, depth + 1)
  const conditional = new Map(parent.conditional)
  for (const [k, v] of st.conditional ?? []) {
    const prev = conditional.get(k)
    conditional.set(k, prev ? { ...prev, ...v, run: { ...prev.run, ...v.run }, para: { ...prev.para, ...v.para } } : v)
  }
  return {
    tbl: {
      ...parent.tbl,
      ...st.tbl,
      borders: { ...parent.tbl.borders, ...st.tbl?.borders },
      cellMargins: { ...parent.tbl.cellMargins, ...st.tbl?.cellMargins },
      look: { ...parent.tbl.look, ...st.tbl?.look },
    },
    run: { ...parent.run, ...st.run },
    para: { ...parent.para, ...st.para },
    conditional,
  }
}

/**
 * Resolves a style's basedOn chain into merged properties, parent
 * first. Real Word documents carry almost all formatting in styles —
 * the chain is where heading size/colour, Quote italics, character
 * styles (Hyperlink/Strong/Emphasis) and style alignment/spacing live.
 */
function resolveStyleChain(
  id: string,
  styles: Map<string, StyleInfo>,
  depth = 0,
): { run: RunProps; para: ParaProps; name: string } {
  if (!id || depth > 12) return { run: {}, para: {}, name: '' }
  const st = styles.get(id)
  if (!st) return { run: {}, para: {}, name: id }
  const parent = resolveStyleChain(st.basedOn ?? '', styles, depth + 1)
  return {
    run: { ...parent.run, ...st.run },
    para: { ...parent.para, ...st.para },
    name: st.name,
  }
}

function headingLevelOf(
  styleId: string,
  resolved: { para: ParaProps; name: string },
  styles: Map<string, StyleInfo>,
): number {
  const outline = resolved.para.outline
  if (outline !== undefined && outline >= 0 && outline < 9) return outline + 1
  // Walk the chain: a custom style based on Heading 1 is a heading.
  let id = styleId
  for (let depth = 0; id && depth <= 12; depth++) {
    const st = styles.get(id)
    const name = st?.name ?? id
    const m = /^heading\s*(\d+)$/i.exec(name)
    if (m) return Math.min(6, Number(m[1]))
    if (/^title$/i.test(name)) return 1
    if (/^subtitle$/i.test(name)) return 2
    if (!st) break
    id = st.basedOn ?? ''
  }
  return 0
}

type NumberingLevel = {
  fmt: string
  start: number
  lvlText: string
  lvlRestart?: number
  isLegal?: boolean
  indentLeft?: number
  hanging?: number
  run: RunProps
}

export type ListMarker = { text: string; indentLeft?: number; hanging?: number; run: RunProps; ordered: boolean }

function formatCounter(n: number, fmt: string): string {
  const roman = (v: number, upper: boolean): string => {
    if (v <= 0 || v > 4999) return String(v)
    const table: [number, string][] = [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]
    let out = ''
    let rest = v
    for (const [value, glyph] of table) while (rest >= value) { out += glyph; rest -= value }
    return upper ? out : out.toLowerCase()
  }
  const letter = (v: number, upper: boolean): string => {
    if (v <= 0) return String(v)
    let out = ''
    let rest = v
    while (rest > 0) {
      rest--
      out = String.fromCharCode(65 + (rest % 26)) + out
      rest = Math.floor(rest / 26)
    }
    return upper ? out : out.toLowerCase()
  }
  switch (fmt) {
    case 'upperRoman': return roman(n, true)
    case 'lowerRoman': return roman(n, false)
    case 'upperLetter': return letter(n, true)
    case 'lowerLetter': return letter(n, false)
    case 'decimalZero': return String(n).padStart(2, '0')
    case 'ordinal': {
      const mod100 = n % 100
      const suffix = mod100 >= 11 && mod100 <= 13 ? 'th' : ['th','st','nd','rd'][Math.min(4, n % 10)] ?? 'th'
      return `${n}${suffix}`
    }
    case 'cardinalText': {
      const words = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty']
      return words[n] ?? String(n)
    }
    case 'chicago': return ['*', '†', '‡', '§'][((n - 1) % 4 + 4) % 4]
    case 'bullet': return '•'
    case 'none': return ''
    default:
      // decimal and the long tail (chineseCounting, japaneseCounting,
      // hebrew1, thaiLetters, …): decimal digits are the honest
      // fallback in a WinAnsi font.
      return String(n)
  }
}

/**
 * Numbering definitions with format/start/restart/lvlText, lvlOverride
 * restarts, and numStyleLink (numbering defined through a paragraph
 * style). Unknown numIds get a bullet, never an invented "1.".
 */
function createNumbering(xml: XmlNode | null, book: StyleBook, theme: Theme) {
  type Abstract = { levels: Map<number, NumberingLevel>; numStyleLink?: string; styleLink?: string }
  const abstracts = new Map<string, Abstract>()
  const nums = new Map<string, { abstractId: string; overrides: Map<number, { start?: number; level?: NumberingLevel }> }>()
  const parseLevel = (lvl: XmlNode): NumberingLevel => {
    const ind = child(child(lvl, 'pPr'), 'ind')
    const tw = (v: string | undefined) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) / 20 : undefined)
    let lvlText = attr(child(lvl, 'lvlText'), 'val') ?? ''
    // Symbol/Wingdings bullets arrive as private-use code points.
    lvlText = lvlText.replace(/[\uF000-\uF0FF]/g, '•')
    return {
      fmt: attr(child(lvl, 'numFmt'), 'val') ?? 'decimal',
      start: Number(attr(child(lvl, 'start'), 'val') ?? '1') || 1,
      lvlText,
      lvlRestart: attr(child(lvl, 'lvlRestart'), 'val') !== undefined
        ? Number(attr(child(lvl, 'lvlRestart'), 'val'))
        : undefined,
      isLegal: !!child(lvl, 'isLgl'),
      indentLeft: tw(attr(ind, 'left')),
      hanging: tw(attr(ind, 'hanging')),
      run: parseRunProps(child(lvl, 'rPr'), theme),
    }
  }
  if (xml) {
    const root = child(xml, 'numbering') ?? xml
    for (const abs of childrenOf(root, 'abstractNum')) {
      const id = attr(abs, 'abstractNumId')
      if (id === undefined) continue
      const levels = new Map<number, NumberingLevel>()
      for (const lvl of childrenOf(abs, 'lvl')) levels.set(Number(attr(lvl, 'ilvl') ?? '0') || 0, parseLevel(lvl))
      abstracts.set(id, {
        levels,
        numStyleLink: attr(child(abs, 'numStyleLink'), 'val'),
        styleLink: attr(child(abs, 'styleLink'), 'val'),
      })
    }
    for (const num of childrenOf(root, 'num')) {
      const id = attr(num, 'numId')
      const absId = attr(child(num, 'abstractNumId'), 'val')
      if (id === undefined || absId === undefined) continue
      const overrides = new Map<number, { start?: number; level?: NumberingLevel }>()
      for (const override of childrenOf(num, 'lvlOverride')) {
        const ilvl = Number(attr(override, 'ilvl') ?? '0') || 0
        const startOverride = attr(child(override, 'startOverride'), 'val')
        const lvl = child(override, 'lvl')
        overrides.set(ilvl, {
          start: startOverride !== undefined ? Number(startOverride) : undefined,
          level: lvl ? parseLevel(lvl) : undefined,
        })
      }
      nums.set(id, { abstractId: absId, overrides })
    }
  }

  const resolveAbstract = (numId: string, depth = 0): Abstract | undefined => {
    const num = nums.get(numId)
    if (!num || depth > 6) return undefined
    const abs = abstracts.get(num.abstractId)
    if (!abs) return undefined
    const linkName = abs.numStyleLink ?? abs.styleLink
    if (linkName) {
      // The real definition hangs off a paragraph style's numPr.
      const style = [...book.styles.values()].find((st) => st.name === linkName)
        ?? book.styles.get(linkName)
      const linkedNumId = style?.para.numId
      if (linkedNumId && linkedNumId !== numId) {
        const linked = resolveAbstract(linkedNumId, depth + 1)
        if (linked) return linked
      }
    }
    return abs
  }

  const counters = new Map<string, number>()
  let unknownNumIds = 0
  const marker = (numId: string, ilvl: number): ListMarker => {
    const abs = resolveAbstract(numId)
    const num = nums.get(numId)
    if (!abs || !num) {
      unknownNumIds++
      return { text: '•', run: {}, ordered: false }
    }
    const levelOf = (lvl: number): NumberingLevel | undefined =>
      num.overrides.get(lvl)?.level ?? abs.levels.get(lvl)
    const level = levelOf(ilvl)
    if (!level) return { text: '•', run: {}, ordered: false }
    if (level.fmt === 'none') return { text: '', indentLeft: level.indentLeft, hanging: level.hanging, run: level.run, ordered: false }
    if (level.fmt === 'bullet') {
      return {
        text: level.lvlText || '•',
        indentLeft: level.indentLeft,
        hanging: level.hanging,
        run: level.run,
        ordered: false,
      }
    }
    // Restart deeper levels when this level advances, unless a level
    // says otherwise (lvlRestart: 0 = never, k = after level k-1).
    for (const key of [...counters.keys()]) {
      const [nid, lvlRaw] = key.split(':')
      const lvl = Number(lvlRaw)
      if (nid !== numId || lvl <= ilvl) continue
      const restart = levelOf(lvl)?.lvlRestart
      if (restart === 0) continue
      if (restart !== undefined && ilvl >= restart) continue
      counters.delete(key)
    }
    const key = `${numId}:${ilvl}`
    const startOverride = num.overrides.get(ilvl)?.start
    const current = counters.has(key)
      ? counters.get(key)! + 1
      : (startOverride ?? level.start)
    counters.set(key, current)
    const counterAt = (lvl: number): number => {
      const existing = counters.get(`${numId}:${lvl}`)
      if (existing !== undefined) return existing
      const lvlDef = levelOf(lvl)
      const start = num.overrides.get(lvl)?.start ?? lvlDef?.start ?? 1
      counters.set(`${numId}:${lvl}`, start)
      return start
    }
    let text: string
    if (level.lvlText) {
      text = level.lvlText.replace(/%(\d)/g, (_m, digit: string) => {
        const lvl = Number(digit) - 1
        const fmt = level.isLegal ? 'decimal' : (levelOf(lvl)?.fmt ?? 'decimal')
        return formatCounter(counterAt(lvl), fmt)
      })
    } else {
      text = `${formatCounter(current, level.fmt)}.`
    }
    return { text, indentLeft: level.indentLeft, hanging: level.hanging, run: level.run, ordered: true }
  }
  return { marker, unknownCount: () => unknownNumIds }
}

type ImageItem = {
  kind: 'image'
  rid: string
  w: number
  h: number
  floating?: boolean
  crop?: { l: number; t: number; r: number; b: number }
  rotDeg?: number
  flipH?: boolean
  flipV?: boolean
  opacity?: number
  alt?: string
  /** wp:anchor placement, when absolutely positioned (wrapNone etc.). */
  anchorPos?: { x: number; y: number; relativeH: string; relativeV: string; behind: boolean }
  wrap?: string
}

type InlineItem =
  | { kind: 'run'; run: Run }
  | { kind: 'break'; page: boolean }
  | { kind: 'columnBreak' }
  | ImageItem
  | { kind: 'footnoteRef'; id: string; endnote: boolean }
  | { kind: 'bookmark'; name: string }

type InlineContext = {
  book: StyleBook
  theme: Theme
  rels: Map<string, Rel>
  /** Count of hidden/deleted items kept out of the PDF, for the result note. */
  excluded: { count: number }
  /** Dropped-content disclosure (unsupported images, text boxes, …). */
  dropped: {
    images: number
    imageFormats: Set<string>
    floating: number
    textBoxes: number
    objects: number
    imageEffects: number
  }
  hyperlinkStack: { uri?: string; anchor?: string }[]
  /** Field values for header/footer rendering (PAGE, NUMPAGES, …). */
  fieldValues?: Map<string, string>
  fieldState?: { instr: string; inResult: boolean; replaced: boolean }
  depth: number
}

function runFromProps(text: string, props: RunProps, baseSize: number, ctx?: InlineContext): Run {
  const vert = props.vertAlign
  let size = (props.size ?? baseSize) * (vert === 'superscript' || vert === 'subscript' ? 0.65 : 1)
  let outText = text
  if (props.caps) outText = outText.toUpperCase()
  else if (props.smallCaps) {
    outText = outText.toUpperCase()
    size *= 0.82
  }
  const link = ctx?.hyperlinkStack[ctx.hyperlinkStack.length - 1]
  return {
    text: outText,
    bold: props.bold,
    italic: props.italic,
    underline: props.underline,
    strike: props.strike,
    size,
    color: props.color,
    mono: props.mono,
    serif: props.serif,
    highlight: props.highlight,
    link: link?.uri,
    anchor: link?.anchor,
    dy: vert === 'superscript' ? size * 0.45 : vert === 'subscript' ? -size * 0.25 : undefined,
  }
}

const FIELD_RE = /\b(PAGE|NUMPAGES|SECTIONPAGES|DATE|TIME|FILENAME|TITLE|AUTHOR)\b/i

/**
 * Collects inline content. Formatting resolves as Word does:
 * docDefaults → paragraph style chain (in `base`) → character style
 * chain → direct run properties, with explicit val="false" winning.
 * Hyperlink targets, footnote references, bookmarks and fields are
 * carried through for link annotations / notes / headers.
 */
function collectInlines(node: XmlNode, base: RunProps, out: InlineItem[], ctx: InlineContext) {
  if (ctx.depth > 60) return
  ctx.depth++
  try {
    for (const c of node.children) {
      const name = localName(c.name)
      if (name === 'r') {
        const rPr = child(c, 'rPr')
        const direct = parseRunProps(rPr, ctx.theme)
        const rStyleId = attr(child(rPr, 'rStyle'), 'val') ?? ''
        const charProps = rStyleId ? resolveStyleChain(rStyleId, ctx.book.styles).run : {}
        const props: RunProps = { ...base, ...charProps, ...direct }
        // Inside w:hyperlink with no colour/underline of its own, Word
        // applies the Hyperlink character style implicitly.
        if (ctx.hyperlinkStack.length > 0 && props.color === undefined && props.underline === undefined) {
          const linkStyle = [...ctx.book.styles.entries()].find(([, st]) => /^hyperlink$/i.test(st.name))
          const linkProps = linkStyle ? resolveStyleChain(linkStyle[0], ctx.book.styles).run : {}
          props.color = linkProps.color ?? hexColor('0563C1')
          props.underline = linkProps.underline ?? true
          if (props.italic === undefined) props.italic = linkProps.italic
        }
        // Hidden text (w:vanish) must not print, at any layer of the
        // chain; an explicit val="false" un-hides (handled by the merge).
        if (props.vanish) {
          if (c.children.some((rc) => localName(rc.name) !== 'rPr')) ctx.excluded.count++
          continue
        }
        const baseSize = props.size ?? 11
        for (const rc of c.children) {
          const rn = localName(rc.name)
          if (rn === 't' || rn === 'delText') {
            if (rn === 'delText') continue
            const text = textOf(rc)
            if (!text) continue
            // Field result replacement (PAGE/NUMPAGES in headers):
            // the cached result is stale by construction.
            if (ctx.fieldState?.inResult && ctx.fieldValues) {
              if (ctx.fieldState.replaced) continue
              const fieldName = FIELD_RE.exec(ctx.fieldState.instr)?.[1]?.toUpperCase()
              const value = fieldName ? ctx.fieldValues.get(fieldName) : undefined
              if (value !== undefined) {
                out.push({ kind: 'run', run: runFromProps(value, props, baseSize, ctx) })
                ctx.fieldState.replaced = true
                continue
              }
            }
            out.push({ kind: 'run', run: runFromProps(text, props, baseSize, ctx) })
          } else if (rn === 'tab' || rn === 'ptab') {
            out.push({ kind: 'run', run: runFromProps('\t', props, baseSize, ctx) })
          } else if (rn === 'br') {
            const type = attr(rc, 'type')
            if (type === 'column') out.push({ kind: 'columnBreak' })
            else out.push({ kind: 'break', page: type === 'page' })
          } else if (rn === 'cr' || rn === 'lastRenderedPageBreak') {
            if (rn === 'cr') out.push({ kind: 'run', run: runFromProps('\n', props, baseSize, ctx) })
          } else if (rn === 'noBreakHyphen') {
            out.push({ kind: 'run', run: runFromProps('-', props, baseSize, ctx) })
          } else if (rn === 'softHyphen') {
            // Only visible at a line break; our wrapper does not break there.
          } else if (rn === 'sym') {
            const code = parseInt(attr(rc, 'char') ?? '', 16)
            if (Number.isFinite(code)) {
              // Symbol-font private-use glyphs map to a bullet.
              const ch = code >= 0xf000 && code <= 0xf0ff ? '•' : String.fromCharCode(code)
              out.push({ kind: 'run', run: runFromProps(ch, props, baseSize, ctx) })
            }
          } else if (rn === 'footnoteReference' || rn === 'endnoteReference') {
            const id = attr(rc, 'id')
            if (id !== undefined) {
              out.push({ kind: 'footnoteRef', id, endnote: rn === 'endnoteReference' })
              const markerProps = { ...props, vertAlign: 'superscript' }
              out.push({ kind: 'run', run: runFromProps('*', markerProps, baseSize, ctx) })
            }
          } else if (rn === 'commentReference') {
            // Comments are excluded by design (privacy) and counted
            // from the comments part.
          } else if (rn === 'fldChar') {
            const fldType = attr(rc, 'fldCharType')
            if (fldType === 'begin') ctx.fieldState = { instr: '', inResult: false, replaced: false }
            else if (fldType === 'separate' && ctx.fieldState) ctx.fieldState.inResult = true
            else if (fldType === 'end') ctx.fieldState = undefined
          } else if (rn === 'instrText') {
            if (ctx.fieldState) ctx.fieldState.instr += textOf(rc)
            const hyperlink = /HYPERLINK\s+"([^"]+)"/i.exec(textOf(rc))
            if (hyperlink && ctx.fieldState) ctx.fieldState.instr += ` LINK:${hyperlink[1]}`
          } else if (rn === 'drawing' || rn === 'pict') {
            collectDrawing(rc, props, out, ctx)
          } else if (rn === 'object') {
            // Embedded OLE object: keep any fallback picture, else count.
            const before = out.length
            for (const drawing of descendants(rc, 'drawing')) collectDrawing(drawing, props, out, ctx)
            for (const pict of descendants(rc, 'pict')) collectDrawing(pict, props, out, ctx)
            if (out.length === before) ctx.dropped.objects++
          } else if (rn === 'AlternateContent') {
            const choice = child(rc, 'Choice')
            const fallback = child(rc, 'Fallback')
            const choiceRenderable =
              choice &&
              (descendants(choice, 'blip').length > 0 ||
                descendants(choice, 'txbxContent').length > 0 ||
                descendants(choice, 't').length > 0)
            const branch = choiceRenderable ? choice : (fallback ?? choice)
            if (branch) {
              for (const drawing of descendants(branch, 'drawing')) collectDrawing(drawing, props, out, ctx)
              for (const pict of descendants(branch, 'pict')) collectDrawing(pict, props, out, ctx)
            }
          }
        }
      } else if (name === 'hyperlink') {
        const rid = attrRelId(c)
        const rel = rid ? ctx.rels.get(rid) : undefined
        ctx.hyperlinkStack.push({
          uri: rel?.external ? rel.target : rel && /^https?:/i.test(rel.target) ? rel.target : undefined,
          anchor: attr(c, 'anchor'),
        })
        collectInlines(c, base, out, ctx)
        ctx.hyperlinkStack.pop()
      } else if (name === 'fldSimple') {
        const instr = attr(c, 'instr') ?? ''
        const hyperlink = /HYPERLINK\s+"([^"]+)"/i.exec(instr)
        const fieldName = FIELD_RE.exec(instr)?.[1]?.toUpperCase()
        const value = fieldName ? ctx.fieldValues?.get(fieldName) : undefined
        if (value !== undefined) {
          out.push({ kind: 'run', run: runFromProps(value, base, base.size ?? 11, ctx) })
        } else {
          if (hyperlink) ctx.hyperlinkStack.push({ uri: hyperlink[1] })
          collectInlines(c, base, out, ctx)
          if (hyperlink) ctx.hyperlinkStack.pop()
        }
      } else if (
        name === 'ins' ||
        name === 'smartTag' ||
        name === 'customXml' ||
        name === 'moveTo' ||
        name === 'bdo' ||
        name === 'dir'
      ) {
        collectInlines(c, base, out, ctx)
      } else if (name === 'sdt') {
        const content = child(c, 'sdtContent')
        if (content) collectInlines(content, base, out, ctx)
      } else if (name === 'bookmarkStart') {
        const bookmarkName = attr(c, 'name')
        if (bookmarkName && !bookmarkName.startsWith('_')) out.push({ kind: 'bookmark', name: bookmarkName })
      } else if (name === 'AlternateContent') {
        const choice = child(c, 'Choice')
        const fallback = child(c, 'Fallback')
        const choiceRenderable =
          choice &&
          (descendants(choice, 'blip').length > 0 ||
            descendants(choice, 'txbxContent').length > 0 ||
            descendants(choice, 't').length > 0)
        const branch = choiceRenderable ? choice : (fallback ?? choice)
        if (branch) collectInlines(branch, base, out, ctx)
      } else if (name === 'del' || name === 'moveFrom') {
        // Tracked deletions / move sources are not document content and
        // must never render as visible text (they were already skipped;
        // count them so the result note can say so).
        ctx.excluded.count++
      }
      // Comment range markers / references carry no run text, and the
      // comments part itself is never rendered, so comments cannot print.
    }
  } finally {
    ctx.depth--
  }
}

function collectDrawing(node: XmlNode, props: RunProps, out: InlineItem[], ctx: InlineContext) {
  const extent = descendant(node, 'extent')
  const w = Number(attr(extent, 'cx') ?? '0') / EMU_PER_PT
  const h = Number(attr(extent, 'cy') ?? '0') / EMU_PER_PT
  const anchor = descendant(node, 'anchor')
  const floating = !!anchor
  let anchorPos: ImageItem['anchorPos']
  let wrap: string | undefined
  if (anchor) {
    wrap = anchor.children.map((c) => localName(c.name)).find((n) => n.startsWith('wrap'))
    const posH = child(anchor, 'positionH')
    const posV = child(anchor, 'positionV')
    const offset = (pos: XmlNode | undefined) => {
      const raw = textOf(child(pos, 'posOffset')).trim()
      return raw ? Number(raw) / EMU_PER_PT : undefined
    }
    const simplePos = child(anchor, 'simplePos')
    const x = offset(posH) ?? (simplePos ? Number(attr(simplePos, 'x') ?? '0') / EMU_PER_PT : undefined)
    const y = offset(posV) ?? (simplePos ? Number(attr(simplePos, 'y') ?? '0') / EMU_PER_PT : undefined)
    if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) {
      anchorPos = {
        x,
        y,
        relativeH: attr(posH, 'relativeFrom') ?? 'column',
        relativeV: attr(posV, 'relativeFrom') ?? 'paragraph',
        behind: attr(anchor, 'behindDoc') === '1',
      }
    }
  }
  const docPr = descendant(node, 'docPr')
  const alt = attr(docPr, 'descr') ?? attr(docPr, 'title') ?? attr(docPr, 'name')
  const xfrm = descendant(node, 'xfrm')
  const rotRaw = Number(attr(xfrm, 'rot') ?? '0')
  const rotDeg = Number.isFinite(rotRaw) && rotRaw ? rotRaw / 60000 : undefined
  const flipH = attr(xfrm, 'flipH') === '1' || attr(xfrm, 'flipH') === 'true'
  const flipV = attr(xfrm, 'flipV') === '1' || attr(xfrm, 'flipV') === 'true'
  for (const blipFill of descendants(node, 'blipFill')) {
    const blip = child(blipFill, 'blip')
    const rid = attr(blip, 'embed') ?? attr(blip, 'link')
    if (!rid) continue
    const srcRect = child(blipFill, 'srcRect')
    const frac = (v: string | undefined) => Math.max(0, Math.min(0.99, (Number(v ?? '0') || 0) / 100000))
    const crop = srcRect
      ? { l: frac(attr(srcRect, 'l')), t: frac(attr(srcRect, 't')), r: frac(attr(srcRect, 'r')), b: frac(attr(srcRect, 'b')) }
      : undefined
    const alpha = descendant(blip, 'alphaModFix')
    const opacity = alpha ? Math.max(0, Math.min(1, (Number(attr(alpha, 'amt') ?? '100000') || 100000) / 100000)) : undefined
    if (blip && (descendant(blip, 'duotone') || descendant(blip, 'grayscl') || descendant(blip, 'lum'))) {
      ctx.dropped.imageEffects++
    }
    // A picture-level hyperlink (a:hlinkClick on cNvPr) makes the
    // image itself a link; the rect is recorded at draw time via run.
    out.push({
      kind: 'image', rid, w: w || 180, h: h || 120, floating,
      crop, rotDeg, flipH: flipH || undefined, flipV: flipV || undefined, opacity, alt, anchorPos, wrap,
    })
  }
  if (!descendants(node, 'blipFill').length) {
    for (const blip of descendants(node, 'blip')) {
      const rid = attr(blip, 'embed') ?? attr(blip, 'link')
      if (rid) out.push({ kind: 'image', rid, w: w || 180, h: h || 120, floating, rotDeg, alt, anchorPos, wrap })
    }
  }
  const imagedata = descendant(node, 'imagedata')
  const oldRid = imagedata ? attr(imagedata, 'id') : undefined
  if (oldRid) out.push({ kind: 'image', rid: oldRid, w: w || 180, h: h || 120, floating, alt, anchorPos, wrap })
  // Text boxes: the text is document content even though the box
  // geometry/wrap cannot be reproduced; keep the words, in flow.
  for (const txbx of descendants(node, 'txbxContent')) {
    ctx.dropped.textBoxes++
    for (const para of childrenOf(txbx, 'p')) {
      const before = out.length
      collectInlines(para, props, out, ctx)
      if (out.length > before) out.push({ kind: 'run', run: runFromProps('\n', props, props.size ?? 11, ctx) })
    }
  }
}

type SectionGeom = {
  pageW: number
  pageH: number
  marginTop: number
  marginBottom: number
  marginLeft: number
  marginRight: number
  headerMargin: number
  footerMargin: number
  gutter: number
  columns: { count: number; space: number; widths?: number[] }
  titlePg: boolean
  type: string
  headerRefs: Map<string, string>
  footerRefs: Map<string, string>
  pageNumberStart?: number
}

function parseSection(sect: XmlNode | undefined, theme: Theme): SectionGeom {
  const pgSz = child(sect, 'pgSz')
  const pgMar = child(sect, 'pgMar')
  const tw = (v: string | undefined, fallback: number) => {
    const n = v !== undefined ? Number(v) / 20 : NaN
    return Number.isFinite(n) && n >= 0 ? n : fallback
  }
  let pageW = tw(attr(pgSz, 'w'), DEFAULT_PAGE_W) || DEFAULT_PAGE_W
  let pageH = tw(attr(pgSz, 'h'), DEFAULT_PAGE_H) || DEFAULT_PAGE_H
  if (attr(pgSz, 'orient') === 'landscape' && pageW < pageH) [pageW, pageH] = [pageH, pageW]
  if (attr(pgSz, 'orient') === 'portrait' && pageW > pageH) [pageW, pageH] = [pageH, pageW]
  const cols = child(sect, 'cols')
  const colCount = Math.max(1, Math.min(6, Number(attr(cols, 'num') ?? '1') || 1))
  const colSpace = tw(attr(cols, 'space'), 36)
  let colWidths: number[] | undefined
  if (cols && attr(cols, 'equalWidth') === '0') {
    const widths = childrenOf(cols, 'col').map((c) => tw(attr(c, 'w'), 0))
    if (widths.length === colCount && widths.every((w) => w > 0)) colWidths = widths
  }
  const refs = (name: string) => {
    const map = new Map<string, string>()
    for (const ref of childrenOf(sect, name)) {
      const rid = attrRelId(ref)
      if (rid) map.set(attr(ref, 'type') ?? 'default', rid)
    }
    return map
  }
  const pgNumType = child(sect, 'pgNumType')
  const startRaw = attr(pgNumType, 'start')
  void theme
  return {
    pageW,
    pageH,
    marginTop: tw(attr(pgMar, 'top'), 72),
    marginBottom: tw(attr(pgMar, 'bottom'), 72),
    marginLeft: tw(attr(pgMar, 'left'), 72),
    marginRight: tw(attr(pgMar, 'right'), 72),
    headerMargin: tw(attr(pgMar, 'header'), 36),
    footerMargin: tw(attr(pgMar, 'footer'), 36),
    gutter: tw(attr(pgMar, 'gutter'), 0),
    columns: { count: colCount, space: colSpace, widths: colWidths },
    titlePg: !!child(sect, 'titlePg') && isOn(child(sect, 'titlePg')),
    type: attr(child(sect, 'type'), 'val') ?? 'nextPage',
    headerRefs: refs('headerReference'),
    footerRefs: refs('footerReference'),
    pageNumberStart: startRaw !== undefined && Number.isFinite(Number(startRaw)) ? Number(startRaw) : undefined,
  }
}

export async function docxToPdf(
  bytes: Uint8Array,
): Promise<{ bytes: Uint8Array; pages: number; excludedHidden: number; warnings: string[] }> {
  resetSafeTextStats()
  const zip: JSZip = await openOoxml(bytes)
  let documentPath = 'word/document.xml'
  let docXml = await readXml(zip, documentPath, { strict: true, label: 'main document' })
  if (!docXml) {
    const alt = await findOfficeDocumentPath(zip)
    if (alt) {
      documentPath = alt
      docXml = await readXml(zip, alt, { strict: true, label: 'main document' })
    }
  }
  if (!docXml) throw new Error('This .docx file is missing its main document part.')
  const body = descendant(docXml, 'body')
  if (!body) throw new Error('This .docx file has no document body.')

  const warnings: string[] = []
  const rels: Map<string, Rel> = await readRels(zip, documentPath)
  const partViaRel = async (typeSuffix: string, fallback: string, label: string) => {
    const rel = relByType(rels, typeSuffix)
    const xml = await readXml(zip, rel?.target ?? fallback)
    if (rel && !xml) warnings.push(`the ${label} part is missing; formatting may be wrong`)
    return xml
  }
  const theme = parseTheme(await partViaRel('/theme', 'word/theme/theme1.xml', 'theme'))
  const book = parseStyles(await partViaRel('/styles', 'word/styles.xml', 'styles'), theme)
  const numbering = createNumbering(await partViaRel('/numbering', 'word/numbering.xml', 'numbering'), book, theme)
  const excluded = { count: 0 }
  const dropped = {
    images: 0,
    imageFormats: new Set<string>(),
    floating: 0,
    textBoxes: 0,
    objects: 0,
    imageEffects: 0,
  }
  const inlineCtx: InlineContext = {
    book,
    theme,
    rels,
    excluded,
    dropped,
    hyperlinkStack: [],
    depth: 0,
  }
  // Comments are never printed (privacy: review comments are not
  // document content); count them so the result note discloses it.
  const commentsXml = await partViaRel('/comments', 'word/comments.xml', 'comments')
  if (commentsXml) excluded.count += descendants(commentsXml, 'comment').length

  // Footnotes/endnotes are document content and print as notes.
  const notesOf = async (suffix: string, fallback: string, element: string) => {
    const xml = await partViaRel(suffix, fallback, element)
    const map = new Map<string, XmlNode>()
    if (xml) {
      for (const note of descendants(xml, element)) {
        const id = attr(note, 'id')
        const type = attr(note, 'type')
        if (id !== undefined && type !== 'separator' && type !== 'continuationSeparator' && type !== 'continuationNotice') {
          map.set(id, note)
        }
      }
    }
    return map
  }
  const footnotes = await notesOf('/footnotes', 'word/footnotes.xml', 'footnote')
  const endnotes = await notesOf('/endnotes', 'word/endnotes.xml', 'endnote')

  const settingsXml = await partViaRel('/settings', 'word/settings.xml', 'settings')
  const evenAndOdd = !!settingsXml && !!descendant(settingsXml, 'evenAndOddHeaders')
  const coreProps = await readCoreProps(zip)

  // Sections in document order: a sectPr in paragraph properties ends
  // a section; the body-level sectPr is the final section. The first
  // sectPr describes the opening section's geometry.
  const sectionNodes: (XmlNode | undefined)[] = []
  for (const node of body.children) {
    if (localName(node.name) === 'p') {
      const sect = child(child(node, 'pPr'), 'sectPr')
      if (sect) sectionNodes.push(sect)
    }
  }
  sectionNodes.push(childrenOf(body, 'sectPr').pop())
  const sectionGeoms = sectionNodes.map((sect) => parseSection(sect, theme))
  let sectionIndex = 0
  let geom = sectionGeoms[0]
  // Header/footer references inherit from the previous section when a
  // section does not specify its own.
  for (let i = 1; i < sectionGeoms.length; i++) {
    for (const [k, v] of sectionGeoms[i - 1].headerRefs) {
      if (!sectionGeoms[i].headerRefs.has(k)) sectionGeoms[i].headerRefs.set(k, v)
    }
    for (const [k, v] of sectionGeoms[i - 1].footerRefs) {
      if (!sectionGeoms[i].footerRefs.has(k)) sectionGeoms[i].footerRefs.set(k, v)
    }
  }
  const headerFooterParts = new Map<string, XmlNode | null>()
  for (const g of sectionGeoms) {
    for (const rid of [...g.headerRefs.values(), ...g.footerRefs.values()]) {
      if (headerFooterParts.has(rid)) continue
      const rel = rels.get(rid)
      headerFooterParts.set(rid, rel ? await readXml(zip, rel.target) : null)
      if (rel && !headerFooterParts.get(rid)) warnings.push('a header/footer part is missing')
    }
  }

  const doc = await PDFDocument.create()
  const fonts: OfficeFonts = await loadOfficeFonts(doc)
  const links: LinkRect[] = []
  const destinations = new Map<string, { page: PDFPage; y: number }>()
  const outline: OutlineEntry[] = []

  type PageMeta = { page: PDFPage; geom: SectionGeom; sectionPage: number; displayNumber: number }
  const pagesMeta: PageMeta[] = []
  let page: PDFPage = undefined as unknown as PDFPage
  let pageCount = 0
  let sectionPage = 0
  let column = 0
  let y = 0
  let contentOnPage = false
  let prevParaStyleId = ''

  const fullContentWidth = () => Math.max(120, geom.pageW - geom.marginLeft - geom.gutter - geom.marginRight)
  const columnWidths = (): number[] => {
    const { count, space, widths } = geom.columns
    if (widths) return widths
    const w = (fullContentWidth() - space * (count - 1)) / count
    return new Array(count).fill(Math.max(60, w))
  }
  const contentWidth = () => columnWidths()[column] ?? fullContentWidth()
  const colX = () => {
    const widths = columnWidths()
    return geom.marginLeft + geom.gutter + prefixSums(widths)[column] + geom.columns.space * column
  }
  const topY = () => geom.pageH - geom.marginTop

  type QueuedNote = { num: number; lines: TextLine[]; height: number }
  let footnoteQueue: QueuedNote[] = []
  let footnoteReserve = 0
  let footnoteCounter = 0
  const endnoteQueue: { num: number; note: XmlNode }[] = []
  let endnoteCounter = 0

  const drawFootnotes = (target: PDFPage, g: SectionGeom) => {
    if (!footnoteQueue.length) return
    const width = Math.max(120, g.pageW - g.marginLeft - g.gutter - g.marginRight)
    let ty = g.marginBottom + footnoteReserve - 6
    target.drawLine({
      start: { x: g.marginLeft + g.gutter, y: ty + 4 },
      end: { x: g.marginLeft + g.gutter + Math.min(144, width), y: ty + 4 },
      thickness: 0.6,
      color: BORDER,
    })
    for (const note of footnoteQueue) {
      for (const line of note.lines) {
        ty -= drawLine(target, line, g.marginLeft + g.gutter, ty, 'left', width, {
          onLink: (r) => links.push(r),
        })
      }
    }
    footnoteQueue = []
    footnoteReserve = 0
  }

  const startPage = () => {
    page = doc.addPage([geom.pageW, geom.pageH])
    pageCount++
    const displayNumber = (geom.pageNumberStart ?? 1) + sectionPage
    pagesMeta.push({ page, geom, sectionPage, displayNumber })
    sectionPage++
    column = 0
    y = topY()
    contentOnPage = false
  }
  const newPage = () => {
    drawFootnotes(page, geom)
    startPage()
  }
  const nextColumnOrPage = () => {
    if (column < geom.columns.count - 1) {
      column++
      y = topY()
      contentOnPage = false
    } else {
      newPage()
    }
  }
  const bottomLimit = () => geom.marginBottom + footnoteReserve
  const ensureSpace = (h: number) => {
    if (y - h < bottomLimit() && contentOnPage) nextColumnOrPage()
  }
  startPage()

  const imageCache = new Map<string, Promise<PDFImage | null>>()
  const loadImage = (rid: string): Promise<PDFImage | null> => {
    let p = imageCache.get(rid)
    if (!p) {
      p = (async () => {
        const rel = rels.get(rid)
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
      imageCache.set(rid, p)
    }
    return p
  }

  /** Merged paragraph/run properties for a paragraph element. */
  const paragraphProps = (p: XmlNode, extra?: { run?: RunProps; para?: ParaProps }) => {
    const pPr = child(p, 'pPr')
    const styleId = attr(child(pPr, 'pStyle'), 'val') ?? book.defaultParaStyleId ?? ''
    const chain = resolveStyleChain(styleId, book.styles)
    const defaultChain = book.defaultParaStyleId
      ? resolveStyleChain(book.defaultParaStyleId, book.styles)
      : { run: {}, para: {} }
    const para: ParaProps = {
      ...book.defaultPara,
      ...defaultChain.para,
      ...chain.para,
      ...extra?.para,
      ...parseParaProps(pPr, theme),
    }
    const heading = headingLevelOf(styleId, chain, book.styles)
    const run: RunProps = { ...book.defaultRun, ...defaultChain.run, ...chain.run, ...extra?.run }
    if (heading && run.size === undefined) run.size = HEADING_SIZES[Math.min(6, heading)]
    if (heading && run.bold === undefined) run.bold = true
    return { pPr, styleId, para, run, heading }
  }

  const fontApprox = (run: Run) =>
    run.mono ? fonts.mono : run.serif
      ? run.bold && run.italic ? fonts.serifBoldItalic : run.bold ? fonts.serifBold : run.italic ? fonts.serifItalic : fonts.serif
      : run.bold && run.italic ? fonts.boldItalic : run.bold ? fonts.bold : run.italic ? fonts.italic : fonts.regular

  /** Expands tabs to the next tab stop (default 0.5in grid), with
   *  dot leaders where the stop asks for them (TOC entries). */
  const expandTabs = (runs: Run[], tabStops: TabStop[] | undefined, startX: number): Run[] => {
    if (!runs.some((r) => r.text.includes('\t'))) return runs
    const out: Run[] = []
    let x = startX
    for (const run of runs) {
      const parts = run.text.split('\t')
      parts.forEach((part, i) => {
        if (i > 0) {
          const stops = [...(tabStops ?? [])].sort((a, b) => a.pos - b.pos)
          const stop = stops.find((t) => t.pos > x + 2)
          const target = stop ? stop.pos : Math.ceil((x + 2) / 36) * 36
          const font = fontApprox(run)
          const size = run.size ?? 11
          const fillChar = stop?.leader === 'dot' ? '.' : ' '
          const fillWidth = Math.max(1, font.widthOfTextAtSize(fillChar, size))
          const count = Math.max(1, Math.round((target - x) / fillWidth))
          const fill = fillChar.repeat(count)
          out.push({ ...run, text: fill })
          x += font.widthOfTextAtSize(fill, size)
        }
        if (part) {
          out.push({ ...run, text: part })
          x += fontApprox(run).widthOfTextAtSize(safeText(part), run.size ?? 11)
        }
      })
    }
    return out
  }

  const queueFootnote = (id: string, endnote: boolean) => {
    if (endnote) {
      const note = endnotes.get(id)
      if (note) endnoteQueue.push({ num: ++endnoteCounter, note })
      return endnoteCounter
    }
    const note = footnotes.get(id)
    footnoteCounter++
    if (!note) return footnoteCounter
    const width = fullContentWidth()
    const lines: TextLine[] = []
    for (const para of childrenOf(note, 'p')) {
      const { run: baseRun } = paragraphProps(para)
      const items: InlineItem[] = []
      collectInlines(para, { ...baseRun, size: Math.min(baseRun.size ?? 9, 9) }, items, inlineCtx)
      const runs = items.filter((i): i is { kind: 'run'; run: Run } => i.kind === 'run').map((i) => i.run)
      if (lines.length === 0 && runs.length) runs[0] = { ...runs[0], text: `${footnoteCounter}. ${runs[0].text}` }
      lines.push(...wrapRuns(runs, width, fonts, { size: 9 }))
    }
    if (!lines.length) {
      lines.push(...wrapRuns([{ text: `${footnoteCounter}.`, size: 9 }], width, fonts, { size: 9 }))
    }
    const height = linesHeight(lines, 9) + 4
    footnoteQueue.push({ num: footnoteCounter, lines, height })
    footnoteReserve += height + (footnoteQueue.length === 1 ? 10 : 0)
    return footnoteCounter
  }

  const renderBodyParagraph = async (p: XmlNode) => {
    const { para, run: baseRun, heading, styleId } = paragraphProps(p)
    const baseSize = baseRun.size ?? 11
    if (para.pageBreakBefore && contentOnPage) newPage()

    const jc = para.jc ?? 'left'
    const align: Align =
      jc === 'center' ? 'center'
      : jc === 'right' || jc === 'end' ? 'right'
      : jc === 'both' || jc === 'distribute' ? 'justify'
      : 'left'

    const numId = para.numId ?? ''
    const ilvl = para.ilvl ?? 0
    const isList = numId !== '' && numId !== '0'
    const marker = isList ? numbering.marker(numId, ilvl) : null

    const listIndent = marker ? (marker.indentLeft ?? 36 + ilvl * 18) : 0
    const leftIndent = Math.max(
      -(geom.marginLeft - 8),
      para.indLeft ?? (isList ? listIndent : para.hanging ? para.hanging : 0),
    )
    const rightIndent = Math.max(0, para.indRight ?? 0)
    // List geometry: the hanging indent is where the marker sits, and
    // the tab after the marker brings the text to leftIndent (the tab
    // stop in the numbering level, e.g. python-docx List Bullet:
    // ind left=360 hanging=360 twips). Applying -hanging to the text
    // as well, as a non-list hanging paragraph needs, puts the first
    // word on top of the marker ("•First", "1.Step").
    const markerOffset = marker
      ? Math.max(0, leftIndent - (para.hanging ?? marker.hanging ?? 18))
      : 0
    const markerWidth = marker?.text
      ? (marker.run.bold ? fonts.bold : fonts.regular).widthOfTextAtSize(
          safeText(marker.text),
          marker.run.size ?? baseSize,
        )
      : 0
    const firstLineOffset = marker
      ? // Text starts at leftIndent, pushed right only when a wide
        // marker (e.g. "100.") would otherwise run into it.
        Math.max(para.firstLine ?? 0, markerOffset + markerWidth + 4 - leftIndent)
      : (para.firstLine ?? (para.hanging ? -para.hanging : 0))
    const wrapWidth = Math.max(40, contentWidth() - leftIndent - rightIndent)

    const contextual = para.contextualSpacing && styleId === prevParaStyleId
    const before = contextual ? 0 : (para.spaceBefore ?? (heading ? 10 : 0))
    const after = contextual ? 0 : (para.spaceAfter ?? (heading ? 6 : 5))
    prevParaStyleId = styleId

    const items: InlineItem[] = []
    collectInlines(p, baseRun, items, inlineCtx)

    if (before > 0 && contentOnPage) {
      ensureSpace(before + baseSize)
      y -= before
    }
    if (para.keepNext) ensureSpace(baseSize * 1.34 * 2)

    if (heading) {
      const text = items
        .filter((i): i is { kind: 'run'; run: Run } => i.kind === 'run')
        .map((i) => i.run.text)
        .join('')
        .trim()
      if (text) outline.push({ title: text, level: heading, pageIndex: pageCount - 1, y })
    }

    if (!items.length) {
      ensureSpace(baseSize * 1.3)
      y -= baseSize * 1.3 + after
      contentOnPage = true
      return
    }

    // keepLines: move the whole paragraph if it fits a fresh column.
    if (para.keepLines) {
      const runsOnly = items.filter((i): i is { kind: 'run'; run: Run } => i.kind === 'run').map((i) => i.run)
      const est = linesHeight(wrapRuns(expandTabs(runsOnly, para.tabs, leftIndent), wrapWidth, fonts, { size: baseSize }), baseSize, para.spacing)
      if (est <= topY() - bottomLimit() && y - est < bottomLimit() && contentOnPage) nextColumnOrPage()
    }

    let pending: Run[] = []
    let firstLine = true

    const flush = (isFinalChunk: boolean) => {
      if (!pending.length) return
      const runs = expandTabs(pending, para.tabs, leftIndent + (firstLine ? Math.max(-leftIndent, firstLineOffset) : 0))
      pending = []
      const lines = wrapRuns(runs, wrapWidth, fonts, { size: baseSize })
      lines.forEach((line, lineIndex) => {
        const lh = lineHeight(line, baseSize, para.spacing)
        // Widow control: do not strand a single line at the column foot.
        const linesLeftAfter = lines.length - lineIndex - 1
        if (
          contentOnPage &&
          y - lh < bottomLimit() ||
          (contentOnPage && linesLeftAfter === 1 && lineIndex === 0 && lines.length > 2 && y - lh * 2 < bottomLimit())
        ) {
          nextColumnOrPage()
        }
        const xOff = firstLine ? Math.max(-leftIndent, firstLineOffset) : 0
        if (para.shading) {
          // Cover the marker area on the first line too.
          const shadeStart = firstLine && marker ? Math.min(markerOffset, leftIndent + xOff) : leftIndent + xOff
          page.drawRectangle({
            x: colX() + shadeStart - 2,
            y: y - lh + 2,
            width: leftIndent + wrapWidth - shadeStart + 4,
            height: lh,
            color: para.shading,
          })
        }
        if (firstLine && marker && marker.text) {
          const markerSize = marker.run.size ?? baseSize
          page.drawText(safeText(marker.text), {
            x: colX() + markerOffset,
            y: y - baseSize * 0.92,
            size: markerSize,
            font: marker.run.bold ? fonts.bold : fonts.regular,
            color: marker.run.color ?? baseRun.color ?? INK,
          })
        }
        const justify = align === 'justify' && !(isFinalChunk && lineIndex === lines.length - 1)
        drawLine(page, line, colX() + leftIndent + xOff, y, align, wrapWidth - xOff, {
          justify,
          spacing: para.spacing,
          onLink: (r) => links.push(r),
        })
        y -= lh
        firstLine = false
        contentOnPage = true
      })
    }

    for (const item of items) {
      if (item.kind === 'run') {
        pending.push(item.run)
        continue
      }
      if (item.kind === 'bookmark') {
        destinations.set(item.name, { page, y })
        continue
      }
      if (item.kind === 'footnoteRef') {
        const num = queueFootnote(item.id, item.endnote)
        const last = pending[pending.length - 1]
        if (last && last.text === '*') last.text = String(num)
        continue
      }
      if (item.kind === 'columnBreak') {
        flush(false)
        nextColumnOrPage()
        continue
      }
      if (item.kind === 'break') {
        flush(false)
        if (item.page) newPage()
        else {
          ensureSpace(baseSize * 1.3)
          y -= baseSize * 1.34
        }
        continue
      }
      // Image.
      flush(false)
      const img = await loadImage(item.rid)
      if (!img) continue
      const maxH = topY() - geom.marginBottom - 4
      const fit = fitContain(item.w, item.h, wrapWidth, maxH, { allowUpscale: false })
      if (fit.w <= 0 || fit.h <= 0) continue
      const absolute =
        item.anchorPos && (item.wrap === 'wrapNone' || item.wrap === 'wrapThrough' || item.anchorPos.behind || !item.wrap)
      if (absolute && item.anchorPos) {
        const baseX =
          item.anchorPos.relativeH === 'page' ? 0
          : item.anchorPos.relativeH === 'margin' ? geom.marginLeft + geom.gutter
          : colX()
        const baseTop =
          item.anchorPos.relativeV === 'page' ? geom.pageH
          : item.anchorPos.relativeV === 'margin' ? topY()
          : y
        drawImageBox(page, img, {
          x: baseX + item.anchorPos.x,
          y: baseTop - item.anchorPos.y - fit.h,
          w: fit.w,
          h: fit.h,
        }, { crop: item.crop, rotDeg: item.rotDeg, flipH: item.flipH, flipV: item.flipV, opacity: item.opacity })
        continue
      }
      if (item.floating) dropped.floating++
      ensureSpace(fit.h + 4)
      let x = colX() + leftIndent
      if (align === 'center') x = colX() + (contentWidth() - fit.w) / 2
      else if (align === 'right') x = colX() + contentWidth() - fit.w
      drawImageBox(page, img, { x, y: y - fit.h, w: fit.w, h: fit.h }, {
        crop: item.crop, rotDeg: item.rotDeg, flipH: item.flipH, flipV: item.flipV, opacity: item.opacity,
      })
      y -= fit.h + 4
      firstLine = false
      contentOnPage = true
    }
    flush(true)
    if (para.borderBottom) {
      page.drawLine({
        start: { x: colX() + leftIndent, y: y + 2 },
        end: { x: colX() + contentWidth() - rightIndent, y: y + 2 },
        thickness: 0.6,
        color: BORDER,
      })
    }
    y -= after
  }

  type CellBlock = { height: number; draw: (x: number, top: number) => void }
  type LaidRow = {
    height: number
    isHeader: boolean
    cantSplit: boolean
    draw: (x: number, top: number) => void
  }
  type TableLayout = { rows: LaidRow[]; height: number; width: number; indent: number; jc?: string }

  const layoutCell = async (
    tc: XmlNode,
    width: number,
    opts: {
      extraRun?: RunProps
      extraPara?: ParaProps
      margins: { top: number; left: number; bottom: number; right: number }
    },
  ): Promise<CellBlock[]> => {
    const blocks: CellBlock[] = []
    const innerW = Math.max(16, width - opts.margins.left - opts.margins.right)
    for (const node of tc.children) {
      const name = localName(node.name)
      if (name === 'p') {
        const { para, run: baseRun } = paragraphProps(node, { run: opts.extraRun, para: opts.extraPara })
        const cellRun: RunProps = {
          ...baseRun,
          size: Math.min(baseRun.size ?? TABLE_FONT, Math.max(TABLE_FONT, baseRun.size ?? TABLE_FONT)),
        }
        const jc = para.jc
        const align: Align =
          jc === 'center' ? 'center'
          : jc === 'right' || jc === 'end' ? 'right'
          : jc === 'both' || jc === 'distribute' ? 'justify'
          : 'left'
        const items: InlineItem[] = []
        collectInlines(node, cellRun, items, inlineCtx)
        const numId = para.numId ?? ''
        if (numId && numId !== '0') {
          const marker = numbering.marker(numId, para.ilvl ?? 0)
          if (marker.text) {
            items.unshift({
              kind: 'run',
              run: { text: `${marker.text} `, size: cellRun.size, bold: cellRun.bold, color: marker.run.color },
            })
          }
        }
        let pending: Run[] = []
        const flushPending = () => {
          if (!pending.length) return
          const runs = expandTabs(pending, para.tabs, 0)
          pending = []
          const lines = wrapRuns(runs, innerW, fonts, { size: TABLE_FONT })
          if (!lines.length) return
          const spacing = para.spacing
          blocks.push({
            height: linesHeight(lines, TABLE_FONT, spacing),
            draw: (x, top) =>
              drawLines(page, lines, x + opts.margins.left, top, innerW, align, {
                spacing,
                onLink: (r) => links.push(r),
              }),
          })
        }
        for (const item of items) {
          if (item.kind === 'run') {
            pending.push(item.run)
          } else if (item.kind === 'footnoteRef') {
            const num = queueFootnote(item.id, item.endnote)
            const last = pending[pending.length - 1]
            if (last && last.text === '*') last.text = String(num)
          } else if (item.kind === 'bookmark') {
            // Bookmarks in cells resolve approximately to the cell page.
            destinations.set(item.name, { page, y })
          } else if (item.kind === 'break' || item.kind === 'columnBreak') {
            flushPending()
            if (item.kind === 'columnBreak' || !item.page) {
              blocks.push({ height: TABLE_FONT * 1.34, draw: () => {} })
            }
          } else if (item.kind === 'image') {
            flushPending()
            const img = await loadImage(item.rid)
            if (!img) continue
            if (item.floating && !item.anchorPos) dropped.floating++
            const fit = fitContain(item.w, item.h, innerW, 400, { allowUpscale: false })
            if (fit.w <= 0 || fit.h <= 0) continue
            blocks.push({
              height: fit.h + 2,
              draw: (x, top) =>
                drawImageBox(page, img, { x: x + opts.margins.left, y: top - fit.h, w: fit.w, h: fit.h }, {
                  crop: item.crop, rotDeg: item.rotDeg, flipH: item.flipH, flipV: item.flipV, opacity: item.opacity,
                }),
            })
          }
        }
        flushPending()
        if (!items.length) blocks.push({ height: TABLE_FONT * 1.34, draw: () => {} })
      } else if (name === 'tbl') {
        const nested = await layoutTable(node, innerW)
        blocks.push({
          height: nested.height + 2,
          draw: (x, top) => {
            let ty = top
            for (const row of nested.rows) {
              row.draw(x + opts.margins.left, ty)
              ty -= row.height
            }
          },
        })
      } else if (name === 'sdt') {
        const content = child(node, 'sdtContent')
        if (content) blocks.push(...(await layoutCell(content, width, opts)))
      }
    }
    if (!blocks.length) blocks.push({ height: TABLE_FONT * 1.34, draw: () => {} })
    return blocks
  }

  const drawBorderEdge = (
    spec: BorderSpec | undefined,
    x1: number, y1: number, x2: number, y2: number,
  ) => {
    if (!spec || spec.style === 'none' || spec.width <= 0) return
    const color = spec.color ?? BORDER
    const dash =
      spec.style.includes('dash') ? [4, 2]
      : spec.style.includes('dot') ? [1, 2]
      : undefined
    page.drawLine({
      start: { x: x1, y: y1 },
      end: { x: x2, y: y2 },
      thickness: spec.width,
      color,
      dashArray: dash,
    })
    if (spec.style === 'double') {
      const horizontal = y1 === y2
      const off = Math.max(1.2, spec.width * 2)
      page.drawLine({
        start: { x: x1 + (horizontal ? 0 : off), y: y1 + (horizontal ? -off : 0) },
        end: { x: x2 + (horizontal ? 0 : off), y: y2 + (horizontal ? -off : 0) },
        thickness: spec.width,
        color,
      })
    }
  }

  const layoutTable = async (tbl: XmlNode, availWidth: number): Promise<TableLayout> => {
    const tblPr = child(tbl, 'tblPr')
    const styleId = attr(child(tblPr, 'tblStyle'), 'val') ?? book.defaultTableStyleId ?? ''
    const style = resolveTableStyle(styleId, book.styles)
    const directTbl = parseTableProps(tblPr, theme)
    const look = { ...style.tbl.look, ...directTbl.look }
    const tblBorders: BorderSet = { ...style.tbl.borders, ...directTbl.borders }
    const hasBorderInfo = Object.keys(tblBorders).length > 0 || !!attr(child(tblPr, 'tblStyle'), 'val')
    const cellMargins = {
      top: directTbl.cellMargins?.top ?? style.tbl.cellMargins?.top ?? 0,
      left: directTbl.cellMargins?.left ?? style.tbl.cellMargins?.left ?? 5.4,
      bottom: directTbl.cellMargins?.bottom ?? style.tbl.cellMargins?.bottom ?? 0,
      right: directTbl.cellMargins?.right ?? style.tbl.cellMargins?.right ?? 5.4,
    }

    const trs = childrenOf(tbl, 'tr')
    // Grid widths; rows with more cells / larger spans than the grid
    // extend it instead of producing zero/overflow widths.
    const grid = child(tbl, 'tblGrid')
    let colWidths = childrenOf(grid, 'gridCol')
      .map((g) => Number(attr(g, 'w') ?? '0') / 20)
      .filter((w) => w > 0)
    let neededCols = colWidths.length
    for (const tr of trs) {
      let span = 0
      for (const tc of childrenOf(tr, 'tc')) {
        span += Math.max(1, Number(attr(child(child(tc, 'tcPr'), 'gridSpan'), 'val') ?? '1') || 1)
      }
      neededCols = Math.max(neededCols, span)
    }
    if (!colWidths.length) {
      const firstRow = trs[0]
      if (firstRow) {
        colWidths = childrenOf(firstRow, 'tc').map((tc) => {
          const tcW = child(child(tc, 'tcPr'), 'tcW')
          const w = Number(attr(tcW, 'w') ?? '0')
          return (attr(tcW, 'type') ?? 'dxa') === 'pct' ? (availWidth * w) / 5000 : w / 20
        }).filter((w) => w > 0)
      }
    }
    if (!colWidths.length) colWidths = [availWidth]
    while (colWidths.length < neededCols) {
      colWidths.push(colWidths.reduce((a, b) => a + b, 0) / colWidths.length)
    }

    const tblW = child(tblPr, 'tblW')
    const tblWType = attr(tblW, 'type') ?? 'auto'
    const tblWVal = Number(attr(tblW, 'w') ?? '0')
    const natural = colWidths.reduce((a, b) => a + b, 0)
    let targetWidth = natural
    if (tblWType === 'pct' && tblWVal > 0) targetWidth = (availWidth * tblWVal) / 5000
    else if (tblWType === 'dxa' && tblWVal > 0) targetWidth = tblWVal / 20
    else if (natural >= availWidth * 0.95) targetWidth = availWidth
    targetWidth = Math.min(targetWidth, availWidth)
    const scaleFactor = targetWidth / natural
    colWidths = colWidths.map((w) => w * scaleFactor)
    const colPrefix = prefixSums(colWidths)
    const colSpanW = (col: number, span: number) =>
      (colPrefix[Math.min(colWidths.length, col + span)] ?? targetWidth) - (colPrefix[col] ?? 0)

    // vMerge spans: a restart cell spans the continuation rows below.
    type CellInfo = {
      tc: XmlNode
      col: number
      span: number
      rowSpan: number
      covered: boolean
      deleted: boolean
    }
    const rowCells: CellInfo[][] = []
    for (const tr of trs) {
      const cells: CellInfo[] = []
      let c = 0
      for (const tc of childrenOf(tr, 'tc')) {
        const tcPr = child(tc, 'tcPr')
        const span = Math.max(1, Number(attr(child(tcPr, 'gridSpan'), 'val') ?? '1') || 1)
        const vMerge = child(tcPr, 'vMerge')
        const covered = !!vMerge && (attr(vMerge, 'val') ?? 'continue') === 'continue'
        cells.push({ tc, col: c, span, rowSpan: 1, covered, deleted: !!child(tcPr, 'cellDel') })
        c += span
      }
      rowCells.push(cells)
    }
    for (let r = 0; r < rowCells.length; r++) {
      for (const cell of rowCells[r]) {
        if (cell.covered) continue
        const vMerge = child(child(cell.tc, 'tcPr'), 'vMerge')
        if (!vMerge) continue
        let span = 1
        for (let rr = r + 1; rr < rowCells.length; rr++) {
          const below = rowCells[rr].find((c) => c.col === cell.col)
          if (below?.covered) span++
          else break
        }
        cell.rowSpan = span
      }
    }

    const conditionalFor = (r: number, c: number, span: number) => {
      const parts: ConditionalTableProps[] = []
      const bandH = look.noHBand ? undefined : r % 2 === 1 ? 'band1Horz' : 'band2Horz'
      const bandV = look.noVBand ? undefined : c % 2 === 1 ? 'band1Vert' : 'band2Vert'
      // Precedence (low→high): banding, first/last col, first/last row, corners.
      for (const key of [bandH, bandV]) {
        if (key && style.conditional.has(key)) parts.push(style.conditional.get(key)!)
      }
      if (look.firstColumn && c === 0 && style.conditional.has('firstCol')) parts.push(style.conditional.get('firstCol')!)
      if (look.lastColumn && c + span >= colWidths.length && style.conditional.has('lastCol')) parts.push(style.conditional.get('lastCol')!)
      if (look.firstRow && r === 0 && style.conditional.has('firstRow')) parts.push(style.conditional.get('firstRow')!)
      if (look.lastRow && r === trs.length - 1 && style.conditional.has('lastRow')) parts.push(style.conditional.get('lastRow')!)
      const corner =
        r === 0 && c === 0 ? 'nwCell'
        : r === 0 && c + span >= colWidths.length ? 'neCell'
        : r === trs.length - 1 && c === 0 ? 'swCell'
        : r === trs.length - 1 && c + span >= colWidths.length ? 'seCell'
        : undefined
      if (corner && style.conditional.has(corner)) parts.push(style.conditional.get(corner)!)
      if (!parts.length) return undefined
      return parts.reduce<ConditionalTableProps>(
        (acc, part) => ({
          run: { ...acc.run, ...part.run },
          para: { ...acc.para, ...part.para },
          tcShading: part.tcShading ?? acc.tcShading,
          tcBorders: { ...acc.tcBorders, ...part.tcBorders },
          vAlign: part.vAlign ?? acc.vAlign,
        }),
        { run: {}, para: {} },
      )
    }

    type LaidCell = {
      info: CellInfo
      blocks: CellBlock[]
      contentHeight: number
      shading?: RGB
      borders: BorderSet
      vAlign: string
      margins: typeof cellMargins
    }
    const laidRows: { cells: LaidCell[]; height: number; isHeader: boolean; cantSplit: boolean; exactHeight?: number }[] = []
    for (let r = 0; r < trs.length; r++) {
      const trPr = child(trs[r], 'trPr')
      if (child(trPr, 'del')) {
        excluded.count++
        continue
      }
      const isHeader =
        (r === 0 && !!look.firstRow) || isOn(child(trPr, 'tblHeader'))
      const trHeight = child(trPr, 'trHeight')
      const trHeightVal = Number(attr(trHeight, 'val') ?? '0') / 20
      const trHeightRule = attr(trHeight, 'hRule') ?? 'auto'
      const cells: LaidCell[] = []
      for (const info of rowCells[r]) {
        const tcPr = child(info.tc, 'tcPr')
        if (info.deleted) excluded.count++
        const conditional = conditionalFor(r, info.col, info.span)
        const margins = { ...cellMargins, ...parseCellMargins(child(tcPr, 'tcMar')) }
        const w = colSpanW(info.col, info.span)
        const extraRun: RunProps = { ...style.run, ...conditional?.run }
        if (isHeader && look.firstRow && extraRun.bold === undefined && !styleId) extraRun.bold = true
        const blocks =
          info.deleted || info.covered
            ? [{ height: TABLE_FONT * 1.34, draw: () => {} }]
            : await layoutCell(info.tc, w, { extraRun, extraPara: { ...style.para, ...conditional?.para }, margins })
        const contentHeight = blocks.reduce((a, b) => a + b.height, 0) + margins.top + margins.bottom + 4
        const shading =
          shadingColor(child(tcPr, 'shd'), theme.colors) ??
          conditional?.tcShading ??
          style.tbl.shading ??
          (isHeader && look.firstRow && !styleId ? HEADER_FILL : undefined)
        cells.push({
          info,
          blocks,
          contentHeight,
          shading,
          borders: { ...conditional?.tcBorders, ...parseBorders(child(tcPr, 'tcBorders'), theme) },
          vAlign: attr(child(tcPr, 'vAlign'), 'val') ?? conditional?.vAlign ?? style.tbl.vAlign ?? 'top',
          margins,
        })
      }
      let rowH = 18
      for (const cell of cells) {
        if (cell.info.covered) continue
        rowH = Math.max(rowH, cell.contentHeight / cell.info.rowSpan)
      }
      let exactHeight: number | undefined
      if (trHeightVal > 0 && trHeightRule === 'atLeast') rowH = Math.max(rowH, trHeightVal)
      if (trHeightVal > 0 && trHeightRule === 'exact') {
        rowH = trHeightVal
        exactHeight = trHeightVal
      }
      laidRows.push({
        cells,
        height: rowH,
        isHeader,
        cantSplit: !!child(trPr, 'cantSplit') && isOn(child(trPr, 'cantSplit')),
        exactHeight,
      })
    }
    // A vMerge restart cell may need more height than its rows give.
    for (let r = 0; r < laidRows.length; r++) {
      for (const cell of laidRows[r].cells) {
        if (cell.info.rowSpan <= 1) continue
        const have = laidRows.slice(r, r + cell.info.rowSpan).reduce((a, row) => a + row.height, 0)
        if (cell.contentHeight > have) laidRows[r].height += cell.contentHeight - have
      }
    }
    const rowPrefix = prefixSums(laidRows.map((row) => row.height))

    const rows: LaidRow[] = laidRows.map((row, r) => ({
      height: row.height,
      isHeader: row.isHeader,
      cantSplit: row.cantSplit,
      draw: (x0, top) => {
        for (const cell of row.cells) {
          if (cell.info.covered) continue
          const x = x0 + (colPrefix[cell.info.col] ?? 0)
          const cw = colSpanW(cell.info.col, cell.info.span)
          const ch = (rowPrefix[Math.min(laidRows.length, r + cell.info.rowSpan)] ?? rowPrefix[r]) - rowPrefix[r]
          if (cell.shading) {
            page.drawRectangle({ x, y: top - ch, width: cw, height: ch, color: cell.shading })
          }
          const edge = (name: 'top' | 'left' | 'bottom' | 'right'): BorderSpec | undefined => {
            if (cell.borders[name]) return cell.borders[name]
            const inside = name === 'top' || name === 'bottom' ? tblBorders.insideH : tblBorders.insideV
            const outer = tblBorders[name]
            const isOuter =
              (name === 'top' && r === 0) ||
              (name === 'bottom' && r + cell.info.rowSpan >= laidRows.length) ||
              (name === 'left' && cell.info.col === 0) ||
              (name === 'right' && cell.info.col + cell.info.span >= colWidths.length)
            if (isOuter && outer) return outer
            if (!isOuter && inside) return inside
            if (outer && !inside) return outer
            if (!hasBorderInfo) return { style: 'single', width: 0.6, color: BORDER }
            return undefined
          }
          drawBorderEdge(edge('top'), x, top, x + cw, top)
          drawBorderEdge(edge('bottom'), x, top - ch, x + cw, top - ch)
          drawBorderEdge(edge('left'), x, top, x, top - ch)
          drawBorderEdge(edge('right'), x + cw, top, x + cw, top - ch)
          if (cell.info.deleted) continue
          const contentH = cell.blocks.reduce((a, b) => a + b.height, 0)
          let ty = top - cell.margins.top - 2
          if (cell.vAlign === 'center') ty = top - Math.max(2, (ch - contentH) / 2)
          else if (cell.vAlign === 'bottom') ty = top - ch + contentH + cell.margins.bottom + 2
          const drawBlocks = () => {
            let by = ty
            for (const block of cell.blocks) {
              block.draw(x, by)
              by -= block.height
            }
          }
          if (row.exactHeight !== undefined) {
            withClip(page, { x, y: top - ch, w: cw, h: ch }, drawBlocks)
          } else {
            drawBlocks()
          }
        }
      },
    }))
    return {
      rows,
      height: rows.reduce((a, row) => a + row.height, 0),
      width: targetWidth,
      indent: directTbl.indent ?? style.tbl.indent ?? 0,
      jc: directTbl.jc ?? style.tbl.jc,
    }
  }

  const renderTable = async (tbl: XmlNode) => {
    const layout = await layoutTable(tbl, contentWidth())
    let x = colX() + Math.max(0, layout.indent)
    if (layout.jc === 'center') x = colX() + Math.max(0, (contentWidth() - layout.width) / 2)
    else if (layout.jc === 'right' || layout.jc === 'end') x = colX() + Math.max(0, contentWidth() - layout.width)
    const headerRows = layout.rows.filter((row) => row.isHeader)
    const drawHeaders = () => {
      for (const header of headerRows) {
        header.draw(x, y)
        y -= header.height
      }
    }
    let firstRowOnPage = true
    for (const row of layout.rows) {
      const available = y - bottomLimit()
      if (row.height > available && contentOnPage) {
        if (row.height <= topY() - bottomLimit() || row.cantSplit) {
          nextColumnOrPage()
          if (!row.isHeader) drawHeaders()
        } else {
          // Row taller than a whole column: split it in segments
          // (clipped) instead of running off the page.
          let offset = 0
          let segmentTop = y
          while (offset < row.height) {
            const segH = Math.min(row.height - offset, segmentTop - bottomLimit())
            if (segH <= 4) {
              nextColumnOrPage()
              if (!row.isHeader) drawHeaders()
              segmentTop = y
              continue
            }
            withClip(page, { x, y: segmentTop - segH, w: layout.width, h: segH }, () => {
              row.draw(x, segmentTop + offset)
            })
            offset += segH
            segmentTop -= segH
            contentOnPage = true
            if (offset < row.height) {
              nextColumnOrPage()
              if (!row.isHeader) drawHeaders()
              segmentTop = y
            }
          }
          y = segmentTop
          firstRowOnPage = false
          continue
        }
      }
      row.draw(x, y)
      y -= row.height
      contentOnPage = true
      firstRowOnPage = false
      void firstRowOnPage
    }
    y -= 8
    prevParaStyleId = ''
  }

  const applySectionBreak = (endingGeom: SectionGeom) => {
    sectionIndex = Math.min(sectionIndex + 1, sectionGeoms.length - 1)
    const nextGeom = sectionGeoms[sectionIndex]
    const type = endingGeom.type
    const geometryChanged =
      nextGeom.pageW !== geom.pageW || nextGeom.pageH !== geom.pageH ||
      nextGeom.marginLeft !== geom.marginLeft || nextGeom.marginRight !== geom.marginRight ||
      nextGeom.columns.count !== geom.columns.count
    geom = nextGeom
    sectionPage = 0
    if (type === 'continuous' && !geometryChanged) {
      // Same geometry: content simply continues (column count may
      // still change the flow, handled by geometryChanged above).
      return
    }
    if (type === 'nextColumn') {
      nextColumnOrPage()
      return
    }
    drawFootnotes(page, pagesMeta[pagesMeta.length - 1]?.geom ?? geom)
    startPage()
    if (type === 'evenPage' || type === 'oddPage') {
      const wantEven = type === 'evenPage'
      if ((pageCount % 2 === 0) !== wantEven) startPage()
    }
  }

  const walkBody = async (container: XmlNode, topLevel: boolean) => {
    for (const node of container.children) {
      const name = localName(node.name)
      if (name === 'p') {
        await renderBodyParagraph(node)
        if (topLevel) {
          const sect = child(child(node, 'pPr'), 'sectPr')
          if (sect) applySectionBreak(parseSection(sect, theme))
        }
      } else if (name === 'tbl') {
        await renderTable(node)
      } else if (name === 'sdt') {
        const content = child(node, 'sdtContent')
        if (content) await walkBody(content, false)
      } else if (name === 'customXml' || name === 'ins' || name === 'moveTo' || name === 'smartTag') {
        await walkBody(node, false)
      } else if (name === 'AlternateContent') {
        const choice = child(node, 'Choice')
        const fallback = child(node, 'Fallback')
        const branch =
          choice && descendants(choice, 'tbl').length + descendants(choice, 'p').length > 0
            ? choice
            : (fallback ?? choice)
        if (branch) await walkBody(branch, false)
      } else if (name === 'bookmarkStart') {
        const bookmarkName = attr(node, 'name')
        if (bookmarkName && !bookmarkName.startsWith('_')) destinations.set(bookmarkName, { page, y })
      } else if (name === 'del' || name === 'moveFrom') {
        excluded.count++
      }
      // sectPr (final section) and proofing markers carry no content.
    }
  }

  await walkBody(body, true)

  // Endnotes appendix.
  if (endnoteQueue.length) {
    drawFootnotes(page, geom)
    startPage()
    page.drawText('Endnotes', { x: colX(), y: y - 14, size: 14, font: fonts.bold, color: INK })
    y -= 28
    for (const { num, note } of endnoteQueue) {
      for (const para of childrenOf(note, 'p')) {
        const { run: baseRun } = paragraphProps(para)
        const items: InlineItem[] = []
        collectInlines(para, { ...baseRun, size: Math.min(baseRun.size ?? 10, 10) }, items, inlineCtx)
        const runs = items.filter((i): i is { kind: 'run'; run: Run } => i.kind === 'run').map((i) => i.run)
        if (runs.length) runs[0] = { ...runs[0], text: `${num}. ${runs[0].text}` }
        const lines = wrapRuns(runs, contentWidth(), fonts, { size: 10 })
        for (const line of lines) {
          const lh = lineHeight(line, 10)
          if (y - lh < geom.marginBottom && contentOnPage) newPage()
          drawLine(page, line, colX(), y, 'left', contentWidth(), { onLink: (r) => links.push(r) })
          y -= lh
          contentOnPage = true
        }
      }
      y -= 4
    }
  }
  drawFootnotes(page, geom)

  // Headers/footers, drawn after the body so NUMPAGES is known.
  const renderHeaderFooterPart = async (
    part: XmlNode,
    meta: PageMeta,
    isHeader: boolean,
  ) => {
    const g = meta.geom
    const root = part.children.find((c) => ['hdr', 'ftr'].includes(localName(c.name))) ?? part
    const width = Math.max(120, g.pageW - g.marginLeft - g.gutter - g.marginRight)
    const x0 = g.marginLeft + g.gutter
    const now = new Date()
    inlineCtx.fieldValues = new Map([
      ['PAGE', String(meta.displayNumber)],
      ['NUMPAGES', String(pageCount)],
      ['SECTIONPAGES', String(meta.sectionPage + 1)],
      ['DATE', now.toISOString().slice(0, 10)],
      ['TIME', now.toISOString().slice(11, 16)],
      ['TITLE', coreProps.title ?? ''],
      ['AUTHOR', coreProps.author ?? ''],
      ['FILENAME', ''],
    ])
    page = meta.page
    type Block = { height: number; draw: (top: number) => void }
    const blocks: Block[] = []
    for (const node of root.children) {
      const name = localName(node.name)
      if (name === 'p') {
        const { para, run: baseRun } = paragraphProps(node)
        const baseSize = Math.min(baseRun.size ?? 10, 12)
        const items: InlineItem[] = []
        collectInlines(node, { ...baseRun, size: baseSize }, items, inlineCtx)
        const runs = items.filter((i): i is { kind: 'run'; run: Run } => i.kind === 'run').map((i) => i.run)
        const images = items.filter((i): i is ImageItem => i.kind === 'image')
        const jc = para.jc ?? 'left'
        const align: Align = jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : 'left'
        // Header paragraphs conventionally use tab stops at centre
        // and right; honour explicit stops, else that convention.
        const tabStops = para.tabs ?? [
          { pos: width / 2, val: 'center' },
          { pos: width, val: 'right' },
        ]
        const expanded = expandTabs(runs, tabStops, 0)
        const lines = wrapRuns(expanded, width, fonts, { size: baseSize })
        const lineH = linesHeight(lines, baseSize, para.spacing)
        blocks.push({
          height: Math.max(lineH, baseSize * 1.34),
          draw: (top) => {
            drawLines(meta.page, lines, x0, top, width, align, {
              spacing: para.spacing,
              onLink: (r) => links.push(r),
            })
          },
        })
        for (const item of images) {
          const img = await loadImage(item.rid)
          if (!img) continue
          const fit = fitContain(item.w, item.h, width, 72, { allowUpscale: false })
          blocks.push({
            height: fit.h,
            draw: (top) =>
              drawImageBox(meta.page, img, { x: x0, y: top - fit.h, w: fit.w, h: fit.h }, {
                crop: item.crop, rotDeg: item.rotDeg, flipH: item.flipH, flipV: item.flipV, opacity: item.opacity,
              }),
          })
        }
      } else if (name === 'tbl') {
        const layout = await layoutTable(node, width)
        blocks.push({
          height: layout.height,
          draw: (top) => {
            let ty = top
            for (const row of layout.rows) {
              row.draw(x0, ty)
              ty -= row.height
            }
          },
        })
      }
    }
    inlineCtx.fieldValues = undefined
    const totalH = blocks.reduce((a, b) => a + b.height, 0)
    let top = isHeader ? g.pageH - g.headerMargin : g.footerMargin + totalH
    for (const block of blocks) {
      block.draw(top)
      top -= block.height
    }
  }

  for (const meta of pagesMeta) {
    const g = meta.geom
    const pickRef = (refs: Map<string, string>): string | undefined => {
      if (g.titlePg && meta.sectionPage === 0 && refs.has('first')) return refs.get('first')
      if (evenAndOdd && meta.displayNumber % 2 === 0 && refs.has('even')) return refs.get('even')
      return refs.get('default')
    }
    const headerRid = pickRef(g.headerRefs)
    const footerRid = pickRef(g.footerRefs)
    if (headerRid && headerFooterParts.get(headerRid)) {
      await renderHeaderFooterPart(headerFooterParts.get(headerRid)!, meta, true)
    }
    if (footerRid && headerFooterParts.get(footerRid)) {
      await renderHeaderFooterPart(headerFooterParts.get(footerRid)!, meta, false)
    }
  }

  if (dropped.images > 0) {
    const formats = [...dropped.imageFormats].join(', ')
    warnings.push(
      `${dropped.images} image${dropped.images === 1 ? '' : 's'} could not be embedded${formats ? ` (${formats})` : ''} and ${dropped.images === 1 ? 'was' : 'were'} omitted`,
    )
  }
  if (dropped.floating > 0) {
    warnings.push(
      `${dropped.floating} floating image${dropped.floating === 1 ? '' : 's'} placed in the text flow (wrap not reproduced)`,
    )
  }
  if (dropped.textBoxes > 0) {
    warnings.push(
      `${dropped.textBoxes} text box${dropped.textBoxes === 1 ? '' : 'es'} placed in the text flow (box position not reproduced)`,
    )
  }
  if (dropped.objects > 0) {
    warnings.push(`${dropped.objects} embedded object${dropped.objects === 1 ? '' : 's'} not reproduced`)
  }
  if (dropped.imageEffects > 0) {
    warnings.push(`${dropped.imageEffects} image effect${dropped.imageEffects === 1 ? '' : 's'} (duotone/grayscale/brightness) not reproduced`)
  }
  if (numbering.unknownCount() > 0) {
    warnings.push('some list numbering definitions were missing; those items are shown with bullets')
  }
  const skippedLinks = addLinkAnnotations(doc, links, destinations)
  if (skippedLinks > 0) {
    warnings.push(`${skippedLinks} link${skippedLinks === 1 ? '' : 's'} could not be reproduced (unsafe or unresolved target)`)
  }
  setOutline(doc, outline)
  applyMetadata(doc, coreProps)
  const safeWarning = safeTextWarning()
  if (safeWarning) warnings.push(safeWarning)

  return {
    bytes: await doc.save({ useObjectStreams: true }),
    pages: pageCount,
    excludedHidden: excluded.count,
    warnings: [...new Set(warnings)],
  }
}
