import { PDFDocument, StandardFonts, rgb } from './pdf'
import type { PDFFont, PDFPage } from 'pdf-lib'

export type MarkdownOptions = {
  pageSize: 'a4' | 'letter'
  margin: number
  fontSize: number
}

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'code'; lines: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' }

/** Minimal Markdown block parser: headings, lists, code fences, quotes, rules. */
export function parseMarkdown(md: string): Block[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code
    if (trimmed.startsWith('```')) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        body.push(lines[i])
        i++
      }
      i++ // closing fence
      blocks.push({ kind: 'code', lines: body })
      continue
    }

    // Heading
    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].trim() })
      i++
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: 'rule' })
      i++
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const body: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        body.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      blocks.push({ kind: 'quote', text: body.join(' ') })
      continue
    }

    // Lists
    const bullet = /^([-*+])\s+(.*)$/
    const numbered = /^(\d+)[.)]\s+(.*)$/
    if (bullet.test(trimmed) || numbered.test(trimmed)) {
      const ordered = numbered.test(trimmed)
      const items: string[] = []
      while (i < lines.length) {
        const t = lines[i].trim()
        const m = ordered ? t.match(numbered) : t.match(bullet)
        if (m) {
          items.push(m[2].trim())
          i++
        } else if (t && items.length) {
          // Continuation line of the previous item.
          items[items.length - 1] += ' ' + t
          i++
        } else {
          break
        }
      }
      blocks.push({ kind: 'list', ordered, items })
      continue
    }

    // Paragraph: collect until blank line or another block starter.
    const body: string[] = []
    while (i < lines.length) {
      const t = lines[i].trim()
      if (!t) break
      if (/^(#{1,6})\s/.test(t) || t.startsWith('```') || t.startsWith('>') || bullet.test(t) || numbered.test(t) || /^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
        break
      }
      body.push(t)
      i++
    }
    if (body.length) blocks.push({ kind: 'paragraph', text: body.join(' ') })
  }

  return blocks
}

/** Greedy word wrap using real font metrics. */
function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !current) {
      current = candidate
    } else {
      lines.push(current)
      current = word
    }
  }
  if (current) lines.push(current)
  return lines
}

export async function markdownToPdf(
  markdown: string,
  options: MarkdownOptions,
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const mono = await doc.embedFont(StandardFonts.Courier)

  const [pageW, pageH] = options.pageSize === 'a4' ? [595, 842] : [612, 792]
  const margin = options.margin
  const bodySize = options.fontSize
  const lineHeight = bodySize * 1.45
  const contentWidth = pageW - margin * 2

  let page: PDFPage = doc.addPage([pageW, pageH])
  let y = pageH - margin
  let pageCount = 1

  const newPage = () => {
    page = doc.addPage([pageW, pageH])
    y = pageH - margin
    pageCount++
  }

  const drawLine = (text: string, f: PDFFont, size: number, color = rgb(0.1, 0.1, 0.1)) => {
    if (y - size < margin) newPage()
    page.drawText(text, { x: margin, y: y - size, size, font: f, color })
    y -= size * 1.45
  }

  for (const block of parseMarkdown(markdown)) {
    switch (block.kind) {
      case 'heading': {
        const size = block.level === 1 ? bodySize * 2 : block.level === 2 ? bodySize * 1.5 : bodySize * 1.2
        y -= size * 0.3
        for (const line of wrapText(block.text, bold, size, contentWidth)) {
          drawLine(line, bold, size)
        }
        y -= size * 0.2
        break
      }
      case 'paragraph': {
        for (const line of wrapText(block.text, font, bodySize, contentWidth)) {
          drawLine(line, font, bodySize)
        }
        y -= lineHeight * 0.4
        break
      }
      case 'list': {
        block.items.forEach((item, index) => {
          const prefix = block.ordered ? `${index + 1}.` : '•'
          const indent = 18
          const wrapped = wrapText(item, font, bodySize, contentWidth - indent)
          wrapped.forEach((line, lineIndex) => {
            if (y - bodySize < margin) newPage()
            if (lineIndex === 0) {
              page.drawText(prefix, { x: margin, y: y - bodySize, size: bodySize, font, color: rgb(0.1, 0.1, 0.1) })
            }
            page.drawText(line, {
              x: margin + indent,
              y: y - bodySize,
              size: bodySize,
              font,
              color: rgb(0.1, 0.1, 0.1),
            })
            y -= lineHeight
          })
        })
        y -= lineHeight * 0.4
        break
      }
      case 'code': {
        const codeSize = Math.max(8, bodySize - 2)
        for (const line of block.lines) {
          // Wrap long code lines at a conservative character width.
          const chunks = []
          let rest = line || ' '
          const maxChars = Math.floor(contentWidth / (codeSize * 0.6))
          while (rest.length > maxChars) {
            chunks.push(rest.slice(0, maxChars))
            rest = rest.slice(maxChars)
          }
          chunks.push(rest)
          for (const chunk of chunks) {
            drawLine(chunk, mono, codeSize, rgb(0.2, 0.2, 0.2))
          }
        }
        y -= lineHeight * 0.4
        break
      }
      case 'quote': {
        for (const line of wrapText(`“${block.text}”`, font, bodySize, contentWidth - 16)) {
          if (y - bodySize < margin) newPage()
          page.drawLine({
            start: { x: margin, y: y - bodySize },
            end: { x: margin, y: y - bodySize - lineHeight * 0.6 },
            thickness: 2,
            color: rgb(0.6, 0.6, 0.6),
          })
          page.drawText(line, { x: margin + 16, y: y - bodySize, size: bodySize, font, color: rgb(0.35, 0.35, 0.35) })
          y -= lineHeight
        }
        y -= lineHeight * 0.4
        break
      }
      case 'rule': {
        if (y - 20 < margin) newPage()
        page.drawLine({
          start: { x: margin, y: y - 10 },
          end: { x: pageW - margin, y: y - 10 },
          thickness: 0.7,
          color: rgb(0.7, 0.7, 0.7),
        })
        y -= lineHeight * 1.2
        break
      }
    }
  }

  return { bytes: await doc.save({ useObjectStreams: true }), pageCount }
}

/** Escape text for safe HTML embedding. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
