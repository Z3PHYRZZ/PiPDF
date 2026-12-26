import { PDFDocument, StandardFonts, rgb } from '../pdf'
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFString,
  clip,
  concatTransformationMatrix,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rotateDegrees,
  scale,
  translate,
} from 'pdf-lib'
import type { PDFFont, PDFImage, PDFPage, RGB } from 'pdf-lib'

export type OfficeFonts = {
  regular: PDFFont
  bold: PDFFont
  italic: PDFFont
  boldItalic: PDFFont
  mono: PDFFont
  monoBold: PDFFont
  monoItalic: PDFFont
  monoBoldItalic: PDFFont
  serif: PDFFont
  serifBold: PDFFont
  serifItalic: PDFFont
  serifBoldItalic: PDFFont
}

export async function loadOfficeFonts(doc: PDFDocument): Promise<OfficeFonts> {
  return {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
    // Courier has real bold/italic faces too. Dropping them printed
    // bold code blocks and Consolas spans at regular weight.
    mono: await doc.embedFont(StandardFonts.Courier),
    monoBold: await doc.embedFont(StandardFonts.CourierBold),
    monoItalic: await doc.embedFont(StandardFonts.CourierOblique),
    monoBoldItalic: await doc.embedFont(StandardFonts.CourierBoldOblique),
    serif: await doc.embedFont(StandardFonts.TimesRoman),
    serifBold: await doc.embedFont(StandardFonts.TimesRomanBold),
    serifItalic: await doc.embedFont(StandardFonts.TimesRomanItalic),
    serifBoldItalic: await doc.embedFont(StandardFonts.TimesRomanBoldItalic),
  }
}

/** The face for a run's weight/slant/family: every family keeps its
 *  bold and italic, including monospace. */
export function fontForStyle(fonts: OfficeFonts, style: { mono?: boolean; serif?: boolean; bold?: boolean; italic?: boolean }): PDFFont {
  if (style.mono) {
    if (style.bold && style.italic) return fonts.monoBoldItalic
    if (style.bold) return fonts.monoBold
    if (style.italic) return fonts.monoItalic
    return fonts.mono
  }
  if (style.serif) {
    if (style.bold && style.italic) return fonts.serifBoldItalic
    if (style.bold) return fonts.serifBold
    if (style.italic) return fonts.serifItalic
    return fonts.serif
  }
  if (style.bold && style.italic) return fonts.boldItalic
  if (style.bold) return fonts.bold
  if (style.italic) return fonts.italic
  return fonts.regular
}

export const INK = rgb(0.1, 0.1, 0.1)
export const MUTED = rgb(0.45, 0.45, 0.45)
export const BORDER = rgb(0.78, 0.78, 0.78)
export const HEADER_FILL = rgb(0.93, 0.93, 0.93)

export function hexColor(hex: string | undefined | null): RGB | undefined {
  if (!hex) return undefined
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return undefined
  const n = parseInt(m[1], 16)
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}

/** [r,g,b] 0..255 from a 6-digit hex string, or null. */
export function hexToRgb255(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function rgb255ToHex(r: number, g: number, b: number): string {
  return [r, g, b]
    .map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
}

/**
 * DrawingML colour modifiers (a:tint/shade/lumMod/lumOff/satMod/satOff),
 * values in 1000ths of a percent. tint mixes toward white, shade toward
 * black; lumMod/lumOff scale/offset HSL lightness (how Office derives
 * the light/dark accent variants in every theme).
 */
export function applyColorModifiers(
  hex: string,
  mods: { tint?: number; shade?: number; lumMod?: number; lumOff?: number; satMod?: number; satOff?: number },
): string {
  const rgb255 = hexToRgb255(hex)
  if (!rgb255) return hex
  let [r, g, b] = rgb255.map((v) => v / 255)
  if (mods.tint !== undefined) {
    const t = mods.tint / 100000
    r += (1 - r) * t; g += (1 - g) * t; b += (1 - b) * t
  }
  if (mods.shade !== undefined) {
    const t = mods.shade / 100000
    r *= t; g *= t; b *= t
  }
  if (mods.lumMod !== undefined || mods.lumOff !== undefined || mods.satMod !== undefined || mods.satOff !== undefined) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b)
    let l = (max + min) / 2
    let h = 0
    let sat = 0
    if (max !== min) {
      const d = max - min
      sat = l > 0.5 ? d / (2 - max - min) : d / (max + min)
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
      else if (max === g) h = ((b - r) / d + 2) / 6
      else h = ((r - g) / d + 4) / 6
    }
    if (mods.lumMod !== undefined) l *= mods.lumMod / 100000
    if (mods.lumOff !== undefined) l += mods.lumOff / 100000
    if (mods.satMod !== undefined) sat *= mods.satMod / 100000
    if (mods.satOff !== undefined) sat += mods.satOff / 100000
    l = Math.max(0, Math.min(1, l)); sat = Math.max(0, Math.min(1, sat))
    const hue2rgb = (p: number, q: number, t: number) => {
      if (t < 0) t += 1
      if (t > 1) t -= 1
      if (t < 1 / 6) return p + (q - p) * 6 * t
      if (t < 1 / 2) return q
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
      return p
    }
    if (sat === 0) { r = g = b = l } else {
      const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat
      const pp = 2 * l - q
      r = hue2rgb(pp, q, h + 1 / 3); g = hue2rgb(pp, q, h); b = hue2rgb(pp, q, h - 1 / 3)
    }
  }
  return rgb255ToHex(r * 255, g * 255, b * 255)
}

/** Prefix sums: out[i] = sum of widths[0..i-1]; out has length n+1. */
export function prefixSums(widths: number[]): number[] {
  const out = new Array<number>(widths.length + 1).fill(0)
  for (let i = 0; i < widths.length; i++) out[i + 1] = out[i] + widths[i]
  return out
}

// Characters outside this set are not representable by the standard PDF
// fonts (WinAnsi); replace them rather than letting pdf-lib throw.
const WIN_ANSI_SPECIALS = new Set(
  '\u20ac\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u017d\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u017e\u0178',
)

// Greek/Cyrillic/fullwidth transliteration: closer to the source than
// a page of "?" when the WinAnsi standard fonts cannot represent the
// script. Anything still unrepresentable becomes "?" and is counted, so
// converters can warn instead of reporting a clean conversion (L1).
const TRANSLITERATE: Record<string, string> = {}
{
  const pairs: [string, string][] = [
    ['\u03b1\u03b2\u03b3\u03b4\u03b5\u03b6\u03b7\u03b8\u03b9\u03ba\u03bb\u03bc\u03bd\u03be\u03bf\u03c0\u03c1\u03c3\u03c4\u03c5\u03c6\u03c7\u03c8\u03c9\u03c2',
     'a b g d e z e th i k l m n x o p r s t y ph ch ps o s'],
    ['\u0391\u0392\u0393\u0394\u0395\u0396\u0397\u0398\u0399\u039a\u039b\u039c\u039d\u039e\u039f\u03a0\u03a1\u03a3\u03a4\u03a5\u03a6\u03a7\u03a8\u03a9',
     'A B G D E Z E Th I K L M N X O P R S T Y Ph Ch Ps O'],
    ['\u0430\u0431\u0432\u0433\u0434\u0435\u0436\u0437\u0438\u0439\u043a\u043b\u043c\u043d\u043e\u043f\u0440\u0441\u0442\u0443\u0444\u0445\u0446\u0447\u0448\u0449\u044a\u044b\u044c\u044d\u044e\u044f\u0451\u0454\u0456\u0457\u0491',
     'a b v g d e zh z i y k l m n o p r s t u f kh ts ch sh shch " y \' e yu ya yo ye i yi g'],
    ['\u0410\u0411\u0412\u0413\u0414\u0415\u0416\u0417\u0418\u0419\u041a\u041b\u041c\u041d\u041e\u041f\u0420\u0421\u0422\u0423\u0424\u0425\u0426\u0427\u0428\u0429\u042a\u042b\u042c\u042d\u042e\u042f\u0401\u0404\u0406\u0407\u0490',
     'A B V G D E Zh Z I Y K L M N O P R S T U F Kh Ts Ch Sh Shch " Y \' E Yu Ya Yo Ye I Yi G'],
  ]
  for (const [chars, latin] of pairs) {
    const parts = latin.split(' ')
    ;[...chars].forEach((ch, i) => { if (parts[i]) TRANSLITERATE[ch] = parts[i] })
  }
}

// Common symbols in Malay/English decks that WinAnsi lacks: a sensible
// ASCII substitution beats "?" (check marks, arrows, maths, currency).
const SYMBOL_SUBSTITUTE: Record<string, string> = {
  '\u2713': 'OK', '\u2714': 'OK', '\u2717': 'X', '\u2718': 'X',
  '\u2192': '->', '\u2190': '<-', '\u2194': '<->', '\u21d2': '=>',
  '\u2191': '^', '\u2193': 'v', '\u2197': '->', '\u2198': '->',
  '\u2605': '*', '\u2606': '*', '\u25cf': '\u2022', '\u25cb': 'o',
  '\u25a0': '\u2022', '\u25a1': 'o', '\u25b2': '^', '\u25bc': 'v',
  '\u25b8': '\u2022', '\u25ba': '\u2022', '\u25c6': '\u2022',
  '\u2264': '<=', '\u2265': '>=', '\u2260': '!=', '\u2248': '~',
  '\u221e': 'inf', '\u2212': '-', '\u2010': '-', '\u2011': '-',
  '\u2032': "'", '\u2033': '"', '\u2044': '/', '\u2215': '/',
  '\u20b9': 'Rs ', '\u0e3f': 'THB ', '\u20b1': 'PHP ',
  '\u20a9': 'KRW ', '\u20bd': 'RUB ', '\u20ab': 'VND ',
  '\u00b7': '\u00b7',
}
{
  const sup = '\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079'
  const sub = '\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u2089'
  ;[...sup].forEach((ch, i) => { SYMBOL_SUBSTITUTE[ch] = String(i) })
  ;[...sub].forEach((ch, i) => { SYMBOL_SUBSTITUTE[ch] = String(i) })
}

let replacedCharCount = 0
let transliteratedCharCount = 0
/** Converters reset before rendering and read back for the warning. */
export function resetSafeTextStats(): void {
  replacedCharCount = 0
  transliteratedCharCount = 0
}
export function safeTextStats(): { replaced: number; transliterated: number } {
  return { replaced: replacedCharCount, transliterated: transliteratedCharCount }
}
export function restoreSafeTextStats(stats: { replaced: number; transliterated: number }): void {
  replacedCharCount = stats.replaced
  transliteratedCharCount = stats.transliterated
}
export function safeTextWarning(): string | null {
  if (!replacedCharCount && !transliteratedCharCount) return null
  const bits: string[] = []
  if (replacedCharCount) bits.push(`${replacedCharCount} character${replacedCharCount === 1 ? '' : 's'} could not be represented in the PDF font and ${replacedCharCount === 1 ? 'was' : 'were'} replaced with "?"`)
  if (transliteratedCharCount) bits.push(`${transliteratedCharCount} Greek/Cyrillic character${transliteratedCharCount === 1 ? '' : 's'} transliterated to Latin letters`)
  return bits.join('; ')
}

export function safeText(text: string): string {
  // NFC first: e + combining acute becomes the single WinAnsi é
  // instead of "e?".
  const normalized = text.normalize('NFC')
  let out = ''
  for (const ch of normalized) {
    const code = ch.codePointAt(0)!
    if (ch === '\t') out += '    '
    else if (ch === '\n' || ch === '\r') out += ' '
    else if (code >= 0x20 && code <= 0x7e) out += ch
    else if (code >= 0xa0 && code <= 0xff) out += ch
    else if (WIN_ANSI_SPECIALS.has(ch)) out += ch
    // Invisible formatting characters carry no glyph; dropping them is
    // faithful, "?" is not. Soft hyphen likewise (only shows at a break).
    else if (code === 0x00ad || (code >= 0x200b && code <= 0x200f) || code === 0xfeff || code === 0x2060) continue
    else if (code >= 0x2000 && code <= 0x200a) out += ' '
    else if (code === 0x202f) out += '\u00a0'
    else if (code === 0x3000) out += ' '
    else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0)
    else if (SYMBOL_SUBSTITUTE[ch]) out += SYMBOL_SUBSTITUTE[ch]
    else if (TRANSLITERATE[ch]) {
      out += TRANSLITERATE[ch]
      transliteratedCharCount++
    } else {
      out += '?'
      replacedCharCount++
    }
  }
  return out
}

export type RunStyle = {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  size?: number
  color?: RGB
  mono?: boolean
  serif?: boolean
  /** Baseline shift in points (superscript/subscript). */
  dy?: number
  /** External hyperlink target for this run (PDF link annotation). */
  link?: string
  /** Internal bookmark/anchor name for this run. */
  anchor?: string
  opacity?: number
  highlight?: RGB
}

export type Run = RunStyle & { text: string }

type Piece = {
  text: string
  font: PDFFont
  size: number
  color: RGB
  underline: boolean
  strike?: boolean
  dy?: number
  link?: string
  anchor?: string
  opacity?: number
  highlight?: RGB
  width: number
}

export type TextLine = { pieces: Piece[]; width: number; size: number }


function appendPiece(line: TextLine, piece: Omit<Piece, 'width'> & { width: number }) {
  const last = line.pieces[line.pieces.length - 1]
  if (
    last &&
    !piece.underline &&
    !last.underline &&
    !piece.strike &&
    !last.strike &&
    (piece.dy ?? 0) === (last.dy ?? 0) &&
    piece.link === last.link &&
    piece.anchor === last.anchor &&
    piece.opacity === last.opacity &&
    piece.highlight === last.highlight &&
    last.font === piece.font &&
    last.size === piece.size &&
    last.color === piece.color
  ) {
    last.text += piece.text
    last.width += piece.width
  } else {
    line.pieces.push(piece)
  }
  line.width += piece.width
  if (piece.size > line.size) line.size = piece.size
}

/**
 * Wraps styled runs into lines that fit maxWidth. Explicit newlines in run
 * text start a new line. Long words are split by character.
 */
export function wrapRuns(
  runs: Run[],
  maxWidth: number,
  fonts: OfficeFonts,
  defaults: { size?: number; color?: RGB } = {},
): TextLine[] {
  const limit = Math.max(8, maxWidth)
  const lines: TextLine[] = []
  let line: TextLine = { pieces: [], width: 0, size: 0 }
  const fallbackSize = defaults.size ?? 11
  const fallbackColor = defaults.color ?? INK

  const pushLine = () => {
    // Drop trailing whitespace (a merged piece may end with spaces).
    const last = line.pieces[line.pieces.length - 1]
    if (last && / +$/.test(last.text)) {
      const trimmed = last.text.replace(/ +$/, '')
      const w = trimmed ? last.font.widthOfTextAtSize(trimmed, last.size) : 0
      line.width -= last.width - w
      last.text = trimmed
      last.width = w
      if (!trimmed) line.pieces.pop()
    }
    if (line.pieces.length) lines.push(line)
    line = { pieces: [], width: 0, size: 0 }
  }

  for (const run of runs) {
    const text = safeText(run.text)
    if (!text) continue
    const size = run.size ?? fallbackSize
    const color = run.color ?? fallbackColor
    const font = fontForStyle(fonts, run)
    const underline = !!run.underline
    const strike = !!run.strike
    const dy = run.dy
    const link = run.link
    const anchor = run.anchor
    const opacity = run.opacity
    const highlight = run.highlight
    const indent = run.mono ? '    ' : ''

    const chunks = text.split('\n')
    chunks.forEach((chunk, chunkIndex) => {
      if (chunkIndex > 0) pushLine()
      // NBSP is part of a word token (non-breaking); only ASCII spaces
      // separate. Multiple spaces keep their width (preformatted text,
      // tab expansion) instead of collapsing to one.
      const tokens = chunk.match(/[^ ]+| +/g) ?? []
      for (const token of tokens) {
        if (/^ +$/.test(token)) {
          if (!line.pieces.length && !run.mono) continue
          const spaces = token.slice(0, 40)
          const w = font.widthOfTextAtSize(spaces, size)
          if (line.width + w <= limit) {
            appendPiece(line, { text: spaces, font, size, color, underline, strike, dy, link, anchor, opacity, highlight, width: w })
          }
          continue
        }
        const wordText = indent + token
        let wordWidth = font.widthOfTextAtSize(wordText, size)
        if (line.width + wordWidth <= limit) {
          appendPiece(line, { text: wordText, font, size, color, underline, strike, dy, link, anchor, opacity, highlight, width: wordWidth })
          continue
        }
        if (line.pieces.length) pushLine()

        if (wordWidth <= limit) {
          appendPiece(line, { text: wordText, font, size, color, underline, strike, dy, link, anchor, opacity, highlight, width: wordWidth })
          continue
        }
        // Break an over-long word by character, measuring each
        // character once (re-measuring the candidate string is O(n^2)
        // on a base64 blob cell).
        let part = ''
        let partWidth = 0
        for (const ch of wordText) {
          const cw = font.widthOfTextAtSize(ch, size)
          if (part && partWidth + cw > limit) {
            appendPiece(line, { text: part, font, size, color, underline, strike, dy, link, anchor, opacity, highlight, width: partWidth })
            pushLine()
            part = ch
            partWidth = cw
          } else {
            part += ch
            partWidth += cw
          }
        }
        if (part) {
          appendPiece(line, { text: part, font, size, color, underline, strike, dy, link, anchor, opacity, highlight, width: partWidth })
        }
      }
    })
  }

  pushLine()
  return lines
}

export type LineSpacing = { factor?: number; exact?: number; atLeast?: number }

export function lineHeight(line: TextLine | undefined, fallback = 11, spacing?: LineSpacing): number {
  const base = (line?.size || fallback) * 1.34 * (spacing?.factor ?? 1)
  if (spacing?.exact !== undefined) return Math.max(1, spacing.exact)
  if (spacing?.atLeast !== undefined) return Math.max(base, spacing.atLeast)
  return base
}

export function linesHeight(lines: TextLine[], fallback = 11, spacing?: LineSpacing): number {
  let h = 0
  for (const line of lines) h += lineHeight(line, fallback, spacing)
  return h
}

export function lineText(line: TextLine): string {
  return line.pieces.map((p) => p.text).join('')
}

export type Align = 'left' | 'center' | 'right' | 'justify'

export type LinkRect = {
  page: PDFPage
  x: number
  /** Bottom edge, PDF coordinates. */
  y: number
  width: number
  height: number
  uri?: string
  anchor?: string
}

export type DrawLineOpts = {
  /** Stretch inter-word spaces to fill boxWidth (justified paragraph,
   *  non-final line). */
  justify?: boolean
  spacing?: LineSpacing
  onLink?: (rect: LinkRect) => void
}

/** Draws a wrapped line with its top at `top`; returns the line height. */
export function drawLine(
  page: PDFPage,
  line: TextLine,
  x: number,
  top: number,
  align: Align = 'left',
  boxWidth = 0,
  opts: DrawLineOpts = {},
): number {
  const size = line.size || 11
  const h = lineHeight(line, size, opts.spacing)
  const baseline = top - size * 0.92
  let startX = x
  if (align === 'center') startX = x + (boxWidth - line.width) / 2
  else if (align === 'right') startX = x + boxWidth - line.width
  // Justification: distribute the slack over inter-word spaces. Cap
  // the stretch so a short line (e.g. before a manual break) does not
  // get absurd gaps.
  let extraPerSpace = 0
  if ((align === 'justify' || opts.justify) && boxWidth > line.width) {
    let gaps = 0
    for (const p of line.pieces) gaps += (p.text.match(/ /g) ?? []).length
    const extra = boxWidth - line.width
    if (gaps > 0 && extra <= boxWidth * 0.45) extraPerSpace = extra / gaps
  }
  let cx = startX
  for (const p of line.pieces) {
    const py = baseline + (p.dy ?? 0)
    if (p.highlight) {
      page.drawRectangle({
        x: cx,
        y: py - p.size * 0.22,
        width: p.width + (extraPerSpace > 0 ? (p.text.match(/ /g) ?? []).length * extraPerSpace : 0),
        height: p.size * 1.18,
        color: p.highlight,
        opacity: p.opacity,
      })
    }
    const segments = extraPerSpace > 0 ? p.text.split(/( )/) : [p.text]
    let pieceWidth = 0
    for (const seg of segments) {
      if (!seg) continue
      const segWidth = seg === p.text ? p.width : p.font.widthOfTextAtSize(seg, p.size)
      if (seg !== ' ') {
        page.drawText(seg, { x: cx, y: py, size: p.size, font: p.font, color: p.color, opacity: p.opacity })
      }
      const advance = segWidth + (seg === ' ' ? extraPerSpace : 0)
      cx += advance
      pieceWidth += advance
    }
    if (p.underline) {
      page.drawLine({
        start: { x: cx - pieceWidth, y: py - p.size * 0.13 },
        end: { x: cx, y: py - p.size * 0.13 },
        thickness: Math.max(0.5, p.size * 0.05),
        color: p.color,
        opacity: p.opacity,
      })
    }
    if (p.strike) {
      page.drawLine({
        start: { x: cx - pieceWidth, y: py + p.size * 0.32 },
        end: { x: cx, y: py + p.size * 0.32 },
        thickness: Math.max(0.5, p.size * 0.05),
        color: p.color,
        opacity: p.opacity,
      })
    }
    if ((p.link || p.anchor) && opts.onLink && pieceWidth > 0) {
      opts.onLink({
        page,
        x: cx - pieceWidth,
        y: py - p.size * 0.25,
        width: pieceWidth,
        height: p.size * 1.25,
        uri: p.link,
        anchor: p.anchor,
      })
    }
  }
  return h
}

/** Draws wrapped lines in a box and returns the total height drawn. */
export function drawLines(
  page: PDFPage,
  lines: TextLine[],
  x: number,
  top: number,
  boxWidth: number,
  align: Align = 'left',
  opts: DrawLineOpts = {},
): number {
  let y = top
  lines.forEach((line, i) => {
    // The final line of a justified paragraph stays left-aligned.
    const justify = align === 'justify' && i < lines.length - 1
    y -= drawLine(page, line, x, y, align, boxWidth, { ...opts, justify: opts.justify ?? justify })
  })
  return top - y
}

/** Human name for an image format we may not be able to embed. */
export function imageFormatName(bytes: Uint8Array): string {
  const head = (n: number) => String.fromCharCode(...bytes.slice(0, n))
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'PNG'
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'JPEG'
  if (head(3) === 'GIF') return 'GIF'
  if (head(2) === 'BM') return 'BMP'
  if (head(4) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'WebP'
  if ((bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d)) return 'TIFF'
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytes[2] === 0x00 && bytes[3] === 0x00) return 'EMF'
  if (head(4) === '\xd7\xcd\xc6\x9a') return 'WMF'
  return 'unknown-format'
}

// --- Minimal PNG encoder (stored DEFLATE blocks) so decoded GIF/BMP
// pixels can go through pdf-lib's embedPng. No compression, but images
// here are already-decoded rasters and correctness beats size.

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const raw = new Uint8Array(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0 // filter: none
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (1 + width * 4) + 1)
  }
  // zlib stream of stored blocks + Adler-32.
  const blocks: number[] = [0x78, 0x01]
  let pos = 0
  while (pos < raw.length || (raw.length === 0 && pos === 0)) {
    const len = Math.min(65535, raw.length - pos)
    const last = pos + len >= raw.length ? 1 : 0
    blocks.push(last, len & 0xff, (len >> 8) & 0xff, ~len & 0xff, (~len >> 8) & 0xff)
    for (let i = 0; i < len; i++) blocks.push(raw[pos + i])
    pos += len
    if (last) break
  }
  let a = 1
  let b = 0
  for (let i = 0; i < raw.length; i++) {
    a = (a + raw[i]) % 65521
    b = (b + a) % 65521
  }
  const adler = ((b << 16) | a) >>> 0
  blocks.push((adler >>> 24) & 0xff, (adler >>> 16) & 0xff, (adler >>> 8) & 0xff, adler & 0xff)

  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
  }
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width)
  ihdrView.setUint32(4, height)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // colour type RGBA
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(blocks)),
    chunk('IEND', new Uint8Array(0)),
  ]
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const part of parts) {
    out.set(part, off)
    off += part.length
  }
  return out
}

type Raster = { width: number; height: number; rgba: Uint8Array }

/** First-frame GIF decoder (LZW, interlace, transparency). */
function decodeGif(bytes: Uint8Array): Raster | null {
  try {
    if (bytes.length < 13 || String.fromCharCode(...bytes.slice(0, 3)) !== 'GIF') return null
    const u16 = (i: number) => bytes[i] | (bytes[i + 1] << 8)
    const packed = bytes[10]
    let pos = 13
    let gct: Uint8Array | null = null
    if (packed & 0x80) {
      const size = 3 * 2 ** ((packed & 0x07) + 1)
      gct = bytes.subarray(pos, pos + size)
      pos += size
    }
    let transparentIndex = -1
    while (pos < bytes.length) {
      const marker = bytes[pos++]
      if (marker === 0x3b) break // trailer
      if (marker === 0x21) {
        // Extension: label, then sub-blocks. Graphic control carries
        // the transparent colour index.
        const label = bytes[pos++]
        if (label === 0xf9) {
          const blockSize = bytes[pos]
          if (bytes[pos + 1] & 1) transparentIndex = bytes[pos + 4]
          pos += 1 + blockSize
          pos++ // block terminator
        } else {
          let size = bytes[pos++]
          while (size > 0) {
            pos += size
            size = bytes[pos++]
          }
        }
        continue
      }
      if (marker !== 0x2c) return null
      const width = u16(pos + 4)
      const height = u16(pos + 6)
      const imgPacked = bytes[pos + 8]
      pos += 9
      let palette = gct
      if (imgPacked & 0x80) {
        const size = 3 * 2 ** ((imgPacked & 0x07) + 1)
        palette = bytes.subarray(pos, pos + size)
        pos += size
      }
      if (!palette || width === 0 || height === 0 || width * height > 40_000_000) return null
      const minCode = bytes[pos++]
      const data: number[] = []
      let size = bytes[pos++]
      while (size > 0) {
        for (let i = 0; i < size; i++) data.push(bytes[pos + i])
        pos += size
        size = bytes[pos++]
      }
      // LZW decode.
      const indices = new Uint8Array(width * height)
      let outPos = 0
      let bitPos = 0
      const readCode = (codeSize: number): number => {
        let value = 0
        for (let i = 0; i < codeSize; i++) {
          const byte = data[(bitPos + i) >> 3] ?? 0
          value |= ((byte >> ((bitPos + i) & 7)) & 1) << i
        }
        bitPos += codeSize
        return value
      }
      const clear = 1 << minCode
      const eoi = clear + 1
      let table: number[][] = []
      let codeSize = minCode + 1
      const reset = () => {
        table = []
        for (let i = 0; i < clear; i++) table.push([i])
        table.push([], []) // clear, eoi placeholders
        codeSize = minCode + 1
      }
      reset()
      let prev: number[] | null = null
      while (outPos < indices.length) {
        const code = readCode(codeSize)
        if (code === clear) {
          reset()
          prev = null
          continue
        }
        if (code === eoi) break
        let entry: number[]
        if (table[code]) entry = table[code]
        else if (prev) entry = [...prev, prev[0]]
        else break
        for (const idx of entry) {
          if (outPos < indices.length) indices[outPos++] = idx
        }
        if (prev) {
          table.push([...prev, entry[0]])
          if (table.length === 2 ** codeSize && codeSize < 12) codeSize++
        }
        prev = entry
      }
      const rgba = new Uint8Array(width * height * 4)
      const interlaced = !!(imgPacked & 0x40)
      const rowOrder: number[] = []
      if (interlaced) {
        for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]] as const) {
          for (let y = start; y < height; y += step) rowOrder.push(y)
        }
      } else {
        for (let y = 0; y < height; y++) rowOrder.push(y)
      }
      for (let srcY = 0; srcY < height; srcY++) {
        const y = rowOrder[srcY]
        for (let x = 0; x < width; x++) {
          const idx = indices[srcY * width + x]
          const dst = (y * width + x) * 4
          rgba[dst] = palette[idx * 3] ?? 0
          rgba[dst + 1] = palette[idx * 3 + 1] ?? 0
          rgba[dst + 2] = palette[idx * 3 + 2] ?? 0
          rgba[dst + 3] = idx === transparentIndex ? 0 : 255
        }
      }
      return { width, height, rgba }
    }
    return null
  } catch {
    return null
  }
}

/** BMP decoder for the common uncompressed layouts (8/24/32 bpp). */
function decodeBmp(bytes: Uint8Array): Raster | null {
  try {
    if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const dataOff = view.getUint32(10, true)
    const headerSize = view.getUint32(14, true)
    if (headerSize < 40) return null
    const width = view.getInt32(18, true)
    const rawHeight = view.getInt32(22, true)
    const bpp = view.getUint16(28, true)
    const compression = view.getUint32(30, true)
    if (compression !== 0 || width <= 0 || rawHeight === 0) return null
    const height = Math.abs(rawHeight)
    if (width * height > 40_000_000) return null
    const topDown = rawHeight < 0
    const paletteOff = 14 + headerSize
    const rgba = new Uint8Array(width * height * 4)
    const rowBytes = Math.floor((bpp * width + 31) / 32) * 4
    for (let row = 0; row < height; row++) {
      const srcRow = topDown ? row : height - 1 - row
      const rowStart = dataOff + srcRow * rowBytes
      for (let x = 0; x < width; x++) {
        const dst = (row * width + x) * 4
        if (bpp === 24 || bpp === 32) {
          const src = rowStart + x * (bpp / 8)
          rgba[dst] = bytes[src + 2] ?? 0
          rgba[dst + 1] = bytes[src + 1] ?? 0
          rgba[dst + 2] = bytes[src] ?? 0
          rgba[dst + 3] = bpp === 32 ? (bytes[src + 3] ?? 255) : 255
        } else if (bpp === 8) {
          const idx = bytes[rowStart + x] ?? 0
          const pal = paletteOff + idx * 4
          rgba[dst] = bytes[pal + 2] ?? 0
          rgba[dst + 1] = bytes[pal + 1] ?? 0
          rgba[dst + 2] = bytes[pal] ?? 0
          rgba[dst + 3] = 255
        } else {
          return null
        }
      }
    }
    return { width, height, rgba }
  } catch {
    return null
  }
}


/** TIFF decoder for the layouts Office files actually carry: strips,
 *  no/PackBits/LZW compression, gray/palette/RGB/CMYK, 1/4/8/16-bit.
 *  Tiled or JPEG-compressed TIFFs return null (canvas may still get
 *  them in a browser; otherwise the caller discloses the drop). */
function decodeTiff(bytes: Uint8Array): Raster | null {
  try {
    if (bytes.length < 8) return null
    const le = bytes[0] === 0x49 && bytes[1] === 0x49
    const be = bytes[0] === 0x4d && bytes[1] === 0x4d
    if (!le && !be) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const u16 = (o: number) => view.getUint16(o, le)
    const u32 = (o: number) => view.getUint32(o, le)
    if (u16(2) !== 42) return null
    const ifd = u32(4)
    if (ifd + 2 > bytes.length) return null
    const count = u16(ifd)
    const tags = new Map<number, number[]>()
    const typeSize: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }
    for (let i = 0; i < count; i++) {
      const o = ifd + 2 + i * 12
      if (o + 12 > bytes.length) break
      const tag = u16(o)
      const type = u16(o + 2)
      const n = u32(o + 4)
      const size = (typeSize[type] ?? 1) * n
      const dataOff = size <= 4 ? o + 8 : u32(o + 8)
      const values: number[] = []
      for (let k = 0; k < Math.min(n, 65536); k++) {
        const at = dataOff + k * (typeSize[type] ?? 1)
        if (at >= bytes.length) break
        if (type === 3 || type === 8) values.push(u16(at))
        else if (type === 4 || type === 9) values.push(u32(at))
        else values.push(bytes[at])
      }
      tags.set(tag, values)
    }
    const get = (tag: number, fallback = 0) => tags.get(tag)?.[0] ?? fallback
    const width = get(256)
    const height = get(257)
    if (!width || !height || width * height > 40_000_000) return null
    const bits = tags.get(258) ?? [8]
    const compression = get(259, 1)
    const photometric = get(262, 2)
    const stripOffsets = tags.get(273) ?? []
    const samples = get(277, photometric === 2 ? 3 : 1)
    const rowsPerStrip = get(278, height) || height
    const stripCounts = tags.get(279) ?? []
    const predictor = get(317, 1)
    const colorMap = tags.get(320)
    if (!stripOffsets.length) return null // tiled TIFF: not decoded here

    const unpackBits = (data: Uint8Array): Uint8Array => {
      const out: number[] = []
      let i = 0
      while (i < data.length) {
        const n = data[i] > 127 ? data[i] - 256 : data[i]
        i++
        if (n >= 0) {
          for (let k = 0; k <= n && i < data.length; k++) out.push(data[i++])
        } else if (n !== -128) {
          const v = data[i++] ?? 0
          for (let k = 0; k < 1 - n; k++) out.push(v)
        }
      }
      return new Uint8Array(out)
    }
    const unpackLzw = (data: Uint8Array): Uint8Array => {
      // TIFF LZW: MSB-first codes, early-change, clear=256, EOI=257.
      const out: number[] = []
      let table: number[][] = []
      let codeSize = 9
      const reset = () => {
        table = Array.from({ length: 256 }, (_, i) => [i])
        table.push([], [])
        codeSize = 9
      }
      reset()
      let bitPos = 0
      const readCode = (): number => {
        let v = 0
        for (let i = 0; i < codeSize; i++) {
          const byte = data[(bitPos + i) >> 3] ?? 0
          v = (v << 1) | ((byte >> (7 - ((bitPos + i) & 7))) & 1)
        }
        bitPos += codeSize
        return v
      }
      let prev: number[] | null = null
      while (bitPos + codeSize <= data.length * 8) {
        const code = readCode()
        if (code === 256) { reset(); prev = null; continue }
        if (code === 257) break
        let entry: number[]
        if (table[code]) entry = table[code]
        else if (prev) entry = [...prev, prev[0]]
        else break
        out.push(...entry)
        if (prev) {
          table.push([...prev, entry[0]])
          if (table.length + 1 === 2 ** codeSize && codeSize < 12) codeSize++
        }
        prev = entry
      }
      return new Uint8Array(out)
    }

    const bitDepth = bits[0] ?? 8
    const bytesPerRow = Math.ceil((width * samples * bitDepth) / 8)
    const raw = new Uint8Array(bytesPerRow * height)
    let row = 0
    for (let si = 0; si < stripOffsets.length && row < height; si++) {
      const rowsHere = Math.min(rowsPerStrip, height - row)
      const start = stripOffsets[si]
      const len = stripCounts[si] ?? bytes.length - start
      const chunk = bytes.subarray(start, Math.min(bytes.length, start + len))
      let decoded: Uint8Array
      if (compression === 1) decoded = chunk
      else if (compression === 32773) decoded = unpackBits(chunk)
      else if (compression === 5) decoded = unpackLzw(chunk)
      else return null
      raw.set(decoded.subarray(0, bytesPerRow * rowsHere), row * bytesPerRow)
      row += rowsHere
    }
    // Horizontal differencing predictor (LZW TIFFs from scanners).
    if (predictor === 2 && bitDepth === 8) {
      for (let y = 0; y < height; y++) {
        const base = y * bytesPerRow
        for (let x = samples; x < bytesPerRow; x++) raw[base + x] = (raw[base + x] + raw[base + x - samples]) & 0xff
      }
    }
    const sampleAt = (pixel: number, channel: number): number => {
      const idx = pixel * samples + channel
      if (bitDepth === 8) return raw[idx] ?? 0
      if (bitDepth === 16) {
        const o = idx * 2
        return le ? (raw[o + 1] ?? 0) : (raw[o] ?? 0)
      }
      if (bitDepth === 1 || bitDepth === 4) {
        const perByte = 8 / bitDepth
        const byte = raw[Math.floor(idx / perByte)] ?? 0
        const shift = 8 - bitDepth * ((idx % perByte) + 1)
        const v = (byte >> shift) & ((1 << bitDepth) - 1)
        return Math.round((v / ((1 << bitDepth) - 1)) * 255)
      }
      return raw[idx] ?? 0
    }
    const rgba = new Uint8Array(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      const dst = i * 4
      if (photometric === 3 && colorMap) {
        const idx = bitDepth === 8 ? sampleAt(i, 0) : Math.round((sampleAt(i, 0) / 255) * ((1 << bitDepth) - 1))
        const n = colorMap.length / 3
        rgba[dst] = (colorMap[idx] ?? 0) >> 8
        rgba[dst + 1] = (colorMap[n + idx] ?? 0) >> 8
        rgba[dst + 2] = (colorMap[2 * n + idx] ?? 0) >> 8
        rgba[dst + 3] = samples > 1 ? sampleAt(i, 1) : 255
      } else if (photometric === 5 && samples >= 4) {
        const c = sampleAt(i, 0) / 255, m = sampleAt(i, 1) / 255, yv = sampleAt(i, 2) / 255, k = sampleAt(i, 3) / 255
        rgba[dst] = 255 * (1 - c) * (1 - k)
        rgba[dst + 1] = 255 * (1 - m) * (1 - k)
        rgba[dst + 2] = 255 * (1 - yv) * (1 - k)
        rgba[dst + 3] = 255
      } else if (samples >= 3) {
        rgba[dst] = sampleAt(i, 0)
        rgba[dst + 1] = sampleAt(i, 1)
        rgba[dst + 2] = sampleAt(i, 2)
        rgba[dst + 3] = samples >= 4 ? sampleAt(i, 3) : 255
      } else {
        let v = sampleAt(i, 0)
        if (photometric === 0) v = 255 - v
        rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = v
        rgba[dst + 3] = samples >= 2 ? sampleAt(i, 1) : 255
      }
    }
    return { width, height, rgba }
  } catch {
    return null
  }
}

/** Bounds-checked little-endian reads over a byte slice. */
function emfReader(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    u16: (o: number) => (o + 2 <= bytes.length ? view.getUint16(o, true) : 0),
    i32: (o: number) => (o + 4 <= bytes.length ? view.getInt32(o, true) : 0),
    u32: (o: number) => (o + 4 <= bytes.length ? view.getUint32(o, true) : 0),
  }
}

type DibInfo = { width: number; height: number; bpp: number; headerSize: number; paletteSize: number }

/** Reads a BITMAPINFOHEADER/BITMAPCOREHEADER at `at`, or null when the
 *  bytes there are not a plausible bitmap header. */
function readDibInfo(bytes: Uint8Array, at: number): DibInfo | null {
  const { u32, i32, u16 } = emfReader(bytes)
  if (at + 12 > bytes.length) return null
  const headerSize = u32(at)
  // 12 = BITMAPCOREHEADER, 40/52/56/108/124 = BITMAPINFOHEADER family.
  if (headerSize !== 12 && (headerSize < 40 || headerSize > 260)) return null
  const width = headerSize === 12 ? u16(at + 4) : i32(at + 4)
  const height = headerSize === 12 ? u16(at + 6) : Math.abs(i32(at + 8))
  const bpp = headerSize === 12 ? u16(at + 10) : u16(at + 14)
  if (width <= 0 || height <= 0) return null
  let paletteSize = bpp <= 8 ? 1 << bpp : 0
  if (headerSize !== 12) {
    // Only BI_RGB (0) and BI_BITFIELDS (3) at 32bpp decode without a
    // decompressor.
    const compression = u32(at + 16)
    if (compression !== 0 && !(compression === 3 && bpp === 32)) return null
    const clrUsed = u32(at + 32)
    if (clrUsed) paletteSize = clrUsed
  }
  return { width, height, bpp, headerSize, paletteSize }
}

/** Pixels of a device-independent bitmap (bottom-up rows, BGR order). */
function decodeDib(bytes: Uint8Array, info: DibInfo, bitsAt: number): Raster | null {
  const { width, height, bpp, paletteSize, headerSize } = info
  if (width <= 0 || height <= 0 || width * height > 40_000_000) return null
  if (![1, 4, 8, 16, 24, 32].includes(bpp)) return null
  const paletteAt = headerSize === 12 ? 12 : headerSize
  const entrySize = headerSize === 12 ? 3 : 4
  const palette = bytes.subarray(paletteAt, paletteAt + paletteSize * entrySize)
  const rowBytes = Math.floor((bpp * width + 31) / 32) * 4
  const needed = rowBytes * height
  if (bitsAt < 0 || bitsAt + needed > bytes.length) return null
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    // DIB rows run bottom-up unless the height was negative (a
    // negative height was already collapsed in readDibInfo; Office
    // exports are top-down only for DIBV5).
    const srcRow = height - 1 - y
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4
      const src = bitsAt + srcRow * rowBytes
      if (bpp === 32 || bpp === 24) {
        const step = bpp / 8
        const at = src + x * step
        rgba[dst] = bytes[at + 2] ?? 0
        rgba[dst + 1] = bytes[at + 1] ?? 0
        rgba[dst + 2] = bytes[at] ?? 0
        // BI_RGB 32bpp reserves the high byte; Office leaves it 0 on
        // opaque pixels, so only treat non-zero alpha as transparency.
        const alpha = bpp === 32 ? (bytes[at + 3] ?? 0) : 255
        rgba[dst + 3] = alpha === 0 ? 255 : alpha
      } else if (bpp === 16) {
        const v = (bytes[src + x * 2] ?? 0) | ((bytes[src + x * 2 + 1] ?? 0) << 8)
        rgba[dst] = ((v >> 10) & 0x1f) * 8
        rgba[dst + 1] = ((v >> 5) & 0x1f) * 8
        rgba[dst + 2] = (v & 0x1f) * 8
        rgba[dst + 3] = 255
      } else {
        // 1/4/8 bpp: palette index packed at the row's bit depth.
        const perByte = 8 / bpp
        const byteAt = src + Math.floor(x / perByte)
        const shift = 8 - bpp * ((x % perByte) + 1)
        const index = ((bytes[byteAt] ?? 0) >> shift) & ((1 << bpp) - 1)
        const pal = index * entrySize
        rgba[dst] = palette[pal + 2] ?? 0
        rgba[dst + 1] = palette[pal + 1] ?? 0
        rgba[dst + 2] = palette[pal] ?? 0
        rgba[dst + 3] = 255
      }
    }
  }
  return { width, height, rgba }
}

/**
 * EMF/WMF decoder for the shape Office actually embeds: a single
 * STRETCHDIBITS record carrying a complete device-independent bitmap.
 * Vector-only metafiles (no bitmap record) return null, and the caller
 * discloses the drop as before.
 */
function decodeMetafile(bytes: Uint8Array): Raster | null {
  try {
    const { u16, u32 } = emfReader(bytes)
    if (bytes.length < 8) return null
    if (u32(0) === 1) {
      // EMF records: [type, size] then payload. STRETCHDIBITS (81)
      // stores both the bitmap info and the bits at offsets relative
      // to the record start, so no scanning is needed.
      for (let off = 0; off + 8 <= bytes.length; ) {
        const kind = u32(off)
        const size = u32(off + 4)
        if (size < 8 || off + size > bytes.length) break
        if (kind === 81) {
          // bounds(16) then xDest..cySrc(24) => offsets at +40.
          const bmiAt = off + u32(off + 8 + 40)
          const bitsAt = off + u32(off + 8 + 48)
          const info = readDibInfo(bytes, bmiAt)
          const raster = info ? decodeDib(bytes, info, bitsAt) : null
          if (raster) return raster
        }
        off += size
      }
      return null
    }
    let off = 0
    if (u32(0) === 0x9ac6cdd7) off = 22
    // The METAHEADER is 18 bytes, but `headerSize` is in words and
    // some writers store more; honour it.
    const headerWords = u16(off + 2)
    off += headerWords ? headerWords * 2 : 18
    for (; off + 6 <= bytes.length; ) {
      const sizeWords = u16(off)
      const fn = u16(off + 2)
      if (sizeWords === 0) break
      const size = sizeWords * 2
      if (size < 6 || off + size > bytes.length) break
      // META_STRETCHDIB (0x0F43): rop(4) usage(2) then eight 16-bit
      // source/destination fields, then the bitmap info.
      if (fn === 0x0f43) {
        const bmiAt = off + 6 + 4 + 2 + 16
        const info = readDibInfo(bytes, bmiAt)
        const bitsAt = info
          ? bmiAt + (info.headerSize === 12 ? 12 : info.headerSize) + info.paletteSize * (info.headerSize === 12 ? 3 : 4)
          : -1
        const raster = info ? decodeDib(bytes, info, bitsAt) : null
        if (raster) return raster
      }
      off += size
    }
    return null
  } catch {
    return null
  }
}

/**
 * Browser canvas decode for formats with no pure-JS decoder here
 * (WebP above all; TIFF in Safari). Returns null outside a browser —
 * the caller then discloses the omission as before.
 */
async function decodeViaCanvas(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const g = globalThis as unknown as {
      createImageBitmap?: (blob: Blob) => Promise<{ width: number; height: number; close?: () => void }>
      OffscreenCanvas?: new (w: number, h: number) => {
        getContext: (kind: string) => { drawImage: (img: unknown, x: number, y: number) => void } | null
        convertToBlob: (opts: { type: string }) => Promise<Blob>
      }
    }
    if (!g.createImageBitmap || !g.OffscreenCanvas) return null
    const bitmap = await g.createImageBitmap(new Blob([bytes as BlobPart]))
    if (bitmap.width * bitmap.height > 40_000_000) { bitmap.close?.(); return null }
    const canvas = new g.OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) { bitmap.close?.(); return null }
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close?.()
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    return new Uint8Array(await blob.arrayBuffer())
  } catch {
    return null
  }
}

export async function embedImageBytes(doc: PDFDocument, bytes: Uint8Array): Promise<PDFImage | null> {
  try {
    if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return await doc.embedPng(bytes)
    }
    if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      return await doc.embedJpg(bytes)
    }
    // GIF/BMP are common in older Office documents; decode them rather
    // than dropping the picture silently.
    const raster = decodeGif(bytes) ?? decodeBmp(bytes) ?? decodeTiff(bytes) ?? decodeMetafile(bytes)
    if (raster) return await doc.embedPng(encodePng(raster.width, raster.height, raster.rgba))
    // WebP (and anything else the browser can decode) via canvas.
    const png = await decodeViaCanvas(bytes)
    if (png) return await doc.embedPng(png)
  } catch {
    return null
  }
  return null
}

/**
 * Fit (w, h) inside a box, preserving aspect ratio. With
 * `allowUpscale: false` the result is shrink-to-fit only — a 1-inch
 * inline picture in a Word document stays 1 inch instead of being
 * blown up to the text-column width.
 */
export function fitContain(
  w: number,
  h: number,
  boxW: number,
  boxH: number,
  opts: { allowUpscale?: boolean } = {},
): { w: number; h: number } {
  if (w <= 0 || h <= 0) return { w: 0, h: 0 }
  let scale = Math.min(boxW / w, boxH / h)
  if (opts.allowUpscale === false) scale = Math.min(1, scale)
  return { w: w * scale, h: h * scale }
}

export type ImageBoxOpts = {
  /** a:srcRect crop fractions (0..1) cut from each edge. The cropped
   *  region must not show: people crop things out on purpose. */
  crop?: { l: number; t: number; r: number; b: number }
  /** Clockwise rotation in degrees (Office xfrm/@rot). */
  rotDeg?: number
  flipH?: boolean
  flipV?: boolean
  opacity?: number
}

/**
 * Draws an image into a box (PDF coords, y = bottom), honouring
 * srcRect crop, rotation and flips. The image is stretched so the
 * visible (uncropped) region exactly fills the box, matching
 * a:stretch; callers that want letterboxing compute the box first.
 */
export function drawImageBox(
  page: PDFPage,
  img: PDFImage,
  box: { x: number; y: number; w: number; h: number },
  opts: ImageBoxOpts = {},
): void {
  const crop = opts.crop ?? { l: 0, t: 0, r: 0, b: 0 }
  const visW = Math.max(0.01, 1 - crop.l - crop.r)
  const visH = Math.max(0.01, 1 - crop.t - crop.b)
  const fullW = box.w / visW
  const fullH = box.h / visH
  page.pushOperators(pushGraphicsState())
  try {
    page.pushOperators(translate(box.x + box.w / 2, box.y + box.h / 2))
    if (opts.rotDeg) page.pushOperators(rotateDegrees(-opts.rotDeg))
    if (opts.flipH || opts.flipV) page.pushOperators(scale(opts.flipH ? -1 : 1, opts.flipV ? -1 : 1))
    // Clip to the frame so cropped-out pixels cannot leak.
    page.pushOperators(rectangle(-box.w / 2, -box.h / 2, box.w, box.h), clip(), endPath())
    page.drawImage(img, {
      x: -box.w / 2 - crop.l * fullW,
      y: -box.h / 2 - crop.b * fullH,
      width: fullW,
      height: fullH,
      opacity: opts.opacity,
    })
  } finally {
    page.pushOperators(popGraphicsState())
  }
}

/** Runs `fn` clipped to a rectangle (PDF coords, y = bottom). */
export function withClip(page: PDFPage, rect: { x: number; y: number; w: number; h: number }, fn: () => void): void {
  page.pushOperators(pushGraphicsState(), rectangle(rect.x, rect.y, rect.w, rect.h), clip(), endPath())
  try {
    fn()
  } finally {
    page.pushOperators(popGraphicsState())
  }
}

/** Runs `fn` rotated clockwise (Office convention) about a centre. */
export function withRotation(page: PDFPage, cx: number, cy: number, rotDegClockwise: number, fn: () => void): void {
  if (!rotDegClockwise) { fn(); return }
  page.pushOperators(
    pushGraphicsState(),
    translate(cx, cy),
    rotateDegrees(-rotDegClockwise),
    translate(-cx, -cy),
  )
  try {
    fn()
  } finally {
    page.pushOperators(popGraphicsState())
  }
}

/** Concatenates a raw transformation matrix (group flip/rotation). */
export function withMatrix(page: PDFPage, m: [number, number, number, number, number, number], fn: () => void): void {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m))
  try {
    fn()
  } finally {
    page.pushOperators(popGraphicsState())
  }
}

// ---------------------------------------------------------------------
// Link annotations, outline, metadata (L2). pdf-lib has no high-level
// API for these; the dictionaries are small and standard.

const SAFE_LINK_SCHEMES = /^(https?|mailto|tel|ftp):/i

/**
 * Adds link annotations. External URIs are restricted to safe schemes
 * (a document must not smuggle javascript:/file: actions into the
 * PDF); internal anchors resolve through `destinations`.
 * Returns the number skipped as unsafe/unresolved.
 */
export function addLinkAnnotations(
  doc: PDFDocument,
  links: LinkRect[],
  destinations: Map<string, { page: PDFPage; y: number }> = new Map(),
): number {
  let skipped = 0
  const ctx = doc.context
  for (const link of links) {
    if (link.width <= 0 || link.height <= 0) continue
    let action: PDFDict | undefined
    let dest: unknown
    if (link.uri) {
      if (!SAFE_LINK_SCHEMES.test(link.uri.trim())) { skipped++; continue }
      action = ctx.obj({ Type: 'Action', S: 'URI', URI: PDFString.of(link.uri.trim()) })
    } else if (link.anchor) {
      const target = destinations.get(link.anchor)
      if (!target) { skipped++; continue }
      dest = ctx.obj([target.page.ref, PDFName.of('XYZ'), null, PDFNumber.of(target.y), null])
    } else continue
    const annot = ctx.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [link.x, link.y, link.x + link.width, link.y + link.height],
      Border: [0, 0, 0],
      ...(action ? { A: action } : {}),
      ...(dest ? { Dest: dest as never } : {}),
    })
    const ref = ctx.register(annot)
    const existing = ctx.lookup(link.page.node.get(PDFName.of('Annots')))
    if (existing instanceof PDFArray) existing.push(ref)
    else link.page.node.set(PDFName.of('Annots'), ctx.obj([ref]))
  }
  return skipped
}

export type OutlineEntry = { title: string; level: number; pageIndex: number; y?: number }

/** Writes a PDF outline (bookmarks) from heading/slide/sheet entries. */
export function setOutline(doc: PDFDocument, entries: OutlineEntry[]): void {
  const pages = doc.getPages()
  const usable = entries.filter((e) => e.title.trim() && pages[e.pageIndex])
  if (!usable.length) return
  const ctx = doc.context
  type Node = { entry: OutlineEntry; ref: ReturnType<typeof ctx.register>; children: Node[]; parent?: Node }
  const roots: Node[] = []
  const stack: Node[] = []
  for (const entry of usable) {
    const node: Node = { entry, ref: ctx.register(ctx.obj({})), children: [] }
    while (stack.length && stack[stack.length - 1].entry.level >= entry.level) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent) { node.parent = parent; parent.children.push(node) } else roots.push(node)
    stack.push(node)
  }
  const outlinesRef = ctx.register(ctx.obj({ Type: 'Outlines' }))
  const countDescendants = (n: Node): number => n.children.reduce((a, c) => a + 1 + countDescendants(c), 0)
  const write = (nodes: Node[], parentRef: typeof outlinesRef) => {
    nodes.forEach((node, i) => {
      const page = pages[node.entry.pageIndex]
      const dict = ctx.lookup(node.ref) as PDFDict
      dict.set(PDFName.of('Title'), PDFHexString.fromText(node.entry.title.slice(0, 200)))
      dict.set(PDFName.of('Parent'), parentRef)
      dict.set(
        PDFName.of('Dest'),
        ctx.obj([page.ref, PDFName.of('XYZ'), null, PDFNumber.of(node.entry.y ?? page.getHeight()), null]),
      )
      if (i > 0) dict.set(PDFName.of('Prev'), nodes[i - 1].ref)
      if (i < nodes.length - 1) dict.set(PDFName.of('Next'), nodes[i + 1].ref)
      if (node.children.length) {
        dict.set(PDFName.of('First'), node.children[0].ref)
        dict.set(PDFName.of('Last'), node.children[node.children.length - 1].ref)
        dict.set(PDFName.of('Count'), PDFNumber.of(countDescendants(node)))
        write(node.children, node.ref)
      }
    })
  }
  write(roots, outlinesRef)
  const outlines = ctx.lookup(outlinesRef) as PDFDict
  outlines.set(PDFName.of('First'), roots[0].ref)
  outlines.set(PDFName.of('Last'), roots[roots.length - 1].ref)
  outlines.set(PDFName.of('Count'), PDFNumber.of(usable.length))
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef)
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'))
}

export type CoreProps = {
  title?: string
  author?: string
  subject?: string
  keywords?: string[]
  creator?: string
  created?: Date
  modified?: Date
  language?: string
}

/** Copies document core properties into PDF metadata. */
export function applyMetadata(doc: PDFDocument, props: CoreProps): void {
  if (props.title) doc.setTitle(props.title)
  if (props.author) doc.setAuthor(props.author)
  if (props.subject) doc.setSubject(props.subject)
  if (props.keywords?.length) doc.setKeywords(props.keywords)
  if (props.creator) doc.setCreator(props.creator)
  if (props.created && Number.isFinite(props.created.getTime())) doc.setCreationDate(props.created)
  if (props.modified && Number.isFinite(props.modified.getTime())) doc.setModificationDate(props.modified)
  if (props.language) doc.catalog.set(PDFName.of('Lang'), PDFString.of(props.language))
}
