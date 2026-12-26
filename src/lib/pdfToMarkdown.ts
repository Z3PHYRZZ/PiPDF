import {
  bodyFontSize,
  isHeading,
  toParagraphLines,
  type PdfText,
  type TextLine,
} from './textExtract'


/**
 * Convert an extracted PDF text structure into Markdown.
 *
 * PDFs have no paragraph or heading markup, so this leans on the same
 * heuristics the Word converter uses: the character-weighted body size defines
 * the baseline, larger short lines become headings, and vertical gaps split
 * paragraphs. Page breaks become horizontal rules. List markers, simple
 * tables (repeated same-baseline segments), links and bold/italic lines are
 * carried over; everything else is escaped so source text cannot turn into
 * Markdown structure by accident.
 */

/** Escape text so it renders literally in Markdown. */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/([`*_[\]<>|])/g, '\\$1')
    .replace(/^(\s*)(#{1,6})(\s)/, '$1\\$2$3')
    .replace(/^(\s*)([-+>])(\s)/, '$1\\$2$3')
    .replace(/^(\s*)(\d{1,3})([.)])(\s)/, '$1$2\\$3$4')
    .replace(/^(\s*)(~{3,}|`{3,})/, '$1\\$2')
}

function joinLines(lines: TextLine[]): string {
  return lines
    .map((l) => l.text)
    .reduce((acc, line, i) => {
      if (i === 0) return line
      // Repair hyphenation split across lines ("exam-" / "ple").
      if (acc.endsWith('-') && /^[a-z]/.test(line)) return acc.slice(0, -1) + line
      if (acc.endsWith('-')) return acc + line
      return `${acc} ${line}`
    }, '')
}

function listItem(text: string): { ordered: boolean; rest: string } | null {
  const bullet = text.match(/^\s*[•·▪◦‣∙*-]\s+(.*)$/)
  if (bullet && !/^\s*--/.test(text)) return { ordered: false, rest: bullet[1] }
  const numbered = text.match(/^\s*\d{1,3}[.)]\s+(.*)$/)
  if (numbered) return { ordered: true, rest: numbered[1] }
  return null
}

type TableRow = { y: number; cells: TextLine[] }

/** Consecutive same-baseline segment rows with aligned columns = a table. */
function detectTables(lines: TextLine[]): { tables: Map<number, TableRow[]>; consumed: Set<TextLine> } {
  const tables = new Map<number, TableRow[]>()
  const consumed = new Set<TextLine>()
  const rows: TableRow[] = []
  for (const line of lines) {
    const row = rows.find((r) => Math.abs(r.y - line.y) <= Math.max(1.5, line.size * 0.5))
    if (row) row.cells.push(line)
    else rows.push({ y: line.y, cells: [line] })
  }
  rows.sort((a, b) => b.y - a.y)
  for (const row of rows) row.cells.sort((a, b) => a.x - b.x)
  let run: TableRow[] = []
  const flush = () => {
    if (run.length >= 2 && run.every((r) => r.cells.length >= 2)) {
      const cols = Math.max(...run.map((r) => r.cells.length))
      // Column starts must repeat, otherwise these are just split lines.
      const aligned = Array.from({ length: cols }, (_, ci) => {
        const xs = run.map((r) => r.cells[ci]?.x).filter((x): x is number => x !== undefined)
        return xs.length >= 2 && Math.max(...xs) - Math.min(...xs) <= 24
      }).filter(Boolean).length
      if (aligned >= 2) {
        tables.set(lines.indexOf(run[0].cells[0]), run)
        for (const r of run) for (const c of r.cells) consumed.add(c)
      }
    }
    run = []
  }
  for (const row of rows) {
    if (row.cells.length >= 2 && !row.cells.some((c) => c.column !== undefined && c.column > 0)) {
      if (run.length && run[run.length - 1].y - row.y > 60) flush()
      run.push(row)
    } else {
      flush()
    }
  }
  flush()
  return { tables, consumed }
}

function renderTable(rows: TableRow[]): string {
  const cols = Math.max(...rows.map((r) => r.cells.length))
  const cell = (r: TableRow, ci: number) => escapeMarkdown(r.cells[ci]?.text ?? '')
  const header = `| ${Array.from({ length: cols }, (_, ci) => cell(rows[0], ci)).join(' | ')} |`
  const rule = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`
  const body = rows
    .slice(1)
    .map((r) => `| ${Array.from({ length: cols }, (_, ci) => cell(r, ci)).join(' | ')} |`)
  return [header, rule, ...body].join('\n')
}

export function pdfTextToMarkdown(text: PdfText, options: { pageBreaks?: boolean } = {}): string {
  const body = bodyFontSize(text)
  const chunks: string[] = []

  for (const page of text.pages) {
    const { tables, consumed } = detectTables(page.lines)
    const flowLines = page.lines.filter((l) => !consumed.has(l))
    const rawParagraphs = toParagraphLines(flowLines, body)
    // Merge consecutive heading lines of the same size into one heading
    // (a wrapped title is one heading, not one per line).
    const paragraphs: TextLine[][] = []
    for (const group of rawParagraphs) {
      const prev = paragraphs[paragraphs.length - 1]
      const prevFirst = prev?.[0]
      const first = group[0]
      if (
        prev && prevFirst && first &&
        isHeading(prevFirst, body) && isHeading(first, body) &&
        Math.abs(prevFirst.size - first.size) <= 1 &&
        prev[prev.length - 1].y - first.y <= first.size * 1.9
      ) {
        prev.push(...group)
      } else {
        paragraphs.push([...group])
      }
    }
    // List items arrive as one paragraph each (toParagraphLines splits
    // them); merge consecutive items back into a single list so ordered
    // numbering does not restart at 1 for every item.
    const mergedParagraphs: TextLine[][] = []
    for (const group of paragraphs) {
      const prev = mergedParagraphs[mergedParagraphs.length - 1]
      const isItem = (g: TextLine[]) => g.length > 0 && listItem(g[0].text) !== null
      if (prev && isItem(prev) && isItem(group) && listItem(prev[0].text)!.ordered === listItem(group[0].text)!.ordered) {
        prev.push(...group)
      } else {
        mergedParagraphs.push([...group])
      }
    }

    const blocks: { at: number; md: string }[] = []

    for (const [at, rows] of tables) blocks.push({ at, md: renderTable(rows) })

    for (const group of mergedParagraphs) {
      // Heading judgement uses the paragraph's own first line object, so a
      // repeated line ("Results" at body size, later at heading size) is
      // judged by its own size, not the first occurrence's.
      const first = group[0]
      if (!first) continue
      const at = page.lines.indexOf(first)
      if (isHeading(first, body)) {
        const ratio = first.size / body
        const level = ratio >= 1.6 ? 1 : ratio >= 1.35 ? 2 : 3
        blocks.push({ at, md: `${'#'.repeat(level)} ${escapeMarkdown(joinLines(group))}` })
        continue
      }
      // A paragraph whose lines are list items becomes a Markdown list;
      // continuation lines fold into the item above them.
      const items: { ordered: boolean; text: string }[] = []
      let allList = group.length > 0
      for (const line of group) {
        const item = listItem(line.text)
        if (item) items.push({ ordered: item.ordered, text: item.rest })
        else if (items.length && line.x > first.x + 4) {
          const last = items[items.length - 1]
          last.text = last.text.endsWith('-') && /^[a-z]/.test(line.text)
            ? last.text.slice(0, -1) + line.text
            : `${last.text} ${line.text}`
        } else {
          allList = false
          break
        }
      }
      if (allList && items.length) {
        blocks.push({
          at,
          md: items
            .map((item, i) => `${item.ordered ? `${i + 1}.` : '-'} ${escapeMarkdown(item.text)}`)
            .join('\n'),
        })
        continue
      }
      let md = escapeMarkdown(joinLines(group))
      const link = group.find((l) => l.link)?.link
      if (link && group.length === 1) md = `[${md}](${link})`
      else if (group.every((l) => l.bold) && md.length < 200) md = `**${md}**`
      else if (group.every((l) => l.italic) && md.length < 200) md = `*${md}*`
      blocks.push({ at, md })
    }

    blocks.sort((a, b) => a.at - b.at)
    if (blocks.length) chunks.push(blocks.map((b) => b.md).join('\n\n'))
  }

  const separator = options.pageBreaks === false ? '\n\n' : '\n\n---\n\n'
  return chunks.join(separator).trim() + '\n'
}
