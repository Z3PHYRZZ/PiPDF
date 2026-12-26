import { PDFDocument, StandardFonts, rgb } from '../pdf'
import type { PDFFont, PDFImage, PDFPage, RGB } from 'pdf-lib'

export type OfficeFonts = {
  regular: PDFFont
  bold: PDFFont
  italic: PDFFont
  boldItalic: PDFFont
  mono: PDFFont
}

export async function loadOfficeFonts(doc: PDFDocument): Promise<OfficeFonts> {
  return {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
    mono: await doc.embedFont(StandardFonts.Courier),
  }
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

// Characters outside this set are not representable by the standard PDF
// fonts (WinAnsi); replace them rather than letting pdf-lib throw.
const WIN_ANSI_SPECIALS = new Set(
  '\u20ac\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u017d\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u017e\u0178',
)

export function safeText(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    if (ch === '\t') out += '    '
    else if (ch === '\n' || ch === '\r') out += ' '
    else if (code >= 0x20 && code <= 0x7e) out += ch
    else if (code >= 0xa0 && code <= 0xff) out += ch
    else if (WIN_ANSI_SPECIALS.has(ch)) out += ch
    else out += '?'
  }
  return out
}

export type RunStyle = {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  size?: number
  color?: RGB
  mono?: boolean
}

export type Run = RunStyle & { text: string }

type Piece = {
  text: string
  font: PDFFont
  size: number
  color: RGB
  underline: boolean
  width: number
}

export type TextLine = { pieces: Piece[]; width: number; size: number }

function fontFor(fonts: OfficeFonts, style: RunStyle): PDFFont {
  if (style.mono) return fonts.mono
  if (style.bold && style.italic) return fonts.boldItalic
  if (style.bold) return fonts.bold
  if (style.italic) return fonts.italic
  return fonts.regular
}

function appendPiece(line: TextLine, piece: Omit<Piece, 'width'> & { width: number }) {
  const last = line.pieces[line.pieces.length - 1]
  if (
    last &&
    !piece.underline &&
    !last.underline &&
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
    // Drop trailing whitespace pieces.
    const last = line.pieces[line.pieces.length - 1]
    if (last && /^\s+$/.test(last.text)) {
      line.width -= last.width
      line.pieces.pop()
    }
    if (line.pieces.length) lines.push(line)
    line = { pieces: [], width: 0, size: 0 }
  }

  for (const run of runs) {
    const text = safeText(run.text)
    if (!text) continue
    const size = run.size ?? fallbackSize
    const color = run.color ?? fallbackColor
    const font = fontFor(fonts, run)
    const underline = !!run.underline
    const indent = run.mono ? '    ' : ''

    const chunks = text.split('\n')
    chunks.forEach((chunk, chunkIndex) => {
      if (chunkIndex > 0) pushLine()
      const tokens = chunk.match(/\S+|\s+/g) ?? []
      for (const token of tokens) {
        if (/^\s+$/.test(token)) {
          if (!line.pieces.length) continue
          const w = font.widthOfTextAtSize(' ', size)
          if (line.width + w <= limit) {
            appendPiece(line, { text: ' ', font, size, color, underline, width: w })
          }
          continue
        }
        const wordText = indent + token
        let wordWidth = font.widthOfTextAtSize(wordText, size)
        if (line.width + wordWidth <= limit) {
          appendPiece(line, { text: wordText, font, size, color, underline, width: wordWidth })
          continue
        }
        if (line.pieces.length) pushLine()

        if (wordWidth <= limit) {
          appendPiece(line, { text: wordText, font, size, color, underline, width: wordWidth })
          continue
        }
        // Break an over-long word by character.
        let part = ''
        for (const ch of wordText) {
          const candidate = part + ch
          if (part && font.widthOfTextAtSize(candidate, size) > limit) {
            appendPiece(line, {
              text: part,
              font,
              size,
              color,
              underline,
              width: font.widthOfTextAtSize(part, size),
            })
            pushLine()
            part = ch
          } else {
            part = candidate
          }
        }
        if (part) {
          appendPiece(line, {
            text: part,
            font,
            size,
            color,
            underline,
            width: font.widthOfTextAtSize(part, size),
          })
        }
      }
    })
  }

  pushLine()
  return lines
}

export function lineHeight(line: TextLine | undefined, fallback = 11): number {
  return (line?.size || fallback) * 1.34
}

export function linesHeight(lines: TextLine[], fallback = 11): number {
  let h = 0
  for (const line of lines) h += lineHeight(line, fallback)
  return h
}

export function lineText(line: TextLine): string {
  return line.pieces.map((p) => p.text).join('')
}

export type Align = 'left' | 'center' | 'right'

/** Draws a wrapped line with its top at `top`; returns the line height. */
export function drawLine(
  page: PDFPage,
  line: TextLine,
  x: number,
  top: number,
  align: Align = 'left',
  boxWidth = 0,
): number {
  const size = line.size || 11
  const h = lineHeight(line, size)
  const baseline = top - size * 0.92
  let startX = x
  if (align === 'center') startX = x + (boxWidth - line.width) / 2
  else if (align === 'right') startX = x + boxWidth - line.width
  let cx = startX
  for (const p of line.pieces) {
    page.drawText(p.text, { x: cx, y: baseline, size: p.size, font: p.font, color: p.color })
    if (p.underline) {
      page.drawLine({
        start: { x: cx, y: baseline - p.size * 0.13 },
        end: { x: cx + p.width, y: baseline - p.size * 0.13 },
        thickness: Math.max(0.5, p.size * 0.05),
        color: p.color,
      })
    }
    cx += p.width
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
): number {
  let y = top
  for (const line of lines) y -= drawLine(page, line, x, y, align, boxWidth)
  return top - y
}

export async function embedImageBytes(doc: PDFDocument, bytes: Uint8Array): Promise<PDFImage | null> {
  try {
    if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return await doc.embedPng(bytes)
    }
    if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      return await doc.embedJpg(bytes)
    }
  } catch {
    return null
  }
  return null
}

/** Fit (w, h) inside a box, preserving aspect ratio. */
export function fitContain(w: number, h: number, boxW: number, boxH: number): { w: number; h: number } {
  if (w <= 0 || h <= 0) return { w: 0, h: 0 }
  const scale = Math.min(boxW / w, boxH / h)
  return { w: w * scale, h: h * scale }
}
