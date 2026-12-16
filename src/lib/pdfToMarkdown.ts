import { bodyFontSize, extractPdfText, isHeading, toParagraphs, type PdfText } from './textExtract'

/**
 * Convert an extracted PDF text structure into Markdown.
 *
 * PDFs have no paragraph or heading markup, so this leans on the same
 * heuristics the Word converter uses: the character-weighted body size defines
 * the baseline, larger short lines become headings, and vertical gaps split
 * paragraphs. Page breaks become horizontal rules.
 */
export function pdfTextToMarkdown(text: PdfText, options: { pageBreaks?: boolean } = {}): string {
  const body = bodyFontSize(text)
  const chunks: string[] = []

  for (const page of text.pages) {
    const paragraphs = toParagraphs(page.lines, body)
    const lines: string[] = []

    for (const group of paragraphs) {
      const first = group[0] ?? ''
      const reference = page.lines.find((l) => l.text === first)
      if (reference && isHeading(reference, body)) {
        // Font size decides the heading depth: 1.6x and up is H1, 1.35x H2,
        // anything that only passes the short-line test becomes H3.
        const ratio = reference.size / body
        const level = ratio >= 1.6 ? 1 : ratio >= 1.35 ? 2 : 3
        lines.push(`${'#'.repeat(level)} ${first}`)
      } else {
        lines.push(group.join(' '))
      }
    }

    if (lines.length) chunks.push(lines.join('\n\n'))
  }

  const separator = options.pageBreaks === false ? '\n\n' : '\n\n---\n\n'
  return chunks.join(separator).trim() + '\n'
}
