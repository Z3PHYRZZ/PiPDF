/**
 * Text normalisation shared by the PDF-to-Word/Markdown/Text/PowerPoint
 * paths (audit M8). Dependency-free so the docx pipeline does not pull
 * pdf.js in through textExtract.
 */

const LIGATURES: Record<string, string> = {
  '\ufb00': 'ff',
  '\ufb01': 'fi',
  '\ufb02': 'fl',
  '\ufb03': 'ffi',
  '\ufb04': 'ffl',
  '\ufb05': 'st',
  '\ufb06': 'st',
}

/**
 * Normalise extracted text for search/copy: presentation ligatures expand
 * (ﬁ -> fi), soft hyphens and zero-width/BOM characters drop. Deliberately
 * not full NFKC, which would also flatten superscripts (² -> 2), fractions
 * and circled numbers that carry meaning. ZWNJ/ZWJ are kept: they are
 * meaningful in Persian/Arabic and Indic scripts.
 */
export function normalizeExtractedText(text: string): string {
  return text
    .replace(/[\ufb00-\ufb06]/g, (c) => LIGATURES[c] ?? c)
    .replace(/[\u00ad\u200b\ufeff]/g, '')
}

/** Glyphs that signal a broken encoding/ToUnicode map rather than real text. */
export function countSuspiciousChars(text: string): number {
  let n = 0
  for (const c of text) {
    const code = c.codePointAt(0) ?? 0
    if (
      (code >= 0xe000 && code <= 0xf8ff) ||
      code === 0xfffd ||
      (code < 0x20 && c !== '\t' && c !== '\n')
    ) {
      n++
    }
  }
  return n
}
