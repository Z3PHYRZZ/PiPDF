import { PDFDocument } from '../pdf'
import { degrees } from 'pdf-lib'
import type { PDFImage, PDFPage, RGB } from 'pdf-lib'
import { attr, attrRelId, child, childrenOf, descendant, descendants, localName, textOf, type XmlNode } from './xml'
import { findOfficeDocumentPath, openOoxml, EMU_PER_PT, readCoreProps, readPartBytes, readRels, readXml, relByType, type Rel } from './ooxml'
import type JSZip from 'jszip'
import {
  BORDER,
  HEADER_FILL,
  INK,
  MUTED,
  addLinkAnnotations,
  applyColorModifiers,
  applyMetadata,
  drawImageBox,
  drawLine,
  embedImageBytes,
  hexColor,
  imageFormatName,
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
  type LinkRect,
  type OfficeFonts,
  type OutlineEntry,
  type TextLine,
} from './render'

const PAGE_W = 841.89
const PAGE_H = 595.28
const MARGIN = 24
const CELL_FONT = 9
const GUTTER = 26
/** Hard guardrail: a sheet never renders more pages than this. */
const MAX_PAGES_PER_SHEET = 500
/** Empty row/column runs longer than this collapse to a marker. */
const EMPTY_BAND_KEEP = 2

type BorderEdge = { style: string; color?: RGB }
type CellBorders = Partial<Record<'left' | 'right' | 'top' | 'bottom', BorderEdge>>
type Xf = {
  numFmtId: number
  bold: boolean
  italic: boolean
  align?: Align
  fontSize?: number
  fontColor?: RGB
  underline?: boolean
  strike?: boolean
  mono?: boolean
  serif?: boolean
  fill?: RGB
  borders?: CellBorders
  wrapText?: boolean
  vertical?: string
  indent?: number
  rotation?: number
  shrinkToFit?: boolean
}
type Cell = { text: string; numeric: boolean; xf: Xf; link?: { uri?: string; location?: string } }
type Merge = { r1: number; c1: number; r2: number; c2: number }
type StyleBook = { xfs: Xf[]; fmts: Map<number, string> }

/** Spreadsheet theme colours (xl/theme/theme1.xml) by scheme name. */
type SheetTheme = Map<string, string>
const DEFAULT_SHEET_THEME: Record<string, string> = {
  lt1: 'FFFFFF', dk1: '000000', lt2: 'E7E6E6', dk2: '44546A',
  accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5',
  accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47',
  hlink: '0563C1', folHlink: '954F72',
}
// Theme colour indices in styles.xml are NOT scheme order:
// 0=lt1, 1=dk1, 2=lt2, 3=dk2, 4..9=accent1..6, 10=hlink, 11=folHlink.
const THEME_INDEX = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']
const INDEXED_COLORS = [
  '000000','FFFFFF','FF0000','00FF00','0000FF','FFFF00','FF00FF','00FFFF','000000','FFFFFF',
  'FF0000','00FF00','0000FF','FFFF00','FF00FF','00FFFF','800000','008000','000080','808000',
  '800080','008080','C0C0C0','808080','9999FF','993366','FFFFCC','CCFFFF','660066','FF8080',
  '0066CC','CCCCFF','000080','FF00FF','FFFF00','00FFFF','800080','800000','008080','0000FF',
  '00CCFF','CCFFFF','CCFFCC','FFFF99','99CCFF','FF99CC','CC99FF','FFCC99','3366FF','33CCCC',
  '99CC00','FFCC00','FF9900','FF6600','666699','969696','003366','339966','003300','333300',
  '993300','993366','333399','333333',
]

function parseSheetTheme(xml: XmlNode | null): SheetTheme {
  const theme: SheetTheme = new Map(Object.entries(DEFAULT_SHEET_THEME))
  const scheme = xml ? descendant(xml, 'clrScheme') : undefined
  if (scheme) {
    for (const entry of scheme.children) {
      const hex = attr(child(entry, 'srgbClr'), 'val') ?? attr(child(entry, 'sysClr'), 'lastClr')
      if (hex) theme.set(localName(entry.name), hex)
    }
  }
  return theme
}

/** Colour from a styles.xml <color> element (rgb/theme/indexed + tint). */
function styleColor(el: XmlNode | undefined, theme: SheetTheme): RGB | undefined {
  if (!el) return undefined
  if (isTruthyAttr(attr(el, 'auto'))) return undefined
  let hex: string | undefined
  const rgb = attr(el, 'rgb')
  if (rgb) hex = rgb.length === 8 ? rgb.slice(2) : rgb
  const themeIdx = attr(el, 'theme')
  if (!hex && themeIdx !== undefined) hex = theme.get(THEME_INDEX[Number(themeIdx)] ?? '')
  const indexed = attr(el, 'indexed')
  if (!hex && indexed !== undefined) hex = INDEXED_COLORS[Number(indexed)]
  if (!hex) return undefined
  const tint = Number(attr(el, 'tint') ?? '0') || 0
  if (tint > 0) hex = applyColorModifiers(hex, { tint: tint * 100000 })
  else if (tint < 0) hex = applyColorModifiers(hex, { shade: (1 + tint) * 100000 })
  return hexColor(hex)
}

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

function colName(c: number): string {
  let s = ''
  let x = c + 1
  while (x > 0) {
    const m = (x - 1) % 26
    s = String.fromCharCode(65 + m) + s
    x = Math.floor((x - 1) / 26)
  }
  return s
}

function richText(node: XmlNode | undefined): string {
  if (!node) return ''
  let s = ''
  const walk = (n: XmlNode) => {
    for (const c of n.children) {
      const nm = localName(c.name)
      if (nm === 'rPh' || nm === 'phoneticPr') continue
      if (nm === 't') s += textOf(c)
      else walk(c)
    }
  }
  walk(node)
  return s
}

function parseSharedStrings(xml: XmlNode | null): string[] {
  if (!xml) return []
  const root = child(xml, 'sst') ?? xml
  return childrenOf(root, 'si').map((si) => richText(si))
}

function isTruthyAttr(v: string | undefined): boolean {
  return v === '1' || v === 'true'
}

function parseStyles(xml: XmlNode | null, theme: SheetTheme): StyleBook {
  const fallback: Xf = { numFmtId: 0, bold: false, italic: false }
  const fmts = new Map<number, string>()
  if (!xml) return { xfs: [fallback], fmts }
  const root = child(xml, 'styleSheet') ?? xml

  for (const nf of childrenOf(child(root, 'numFmts') ?? root, 'numFmt')) {
    const id = Number(attr(nf, 'numFmtId'))
    const code = attr(nf, 'formatCode')
    if (Number.isFinite(id) && code) fmts.set(id, code)
  }
  // <b val="0"/> is explicitly not bold.
  const onOff = (f: XmlNode, name: string): boolean => {
    const el = child(f, name)
    return !!el && !['0', 'false', 'none'].includes(attr(el, 'val') ?? '')
  }
  const fonts = childrenOf(child(root, 'fonts') ?? root, 'font').map((f) => {
    const name = attr(child(f, 'name'), 'val') ?? ''
    const sz = Number(attr(child(f, 'sz'), 'val'))
    const u = child(f, 'u')
    return {
      bold: onOff(f, 'b'),
      italic: onOff(f, 'i'),
      strike: onOff(f, 'strike'),
      underline: u ? (attr(u, 'val') ?? 'single') !== 'none' : undefined,
      fontSize: Number.isFinite(sz) && sz > 0 ? sz : undefined,
      fontColor: styleColor(child(f, 'color'), theme),
      mono: /courier|consolas|menlo|monaco|mono/i.test(name) || undefined,
      serif: /times|georgia|garamond|serif|cambria|palatino/i.test(name) || undefined,
    }
  })
  const fills = childrenOf(child(root, 'fills') ?? root, 'fill').map((fill) => {
    const pattern = child(fill, 'patternFill')
    const patternType = attr(pattern, 'patternType') ?? 'none'
    if (patternType === 'none') return undefined
    if (patternType === 'solid') return styleColor(child(pattern, 'fgColor'), theme)
    // Pattern fills: foreground colour is the closest approximation.
    return styleColor(child(pattern, 'fgColor'), theme) ?? styleColor(child(pattern, 'bgColor'), theme)
  })
  const borderEdge = (el: XmlNode | undefined): BorderEdge | undefined => {
    if (!el) return undefined
    const style = attr(el, 'style')
    if (!style || style === 'none') return undefined
    return { style, color: styleColor(child(el, 'color'), theme) }
  }
  const borders = childrenOf(child(root, 'borders') ?? root, 'border').map((border) => {
    const out: CellBorders = {}
    for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
      const spec = borderEdge(child(border, edge))
      if (spec) out[edge] = spec
    }
    return Object.keys(out).length ? out : undefined
  })
  type ParsedXf = Xf & {
    xfId?: number
    applyNumberFormat?: boolean
    applyFont?: boolean
    applyFill?: boolean
    applyBorder?: boolean
    applyAlignment?: boolean
  }
  const parseXf = (xf: XmlNode): ParsedXf => {
    const fontId = Number(attr(xf, 'fontId') ?? '0') || 0
    const fillId = Number(attr(xf, 'fillId') ?? '0') || 0
    const borderId = Number(attr(xf, 'borderId') ?? '0') || 0
    const font = fonts[fontId]
    const alignment = child(xf, 'alignment')
    const h = attr(alignment, 'horizontal')
    const align: Align | undefined =
      h === 'center' || h === 'centerContinuous' ? 'center'
      : h === 'right' ? 'right'
      : h === 'left' ? 'left'
      : h === 'justify' || h === 'distributed' ? 'justify'
      : undefined
    const flag = (name: string) => {
      const v = attr(xf, name)
      return v === undefined ? undefined : isTruthyAttr(v)
    }
    const rotation = Number(attr(alignment, 'textRotation'))
    return {
      numFmtId: Number(attr(xf, 'numFmtId') ?? '0') || 0,
      bold: font?.bold ?? false,
      italic: font?.italic ?? false,
      strike: font?.strike,
      underline: font?.underline,
      fontSize: font?.fontSize,
      fontColor: font?.fontColor,
      mono: font?.mono,
      serif: font?.serif,
      fill: fills[fillId],
      borders: borders[borderId],
      align,
      wrapText: alignment ? isTruthyAttr(attr(alignment, 'wrapText')) : undefined,
      vertical: attr(alignment, 'vertical'),
      indent: Number(attr(alignment, 'indent') ?? '0') || undefined,
      rotation: Number.isFinite(rotation) && rotation !== 0 ? rotation : undefined,
      shrinkToFit: alignment ? isTruthyAttr(attr(alignment, 'shrinkToFit')) : undefined,
      xfId: attr(xf, 'xfId') !== undefined ? Number(attr(xf, 'xfId')) : undefined,
      applyNumberFormat: flag('applyNumberFormat'),
      applyFont: flag('applyFont'),
      applyFill: flag('applyFill'),
      applyBorder: flag('applyBorder'),
      applyAlignment: flag('applyAlignment'),
    }
  }
  // Named cell styles live in cellStyleXfs; a cellXfs entry inherits
  // from its xfId unless the matching apply* flag says its own value
  // wins. Generators often carry the format only in the style entry.
  const styleXfs = childrenOf(child(root, 'cellStyleXfs') ?? root, 'xf').map(parseXf)
  const parsed = childrenOf(child(root, 'cellXfs') ?? root, 'xf').map((xfNode): Xf => {
    const xf = parseXf(xfNode)
    const base = xf.xfId !== undefined ? styleXfs[xf.xfId] : undefined
    if (!base) return xf
    const fontFromBase = xf.applyFont === false
    const alignFromBase = xf.applyAlignment === false
    return {
      numFmtId: xf.applyNumberFormat === false ? base.numFmtId : xf.numFmtId,
      bold: fontFromBase ? base.bold : xf.bold,
      italic: fontFromBase ? base.italic : xf.italic,
      strike: fontFromBase ? base.strike : xf.strike,
      underline: fontFromBase ? base.underline : xf.underline,
      fontSize: fontFromBase ? base.fontSize : xf.fontSize,
      fontColor: fontFromBase ? base.fontColor : xf.fontColor,
      mono: fontFromBase ? base.mono : xf.mono,
      serif: fontFromBase ? base.serif : xf.serif,
      fill: xf.applyFill === false ? base.fill : xf.fill,
      borders: xf.applyBorder === false ? base.borders : xf.borders,
      align: alignFromBase ? base.align : xf.align,
      wrapText: alignFromBase ? base.wrapText : xf.wrapText,
      vertical: alignFromBase ? base.vertical : xf.vertical,
      indent: alignFromBase ? base.indent : xf.indent,
      rotation: alignFromBase ? base.rotation : xf.rotation,
      shrinkToFit: alignFromBase ? base.shrinkToFit : xf.shrinkToFit,
    }
  })
  return { xfs: parsed.length ? parsed : [fallback], fmts }
}

// ---------------------------------------------------------------------
// Number formats. Excel writes custom codes into <numFmts> but refers
// to built-in formats by id only — the code is not in the file at all,
// so the table below is part of the format, not an optimisation.

const BUILTIN_FORMATS: Record<number, string> = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  14: 'mm-dd-yy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'm/d/yy h:mm',
  37: '#,##0 ;(#,##0)',
  38: '#,##0 ;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;[Red](#,##0.00)',
  44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mmss.0',
  48: '##0.0E+0',
  49: '@',
}

function formatCodeFor(xf: Xf, fmts: Map<number, string>): string {
  return fmts.get(xf.numFmtId) ?? BUILTIN_FORMATS[xf.numFmtId] ?? 'General'
}

/** Split a format code into `;` sections, respecting quotes/escapes. */
function splitSections(code: string): string[] {
  const sections: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    if (ch === '"') quoted = !quoted
    if (ch === '\\' && !quoted) {
      cur += ch + (code[i + 1] ?? '')
      i++
      continue
    }
    if (ch === ';' && !quoted) {
      sections.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  sections.push(cur)
  return sections
}

/** Excel General: ~11 significant digits, scientific outside a range. */
function generalNumber(n: number): string {
  if (n === 0) return '0'
  const abs = Math.abs(n)
  if (abs >= 1e11 || abs < 0.0001) {
    const [mantissa, exp] = n.toExponential(5).split('e')
    const trimmed = mantissa.replace(/\.?0+$/, '')
    const e = Number(exp)
    return `${trimmed}E${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`
  }
  let s = n.toPrecision(11)
  if (s.includes('e') || s.includes('E')) s = n.toFixed(10)
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
  return s
}

type SerialParts = { date: string | null; time: string; totalSeconds: number }

function serialParts(n: number, date1904: boolean): SerialParts {
  const totalSeconds = Math.round(Math.abs(n) * 86400)
  const daySeconds = totalSeconds % 86400
  const hh = Math.floor(daySeconds / 3600)
  const mi = Math.floor((daySeconds % 3600) / 60)
  const ss = daySeconds % 60
  const time = `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
  const days = Math.floor(totalSeconds / 86400)
  let date: string | null = null
  if (!date1904 && days === 60) {
    // Excel's fictitious 1900-02-29 (the Lotus leap-year bug, kept for
    // compatibility). Display what Excel displays.
    date = '1900-02-29'
  } else if (days === 0 && n !== 0) {
    date = null // time-only serial
  } else {
    // 1900 system: serial 1 = 1900-01-01, with the leap bug shifting
    // everything from serial 61 on by a day. 1904 system: serial 0 =
    // 1904-01-01 (old Mac workbooks).
    const epoch = date1904
      ? Date.UTC(1904, 0, 1)
      : days < 60
        ? Date.UTC(1899, 11, 31)
        : Date.UTC(1899, 11, 30)
    const d = new Date(epoch + days * 86400000)
    if (!Number.isNaN(d.getTime())) {
      const yyyy = String(d.getUTCFullYear()).padStart(4, '0')
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
      const dd = String(d.getUTCDate()).padStart(2, '0')
      date = days === 0 ? `${yyyy}-${mm}-00` : `${yyyy}-${mm}-${dd}`
    }
  }
  return { date, time, totalSeconds }
}

/** True when a format code (one section) is a date/time format. */
function dateTimeKind(
  section: string,
): { date: boolean; time: boolean; seconds: boolean; elapsed: boolean } | null {
  const elapsed = /\[[hms]\]/i.test(section)
  const clean = section
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .toLowerCase()
  const hasDate = /[yd]/.test(clean) || (/m/.test(clean) && !/[hs]/.test(clean))
  const hasTime = elapsed || /[hs]/.test(clean) || /am\/pm|a\/p/.test(clean)
  if (!hasDate && !hasTime) return null
  return { date: hasDate, time: hasTime, seconds: /s/.test(clean) || elapsed, elapsed }
}

function formatDateTime(n: number, section: string, date1904: boolean): string | null {
  const kind = dateTimeKind(section)
  if (!kind) return null
  const parts = serialParts(n, date1904)
  if (kind.elapsed) {
    const totalH = Math.floor(parts.totalSeconds / 3600)
    const mi = Math.floor((parts.totalSeconds % 3600) / 60)
    const ss = parts.totalSeconds % 60
    return `${totalH}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
  }
  const time = kind.seconds ? parts.time : parts.time.slice(0, 5)
  if (kind.date && kind.time) return parts.date ? `${parts.date} ${time}` : time
  if (kind.date) return parts.date ?? time
  return time
}

/**
 * Renders one numeric format section. `value` is already the absolute
 * value; sign handling lives in formatNumber.
 */
function renderSection(value: number, rawSection: string): string {
  let section = rawSection
  // Locale/currency brackets: [$€-407] keeps the symbol; [Red], [$-409]
  // and conditions drop out (conditions are evaluated by the caller).
  section = section.replace(/\[\$([^\]\-]*)(?:-[^\]]*)?\]/g, (_m, sym: string) =>
    sym ? `"${sym}"` : '',
  )
  section = section.replace(/\[[^\]]*\]/g, '')

  type Tok = { kind: 'lit'; text: string } | { kind: 'num'; text: string }
  const toks: Tok[] = []
  let i = 0
  let percentCount = 0
  while (i < section.length) {
    const ch = section[i]
    if (ch === '"') {
      const end = section.indexOf('"', i + 1)
      toks.push({ kind: 'lit', text: section.slice(i + 1, end === -1 ? section.length : end) })
      i = end === -1 ? section.length : end + 1
    } else if (ch === '\\') {
      toks.push({ kind: 'lit', text: section[i + 1] ?? '' })
      i += 2
    } else if (ch === '_') {
      toks.push({ kind: 'lit', text: ' ' })
      i += 2 // skip the width-reference character
    } else if (ch === '*') {
      i += 2 // fill: drop marker and fill character
    } else if (ch === '%') {
      percentCount++
      toks.push({ kind: 'lit', text: '%' })
      i++
    } else if ('0#?,/E'.includes(ch) || (ch === '.' && /[0#?]/.test(section[i + 1] ?? ''))) {
      // A run of number-pattern characters (also the E+00 tail and
      // fraction ?/? forms). A '.' only joins when followed by a
      // placeholder, so a trailing literal period stays literal.
      let j = i
      while (j < section.length) {
        const c = section[j]
        if ('0#?,/E'.includes(c)) j++
        else if (c === '.' && /[0#?]/.test(section[j + 1] ?? '')) j++
        else if ((c === '+' || c === '-') && /E$/i.test(section.slice(i, j))) j++
        // Fraction patterns (# ?/?) contain a space before the ?/?.
        else if (c === ' ' && /^\?+\/\?+/.test(section.slice(j + 1))) j++
        else break
      }
      toks.push({ kind: 'num', text: section.slice(i, j) })
      i = j
    } else {
      toks.push({ kind: 'lit', text: ch })
      i++
    }
  }

  const numTok = toks.find((t): t is Extract<Tok, { kind: 'num' }> => t.kind === 'num')
  if (!numTok) {
    // Literal-only section (e.g. the "-" zero section of accounting).
    return toks.map((t) => t.text).join('').trim()
  }
  const pattern = numTok.text
  let scaled = value * 100 ** percentCount

  let numText: string
  const sci = /^([0#?.,]+)E([+-]?)(0+)$/i.exec(pattern)
  if (sci) {
    const decimals = (sci[1].split('.')[1] ?? '').length
    const [mantissa, exp] = scaled.toExponential(decimals).split('e')
    const e = Number(exp)
    numText = `${mantissa}E${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(sci[3].length, '0')}`
  } else if (pattern.includes('?/')) {
    const denomDigits = (pattern.split('/')[1] ?? '?').length
    const maxDenom = 10 ** denomDigits - 1
    const whole = Math.floor(scaled)
    const rest = scaled - whole
    let bestNum = 0
    let bestDen = 1
    let bestErr = Infinity
    for (let d = 1; d <= maxDenom; d++) {
      const num = Math.round(rest * d)
      const err = Math.abs(rest - num / d)
      if (err < bestErr) {
        bestErr = err
        bestNum = num
        bestDen = d
      }
    }
    if (bestNum === 0) numText = String(whole)
    else if (whole === 0) numText = `${bestNum}/${bestDen}`
    else numText = `${whole} ${bestNum}/${bestDen}`
  } else {
    const [intPatternRaw, decPattern = ''] = pattern.split('.')
    // Trailing commas in the integer pattern scale by 1000 each.
    const trailingCommas = (intPatternRaw.match(/,+$/) ?? [''])[0].length
    scaled /= 1000 ** trailingCommas
    const intPattern = intPatternRaw.replace(/,+$/, '')
    const grouping = /[0#?],[0#?]/.test(intPattern)
    const minIntDigits = (intPattern.match(/0/g) ?? []).length
    const decimals = decPattern.length
    const requiredDecimals = (decPattern.match(/0/g) ?? []).length
    if (scaled === 0 && /^[?]+$/.test(intPattern) && !decPattern) {
      // ?? placeholders render nothing for zero (accounting "-").
      numText = ''
      return toks
        .map((t) => (t === numTok ? numText : t.kind === 'num' ? '' : t.text))
        .join('')
        .trim()
    }
    const fixed = scaled.toFixed(decimals)
    let [intPart, decPart = ''] = fixed.split('.')
    while (decPart.length > requiredDecimals && decPart.endsWith('0')) decPart = decPart.slice(0, -1)
    if (intPart === '0' && minIntDigits === 0 && decPart) intPart = ''
    else intPart = intPart.padStart(Math.max(1, minIntDigits), '0')
    if (grouping) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    numText = decPart ? `${intPart}.${decPart}` : intPart
  }

  return toks
    .map((t) => (t === numTok ? numText : t.kind === 'num' ? '' : t.text))
    .join('')
    .trim()
}

function formatNumber(n: number, xf: Xf, fmts: Map<number, string>, date1904: boolean): string {
  return formatNumberCode(n, formatCodeFor(xf, fmts), date1904)
}

function formatNumberCode(n: number, code: string, date1904: boolean): string {
  if (!Number.isFinite(n)) return ''
  if (code === 'General' || code === '@') return generalNumber(n)
  const sections = splitSections(code)
  // Conditional sections ([>=1000]…;[<0]…;…) pick by condition.
  const conditionOf = (s: string) => /^\s*\[(>=|<=|<>|>|<|=)\s*(-?[\d.]+)\]/.exec(s)
  let section: string | undefined
  let signPrefix = ''
  if (sections.some((s) => conditionOf(s))) {
    for (const s of sections) {
      const m = conditionOf(s)
      if (!m) {
        section = s
        break
      }
      const threshold = Number(m[2])
      const ok =
        m[1] === '>='
          ? n >= threshold
          : m[1] === '<='
            ? n <= threshold
            : m[1] === '>'
              ? n > threshold
              : m[1] === '<'
                ? n < threshold
                : m[1] === '<>'
                  ? n !== threshold
                  : n === threshold
      if (ok) {
        section = s
        break
      }
    }
    section = section ?? sections[sections.length - 1]
    if (n < 0 && !section.includes('(')) signPrefix = '-'
  } else if (sections.length === 1) {
    section = sections[0]
    if (n < 0) signPrefix = '-'
  } else if (sections.length === 2) {
    section = n < 0 ? sections[1] : sections[0]
  } else {
    section = n > 0 ? sections[0] : n < 0 ? sections[1] : sections[2]
  }
  const dateText = formatDateTime(Math.abs(n), section, date1904)
  if (dateText !== null) return signPrefix + dateText
  return signPrefix + renderSection(Math.abs(n), section)
}

/**
 * A number format whose sections are all empty (`;;;`, the classic
 * "hide this value" format) displays nothing in Excel, so the cell
 * must not print either. Three empty sections hide numbers; a fourth
 * empty section also hides text.
 */
function isHiddenFormat(xf: Xf, fmts: Map<number, string>, isText: boolean): boolean {
  const sections = splitSections(formatCodeFor(xf, fmts))
  if (sections.length < (isText ? 4 : 3)) return false
  return sections.every((s) => s.replace(/"[^"]*"/g, '').trim() === '')
}

/** Applies the text (4th) section of a format to a text cell. */
function formatTextCell(text: string, xf: Xf, fmts: Map<number, string>): string {
  const sections = splitSections(formatCodeFor(xf, fmts))
  if (sections.length < 4) return text
  const section = sections[3]
  if (!section.includes('@')) return text
  return section
    .replace(/"([^"]*)"/g, '$1')
    .replace(/\\(.)/g, '$1')
    .replace('@', text)
    .trim()
}

// ---------------------------------------------------------------------
// Formulas without cached values. Generators other than Excel
// (openpyxl, reporting pipelines) write <f> with no <v>; rendering
// those cells blank silently deletes totals. Evaluate the common
// subset; anything else is shown as the formula text and disclosed.

type FormulaValue = number | string | boolean | null
type Ast =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'ref'; r: number; c: number; sheet?: string }
  | { kind: 'range'; r1: number; c1: number; r2: number; c2: number; sheet?: string; sheet2?: string }
  | { kind: 'name'; name: string }
  | { kind: 'call'; name: string; args: Ast[] }
  | { kind: 'bin'; op: string; left: Ast; right: Ast }
  | { kind: 'un'; op: string; arg: Ast }

class FormulaError extends Error {}

function parseFormula(source: string): Ast {
  const s = source.startsWith('=') ? source.slice(1) : source
  let pos = 0
  const peek = () => s[pos] ?? ''
  const skipWs = () => {
    while (peek() === ' ') pos++
  }
  const expect = (ch: string) => {
    skipWs()
    if (peek() !== ch) throw new FormulaError(`expected ${ch}`)
    pos++
  }

  const parseExpr = (): Ast => parseComparison()
  const parseComparison = (): Ast => {
    let left = parseConcat()
    for (;;) {
      skipWs()
      const two = s.slice(pos, pos + 2)
      const op = ['<>', '<=', '>='].includes(two) ? two : ['=', '<', '>'].includes(peek()) ? peek() : null
      if (!op) return left
      pos += op.length
      left = { kind: 'bin', op, left, right: parseConcat() }
    }
  }
  const parseConcat = (): Ast => {
    let left = parseAddSub()
    for (;;) {
      skipWs()
      if (peek() !== '&') return left
      pos++
      left = { kind: 'bin', op: '&', left, right: parseAddSub() }
    }
  }
  const parseAddSub = (): Ast => {
    let left = parseMulDiv()
    for (;;) {
      skipWs()
      const op = peek()
      if (op !== '+' && op !== '-') return left
      pos++
      left = { kind: 'bin', op, left, right: parseMulDiv() }
    }
  }
  const parseMulDiv = (): Ast => {
    let left = parsePower()
    for (;;) {
      skipWs()
      const op = peek()
      if (op !== '*' && op !== '/') return left
      pos++
      left = { kind: 'bin', op, left, right: parsePower() }
    }
  }
  const parsePower = (): Ast => {
    const left = parseUnary()
    skipWs()
    if (peek() !== '^') return left
    pos++
    return { kind: 'bin', op: '^', left, right: parsePower() }
  }
  const parseUnary = (): Ast => {
    skipWs()
    const op = peek()
    if (op === '-' || op === '+') {
      pos++
      return { kind: 'un', op, arg: parseUnary() }
    }
    let node = parsePrimary()
    skipWs()
    while (peek() === '%') {
      pos++
      node = { kind: 'un', op: '%', arg: node }
      skipWs()
    }
    return node
  }
  const parsePrimary = (): Ast => {
    skipWs()
    const ch = peek()
    if (ch === '(') {
      pos++
      const node = parseExpr()
      expect(')')
      return node
    }
    if (ch === '"') {
      let value = ''
      pos++
      for (;;) {
        if (pos >= s.length) throw new FormulaError('unterminated string')
        if (s[pos] === '"') {
          if (s[pos + 1] === '"') {
            value += '"'
            pos += 2
            continue
          }
          pos++
          break
        }
        value += s[pos++]
      }
      return { kind: 'str', value }
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(s[pos + 1] ?? ''))) {
      const numMatch = /^\d*\.?\d+(?:[eE][+-]?\d+)?/.exec(s.slice(pos))!
      pos += numMatch[0].length
      return { kind: 'num', value: Number(numMatch[0]) }
    }
    if (ch === '#') {
      const errMatch = /^#[A-Z/!?]+/.exec(s.slice(pos))
      if (errMatch) {
        pos += errMatch[0].length
        return { kind: 'str', value: errMatch[0] }
      }
      throw new FormulaError('bad error literal')
    }
    // Sheet-qualified reference: 'Sheet Name'!A1, Sheet1!A1:B2,
    // 3-D Sheet1:Sheet3!A1.
    let sheet: string | undefined
    let sheet2: string | undefined
    if (ch === "'") {
      let name = ''
      pos++
      for (;;) {
        if (pos >= s.length) throw new FormulaError('unterminated sheet name')
        if (s[pos] === "'") {
          if (s[pos + 1] === "'") { name += "'"; pos += 2; continue }
          pos++
          break
        }
        name += s[pos++]
      }
      if (peek() !== '!') throw new FormulaError('quoted name without sheet reference')
      pos++
      sheet = name
      const refText = /^\$?[A-Za-z]{1,3}\$?\d+/.exec(s.slice(pos))
      if (!refText) throw new FormulaError('bad cross-sheet reference')
      pos += refText[0].length
      const first = cellRef(refText[0].replace(/\$/g, ''))
      skipWs()
      if (peek() === ':') {
        pos++
        skipWs()
        const secondMatch = /^(?:'[^']+'|[A-Za-z0-9_]+!)?\$?[A-Za-z]{1,3}\$?\d+/.exec(s.slice(pos))
        if (!secondMatch) throw new FormulaError('bad range')
        pos += secondMatch[0].length
        const second = cellRef(secondMatch[0].split('!').pop()!.replace(/\$/g, ''))
        return {
          kind: 'range',
          r1: Math.min(first.r, second.r), c1: Math.min(first.c, second.c),
          r2: Math.max(first.r, second.r), c2: Math.max(first.c, second.c),
          sheet,
        }
      }
      return { kind: 'ref', r: first.r, c: first.c, sheet }
    }
    const nameMatch = /^[A-Za-z_$][A-Za-z0-9_.$]*/.exec(s.slice(pos))
    if (!nameMatch) throw new FormulaError(`unexpected character ${ch}`)
    const name = nameMatch[0]
    pos += name.length
    skipWs()
    if (peek() === '!' || peek() === ':') {
      // Sheet1!A1 or Sheet1:Sheet3!A1 (a colon here is only a 3-D
      // sheet range; cell ranges are handled after the ref below).
      let firstSheet = name
      if (peek() === ':') {
        const rest = /^:([A-Za-z0-9_]+)!/.exec(s.slice(pos))
        if (rest) {
          sheet2 = rest[1]
          pos += rest[0].length
          sheet = firstSheet
        }
      }
      if (sheet === undefined && peek() === '!') {
        pos++
        sheet = firstSheet
      }
      if (sheet !== undefined) {
        skipWs()
        const refText = /^\$?[A-Za-z]{1,3}\$?\d+/.exec(s.slice(pos))
        if (!refText) throw new FormulaError('bad cross-sheet reference')
        pos += refText[0].length
        const first = cellRef(refText[0].replace(/\$/g, ''))
        skipWs()
        if (peek() === ':') {
          pos++
          skipWs()
          const secondMatch = /^(?:[A-Za-z0-9_]+!)?\$?[A-Za-z]{1,3}\$?\d+/.exec(s.slice(pos))
          if (!secondMatch) throw new FormulaError('bad range')
          pos += secondMatch[0].length
          const second = cellRef(secondMatch[0].split('!').pop()!.replace(/\$/g, ''))
          return {
            kind: 'range',
            r1: Math.min(first.r, second.r), c1: Math.min(first.c, second.c),
            r2: Math.max(first.r, second.r), c2: Math.max(first.c, second.c),
            sheet, sheet2,
          }
        }
        return { kind: 'ref', r: first.r, c: first.c, sheet }
      }
    }
    if (peek() === '(') {
      pos++
      const args: Ast[] = []
      skipWs()
      if (peek() !== ')') {
        for (;;) {
          // Omitted argument (IF(a,,b)) reads as empty.
          skipWs()
          if (peek() === ',' || peek() === ';' || peek() === ')') args.push({ kind: 'str', value: '' })
          else args.push(parseExpr())
          skipWs()
          if (peek() === ',' || peek() === ';') {
            pos++
            continue
          }
          break
        }
      }
      expect(')')
      return { kind: 'call', name: name.toUpperCase().replace(/^_XLFN\./, ''), args }
    }
    if (/^TRUE$/i.test(name)) return { kind: 'bool', value: true }
    if (/^FALSE$/i.test(name)) return { kind: 'bool', value: false }
    const refMatch = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(name)
    if (!refMatch) return { kind: 'name', name }
    const first = cellRef(`${refMatch[1]}${refMatch[2]}`)
    skipWs()
    if (peek() === ':') {
      pos++
      skipWs()
      const secondMatch = /^\$?[A-Za-z]{1,3}\$?\d+/.exec(s.slice(pos))
      if (!secondMatch) throw new FormulaError('bad range')
      pos += secondMatch[0].length
      const second = cellRef(secondMatch[0].replace(/\$/g, ''))
      return {
        kind: 'range',
        r1: Math.min(first.r, second.r),
        c1: Math.min(first.c, second.c),
        r2: Math.max(first.r, second.r),
        c2: Math.max(first.c, second.c),
      }
    }
    return { kind: 'ref', r: first.r, c: first.c }
  }

  const ast = parseExpr()
  skipWs()
  if (pos < s.length) throw new FormulaError('trailing characters')
  return ast
}

/** Shifts relative references in a shared formula by (dr, dc). */
function shiftFormula(source: string, dr: number, dc: number): string {
  return source.replace(
    /("(?:[^"]|"")*")|(\$?)([A-Za-z]{1,3})(\$?)(\d+)(\()?/g,
    (m, str: string, colAbs: string, col: string, rowAbs: string, row: string, paren: string) => {
      if (str || paren) return m
      const pos = cellRef(`${col}${row}`)
      const c = colAbs ? pos.c : pos.c + dc
      const r = rowAbs ? pos.r : pos.r + dr
      if (c < 0 || r < 0) return '#REF!'
      return `${colAbs}${colName(c)}${rowAbs}${r + 1}`
    },
  )
}

export type FormulaLookup = {
  cell: (sheet: string | undefined, r: number, c: number) => FormulaValue
  range: (sheet: string | undefined, sheet2: string | undefined, r1: number, c1: number, r2: number, c2: number) => FormulaValue[]
  name: (name: string) => FormulaValue | FormulaValue[]
  onVolatile?: () => void
}

function evaluateFormula(source: string, lookup: FormulaLookup, date1904: boolean): FormulaValue {
  const ast = parseFormula(source)
  const toNumber = (v: FormulaValue): number => {
    if (v === null) return 0
    if (typeof v === 'number') return v
    if (typeof v === 'boolean') return v ? 1 : 0
    const n = Number(v.trim().replace(/%$/, '')) / (v.trim().endsWith('%') ? 100 : 1)
    if (v.trim() !== '' && Number.isFinite(n)) return n
    throw new FormulaError('text in arithmetic')
  }
  const toText = (v: FormulaValue): string => {
    if (v === null) return ''
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
    if (typeof v === 'number') return generalNumber(v)
    return v
  }
  const flatten = (node: Ast): FormulaValue[] => {
    if (node.kind === 'range') {
      if ((node.r2 - node.r1 + 1) * (node.c2 - node.c1 + 1) > 1_000_000) {
        throw new FormulaError('range too large')
      }
      return lookup.range(node.sheet, node.sheet2, node.r1, node.c1, node.r2, node.c2)
    }
    if (node.kind === 'name') {
      const value = lookup.name(node.name)
      return Array.isArray(value) ? value : [value]
    }
    return [evalNode(node)]
  }
  const criteriaMatch = (value: FormulaValue, criteria: FormulaValue): boolean => {
    if (typeof criteria === 'number' || typeof criteria === 'boolean') return value === criteria
    const crit = toText(criteria)
    const opMatch = /^(>=|<=|<>|>|<|=)(.*)$/.exec(crit)
    if (opMatch && opMatch[2] !== '' && Number.isFinite(Number(opMatch[2]))) {
      if (typeof value !== 'number') return false
      const threshold = Number(opMatch[2])
      switch (opMatch[1]) {
        case '>=': return value >= threshold
        case '<=': return value <= threshold
        case '<>': return value !== threshold
        case '>': return value > threshold
        case '<': return value < threshold
        default: return value === threshold
      }
    }
    if (crit === '<>') return value !== null && value !== ''
    if (crit === '=') return value === null || value === ''
    // Wildcards * and ? (with ~ escape), case-insensitive like Excel.
    const pattern = crit
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/~\*/g, '\u0001')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')
      .replace(/\u0001/g, '\\*')
    return new RegExp(`^${pattern}$`, 'i').test(toText(value))
  }

  const evalNode = (node: Ast): FormulaValue => {
    switch (node.kind) {
      case 'num':
        return node.value
      case 'str':
        return node.value
      case 'bool':
        return node.value
      case 'ref':
        return lookup.cell(node.sheet, node.r, node.c)
      case 'name': {
        const value = lookup.name(node.name)
        if (Array.isArray(value)) throw new FormulaError('named range outside function')
        return value
      }
      case 'range':
        throw new FormulaError('range outside function')
      case 'un': {
        const v = toNumber(evalNode(node.arg))
        return node.op === '-' ? -v : node.op === '%' ? v / 100 : v
      }
      case 'bin': {
        if (node.op === '&') return toText(evalNode(node.left)) + toText(evalNode(node.right))
        const l = evalNode(node.left)
        const r = evalNode(node.right)
        if (['=', '<>', '<', '>', '<=', '>='].includes(node.op)) {
          const cmp =
            typeof l === 'string' || typeof r === 'string'
              ? toText(l).localeCompare(toText(r), undefined, { sensitivity: 'accent' })
              : toNumber(l) - toNumber(r)
          return node.op === '=' ? cmp === 0
            : node.op === '<>' ? cmp !== 0
            : node.op === '<' ? cmp < 0
            : node.op === '>' ? cmp > 0
            : node.op === '<=' ? cmp <= 0
            : cmp >= 0
        }
        const a = toNumber(l)
        const b = toNumber(r)
        if (node.op === '/' && b === 0) return '#DIV/0!'
        const result =
          node.op === '+' ? a + b : node.op === '-' ? a - b : node.op === '*' ? a * b : node.op === '/' ? a / b : a ** b
        if (!Number.isFinite(result)) throw new FormulaError('non-finite result')
        return result
      }
      case 'call': {
        const name = node.name
        const arg = (i: number) => (node.args[i] ? evalNode(node.args[i]) : null)
        const num = (i: number) => toNumber(arg(i))
        // Lazy / special forms first.
        if (name === 'IF') {
          if (node.args.length < 2) throw new FormulaError('IF needs arguments')
          const cond = arg(0)
          const truthy = typeof cond === 'boolean' ? cond : toNumber(cond) !== 0
          if (truthy) return arg(1)
          return node.args[2] ? arg(2) : false
        }
        if (name === 'IFERROR' || name === 'IFNA') {
          try {
            const value = arg(0)
            if (typeof value === 'string' && value.startsWith('#')) return arg(1)
            return value
          } catch {
            return arg(1)
          }
        }
        if (name === 'IFS') {
          for (let i = 0; i + 1 < node.args.length; i += 2) {
            const cond = arg(i)
            if (typeof cond === 'boolean' ? cond : toNumber(cond) !== 0) return arg(i + 1)
          }
          return '#N/A'
        }
        if (name === 'SWITCH') {
          const subject = arg(0)
          for (let i = 1; i + 1 < node.args.length; i += 2) {
            if (criteriaMatch(subject, arg(i))) return arg(i + 1)
          }
          return node.args.length % 2 === 0 ? arg(node.args.length - 1) : '#N/A'
        }
        if (name === 'CHOOSE') {
          const idx = Math.trunc(num(0))
          if (idx < 1 || idx >= node.args.length) throw new FormulaError('CHOOSE index')
          return arg(idx)
        }
        if (name === 'AND' || name === 'OR') {
          const values = node.args.flatMap(flatten).filter((v) => v !== null && v !== '')
          if (!values.length) throw new FormulaError(`${name} of nothing`)
          const bools = values.map((v) => (typeof v === 'boolean' ? v : toNumber(v) !== 0))
          return name === 'AND' ? bools.every(Boolean) : bools.some(Boolean)
        }
        if (name === 'SUMIF' || name === 'COUNTIF' || name === 'AVERAGEIF') {
          const range = flatten(node.args[0])
          const criteria = arg(1)
          const sumRange = node.args[2] ? flatten(node.args[2]) : range
          let total = 0
          let count = 0
          range.forEach((value, i) => {
            if (!criteriaMatch(value, criteria)) return
            count++
            const add = sumRange[i]
            if (typeof add === 'number') total += add
          })
          if (name === 'COUNTIF') return count
          if (name === 'AVERAGEIF') {
            if (!count) return '#DIV/0!'
            return total / count
          }
          return total
        }
        if (name === 'SUMIFS' || name === 'COUNTIFS' || name === 'AVERAGEIFS' || name === 'MAXIFS' || name === 'MINIFS') {
          const isCount = name === 'COUNTIFS'
          const target = isCount ? flatten(node.args[0]) : flatten(node.args[0])
          const pairs: { range: FormulaValue[]; criteria: FormulaValue }[] = []
          for (let i = isCount ? 0 : 1; i + 1 < node.args.length; i += 2) {
            pairs.push({ range: flatten(node.args[i]), criteria: arg(i + 1) })
          }
          let total = 0
          let count = 0
          let extreme: number | undefined
          target.forEach((value, i) => {
            if (!pairs.every((pair) => criteriaMatch(pair.range[i] ?? null, pair.criteria))) return
            count++
            if (typeof value === 'number') {
              total += value
              extreme = extreme === undefined ? value : name === 'MAXIFS' ? Math.max(extreme, value) : Math.min(extreme, value)
            }
          })
          if (isCount) return count
          if (name === 'SUMIFS') return total
          if (name === 'AVERAGEIFS') return count ? total / count : '#DIV/0!'
          return extreme ?? 0
        }
        if (name === 'VLOOKUP' || name === 'HLOOKUP' || name === 'XLOOKUP') {
          const rangeNode = node.args[name === 'XLOOKUP' ? 1 : 1]
          const valuesNode = node.args[name === 'XLOOKUP' ? 2 : 1]
          const rangeValues = flatten(rangeNode)
          const cols = rangeNode.kind === 'range' ? rangeNode.c2 - rangeNode.c1 + 1 : 1
          const rows = rangeNode.kind === 'range' ? rangeNode.r2 - rangeNode.r1 + 1 : rangeValues.length
          const needle = arg(0)
          if (name === 'XLOOKUP') {
            const returns = flatten(valuesNode)
            const idx = rangeValues.findIndex((v) => criteriaMatch(v, needle))
            if (idx === -1) return node.args[3] ? arg(3) : '#N/A'
            return returns[idx] ?? null
          }
          const colIdx = Math.trunc(num(2)) - 1
          const exact = node.args[3] ? !(typeof arg(3) === 'boolean' ? arg(3) : toNumber(arg(3)) !== 0) : false
          if (name === 'VLOOKUP') {
            let found = -1
            for (let r = 0; r < rows; r++) {
              const cell = rangeValues[r * cols]
              if (exact ? criteriaMatch(cell, needle) : typeof cell === 'number' && typeof needle === 'number' && cell <= needle) found = r
              if (exact && found !== -1) break
            }
            if (found === -1 || colIdx < 0 || colIdx >= cols) return '#N/A'
            return rangeValues[found * cols + colIdx] ?? null
          }
          let found = -1
          for (let c = 0; c < cols; c++) {
            const cell = rangeValues[c]
            if (exact ? criteriaMatch(cell, needle) : typeof cell === 'number' && typeof needle === 'number' && cell <= needle) found = c
            if (exact && found !== -1) break
          }
          if (found === -1 || colIdx < 0 || colIdx >= rows) return '#N/A'
          return rangeValues[colIdx * cols + found] ?? null
        }
        if (name === 'INDEX') {
          const rangeNode = node.args[0]
          const values = flatten(rangeNode)
          const cols = rangeNode.kind === 'range' ? rangeNode.c2 - rangeNode.c1 + 1 : 1
          const rows = rangeNode.kind === 'range' ? rangeNode.r2 - rangeNode.r1 + 1 : values.length
          let r = Math.trunc(num(1)) - 1
          let c = node.args[2] ? Math.trunc(num(2)) - 1 : 0
          if (cols === 1 && node.args[2] === undefined) { /* single column */ }
          else if (rows === 1 && node.args[2] === undefined) { c = r; r = 0 }
          if (r < 0 || c < 0 || r >= rows || c >= cols) return '#REF!'
          return values[r * cols + c] ?? null
        }
        if (name === 'MATCH' || name === 'XMATCH') {
          const needle = arg(0)
          const values = flatten(node.args[1])
          const matchType = node.args[2] ? Math.trunc(num(2)) : name === 'XMATCH' ? 0 : 1
          if (matchType === 0) {
            const idx = values.findIndex((v) => criteriaMatch(v, needle))
            return idx === -1 ? '#N/A' : idx + 1
          }
          let found = -1
          values.forEach((v, i) => {
            if (typeof v !== 'number' || typeof needle !== 'number') return
            if (matchType === 1 && v <= needle) found = i
            if (matchType === -1 && v >= needle && found === -1) found = i
          })
          return found === -1 ? '#N/A' : found + 1
        }
        if (name === 'SUMPRODUCT') {
          const arrays = node.args.map((a) => flatten(a))
          const length = arrays[0]?.length ?? 0
          let total = 0
          for (let i = 0; i < length; i++) {
            let product = 1
            for (const array of arrays) {
              const v = array[i]
              product *= typeof v === 'number' ? v : 0
            }
            total += product
          }
          return total
        }
        if (name === 'SUBTOTAL') {
          const fn = Math.trunc(num(0)) % 100
          const values = node.args.slice(1).flatMap(flatten)
          const numbers = values.filter((v): v is number => typeof v === 'number')
          switch (fn) {
            case 1: return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : '#DIV/0!'
            case 2: return numbers.length
            case 3: return values.filter((v) => v !== null && v !== '').length
            case 4: return numbers.length ? Math.max(...numbers) : 0
            case 5: return numbers.length ? Math.min(...numbers) : 0
            case 6: return numbers.reduce((a, b) => a * b, 1)
            case 9: return numbers.reduce((a, b) => a + b, 0)
            default: throw new FormulaError(`SUBTOTAL ${fn}`)
          }
        }
        if (name === 'TEXT') {
          return formatNumberCode(num(0), toText(arg(1)), date1904)
        }
        if (name === 'TODAY' || name === 'NOW') {
          lookup.onVolatile?.()
          const now = new Date()
          const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
          const serial = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - epoch) / 86400000
          return name === 'TODAY' ? serial : serial + (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400
        }
        if (name === 'RAND' || name === 'RANDBETWEEN' || name === 'OFFSET' || name === 'INDIRECT') {
          // Volatile/indirect: a made-up value would be wrong output.
          throw new FormulaError(`volatile function ${name}`)
        }

        const values = node.args.flatMap(flatten)
        const numbers = values.filter((v): v is number => typeof v === 'number')
        const first = values[0] ?? null
        switch (name) {
          case 'SUM': return numbers.reduce((a, b) => a + b, 0)
          case 'PRODUCT': return numbers.reduce((a, b) => a * b, 1)
          case 'AVERAGE':
            if (!numbers.length) return '#DIV/0!'
            return numbers.reduce((a, b) => a + b, 0) / numbers.length
          case 'AVERAGEA': {
            const usable = values.filter((v) => v !== null && v !== '')
            if (!usable.length) return '#DIV/0!'
            return usable.reduce<number>((a, v) => a + (typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : 0), 0) / usable.length
          }
          case 'MIN': return numbers.length ? Math.min(...numbers) : 0
          case 'MAX': return numbers.length ? Math.max(...numbers) : 0
          case 'MEDIAN': {
            if (!numbers.length) return '#NUM!'
            const sorted = [...numbers].sort((a, b) => a - b)
            const mid = Math.floor(sorted.length / 2)
            return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
          }
          case 'MODE': {
            const counts = new Map<number, number>()
            for (const n of numbers) counts.set(n, (counts.get(n) ?? 0) + 1)
            let best: number | undefined
            let bestCount = 1
            for (const [n, c] of counts) if (c > bestCount) { best = n; bestCount = c }
            return best ?? '#N/A'
          }
          case 'LARGE':
          case 'SMALL': {
            const k = Math.trunc(toNumber(values[values.length - 1] ?? null))
            const sorted = [...numbers.slice(0, -0 || undefined)].sort((a, b) => a - b)
            // numbers includes k when k came from a literal in args;
            // recompute from the first argument only.
            const source = flatten(node.args[0]).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b)
            void sorted
            if (k < 1 || k > source.length) return '#NUM!'
            return name === 'LARGE' ? source[source.length - k] : source[k - 1]
          }
          case 'COUNT': return numbers.length
          case 'COUNTA': return values.filter((v) => v !== null && v !== '').length
          case 'COUNTBLANK': return values.filter((v) => v === null || v === '').length
          case 'ABS': return Math.abs(toNumber(first))
          case 'SIGN': return Math.sign(toNumber(first))
          case 'SQRT': {
            const v = toNumber(first)
            if (v < 0) return '#NUM!'
            return Math.sqrt(v)
          }
          case 'EXP': return Math.exp(toNumber(first))
          case 'LN': return toNumber(first) > 0 ? Math.log(toNumber(first)) : '#NUM!'
          case 'LOG10': return toNumber(first) > 0 ? Math.log10(toNumber(first)) : '#NUM!'
          case 'LOG': return toNumber(first) > 0 ? Math.log(toNumber(first)) / Math.log(toNumber(values[1] ?? 10)) : '#NUM!'
          case 'PI': return Math.PI
          case 'INT': return Math.floor(toNumber(first))
          case 'TRUNC': {
            const digits = Math.trunc(toNumber(values[1] ?? null))
            const factor = 10 ** digits
            return Math.trunc(toNumber(first) * factor) / factor
          }
          case 'ROUND':
          case 'ROUNDUP':
          case 'ROUNDDOWN': {
            const v = toNumber(first)
            const digits = Math.trunc(toNumber(values[1] ?? null))
            const factor = 10 ** digits
            const scaled = Math.abs(v) * factor
            const rounded = name === 'ROUND' ? Math.round(scaled) : name === 'ROUNDUP' ? Math.ceil(scaled) : Math.floor(scaled)
            return (Math.sign(v) * rounded) / factor
          }
          case 'CEILING':
          case 'FLOOR':
          case 'MROUND': {
            const v = toNumber(first)
            const multiple = toNumber(values[1] ?? 1) || 1
            const fn = name === 'CEILING' ? Math.ceil : name === 'FLOOR' ? Math.floor : Math.round
            return fn(v / multiple) * multiple
          }
          case 'MOD': {
            const a = toNumber(first)
            const b = toNumber(values[1] ?? null)
            if (b === 0) return '#DIV/0!'
            return a - b * Math.floor(a / b)
          }
          case 'POWER': return toNumber(first) ** toNumber(values[1] ?? null)
          case 'GCD':
          case 'LCM': {
            const ints = numbers.map((n) => Math.abs(Math.trunc(n)))
            const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
            if (name === 'GCD') return ints.reduce(gcd, 0)
            return ints.reduce((a, b) => (a === 0 || b === 0 ? 0 : (a / gcd(a, b)) * b), 1)
          }
          case 'STDEV':
          case 'STDEVP':
          case 'STDEV.S':
          case 'STDEV.P':
          case 'VAR':
          case 'VARP':
          case 'VAR.S':
          case 'VAR.P': {
            const population = name.endsWith('P')
            if (numbers.length < (population ? 1 : 2)) return '#DIV/0!'
            const mean = numbers.reduce((a, b) => a + b, 0) / numbers.length
            const variance = numbers.reduce((a, n) => a + (n - mean) ** 2, 0) / (numbers.length - (population ? 0 : 1))
            return name.startsWith('STDEV') ? Math.sqrt(variance) : variance
          }
          case 'DATE': {
            const y = Math.trunc(toNumber(values[0] ?? null))
            const m = Math.trunc(toNumber(values[1] ?? null))
            const d = Math.trunc(toNumber(values[2] ?? null))
            const ms = Date.UTC(y < 1900 ? y + 1900 : y, m - 1, d)
            const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
            return Math.round((ms - epoch) / 86400000)
          }
          case 'TIME': {
            const h = toNumber(values[0] ?? null)
            const m = toNumber(values[1] ?? null)
            const sec = toNumber(values[2] ?? null)
            return ((h * 3600 + m * 60 + sec) % 86400) / 86400
          }
          case 'YEAR':
          case 'MONTH':
          case 'DAY': {
            const parts = serialParts(toNumber(first), date1904)
            if (!parts.date) throw new FormulaError('not a date')
            const [y, m, d] = parts.date.split('-').map(Number)
            return name === 'YEAR' ? y : name === 'MONTH' ? m : d
          }
          case 'HOUR':
          case 'MINUTE':
          case 'SECOND': {
            const parts = serialParts(toNumber(first), date1904)
            const [h, m, sec] = parts.time.split(':').map(Number)
            return name === 'HOUR' ? h : name === 'MINUTE' ? m : sec
          }
          case 'WEEKDAY': {
            const parts = serialParts(toNumber(first), date1904)
            if (!parts.date) throw new FormulaError('not a date')
            const [y, m, d] = parts.date.split('-').map(Number)
            const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
            const type = Math.trunc(toNumber(values[1] ?? 1)) || 1
            return type === 2 ? ((day + 6) % 7) + 1 : type === 3 ? (day + 6) % 7 : day + 1
          }
          case 'EDATE':
          case 'EOMONTH': {
            const parts = serialParts(toNumber(first), date1904)
            if (!parts.date) throw new FormulaError('not a date')
            const [y, m, d] = parts.date.split('-').map(Number)
            const months = Math.trunc(toNumber(values[1] ?? null))
            const target = name === 'EDATE'
              ? new Date(Date.UTC(y, m - 1 + months, d))
              : new Date(Date.UTC(y, m + months, 0))
            const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
            return Math.round((target.getTime() - epoch) / 86400000)
          }
          case 'DATEDIF': {
            const a = serialParts(toNumber(values[0] ?? null), date1904)
            const b = serialParts(toNumber(values[1] ?? null), date1904)
            if (!a.date || !b.date) throw new FormulaError('not a date')
            const unit = toText(values[2] ?? 'D').toUpperCase()
            const [ay, am, ad] = a.date.split('-').map(Number)
            const [by, bm, bd] = b.date.split('-').map(Number)
            if (unit === 'D') return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000)
            if (unit === 'M') return (by - ay) * 12 + (bm - am) - (bd < ad ? 1 : 0)
            if (unit === 'Y') return by - ay - (bm < am || (bm === am && bd < ad) ? 1 : 0)
            throw new FormulaError(`DATEDIF unit ${unit}`)
          }
          case 'LEN': return toText(first).length
          case 'LEFT': return toText(first).slice(0, Math.max(0, Math.trunc(toNumber(values[1] ?? 1))))
          case 'RIGHT': {
            const text = toText(first)
            const count = Math.max(0, Math.trunc(toNumber(values[1] ?? 1)))
            return count === 0 ? '' : text.slice(-count)
          }
          case 'MID': {
            const start = Math.max(1, Math.trunc(toNumber(values[1] ?? 1)))
            const count = Math.max(0, Math.trunc(toNumber(values[2] ?? null)))
            return toText(first).slice(start - 1, start - 1 + count)
          }
          case 'UPPER': return toText(first).toUpperCase()
          case 'LOWER': return toText(first).toLowerCase()
          case 'PROPER': return toText(first).replace(/\b\w/g, (ch) => ch.toUpperCase())
          case 'TRIM': return toText(first).trim().replace(/\s+/g, ' ')
          case 'REPT': return toText(first).repeat(Math.max(0, Math.min(10000, Math.trunc(toNumber(values[1] ?? null)))))
          case 'CONCAT':
          case 'CONCATENATE': return values.map(toText).join('')
          case 'TEXTJOIN': {
            const delimiter = toText(values[0] ?? '')
            const ignoreEmpty = typeof values[1] === 'boolean' ? values[1] : toNumber(values[1] ?? null) !== 0
            const parts = node.args.slice(2).flatMap(flatten).map(toText)
            return (ignoreEmpty ? parts.filter(Boolean) : parts).join(delimiter)
          }
          case 'SUBSTITUTE': {
            const text = toText(first)
            const from = toText(values[1] ?? '')
            const to = toText(values[2] ?? '')
            return from ? text.split(from).join(to) : text
          }
          case 'FIND':
          case 'SEARCH': {
            const needle = toText(first)
            const haystack = toText(values[1] ?? '')
            const start = Math.max(1, Math.trunc(toNumber(values[2] ?? 1)))
            const idx = name === 'FIND'
              ? haystack.indexOf(needle, start - 1)
              : haystack.toLowerCase().indexOf(needle.toLowerCase(), start - 1)
            return idx === -1 ? '#VALUE!' : idx + 1
          }
          case 'VALUE': {
            const n = Number(toText(first).replace(/[$,]/g, ''))
            return Number.isFinite(n) ? n : '#VALUE!'
          }
          case 'ISNUMBER': return typeof first === 'number'
          case 'ISTEXT': return typeof first === 'string' && first !== ''
          case 'ISBLANK': return first === null || first === ''
          case 'ISERROR':
          case 'ISERR':
          case 'ISNA': return typeof first === 'string' && first.startsWith('#')
          case 'NOT': return !(typeof first === 'boolean' ? first : toNumber(first) !== 0)
          case 'TRUE': return true
          case 'FALSE': return false
          case 'NA': return '#N/A'
          default:
            throw new FormulaError(`unsupported function ${name}`)
        }
      }
    }
  }
  return evalNode(ast)
}

// ---------------------------------------------------------------------

type RawCell = {
  r: number
  c: number
  type: string
  v: string
  formula?: string
  xf: Xf
}

function parseRawCells(xml: XmlNode, styles: StyleBook): RawCell[] {
  const root = child(xml, 'worksheet') ?? xml
  const sheetData = child(root, 'sheetData')
  const raw: RawCell[] = []
  const sharedFormulas = new Map<string, { r: number; c: number; formula: string }>()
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
      const xf = styles.xfs[styleIdx] ?? { numFmtId: 0, bold: false, italic: false }
      const v = type === 'inlineStr' ? richText(child(c, 'is')) : textOf(child(c, 'v'))
      const f = child(c, 'f')
      let formula: string | undefined
      if (f) {
        const fText = textOf(f).trim()
        const si = attr(f, 'si')
        if (attr(f, 't') === 'shared' && si !== undefined) {
          if (fText) {
            sharedFormulas.set(si, { r: pos.r, c: pos.c, formula: fText })
            formula = fText
          } else {
            const master = sharedFormulas.get(si)
            if (master) formula = shiftFormula(master.formula, pos.r - master.r, pos.c - master.c)
          }
        } else if (fText) {
          formula = fText
        }
      }
      raw.push({ r: pos.r, c: pos.c, type, v, formula, xf })
    }
  }
  return raw
}

type DefinedName = { sheetIndex?: number; r1: number; c1: number; r2: number; c2: number }

type WorkbookContext = {
  value: (sheetIndex: number, r: number, c: number) => FormulaValue
  formulasCalculated: () => number
  volatileCount: () => number
}

/**
 * Cross-sheet formula resolution: every visible sheet's raw cells are
 * available to every other sheet's formulas (Sheet2!A1, 3-D ranges,
 * defined names), with circular-reference detection across sheets.
 * Hidden sheets are not loaded, so a formula referencing one fails
 * loudly as formula text rather than leaking hidden values.
 */
function createWorkbookContext(
  sheets: { name: string; xml: XmlNode }[],
  shared: string[],
  styles: StyleBook,
  date1904: boolean,
  definedNames: Map<string, DefinedName>,
): WorkbookContext {
  const rawBySheet = sheets.map((sheet) => {
    const map = new Map<string, RawCell>()
    for (const cell of parseRawCells(sheet.xml, styles)) map.set(`${cell.r}:${cell.c}`, cell)
    return map
  })
  const indexByName = new Map(sheets.map((sheet, i) => [sheet.name.toLowerCase(), i]))
  const resolved = new Map<string, FormulaValue>()
  const resolving = new Set<string>()
  let formulasCalculated = 0
  let volatile = 0

  const value = (sheetIndex: number, r: number, c: number): FormulaValue => {
    const key = `${sheetIndex}:${r}:${c}`
    if (resolved.has(key)) return resolved.get(key)!
    if (resolving.has(key)) throw new FormulaError('circular reference')
    const cell = rawBySheet[sheetIndex]?.get(`${r}:${c}`)
    if (!cell) return null
    resolving.add(key)
    try {
      let result: FormulaValue = null
      if (cell.v !== '') {
        if (cell.type === 's') result = shared[Number(cell.v)] ?? ''
        else if (cell.type === 'inlineStr' || cell.type === 'str' || cell.type === 'e' || cell.type === 'd') result = cell.v
        else if (cell.type === 'b') result = cell.v === '1'
        else {
          const n = Number(cell.v)
          result = Number.isFinite(n) ? n : cell.v
        }
      } else if (!cell.formula && cell.type === 'str') {
        result = ''
      }
      if (cell.formula && result === null) {
        result = evaluateFormula(
          cell.formula,
          {
            cell: (sheet, rr, cc) => {
              const idx = sheet === undefined ? sheetIndex : indexByName.get(sheet.toLowerCase())
              if (idx === undefined) throw new FormulaError(`unknown sheet ${sheet}`)
              return value(idx, rr, cc)
            },
            range: (sheet, sheet2, r1, c1, r2, c2) => {
              const start = sheet === undefined ? sheetIndex : indexByName.get(sheet.toLowerCase())
              const end = sheet2 === undefined ? start : indexByName.get(sheet2.toLowerCase())
              if (start === undefined || end === undefined) throw new FormulaError('unknown sheet in range')
              const out: FormulaValue[] = []
              for (let si = Math.min(start, end); si <= Math.max(start, end); si++) {
                for (let rr = r1; rr <= r2; rr++) {
                  for (let cc = c1; cc <= c2; cc++) out.push(value(si, rr, cc))
                }
              }
              return out
            },
            name: (name) => {
              const def = definedNames.get(name.toLowerCase())
              if (!def) throw new FormulaError(`unknown name ${name}`)
              const si = def.sheetIndex ?? sheetIndex
              if (def.r1 === def.r2 && def.c1 === def.c2) return value(si, def.r1, def.c1)
              const out: FormulaValue[] = []
              for (let rr = def.r1; rr <= def.r2; rr++) {
                for (let cc = def.c1; cc <= def.c2; cc++) out.push(value(si, rr, cc))
              }
              return out
            },
            onVolatile: () => volatile++,
          },
          date1904,
        )
        formulasCalculated++
      }
      resolved.set(key, result)
      return result
    } finally {
      resolving.delete(key)
    }
  }
  return { value, formulasCalculated: () => formulasCalculated, volatileCount: () => volatile }
}

type SheetImage = { r: number; c: number; xOff: number; yOff: number; w: number; h: number; img: PDFImage }

type GridResult = {
  cells: Map<number, Map<number, Cell>>
  merges: Merge[]
  rowLabels: number[] | undefined
  rowMarkers: Map<number, string>
  colMarkers: Map<number, string>
  excludedHidden: number
  warnings: string[]
  /** Compressed-axis layout, aligned with cells/merges coordinates. */
  colWidthsPt: (number | undefined)[]
  rowHeightsPt: (number | undefined)[]
  rowMap: Map<number, number>
  colMap: Map<number, number>
  page: {
    w: number
    h: number
    marginTop: number
    marginBottom: number
    marginLeft: number
    marginRight: number
    fitToWidth: number
    fitToHeight: number
    scale?: number
    gridLines: boolean
    headings: boolean
    oddHeader?: string
    oddFooter?: string
  }
  printTitleRows?: [number, number]
  printTitleCols?: [number, number]
}

const PAPER_SIZES: Record<number, [number, number]> = {
  1: [612, 792], // Letter
  5: [612, 1008], // Legal
  8: [841.89, 1190.55], // A3
  9: [595.28, 841.89], // A4
  11: [420.94, 595.28], // A5
  13: [516, 728], // B5
}

function parseGrid(
  xml: XmlNode,
  styles: StyleBook,
  opts: {
    date1904: boolean
    printArea?: Merge | null
    printTitles?: { rows?: [number, number]; cols?: [number, number] }
    workbook: WorkbookContext
    sheetIndex: number
    hyperlinks: Map<string, { uri?: string; location?: string }>
  },
): GridResult {
  const root = child(xml, 'worksheet') ?? xml
  const sheetData = child(root, 'sheetData')
  const warnings: string[] = []

  // Sheet format / page setup.
  const sheetFormat = child(root, 'sheetFormatPr')
  const defaultColWidthUnits = Number(attr(sheetFormat, 'defaultColWidth') ?? '8.43') || 8.43
  const baseColWidth = Number(attr(sheetFormat, 'baseColWidth') ?? '8') || 8
  const defaultRowHeight = Number(attr(sheetFormat, 'defaultRowHeight') ?? '15') || 15
  const pageSetup = child(root, 'pageSetup')
  const sheetPr = child(root, 'sheetPr')
  const fitToPage = isTruthyAttr(attr(child(sheetPr, 'pageSetUpPr'), 'fitToPage'))
  const paperSize = Number(attr(pageSetup, 'paperSize') ?? '9') || 9
  let [pageW, pageH] = PAPER_SIZES[paperSize] ?? PAPER_SIZES[9]
  const orientation = attr(pageSetup, 'orientation')
  // No explicit setup: keep the tool's landscape-A4 convention.
  if (!pageSetup || !orientation) {
    ;[pageW, pageH] = [841.89, 595.28]
  } else if (orientation === 'landscape' && pageW < pageH) {
    ;[pageW, pageH] = [pageH, pageW]
  } else if (orientation === 'portrait' && pageW > pageH) {
    ;[pageW, pageH] = [pageH, pageW]
  }
  const pageMargins = child(root, 'pageMargins')
  const marginPt = (name: string, fallback: number) => {
    const v = Number(attr(pageMargins, name))
    return Number.isFinite(v) && attr(pageMargins, name) !== undefined ? v * 72 : fallback
  }
  const sheetView = child(child(root, 'sheetViews'), 'sheetView')
  const printOptions = child(root, 'printOptions')
  const headerFooter = child(root, 'headerFooter')
  const page = {
    w: pageW,
    h: pageH,
    marginTop: marginPt('top', 24),
    marginBottom: marginPt('bottom', 24),
    marginLeft: marginPt('left', 24),
    marginRight: marginPt('right', 24),
    fitToWidth: fitToPage ? Number(attr(pageSetup, 'fitToWidth') ?? '0') || 0 : 0,
    fitToHeight: fitToPage ? Number(attr(pageSetup, 'fitToHeight') ?? '0') || 0 : 0,
    scale: !fitToPage && attr(pageSetup, 'scale') ? (Number(attr(pageSetup, 'scale')) || 100) / 100 : undefined,
    gridLines: attr(sheetView, 'showGridLines') !== '0' && attr(printOptions, 'gridLines') !== '0',
    headings: isTruthyAttr(attr(printOptions, 'headings')),
    oddHeader: textOf(child(headerFooter, 'oddHeader')).trim() || undefined,
    oddFooter: textOf(child(headerFooter, 'oddFooter')).trim() || undefined,
  }

  // Hidden rows/columns must not print (Excel print behaviour, and a
  // privacy issue: that is where salaries/answer keys get parked).
  const hiddenCols = new Set<number>()
  const explicitColWidths = new Map<number, number>()
  for (const col of childrenOf(child(root, 'cols'), 'col')) {
    const width = attr(col, 'width')
    const min = Math.max(1, Number(attr(col, 'min') ?? '1') || 1)
    const max = Math.min(16384, Number(attr(col, 'max') ?? String(min)) || min)
    const hidden = isTruthyAttr(attr(col, 'hidden')) || (width !== undefined && Number(width) === 0)
    for (let c = min; c <= max; c++) {
      if (hidden) hiddenCols.add(c - 1)
      else if (width !== undefined && Number(width) > 0 && isTruthyAttr(attr(col, 'customWidth'))) {
        // Width units are characters of the default font (~7pt each).
        explicitColWidths.set(c - 1, Number(width) * 7 + 5)
      }
    }
  }
  const hiddenRows = new Set<number>()
  const explicitRowHeights = new Map<number, number>()
  {
    let lastRow = -1
    for (const row of childrenOf(sheetData, 'row')) {
      const rAttr = attr(row, 'r')
      const r = rAttr ? Math.max(0, Number(rAttr) - 1) : lastRow + 1
      lastRow = r
      const ht = attr(row, 'ht')
      if (isTruthyAttr(attr(row, 'hidden')) || (ht !== undefined && Number(ht) === 0)) hiddenRows.add(r)
      else if (ht !== undefined && Number(ht) > 0) explicitRowHeights.set(r, Number(ht))
    }
  }
  void baseColWidth
  void defaultColWidthUnits
  void defaultRowHeight

  const raw = parseRawCells(xml, styles)
  const printArea = opts.printArea ?? null
  const inPrintArea = (r: number, c: number) =>
    !printArea || (r >= printArea.r1 && r <= printArea.r2 && c >= printArea.c1 && c <= printArea.c2)

  const visible: { r: number; c: number; cell: Cell }[] = []
  const styledEmpty: { r: number; c: number; cell: Cell }[] = []
  let excludedHidden = 0
  let formulasShown = 0
  const formulasBefore = opts.workbook.formulasCalculated()
  for (const cell of raw) {
    let value: FormulaValue
    let formulaFailed = false
    try {
      value = opts.workbook.value(opts.sheetIndex, cell.r, cell.c)
    } catch {
      value = null
      formulaFailed = !!cell.formula
    }
    const isText = typeof value === 'string'
    if (hiddenRows.has(cell.r) || hiddenCols.has(cell.c) || isHiddenFormat(cell.xf, styles.fmts, isText)) {
      if (value !== null && value !== '') excludedHidden++
      continue
    }
    if (!inPrintArea(cell.r, cell.c)) continue
    if (value === null && !formulaFailed) {
      // Styled-but-empty cells (fill/border) print in Excel when they
      // fall inside the printed range; keep them, bounded below.
      if (cell.xf.fill || cell.xf.borders) {
        styledEmpty.push({ r: cell.r, c: cell.c, cell: { text: '', numeric: false, xf: cell.xf } })
      }
      continue
    }
    let text: string
    let numeric = false
    if (formulaFailed) {
      text = `=${cell.formula}`
      formulasShown++
    } else if (typeof value === 'number') {
      text = formatNumber(value, cell.xf, styles.fmts, opts.date1904)
      numeric = true
    } else if (typeof value === 'boolean') {
      text = value ? 'TRUE' : 'FALSE'
    } else {
      text = formatTextCell(value ?? '', cell.xf, styles.fmts)
    }
    if (!text && !cell.xf.fill && !cell.xf.borders) continue
    visible.push({
      r: cell.r,
      c: cell.c,
      cell: { text, numeric, xf: cell.xf, link: opts.hyperlinks.get(`${cell.r}:${cell.c}`) },
    })
  }
  // Bound styled empties to the value bounding box (or print area) so
  // a formatted far-away cell cannot explode the page count (H8).
  if (visible.length || printArea) {
    const rows = visible.map((v) => v.r)
    const cols = visible.map((v) => v.c)
    const r1 = printArea?.r1 ?? Math.min(...rows)
    const r2 = printArea?.r2 ?? Math.max(...rows)
    const c1 = printArea?.c1 ?? Math.min(...cols)
    const c2 = printArea?.c2 ?? Math.max(...cols)
    for (const empty of styledEmpty) {
      if (empty.r >= r1 && empty.r <= r2 && empty.c >= c1 && empty.c <= c2) visible.push(empty)
    }
  }
  const formulasCalculated = opts.workbook.formulasCalculated() - formulasBefore
  if (formulasCalculated > 0) {
    warnings.push(
      `${formulasCalculated} formula${formulasCalculated === 1 ? '' : 's'} had no cached value and ${formulasCalculated === 1 ? 'was' : 'were'} calculated`,
    )
  }
  if (formulasShown > 0) {
    warnings.push(
      `${formulasShown} formula${formulasShown === 1 ? '' : 's'} without cached values could not be calculated and ${formulasShown === 1 ? 'is' : 'are'} shown as formula text`,
    )
  }

  // Merges, clipped to the print area and to visible rows/columns.
  const rawMerges: Merge[] = []
  for (const mc of descendants(xml, 'mergeCell')) {
    const ref = attr(mc, 'ref')
    if (!ref) continue
    const [a, b] = ref.split(':')
    if (!a || !b) continue
    const p1 = cellRef(a)
    const p2 = cellRef(b)
    let r1 = Math.min(p1.r, p2.r)
    let r2 = Math.max(p1.r, p2.r)
    let c1 = Math.min(p1.c, p2.c)
    let c2 = Math.max(p1.c, p2.c)
    if (printArea) {
      r1 = Math.max(r1, printArea.r1)
      r2 = Math.min(r2, printArea.r2)
      c1 = Math.max(c1, printArea.c1)
      c2 = Math.min(c2, printArea.c2)
      if (r1 > r2 || c1 > c2) continue
    }
    const firstVisible = (hidden: Set<number>, from: number, to: number) => {
      let i = from
      while (i <= to && hidden.has(i)) i++
      return i
    }
    const lastVisible = (hidden: Set<number>, from: number, to: number) => {
      let i = to
      while (i >= from && hidden.has(i)) i--
      return i
    }
    const vr1 = firstVisible(hiddenRows, r1, r2)
    const vr2 = lastVisible(hiddenRows, r1, r2)
    const vc1 = firstVisible(hiddenCols, c1, c2)
    const vc2 = lastVisible(hiddenCols, c1, c2)
    if (vr1 > vr2 || vc1 > vc2) continue
    rawMerges.push({ r1: vr1, c1: vc1, r2: vr2, c2: vc2 })
  }

  const occupiedRows = new Set<number>()
  const occupiedCols = new Set<number>()
  for (const { r, c } of visible) {
    occupiedRows.add(r)
    occupiedCols.add(c)
  }
  for (const m of rawMerges) {
    if (m.r2 - m.r1 <= 200) for (let r = m.r1; r <= m.r2; r++) occupiedRows.add(r)
    else {
      occupiedRows.add(m.r1)
      occupiedRows.add(m.r2)
    }
    if (m.c2 - m.c1 <= 200) for (let c = m.c1; c <= m.c2; c++) occupiedCols.add(c)
    else {
      occupiedCols.add(m.c1)
      occupiedCols.add(m.c2)
    }
  }
  // Print titles are always occupied (they repeat on every page).
  if (opts.printTitles?.rows) {
    for (let r = opts.printTitles.rows[0]; r <= opts.printTitles.rows[1]; r++) {
      if (!hiddenRows.has(r)) occupiedRows.add(r)
    }
  }
  if (opts.printTitles?.cols) {
    for (let c = opts.printTitles.cols[0]; c <= opts.printTitles.cols[1]; c++) {
      if (!hiddenCols.has(c)) occupiedCols.add(c)
    }
  }

  const compressAxis = (
    occupied: Set<number>,
    hidden: Set<number>,
    unit: string,
  ): { map: Map<number, number>; labels: (number | null)[]; markers: Map<number, string>; omitted: number; originals: (number | null)[] } => {
    const map = new Map<number, number>()
    const labels: (number | null)[] = []
    const markers = new Map<number, string>()
    const originals: (number | null)[] = []
    let omitted = 0
    if (!occupied.size) return { map, labels, markers, omitted, originals }
    const sorted = [...occupied].sort((a, b) => a - b)
    const pushIndex = (old: number) => {
      map.set(old, labels.length)
      labels.push(old + 1)
      originals.push(old)
    }
    const pushMarker = (count: number) => {
      markers.set(labels.length, `… ${count} empty ${unit}${count === 1 ? '' : 's'} omitted …`)
      labels.push(null)
      originals.push(null)
      omitted += count
    }
    let prev = -1
    for (const idx of sorted) {
      const empties: number[] = []
      for (let i = prev + 1; i < idx; i++) if (!hidden.has(i)) empties.push(i)
      if (prev === -1) {
        if (empties.length > EMPTY_BAND_KEEP) pushMarker(empties.length)
        else for (const e of empties) pushIndex(e)
      } else if (empties.length > EMPTY_BAND_KEEP) {
        pushIndex(empties[0])
        pushMarker(empties.length - 1)
      } else {
        for (const e of empties) pushIndex(e)
      }
      pushIndex(idx)
      prev = idx
    }
    return { map, labels, markers, omitted, originals }
  }

  const rowAxis = compressAxis(occupiedRows, hiddenRows, 'row')
  const colAxis = compressAxis(occupiedCols, hiddenCols, 'column')
  if (rowAxis.omitted > 0 || colAxis.omitted > 0) {
    const parts: string[] = []
    if (rowAxis.omitted > 0) parts.push(`${rowAxis.omitted} empty rows`)
    if (colAxis.omitted > 0) parts.push(`${colAxis.omitted} empty columns`)
    warnings.push(`long empty bands collapsed (${parts.join(', ')} omitted, marked in the PDF)`)
  }

  const cells = new Map<number, Map<number, Cell>>()
  for (const { r, c, cell } of visible) {
    const cr = rowAxis.map.get(r)
    const cc = colAxis.map.get(c)
    if (cr === undefined || cc === undefined) continue
    let rowMap = cells.get(cr)
    if (!rowMap) {
      rowMap = new Map()
      cells.set(cr, rowMap)
    }
    rowMap.set(cc, cell)
  }
  const merges: Merge[] = []
  for (const m of rawMerges) {
    const r1 = rowAxis.map.get(m.r1)
    const r2 = rowAxis.map.get(m.r2)
    const c1 = colAxis.map.get(m.c1)
    const c2 = colAxis.map.get(m.c2)
    if (r1 === undefined || r2 === undefined || c1 === undefined || c2 === undefined) continue
    merges.push({ r1, c1, r2, c2 })
  }

  const needsLabels = hiddenRows.size > 0 || rowAxis.markers.size > 0 || (rowAxis.labels[0] ?? 1) !== 1
  const compressedRange = (
    range: [number, number] | undefined,
    map: Map<number, number>,
  ): [number, number] | undefined => {
    if (!range) return undefined
    const a = map.get(range[0])
    const b = map.get(range[1])
    return a !== undefined && b !== undefined ? [a, b] : undefined
  }
  return {
    cells,
    merges,
    rowLabels: needsLabels ? rowAxis.labels.map((l) => l ?? 0) : undefined,
    rowMarkers: rowAxis.markers,
    colMarkers: colAxis.markers,
    excludedHidden,
    warnings,
    colWidthsPt: colAxis.originals.map((original) =>
      original === null ? 90 : explicitColWidths.get(original),
    ),
    rowHeightsPt: rowAxis.originals.map((original) =>
      original === null ? undefined : explicitRowHeights.get(original),
    ),
    rowMap: rowAxis.map,
    colMap: colAxis.map,
    page,
    printTitleRows: compressedRange(opts.printTitles?.rows, rowAxis.map),
    printTitleCols: compressedRange(opts.printTitles?.cols, colAxis.map),
  }
}

function renderSheet(
  doc: PDFDocument,
  fonts: OfficeFonts,
  name: string,
  grid: GridResult,
  opts: { links: LinkRect[]; images: SheetImage[]; sheetStartPage: () => number },
): { pages: number; warnings: string[] } {
  const { cells, merges, rowLabels, rowMarkers, colMarkers, page: setup } = grid
  const warnings: string[] = []
  let pages = 0
  const PAGE_W = setup.w
  const PAGE_H = setup.h
  const marginLeft = setup.marginLeft
  const marginRight = setup.marginRight
  const marginTop = setup.marginTop
  const marginBottom = setup.marginBottom
  const showGutter = setup.headings || !!rowLabels || rowMarkers.size > 0
  const gutter = showGutter ? GUTTER : 0
  const contentW = PAGE_W - marginLeft - marginRight - gutter
  const contentH = PAGE_H - marginTop - marginBottom - 18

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
  for (const r of rowMarkers.keys()) if (r > maxRow) maxRow = r
  for (const c of colMarkers.keys()) if (c > maxCol) maxCol = c

  if (maxRow < 0 || maxCol < 0) {
    const page = doc.addPage([PAGE_W, PAGE_H])
    pages++
    page.drawText(safeText(name), { x: marginLeft, y: PAGE_H - marginTop - 8, size: 9, font: fonts.bold, color: MUTED })
    page.drawText('This worksheet is empty.', { x: marginLeft, y: PAGE_H - marginTop - 30, size: 10, font: fonts.regular, color: INK })
    return { pages, warnings }
  }

  const mergeByTopLeft = new Map<string, Merge>()
  for (const m of merges) {
    if (m.c2 > m.c1 || m.r2 > m.r1) mergeByTopLeft.set(`${m.r1}:${m.c1}`, m)
  }
  const spanOf = (r: number, c: number) => mergeByTopLeft.get(`${r}:${c}`)

  const fontForCell = (xf: Xf) =>
    xf.mono ? fonts.mono
    : xf.serif
      ? xf.bold && xf.italic ? fonts.serifBoldItalic : xf.bold ? fonts.serifBold : xf.italic ? fonts.serifItalic : fonts.serif
      : xf.bold && xf.italic ? fonts.boldItalic
      : xf.bold ? fonts.bold
      : xf.italic ? fonts.italic
      : fonts.regular
  const cellFontSize = (xf: Xf) => Math.max(6, Math.min(28, xf.fontSize ?? CELL_FONT + 2)) * 0.82

  // Column widths: explicit widths win; the rest are estimated from
  // measured text (not character count, so CJK/wide glyphs are sane).
  let colWidths: number[] = []
  let anyExplicit = false
  for (let c = 0; c <= maxCol; c++) {
    const explicit = grid.colWidthsPt[c]
    if (explicit !== undefined) {
      colWidths.push(Math.max(14, explicit))
      anyExplicit = true
    } else {
      colWidths.push(0)
    }
  }
  for (const [r, row] of cells) {
    for (const [c, cell] of row) {
      if (grid.colWidthsPt[c] !== undefined) continue
      const m = spanOf(r, c)
      const cols = m ? m.c2 - m.c1 + 1 : 1
      const size = cellFontSize(cell.xf)
      const longest = Math.max(
        ...cell.text.split('\n').map((line) => fontForCell(cell.xf).widthOfTextAtSize(safeText(line), size)),
        0,
      )
      const need = Math.min(340, longest / cols + 10)
      if (need > colWidths[c]) colWidths[c] = need
    }
  }
  for (let c = 0; c <= maxCol; c++) {
    if (!colWidths[c]) colWidths[c] = colMarkers.has(c) ? 90 : 42
    colWidths[c] = Math.max(28, colWidths[c])
  }
  if (rowMarkers.size && colWidths.length) colWidths[0] = Math.max(colWidths[0], 150)
  let totalWidth = colWidths.reduce((a, b) => a + b, 0)
  if (!anyExplicit && totalWidth < contentW) {
    const factor = Math.min(2.2, contentW / totalWidth)
    colWidths = colWidths.map((w) => w * factor)
    totalWidth = colWidths.reduce((a, b) => a + b, 0)
  }
  const colPrefix = prefixSums(colWidths)
  const cellWidthFor = (r: number, c: number): number => {
    const m = spanOf(r, c)
    const c2 = m ? m.c2 : c
    return (colPrefix[c2 + 1] ?? totalWidth) - (colPrefix[c] ?? 0)
  }
  // No-wrap text overflows into empty neighbours in Excel.
  const overflowWidthFor = (r: number, c: number): number => {
    let width = cellWidthFor(r, c)
    const row = cells.get(r)
    for (let cc = c + 1; cc <= maxCol; cc++) {
      const neighbour = row?.get(cc)
      if (neighbour && neighbour.text) break
      if (spanOf(r, cc)) break
      width += colWidths[cc]
    }
    return width
  }

  type PreparedCell = { lines: TextLine[]; size: number; height: number }
  const prepared = new Map<string, PreparedCell>()
  const prepare = (r: number, c: number, cell: Cell): PreparedCell => {
    const key = `${r}:${c}`
    const cached = prepared.get(key)
    if (cached) return cached
    let size = cellFontSize(cell.xf)
    const indentPt = (cell.xf.indent ?? 0) * 8
    const wrap = cell.xf.wrapText === true
    let width = Math.max(16, cellWidthFor(r, c) - 8 - indentPt)
    if (!wrap && !cell.numeric) width = Math.max(width, overflowWidthFor(r, c) - 8 - indentPt)
    if (cell.xf.shrinkToFit && cell.text) {
      const longest = Math.max(
        ...cell.text.split('\n').map((line) => fontForCell(cell.xf).widthOfTextAtSize(safeText(line), size)),
        1,
      )
      if (longest > width) size = Math.max(5, size * (width / longest))
    }
    const text = cell.xf.rotation === 255 ? [...cell.text].join('\n') : cell.text
    const lines = text
      ? wrapRuns(
          [{
            text,
            size,
            bold: cell.xf.bold,
            italic: cell.xf.italic,
            underline: cell.xf.underline,
            strike: cell.xf.strike,
            color: cell.xf.fontColor,
            mono: cell.xf.mono,
            serif: cell.xf.serif,
          }],
          wrap || cell.numeric ? width : Math.max(width, 4000),
          fonts,
          { size },
        )
      : []
    const result = { lines, size, height: linesHeight(lines, size) }
    prepared.set(key, result)
    return result
  }

  const rowHeights = new Array<number>(maxRow + 1).fill(16)
  for (let r = 0; r <= maxRow; r++) {
    const explicit = grid.rowHeightsPt[r]
    if (explicit !== undefined) rowHeights[r] = Math.max(8, explicit)
  }
  for (const [r, row] of cells) {
    for (const [c, cell] of row) {
      if (grid.rowHeightsPt[r] !== undefined) continue
      const m = spanOf(r, c)
      const rowsSpanned = m ? m.r2 - m.r1 + 1 : 1
      const h = Math.max(16, (prepare(r, c, cell).height + 6) / rowsSpanned)
      if (h > rowHeights[r]) rowHeights[r] = h
    }
  }
  const rowPrefix = prefixSums(rowHeights)

  // Fit-to-page / explicit scale.
  let scale = setup.scale ?? 1
  if (setup.fitToWidth > 0) {
    scale = Math.min(scale, (contentW * setup.fitToWidth) / Math.max(1, totalWidth))
  }
  if (setup.fitToHeight > 0) {
    scale = Math.min(scale, (contentH * setup.fitToHeight) / Math.max(1, rowPrefix[maxRow + 1]))
  }
  scale = Math.max(0.2, Math.min(1, scale))

  // Page slices, with print titles repeated.
  const titleCols = grid.printTitleCols
  const titleRows = grid.printTitleRows
  const titleColList = titleCols ? range(titleCols[0], titleCols[1]) : []
  const titleRowList = titleRows ? range(titleRows[0], titleRows[1]) : []
  const titleWidth = titleColList.reduce((a, c) => a + colWidths[c] * scale, 0)
  const titleHeight = titleRowList.reduce((a, r) => a + rowHeights[r] * scale, 0)

  function range(a: number, b: number): number[] {
    return Array.from({ length: b - a + 1 }, (_, i) => a + i)
  }
  const colSlices: number[][] = []
  {
    let c = 0
    while (c <= maxCol) {
      if (titleCols && c >= titleCols[0] && c <= titleCols[1]) {
        c = titleCols[1] + 1
        continue
      }
      const slice: number[] = []
      let used = titleWidth
      while (c <= maxCol) {
        if (titleCols && c >= titleCols[0] && c <= titleCols[1]) break
        const w = colWidths[c] * scale
        if (slice.length && used + w > contentW) break
        // Prefer not to cut a merge: extend the slice to the merge
        // end when it fits within 1.5 pages, else clip-draw.
        slice.push(c)
        used += w
        c++
      }
      if (!slice.length) slice.push(c++)
      colSlices.push([...titleColList, ...slice])
    }
    if (!colSlices.length) colSlices.push(titleColList)
  }
  const rowSlices: number[][] = []
  {
    let r = 0
    while (r <= maxRow) {
      if (titleRows && r >= titleRows[0] && r <= titleRows[1]) {
        r = titleRows[1] + 1
        continue
      }
      const slice: number[] = []
      let used = titleHeight
      while (r <= maxRow) {
        if (titleRows && r >= titleRows[0] && r <= titleRows[1]) break
        const h = rowHeights[r] * scale
        if (slice.length && used + h > contentH) break
        slice.push(r)
        used += h
        r++
      }
      if (!slice.length) slice.push(r++)
      rowSlices.push([...titleRowList, ...slice])
    }
    if (!rowSlices.length) rowSlices.push(titleRowList)
  }
  const totalSheetPages = Math.min(MAX_PAGES_PER_SHEET, colSlices.length * rowSlices.length)
  let truncated = colSlices.length * rowSlices.length > MAX_PAGES_PER_SHEET

  const headerFooterText = (template: string, pageNumber: number): { left: string; center: string; right: string } => {
    const sections = { left: '', center: '', right: '' }
    let current: keyof typeof sections = 'center'
    const parts = template.split(/&([LCR])/)
    const expand = (text: string) =>
      text
        .replace(/&A/g, name)
        .replace(/&P/g, String(pageNumber))
        .replace(/&N/g, String(totalSheetPages))
        .replace(/&D/g, new Date().toISOString().slice(0, 10))
        .replace(/&T/g, new Date().toISOString().slice(11, 16))
        .replace(/&"[^"]*"/g, '')
        .replace(/&\d+/g, '')
        .replace(/&[A-Za-z]/g, '')
        .replace(/&&/g, '&')
    if (parts.length === 1) sections.center = expand(parts[0])
    else {
      sections.left = expand(parts[0])
      for (let i = 1; i < parts.length; i += 2) {
        current = parts[i] === 'L' ? 'left' : parts[i] === 'R' ? 'right' : 'center'
        sections[current] = expand(parts[i + 1] ?? '')
      }
    }
    return sections
  }

  let sheetPageNumber = 0
  outer: for (const colSlice of colSlices) {
    for (const rowSlice of rowSlices) {
      if (pages >= MAX_PAGES_PER_SHEET) {
        truncated = true
        break outer
      }
      sheetPageNumber++
      const page = doc.addPage([PAGE_W, PAGE_H])
      pages++
      const tableTop = PAGE_H - marginTop - 18
      page.drawText(safeText(name), { x: marginLeft, y: PAGE_H - marginTop - 8, size: 9, font: fonts.bold, color: MUTED })
      if (setup.oddHeader) {
        const hf = headerFooterText(setup.oddHeader, sheetPageNumber)
        drawHeaderFooter(page, hf, PAGE_H - marginTop / 2)
      }
      if (setup.oddFooter) {
        const hf = headerFooterText(setup.oddFooter, sheetPageNumber)
        drawHeaderFooter(page, hf, marginBottom / 2)
      }
      function drawHeaderFooter(
        target: PDFPage,
        hf: { left: string; center: string; right: string },
        yPos: number,
      ) {
        const size = 9
        if (hf.left) target.drawText(safeText(hf.left), { x: marginLeft, y: yPos, size, font: fonts.regular, color: MUTED })
        if (hf.center) {
          const w = fonts.regular.widthOfTextAtSize(safeText(hf.center), size)
          target.drawText(safeText(hf.center), { x: (PAGE_W - w) / 2, y: yPos, size, font: fonts.regular, color: MUTED })
        }
        if (hf.right) {
          const w = fonts.regular.widthOfTextAtSize(safeText(hf.right), size)
          target.drawText(safeText(hf.right), { x: PAGE_W - marginRight - w, y: yPos, size, font: fonts.regular, color: MUTED })
        }
      }

      const xOf = new Map<number, number>()
      {
        let x = marginLeft + gutter
        for (const c of colSlice) {
          xOf.set(c, x)
          x += colWidths[c] * scale
        }
      }
      const yTopOf = new Map<number, number>()
      {
        let y = tableTop
        for (const r of rowSlice) {
          yTopOf.set(r, y)
          y -= rowHeights[r] * scale
        }
      }
      const sliceRight = marginLeft + gutter + colSlice.reduce((a, c) => a + colWidths[c] * scale, 0)
      const sliceBottom = tableTop - rowSlice.reduce((a, r) => a + rowHeights[r] * scale, 0)

      // Merges intersecting this slice (possibly clipped by it).
      const mergesHere = merges.filter(
        (m) =>
          (m.c2 > m.c1 || m.r2 > m.r1) &&
          colSlice.some((c) => c >= m.c1 && c <= m.c2) &&
          rowSlice.some((r) => r >= m.r1 && r <= m.r2),
      )
      const covered = new Set<string>()
      for (const m of mergesHere) {
        for (const r of rowSlice) {
          for (const c of colSlice) {
            if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2 && !(r === m.r1 && c === m.c1)) {
              covered.add(`${r}:${c}`)
            }
          }
        }
      }

      for (const rr of rowSlice) {
        const rh = rowHeights[rr] * scale
        const rowTop = yTopOf.get(rr)!
        if (showGutter) {
          page.drawRectangle({
            x: marginLeft, y: rowTop - rh, width: gutter, height: rh,
            color: HEADER_FILL, borderColor: BORDER, borderWidth: 0.5,
          })
          const label = rowLabels?.[rr]
          const rowLabel = safeText(label === 0 ? '…' : String(label ?? rr + 1))
          page.drawText(rowLabel, {
            x: marginLeft + gutter - 4 - fonts.regular.widthOfTextAtSize(rowLabel, 7.5),
            y: rowTop - rh + rh / 2 - 2.6,
            size: 7.5, font: fonts.regular, color: MUTED,
          })
        }
        for (const cc of colSlice) {
          const key = `${rr}:${cc}`
          if (covered.has(key)) continue
          const merge = mergeByTopLeft.get(key)
          const x = xOf.get(cc)!
          const w = (merge ? cellWidthFor(rr, cc) : colWidths[cc]) * scale
          const h = merge
            ? rowHeights.slice(rr, merge.r2 + 1).reduce((a, v) => a + v, 0) * scale
            : rh
          const cell = cells.get(rr)?.get(cc)
          const marker =
            cc === colSlice[0] && rowMarkers.has(rr)
              ? rowMarkers.get(rr)!
              : rr === rowSlice[0] && colMarkers.has(cc)
                ? colMarkers.get(cc)!
                : null
          const drawCell = () => {
            if (cell?.xf.fill) {
              page.drawRectangle({ x, y: rowTop - h, width: w, height: h, color: cell.xf.fill })
            }
            if (setup.gridLines) {
              page.drawRectangle({
                x, y: rowTop - h, width: w, height: h,
                borderColor: BORDER, borderWidth: 0.5,
              })
            }
            drawCellBorders(page, cell?.xf.borders, x, rowTop, w, h)
            const text = cell?.text ?? marker
            if (!text) return
            const isMarker = !cell && !!marker
            const preparedCell = cell && !isMarker ? prepare(rr, cc, cell) : null
            const size = (preparedCell?.size ?? CELL_FONT) * (scale < 1 ? Math.max(0.6, scale) : 1)
            const lines: TextLine[] = preparedCell
              ? preparedCell.lines
              : wrapRuns([{ text, size: CELL_FONT, italic: true, color: MUTED }], Math.max(16, w - 8), fonts, { size: CELL_FONT })
            const align: Align = cell?.xf.align ?? (cell?.numeric ? 'right' : 'left')
            const indentPt = (cell?.xf.indent ?? 0) * 8
            const rotation = cell?.xf.rotation
            if (rotation && rotation !== 255 && lines.length) {
              // Excel: 1..90 = up (counterclockwise), 91..180 = down.
              const angle = rotation <= 90 ? rotation : -(rotation - 90)
              const lineText = lines.map((line) => line.pieces.map((piece) => piece.text).join('')).join(' ')
              page.drawText(safeText(lineText), {
                x: x + 4,
                y: rowTop - h / 2,
                size,
                font: fontForCell(cell!.xf),
                color: cell!.xf.fontColor ?? INK,
                rotate: degrees(angle),
              })
              return
            }
            const contentH = linesHeight(lines, size)
            const vertical = cell?.xf.vertical ?? 'bottom'
            let ty = rowTop - 3
            if (vertical === 'center') ty = rowTop - Math.max(3, (h - contentH) / 2)
            else if (vertical === 'bottom') ty = rowTop - h + contentH + 3
            for (const line of lines) {
              ty -= drawLine(page, line, x + 4 + indentPt, ty, align, Math.max(16, w - 8 - indentPt))
            }
            if (cell?.link?.uri) {
              opts.links.push({ page, x, y: rowTop - h, width: w, height: h, uri: cell.link.uri })
            }
            if (cell?.link && !cell.link.uri && cell.link.location) {
              opts.links.push({
                page, x, y: rowTop - h, width: w, height: h,
                anchor: `sheet:${cell.link.location}`,
              })
            }
          }
          // Clip merged/overflowing content to the slice so a merge
          // cut by pagination cannot paint over the margins.
          withClip(
            page,
            { x: marginLeft + gutter, y: sliceBottom, w: sliceRight - marginLeft - gutter, h: tableTop - sliceBottom },
            drawCell,
          )
        }
      }

      // Drawing images anchored in this slice.
      for (const image of opts.images) {
        const cr = grid.rowMap.get(image.r)
        const cc = grid.colMap.get(image.c)
        if (cr === undefined || cc === undefined) {
          // Anchor beyond the occupied grid: place approximately on
          // the first page rather than dropping the picture.
          if (sheetPageNumber !== 1) continue
          drawImageBox(page, image.img, {
            x: marginLeft + gutter + image.c * 64 + image.xOff,
            y: tableTop - image.r * 15 - image.yOff - image.h,
            w: image.w,
            h: image.h,
          })
          continue
        }
        if (!rowSlice.includes(cr) || !colSlice.includes(cc)) continue
        const x = xOf.get(cc)! + image.xOff * scale
        const top = yTopOf.get(cr)! - image.yOff * scale
        drawImageBox(page, image.img, {
          x, y: top - image.h * scale, w: image.w * scale, h: image.h * scale,
        })
      }
      void opts.sheetStartPage
    }
  }
  if (truncated) {
    warnings.push(`sheet "${name}" truncated at ${MAX_PAGES_PER_SHEET} pages — the rest was not rendered`)
  }
  return { pages, warnings }
}

function drawCellBorders(
  page: PDFPage,
  borders: CellBorders | undefined,
  x: number,
  top: number,
  w: number,
  h: number,
): void {
  if (!borders) return
  const widthFor = (style: string) =>
    style === 'thick' ? 1.8 : style === 'medium' || style.startsWith('medium') ? 1.2 : style === 'hair' ? 0.3 : 0.6
  const dashFor = (style: string) =>
    style.includes('dash') ? [4, 2] : style.includes('dot') ? [1, 2] : undefined
  const edge = (
    spec: BorderEdge | undefined,
    x1: number, y1: number, x2: number, y2: number,
  ) => {
    if (!spec) return
    page.drawLine({
      start: { x: x1, y: y1 }, end: { x: x2, y: y2 },
      thickness: widthFor(spec.style),
      color: spec.color ?? INK,
      dashArray: dashFor(spec.style),
    })
    if (spec.style === 'double') {
      const horizontal = y1 === y2
      const off = 1.6
      page.drawLine({
        start: { x: x1 + (horizontal ? 0 : off), y: y1 + (horizontal ? -off : 0) },
        end: { x: x2 + (horizontal ? 0 : off), y: y2 + (horizontal ? -off : 0) },
        thickness: widthFor(spec.style),
        color: spec.color ?? INK,
      })
    }
  }
  edge(borders.top, x, top, x + w, top)
  edge(borders.bottom, x, top - h, x + w, top - h)
  edge(borders.left, x, top, x, top - h)
  edge(borders.right, x + w, top, x + w, top - h)
}

export async function xlsxToPdf(
  bytes: Uint8Array,
): Promise<{ bytes: Uint8Array; pages: number; excludedHidden: number; warnings: string[] }> {
  resetSafeTextStats()
  const zip = await openOoxml(bytes)
  let workbookPath = 'xl/workbook.xml'
  let workbook = await readXml(zip, workbookPath, { strict: true, label: 'workbook' })
  if (!workbook) {
    const alt = await findOfficeDocumentPath(zip)
    if (alt) {
      workbookPath = alt
      workbook = await readXml(zip, alt, { strict: true, label: 'workbook' })
    }
  }
  if (!workbook) throw new Error('This .xlsx file is missing its workbook part.')

  const rels: Map<string, Rel> = await readRels(zip, workbookPath)
  const workbookRoot = child(workbook, 'workbook') ?? workbook
  const date1904 = isTruthyAttr(attr(child(workbookRoot, 'workbookPr'), 'date1904'))
  const warnings: string[] = []

  const sheetsRoot = child(workbookRoot, 'sheets') ?? workbookRoot
  const allRefs: { name: string; rid: string; sheetIndex: number; hidden: boolean }[] = []
  childrenOf(sheetsRoot, 'sheet').forEach((sheet, sheetIndex) => {
    const state = attr(sheet, 'state')
    allRefs.push({
      name: attr(sheet, 'name') ?? 'Sheet',
      rid: attrRelId(sheet) ?? '',
      sheetIndex,
      hidden: state === 'hidden' || state === 'veryHidden',
    })
  })
  const refs = allRefs.filter((ref) => !ref.hidden)
  let excludedHidden = allRefs.length - refs.length
  if (!refs.length) throw new Error('This .xlsx file has no visible worksheets.')

  // Defined names: print areas/titles per sheet, plus named ranges
  // formulas can reference.
  const printAreas = new Map<number, Merge>()
  const printTitles = new Map<number, { rows?: [number, number]; cols?: [number, number] }>()
  const definedNames = new Map<string, DefinedName>()
  const parseRefRange = (refText: string): { sheetName?: string; range: Merge } | null => {
    const bang = refText.lastIndexOf('!')
    const sheetName = bang === -1 ? undefined : refText.slice(0, bang).replace(/^'|'$/g, '').replace(/''/g, "'")
    const rangeText = (bang === -1 ? refText : refText.slice(bang + 1)).replace(/\$/g, '')
    const [a, b] = rangeText.split(':')
    if (!a) return null
    const p1 = cellRef(a)
    const p2 = b ? cellRef(b) : p1
    return {
      sheetName,
      range: {
        r1: Math.min(p1.r, p2.r), c1: Math.min(p1.c, p2.c),
        r2: Math.max(p1.r, p2.r), c2: Math.max(p1.c, p2.c),
      },
    }
  }
  for (const dn of childrenOf(child(workbookRoot, 'definedNames'), 'definedName')) {
    const name = attr(dn, 'name') ?? ''
    const localSheetId = Number(attr(dn, 'localSheetId'))
    const text = textOf(dn).trim()
    if (name === '_xlnm.Print_Area' && Number.isFinite(localSheetId)) {
      const parsed = parseRefRange(text.split(',')[0] ?? '')
      if (parsed) printAreas.set(localSheetId, parsed.range)
      continue
    }
    if (name === '_xlnm.Print_Titles' && Number.isFinite(localSheetId)) {
      const titles: { rows?: [number, number]; cols?: [number, number] } = {}
      for (const part of text.split(',')) {
        const parsed = parseRefRange(part.trim())
        if (!parsed) continue
        const rangeText = part.slice(part.lastIndexOf('!') + 1).replace(/\$/g, '')
        if (/^[A-Za-z]+:[A-Za-z]+$/.test(rangeText)) titles.cols = [parsed.range.c1, parsed.range.c2]
        else if (/^\d+:\d+$/.test(rangeText)) titles.rows = [parsed.range.r1, parsed.range.r2]
        else {
          titles.rows = [parsed.range.r1, parsed.range.r2]
          titles.cols = [parsed.range.c1, parsed.range.c2]
        }
      }
      printTitles.set(localSheetId, titles)
      continue
    }
    if (name && !name.startsWith('_xlnm.')) {
      const parsed = parseRefRange(text.split(',')[0] ?? '')
      if (parsed) {
        const sheetIndex = parsed.sheetName
          ? refs.findIndex((ref) => ref.name.toLowerCase() === parsed.sheetName!.toLowerCase())
          : undefined
        definedNames.set(name.toLowerCase(), {
          sheetIndex: sheetIndex !== undefined && sheetIndex >= 0 ? sheetIndex : undefined,
          ...parsed.range,
        })
      }
    }
  }

  const sharedRel = relByType(rels, '/sharedStrings')
  const stylesRel = relByType(rels, '/styles')
  const themeRel = relByType(rels, '/theme')
  const sharedXml = await readXml(zip, sharedRel?.target ?? 'xl/sharedStrings.xml')
  if (sharedRel && !sharedXml) warnings.push('the shared-strings part is missing; some cell text may be blank')
  const stylesXml = await readXml(zip, stylesRel?.target ?? 'xl/styles.xml')
  if (stylesRel && !stylesXml) warnings.push('the styles part is missing; number formats may be wrong')
  const theme = parseSheetTheme(await readXml(zip, themeRel?.target ?? 'xl/theme/theme1.xml'))
  const shared = parseSharedStrings(sharedXml)
  const styles = parseStyles(stylesXml, theme)
  const coreProps = await readCoreProps(zip)

  const externalLinks = [...rels.values()].filter((r) => r.type.endsWith('/externalLink')).length
  if (externalLinks > 0) {
    warnings.push(`formulas referencing ${externalLinks} external workbook${externalLinks === 1 ? '' : 's'} are shown as formula text`)
  }

  // Load every visible sheet first: formulas resolve across sheets.
  const sheetXmls: XmlNode[] = []
  const sheetTargets: string[] = []
  for (const ref of refs) {
    const rel = ref.rid ? rels.get(ref.rid) : undefined
    if (ref.rid && !rel) {
      throw new Error(`This .xlsx file's worksheet "${ref.name}" has a broken relationship and cannot be read.`)
    }
    const target = rel?.target ?? `xl/worksheets/sheet${ref.sheetIndex + 1}.xml`
    const xml = await readXml(zip, target, { strict: true, label: `worksheet "${ref.name}"` })
    if (!xml) throw new Error(`This .xlsx file is missing the worksheet part for "${ref.name}".`)
    sheetXmls.push(xml)
    sheetTargets.push(target)
  }
  const workbookContext = createWorkbookContext(
    refs.map((ref, i) => ({ name: ref.name, xml: sheetXmls[i] })),
    shared,
    styles,
    date1904,
    definedNames,
  )

  const doc = await PDFDocument.create()
  const fonts = await loadOfficeFonts(doc)
  const links: LinkRect[] = []
  const outline: OutlineEntry[] = []
  const sheetFirstPage = new Map<string, number>()
  let pages = 0
  let droppedImages = 0
  const droppedImageFormats = new Set<string>()

  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i]
    const xml = sheetXmls[i]
    const target = sheetTargets[i]
    const sheetRels = await readRels(zip, target)

    // Hyperlinks: external targets become link annotations; internal
    // locations resolve to the target sheet's first page.
    const hyperlinks = new Map<string, { uri?: string; location?: string }>()
    for (const link of descendants(xml, 'hyperlink')) {
      const refAttr = attr(link, 'ref')
      if (!refAttr) continue
      const rid = attrRelId(link)
      const rel = rid ? sheetRels.get(rid) : undefined
      const location = attr(link, 'location')
      const entry = {
        uri: rel?.external ? rel.target : undefined,
        location: location ?? (!rel?.external && rel ? rel.target : undefined),
      }
      const [a, b] = refAttr.split(':')
      const p1 = cellRef(a)
      const p2 = b ? cellRef(b) : p1
      for (let r = p1.r; r <= Math.min(p2.r, p1.r + 100); r++) {
        for (let c = p1.c; c <= Math.min(p2.c, p1.c + 100); c++) {
          hyperlinks.set(`${r}:${c}`, entry)
        }
      }
    }

    const unresolvedLinks = [...hyperlinks.values()].filter((l) => !l.uri && !l.location).length
    if (unresolvedLinks > 0) {
      warnings.push(`${unresolvedLinks} hyperlink${unresolvedLinks === 1 ? '' : 's'} in "${ref.name}" could not be resolved`)
    }
    const grid = parseGrid(xml, styles, {
      date1904,
      printArea: printAreas.get(ref.sheetIndex) ?? null,
      printTitles: printTitles.get(ref.sheetIndex),
      workbook: workbookContext,
      sheetIndex: i,
      hyperlinks,
    })
    excludedHidden += grid.excludedHidden
    warnings.push(...grid.warnings)

    // Comments are not printed (privacy, matching Excel's default).
    const commentsRel = relByType(sheetRels, '/comments')
    if (commentsRel) {
      const commentsXml = await readXml(zip, commentsRel.target)
      const count = commentsXml ? descendants(commentsXml, 'comment').length : 0
      if (count > 0) warnings.push(`${count} cell comment${count === 1 ? '' : 's'} in "${ref.name}" not printed`)
    }
    const conditionalCount = descendants(xml, 'conditionalFormatting').length
    if (conditionalCount > 0) {
      warnings.push(`conditional formatting in "${ref.name}" is not reproduced`)
    }
    if ([...sheetRels.values()].some((r) => r.type.endsWith('/pivotTable'))) {
      warnings.push(`pivot table in "${ref.name}" is shown as its cached cells only`)
    }

    // Drawing images anchored to cells; charts/shapes disclosed.
    const images: SheetImage[] = []
    const drawingRel = relByType(sheetRels, '/drawing')
    if (drawingRel) {
      const drawingXml = await readXml(zip, drawingRel.target)
      const drawingRels = await readRels(zip, drawingRel.target)
      if (drawingXml) {
        let chartCount = 0
        let shapeCount = 0
        for (const anchorName of ['twoCellAnchor', 'oneCellAnchor', 'absoluteAnchor']) {
          for (const anchor of descendants(drawingXml, anchorName)) {
            const from = child(anchor, 'from')
            const to = child(anchor, 'to')
            const ext = child(anchor, 'ext')
            const pos = child(anchor, 'pos')
            const num = (node: XmlNode | undefined, name: string) =>
              Number(textOf(child(node, name)).trim()) || 0
            const pic = descendant(anchor, 'pic')
            const graphicFrame = descendant(anchor, 'graphicFrame')
            if (graphicFrame && !descendant(graphicFrame, 'tbl')) chartCount++
            const sp = descendant(anchor, 'sp')
            if (sp && descendants(sp, 't').length) shapeCount++
            if (!pic) continue
            const blip = descendant(pic, 'blip')
            const rid = attr(blip, 'embed') ?? attr(blip, 'link')
            const rel = rid ? drawingRels.get(rid) : undefined
            if (!rel || rel.external) {
              droppedImages++
              if (rel?.external) droppedImageFormats.add('linked (external)')
              continue
            }
            const data = await readPartBytes(zip, rel.target)
            const img = data ? await embedImageBytes(doc, data) : null
            if (!img) {
              droppedImages++
              if (data) droppedImageFormats.add(imageFormatName(data))
              continue
            }
            const r = from ? num(from, 'row') : 0
            const c = from ? num(from, 'col') : 0
            let w = ext ? Number(attr(ext, 'cx') ?? '0') / EMU_PER_PT : 0
            let h = ext ? Number(attr(ext, 'cy') ?? '0') / EMU_PER_PT : 0
            if ((!w || !h) && from && to) {
              // Approximate from anchor cells (default cell size).
              w = Math.max(20, (num(to, 'col') - c) * 64 + (num(to, 'colOff') - num(from, 'colOff')) / EMU_PER_PT)
              h = Math.max(20, (num(to, 'row') - r) * 15 + (num(to, 'rowOff') - num(from, 'rowOff')) / EMU_PER_PT)
            }
            images.push({
              r, c,
              xOff: from ? num(from, 'colOff') / EMU_PER_PT : pos ? Number(attr(pos, 'x') ?? '0') / EMU_PER_PT : 0,
              yOff: from ? num(from, 'rowOff') / EMU_PER_PT : pos ? Number(attr(pos, 'y') ?? '0') / EMU_PER_PT : 0,
              w: w || 120,
              h: h || 90,
              img,
            })
          }
        }
        if (chartCount > 0) warnings.push(`${chartCount} chart${chartCount === 1 ? '' : 's'} in "${ref.name}" not reproduced`)
        if (shapeCount > 0) warnings.push(`${shapeCount} drawing shape${shapeCount === 1 ? '' : 's'} in "${ref.name}" not reproduced`)
      }
    }

    sheetFirstPage.set(ref.name.toLowerCase(), pages)
    outline.push({ title: ref.name, level: 1, pageIndex: pages })
    const rendered = renderSheet(doc, fonts, ref.name, grid, {
      links,
      images,
      sheetStartPage: () => sheetFirstPage.get(ref.name.toLowerCase()) ?? 0,
    })
    pages += rendered.pages
    warnings.push(...rendered.warnings)
  }

  if (pages === 0) throw new Error('This .xlsx file has no readable worksheets.')
  if (droppedImages > 0) {
    const formats = [...droppedImageFormats].join(', ')
    warnings.push(
      `${droppedImages} image${droppedImages === 1 ? '' : 's'} could not be embedded${formats ? ` (${formats})` : ''} and ${droppedImages === 1 ? 'was' : 'were'} omitted`,
    )
  }
  if (workbookContext.volatileCount() > 0) {
    warnings.push('TODAY/NOW formulas were calculated with the current date')
  }
  // Internal hyperlink destinations resolve to sheet first pages.
  const destinations = new Map<string, { page: PDFPage; y: number }>()
  const docPages = doc.getPages()
  for (const link of links) {
    if (!link.anchor?.startsWith('sheet:')) continue
    const location = link.anchor.slice('sheet:'.length)
    const sheetName = location.split('!')[0]?.replace(/^'|'$/g, '').replace(/''/g, "'")
    const pageIndex = sheetName ? sheetFirstPage.get(sheetName.toLowerCase()) : undefined
    if (pageIndex !== undefined && docPages[pageIndex]) {
      destinations.set(link.anchor, { page: docPages[pageIndex], y: docPages[pageIndex].getHeight() })
    }
  }
  const skippedLinks = addLinkAnnotations(doc, links, destinations)
  if (skippedLinks > 0) {
    warnings.push(`${skippedLinks} link${skippedLinks === 1 ? '' : 's'} could not be reproduced (unsafe or unresolved target)`)
  }
  setOutline(doc, outline)
  applyMetadata(doc, coreProps)
  const safeWarning = safeTextWarning()
  if (safeWarning) warnings.push(safeWarning)
  return { bytes: await doc.save({ useObjectStreams: true }), pages, excludedHidden, warnings: [...new Set(warnings)] }
}
