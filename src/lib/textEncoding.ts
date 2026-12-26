// WinAnsi-safe text for pdf-lib StandardFonts (M7). The office pipeline has
// its own safeText in src/lib/office/render.ts; the worker cannot import it
// (it would drag the office pipeline into the worker chunk), so the small
// table lives here dependency-free for the worker and shared tools.

// Characters outside this set are not representable by the standard PDF
// fonts (WinAnsi); replace them rather than letting pdf-lib throw
// `WinAnsi cannot encode "…"`.
const WIN_ANSI_SPECIALS = new Set(
  '\u20ac\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u017d\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u017e\u0178',
)

export function isWinAnsiChar(ch: string): boolean {
  const code = ch.codePointAt(0)!
  return (
    (code >= 0x20 && code <= 0x7e) ||
    (code >= 0xa0 && code <= 0xff) ||
    WIN_ANSI_SPECIALS.has(ch)
  )
}

export type SafeTextResult = { text: string; replaced: string[] }

/** Replace characters the built-in font cannot draw with '?', reporting
 *  exactly which ones so callers can disclose it instead of silently
 *  mangling the user's text. */
export function safeTextDetailed(text: string): SafeTextResult {
  let out = ''
  const replaced: string[] = []
  for (const ch of text) {
    if (ch === '\t') out += '    '
    else if (ch === '\n' || ch === '\r') out += ' '
    else if (isWinAnsiChar(ch)) out += ch
    else {
      out += '?'
      if (!replaced.includes(ch)) replaced.push(ch)
    }
  }
  return { text: out, replaced }
}

export function safeText(text: string): string {
  return safeTextDetailed(text).text
}

/** Disclosure sentence for a set of replaced characters, or '' if none. */
export function replacedNote(replaced: string[]): string {
  if (!replaced.length) return ''
  const shown = replaced.slice(0, 8).join(' ')
  const more = replaced.length > 8 ? ` and ${replaced.length - 8} more` : ''
  return `Characters the built-in PDF font cannot draw (${shown}${more}) were replaced with "?".`
}
