import { PDFDocument, StandardFonts, rgb } from './pdf'
import { PDFArray, PDFHexString, PDFName, type PDFFont, type PDFPage } from 'pdf-lib'

export type MarkdownOptions = {
  pageSize: 'a4' | 'letter'
  margin: number
  fontSize: number
}

export type ListItem = {
  text: string
  level: number
  ordered: boolean
  number?: number
  checked?: boolean
}

export type TableAlign = 'left' | 'center' | 'right'

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'code'; lines: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'table'; headers: string[]; aligns: TableAlign[]; rows: string[][] }
  | { kind: 'rule' }

const FENCE = /^(`{3,}|~{3,})/
const ATX = /^(#{1,6})\s+(.*?)\s*$/
const RULE = /^([-*_])(?:\s*\1){2,}\s*$/
const BULLET = /^([-*+])\s+(.*)$/
const NUMBERED = /^(\d{1,9})[.)]\s+(.*)$/
const SETEXT = /^(=+|-+)\s*$/

function indentOf(line: string): number {
  return (line.match(/^[ ]*/)?.[0].length ?? 0) + (line.match(/^\t*/)?.[0].length ?? 0) * 4
}

function splitTableRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

function tableAligns(line: string): TableAlign[] | null {
  if (!line.includes('-')) return null
  const cells = splitTableRow(line)
  if (!cells.length || !cells.every((c) => /^:?-{1,}:?$/.test(c))) return null
  return cells.map((c) =>
    c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left',
  )
}

function isBlockStarter(lines: string[], i: number): boolean {
  const t = lines[i].trim()
  if (!t) return false
  if (FENCE.test(t) || ATX.test(t) || RULE.test(t) || t.startsWith('>')) return true
  if (BULLET.test(t)) return true
  const num = t.match(NUMBERED)
  if (num && Number(num[1]) === 1) return true
  if (t.includes('|') && i + 1 < lines.length && tableAligns(lines[i + 1])) return true
  return false
}

/**
 * Markdown block parser: ATX + setext headings, paragraphs, nested/task/
 * ordered lists (start number honoured), fenced code (``` and ~~~),
 * blockquotes, GFM tables, rules, YAML front matter (skipped).
 */
export function parseMarkdown(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((l, idx) => idx > 0 && /^(---|\.\.\.)\s*$/.test(l.trim()))
    if (close > 0) i = close + 1
  }
  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (!trimmed) { i++; continue }
    const fence = trimmed.match(FENCE)
    if (fence) {
      const marker = fence[1][0]
      const body: string[] = []
      i++
      while (i < lines.length) {
        const close = lines[i].trim().match(FENCE)
        if (close && close[1][0] === marker && close[1].length >= fence[1].length) break
        body.push(lines[i]); i++
      }
      i++
      blocks.push({ kind: 'code', lines: body })
      continue
    }
    const heading = trimmed.match(ATX)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].replace(/\s+#+\s*$/, '').trim() })
      i++; continue
    }
    if (trimmed.includes('|') && i + 1 < lines.length) {
      const aligns = tableAligns(lines[i + 1])
      if (aligns) {
        const headers = splitTableRow(trimmed)
        const cols = Math.max(headers.length, aligns.length)
        while (headers.length < cols) headers.push('')
        while (aligns.length < cols) aligns.push('left')
        const rows: string[][] = []
        i += 2
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const cells = splitTableRow(lines[i])
          while (cells.length < cols) cells.push('')
          rows.push(cells.slice(0, cols)); i++
        }
        blocks.push({ kind: 'table', headers, aligns, rows })
        continue
      }
    }
    if (RULE.test(trimmed)) { blocks.push({ kind: 'rule' }); i++; continue }
    if (trimmed.startsWith('>')) {
      const body: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        body.push(lines[i].trim().replace(/^>\s?/, '')); i++
      }
      blocks.push({ kind: 'quote', text: body.join(' ') })
      continue
    }
    if (BULLET.test(trimmed) || NUMBERED.test(trimmed)) {
      const firstNum = trimmed.match(NUMBERED)
      const items: ListItem[] = []
      while (i < lines.length) {
        const raw = lines[i]
        const t = raw.trim()
        if (!t) {
          let j = i + 1
          while (j < lines.length && !lines[j].trim()) j++
          const next = j < lines.length ? lines[j].trim() : ''
          // A blank line ends the list when the next item is of the other
          // kind (bullet vs numbered): they are two lists, not one.
          const nextIsNumbered = NUMBERED.test(next)
          if ((BULLET.test(next) || nextIsNumbered) && nextIsNumbered === Boolean(firstNum)) { i = j; continue }
          break
        }
        const bullet = t.match(BULLET)
        const numbered = t.match(NUMBERED)
        if (bullet || numbered) {
          let text = (numbered ? numbered[2] : bullet![2]).trim()
          let checked: boolean | undefined
          const task = text.match(/^\[([ xX])\]\s+(.*)$/)
          if (task && bullet) { checked = task[1].toLowerCase() === 'x'; text = task[2] }
          items.push({
            text,
            level: Math.min(4, Math.floor(indentOf(raw) / 2)),
            ordered: Boolean(numbered),
            number: numbered ? Number(numbered[1]) : undefined,
            checked,
          })
          i++; continue
        }
        if (items.length && indentOf(raw) >= 2 && !isBlockStarter(lines, i)) {
          items[items.length - 1].text += ' ' + t; i++; continue
        }
        break
      }
      blocks.push({ kind: 'list', ordered: Boolean(firstNum), start: firstNum ? Number(firstNum[1]) : 1, items })
      continue
    }
    const body: string[] = []
    let setextLevel = 0
    while (i < lines.length) {
      const t = lines[i].trim()
      if (!t) break
      if (body.length && SETEXT.test(t)) {
        setextLevel = t.startsWith('=') ? 1 : 2; i++; break
      }
      if (body.length && isBlockStarter(lines, i)) break
      body.push(t); i++
    }
    if (body.length) {
      if (setextLevel) blocks.push({ kind: 'heading', level: setextLevel, text: body.join(' ') })
      else blocks.push({ kind: 'paragraph', text: body.join(' ') })
    }
  }
  return blocks
}

export type InlineRun = {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  strike?: boolean
  link?: string
  image?: boolean
}
type Style = Omit<InlineRun, 'text' | 'image'>

/**
 * Inline parser: **bold**, *italic* / _italic_, `code`, ~~strike~~,
 * [text](url), ![alt](src) (labelled placeholder, never fetched),
 * <https://…> autolinks, backslash escapes, inline HTML tags stripped.
 * Unmatched markers stay literal.
 */
export function parseInline(text: string, base: Style = {}): InlineRun[] {
  const runs: InlineRun[] = []
  let buf = ''
  const flush = () => { if (buf) runs.push({ ...base, text: buf }); buf = '' }
  let i = 0
  while (i < text.length) {
    const rest = text.slice(i)
    let m: RegExpMatchArray | null
    if (rest[0] === '\\' && rest.length > 1 && /[\\`*_{}[\]()#+\-.!|~<>]/.test(rest[1])) {
      buf += rest[1]; i += 2; continue
    }
    if ((m = rest.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/))) {
      flush()
      runs.push({ ...base, text: m[1] ? `[Image: ${m[1]}]` : '[Image]', image: true })
      i += m[0].length; continue
    }
    if ((m = rest.match(/^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/))) {
      flush(); runs.push(...parseInline(m[1], { ...base, link: m[2] })); i += m[0].length; continue
    }
    if ((m = rest.match(/^<((?:https?|mailto):[^>\s]+)>/))) {
      flush(); runs.push({ ...base, text: m[1].replace(/^mailto:/, ''), link: m[1] }); i += m[0].length; continue
    }
    if ((m = rest.match(/^<\/?[a-zA-Z][^>]*>/))) { i += m[0].length; continue }
    if ((m = rest.match(/^(`+)([\s\S]*?)\1/)) && m[2].trim()) {
      flush(); runs.push({ ...base, text: m[2].trim(), code: true }); i += m[0].length; continue
    }
    if ((m = rest.match(/^~~([\s\S]+?)~~/))) {
      flush(); runs.push(...parseInline(m[1], { ...base, strike: true })); i += m[0].length; continue
    }
    if ((m = rest.match(/^(\*\*\*|___)([\s\S]+?)\1/))) {
      flush(); runs.push(...parseInline(m[2], { ...base, bold: true, italic: true })); i += m[0].length; continue
    }
    if ((m = rest.match(/^(\*\*|__)([\s\S]+?)\1/))) {
      flush(); runs.push(...parseInline(m[2], { ...base, bold: true })); i += m[0].length; continue
    }
    if ((m = rest.match(/^\*([^*\n]+?)\*/)) ||
        ((i === 0 || /\s/.test(text[i - 1])) && (m = rest.match(/^_([^_\n]+?)_(?![\w])/)))) {
      flush(); runs.push(...parseInline(m[1], { ...base, italic: true })); i += m[0].length; continue
    }
    buf += rest[0]; i++
  }
  flush()
  return runs
}

// WinAnsi standard fonts cannot encode CJK/emoji/Greek/etc. Embedding a
// CJK-capable Unicode font is a multi-MB bundle decision (deferred, needs
// product call); until then substitute + count + report, never crash/silent.
const WIN_ANSI_SPECIALS = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ')
const TRANSLITERATIONS: Record<string, string> = {
  '→': '->', '←': '<-', '↔': '<->', '⇒': '=>', '⇐': '<=',
  '✓': '[ok]', '✔': '[ok]', '✗': '[x]', '✘': '[x]',
  '★': '*', '☆': '*', '●': '•', '○': 'o', '■': '#', '□': '#',
  '≥': '>=', '≤': '<=', '≠': '!=', '≈': '~', '∞': 'inf', '−': '-',
  'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'ε': 'epsilon',
  'θ': 'theta', 'λ': 'lambda', 'μ': 'mu', 'π': 'pi', 'σ': 'sigma',
  'τ': 'tau', 'φ': 'phi', 'ω': 'omega', 'Δ': 'Delta', 'Ω': 'Omega',
  'Σ': 'Sigma', 'Π': 'Pi',
}
export type SanitizedText = { text: string; replaced: number; samples: string[] }
export function sanitizeForWinAnsi(input: string): SanitizedText {
  let out = ''
  let replaced = 0
  const samples: string[] = []
  const note = (ch: string) => {
    replaced++
    if (samples.length < 8 && !samples.includes(ch)) samples.push(ch)
  }
  for (const ch of input) {
    const code = ch.codePointAt(0)!
    if (ch === '\t') out += '    '
    else if (ch === '\n' || ch === '\r') out += ' '
    else if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) out += ch
    else if (WIN_ANSI_SPECIALS.has(ch)) out += ch
    else if (TRANSLITERATIONS[ch]) { out += TRANSLITERATIONS[ch]; note(ch) }
    else {
      const stripped = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      if (stripped && [...stripped].every((c) => {
        const n = c.codePointAt(0)!
        return (n >= 0x20 && n <= 0x7e) || (n >= 0xa0 && n <= 0xff) || WIN_ANSI_SPECIALS.has(c)
      })) out += stripped
      else out += '?'
      note(ch)
    }
  }
  return { text: out, replaced, samples }
}

export type LayoutSegment = { run: InlineRun; text: string; width: number }

/** Greedy styled wrap; overlong words hard-split instead of overflowing. */
export function layoutInline(
  runs: InlineRun[],
  maxWidth: number,
  measure: (text: string, run: InlineRun) => number,
): LayoutSegment[][] {
  type Token = { run: InlineRun; text: string; space: boolean }
  const tokens: Token[] = []
  for (const run of runs) {
    for (const part of run.text.split(/(\s+)/)) {
      if (part) tokens.push({ run, text: part, space: /^\s+$/.test(part) })
    }
  }
  const lines: LayoutSegment[][] = []
  let line: LayoutSegment[] = []
  let lineWidth = 0
  const pushLine = () => {
    while (line.length && /^\s+$/.test(line[line.length - 1].text)) lineWidth -= line.pop()!.width
    if (line.length) lines.push(line)
    line = []; lineWidth = 0
  }
  const add = (run: InlineRun, text: string) => {
    const width = measure(text, run)
    const last = line[line.length - 1]
    if (last && last.run === run) { last.text += text; last.width += width }
    else line.push({ run, text, width })
    lineWidth += width
  }
  for (const token of tokens) {
    if (token.space) { if (line.length) add(token.run, ' '); continue }
    let word = token.text
    while (measure(word, token.run) > maxWidth && word.length > 1) {
      let lo = 1, hi = word.length
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        if (measure(word.slice(0, mid), token.run) <= maxWidth) lo = mid
        else hi = mid - 1
      }
      const head = word.slice(0, lo)
      if (lineWidth > 0 && lineWidth + measure(head, token.run) > maxWidth) pushLine()
      add(token.run, head); pushLine()
      word = word.slice(lo)
    }
    const width = measure(word, token.run)
    if (lineWidth > 0 && lineWidth + width > maxWidth) pushLine()
    add(token.run, word)
  }
  pushLine()
  return lines
}

export type MarkdownResult = {
  bytes: Uint8Array
  pageCount: number
  replacedChars: number
  replacedSamples: string[]
  linkCount: number
  imagesOmitted: number
  tableCount: number
}

export async function markdownToPdf(
  markdown: string,
  options: MarkdownOptions,
): Promise<MarkdownResult> {
  const doc = await PDFDocument.create()
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
    mono: await doc.embedFont(StandardFonts.Courier),
    monoBold: await doc.embedFont(StandardFonts.CourierBold),
  }
  const fontFor = (run: InlineRun): PDFFont =>
    run.code ? (run.bold ? fonts.monoBold : fonts.mono)
    : run.bold && run.italic ? fonts.boldItalic
    : run.bold ? fonts.bold
    : run.italic ? fonts.italic
    : fonts.regular

  const [pageW, pageH] = options.pageSize === 'a4' ? [595, 842] : [612, 792]
  // Validate: out-of-range margin/fontSize used to give negative content
  // width and a code-wrap loop that could spin.
  const margin = Number.isFinite(options.margin) ? Math.max(24, Math.min(pageW / 3, options.margin)) : 56
  const bodySize = Number.isFinite(options.fontSize) ? Math.max(6, Math.min(36, options.fontSize)) : 11
  const lineHeight = bodySize * 1.45
  const contentWidth = pageW - margin * 2
  const ink = rgb(0.1, 0.1, 0.1)

  let page: PDFPage = doc.addPage([pageW, pageH])
  let y = pageH - margin
  let pageCount = 1
  const newPage = () => { page = doc.addPage([pageW, pageH]); y = pageH - margin; pageCount++ }
  const ensure = (needed: number) => { if (y - needed < margin) newPage() }

  let replacedChars = 0
  const replacedSamples: string[] = []
  let linkCount = 0
  let imagesOmitted = 0
  let tableCount = 0
  const safe = (text: string): string => {
    const r = sanitizeForWinAnsi(text)
    replacedChars += r.replaced
    for (const s of r.samples) {
      if (replacedSamples.length < 8 && !replacedSamples.includes(s)) replacedSamples.push(s)
    }
    return r.text
  }
  const prepare = (text: string, base: Style = {}): InlineRun[] =>
    parseInline(text, base).map((run) => {
      if (run.image) imagesOmitted++
      return { ...run, text: safe(run.text) }
    })

  const addLink = (url: string, x: number, baseline: number, w: number, size: number) => {
    if (!/^(https?:|mailto:)/i.test(url)) return
    const annot = doc.context.flateStream('', {
      Type: 'Annot', Subtype: 'Link',
      Rect: [x, baseline - 2, x + w, baseline + size],
      Border: [0, 0, 0],
      A: doc.context.obj({ Type: 'Action', S: 'URI', URI: PDFHexString.fromText(url) }),
    })
    let annots = page.node.lookup(PDFName.of('Annots'), PDFArray)
    if (!annots) {
      annots = doc.context.obj([]) as PDFArray
      page.node.set(PDFName.of('Annots'), annots)
    }
    annots.push(doc.context.register(annot))
    linkCount++
  }

  const drawSegments = (
    segments: LayoutSegment[], x0: number, width: number, size: number,
    color: ReturnType<typeof rgb>, align: TableAlign, baseline: number,
  ) => {
    const lineWidth = segments.reduce((s, seg) => s + seg.width, 0)
    let x = align === 'center' ? x0 + (width - lineWidth) / 2
      : align === 'right' ? x0 + width - lineWidth : x0
    for (const seg of segments) {
      const c = seg.run.link ? rgb(0.05, 0.25, 0.7) : color
      page.drawText(seg.text, { x, y: baseline, size, font: fontFor(seg.run), color: c })
      if (seg.run.link && seg.text.trim()) {
        page.drawLine({ start: { x, y: baseline - 1.5 }, end: { x: x + seg.width, y: baseline - 1.5 }, thickness: 0.6, color: c })
        addLink(seg.run.link, x, baseline, seg.width, size)
      }
      if (seg.run.strike && seg.text.trim()) {
        page.drawLine({
          start: { x, y: baseline + size * 0.32 },
          end: { x: x + seg.width, y: baseline + size * 0.32 },
          thickness: 0.7, color,
        })
      }
      x += seg.width
    }
  }

  const drawRich = (
    text: string,
    opts: { x?: number; width?: number; size?: number; base?: Style;
      color?: ReturnType<typeof rgb>; advance?: boolean } = {},
  ): number => {
    const size = opts.size ?? bodySize
    const runs = prepare(text, opts.base)
    const lines = layoutInline(runs, opts.width ?? contentWidth,
      (t, run) => fontFor(run).widthOfTextAtSize(t, size))
    for (const segments of lines) {
      ensure(size)
      drawSegments(segments, opts.x ?? margin, opts.width ?? contentWidth, size,
        opts.color ?? ink, 'left', y - size)
      y -= size * 1.45
    }
    if (opts.advance !== false) y -= lineHeight * 0.4
    return lines.length
  }

  const headingScale = [2, 1.6, 1.35, 1.2, 1.1, 1.05]
  for (const block of parseMarkdown(markdown)) {
    switch (block.kind) {
      case 'heading': {
        const size = bodySize * headingScale[block.level - 1]
        y -= size * 0.3
        drawRich(block.text, { size, base: { bold: true } })
        break
      }
      case 'paragraph':
        drawRich(block.text)
        break
      case 'list': {
        const counters = new Map<number, number>()
        for (const item of block.items) {
          for (const level of [...counters.keys()]) if (level > item.level) counters.delete(level)
          const indent = item.level * 18
          ensure(bodySize)
          if (item.checked !== undefined) {
            const boxY = y - bodySize
            page.drawRectangle({
              x: margin + indent + 2, y: boxY,
              width: bodySize * 0.75, height: bodySize * 0.75,
              borderColor: ink, borderWidth: 0.8,
            })
            if (item.checked) {
              page.drawLine({
                start: { x: margin + indent + 3.5, y: boxY + bodySize * 0.35 },
                end: { x: margin + indent + 2 + bodySize * 0.35, y: boxY + 1.5 },
                thickness: 1.1, color: ink,
              })
              page.drawLine({
                start: { x: margin + indent + 2 + bodySize * 0.35, y: boxY + 1.5 },
                end: { x: margin + indent + 1 + bodySize * 0.75, y: boxY + bodySize * 0.7 },
                thickness: 1.1, color: ink,
              })
            }
          } else if (item.ordered) {
            const next = (counters.get(item.level) ?? (item.number ?? block.start) - 1) + 1
            counters.set(item.level, next)
            page.drawText(`${next}.`, { x: margin + indent, y: y - bodySize, size: bodySize, font: fonts.regular, color: ink })
          } else {
            page.drawText('•', { x: margin + indent + 4, y: y - bodySize, size: bodySize, font: fonts.regular, color: ink })
          }
          drawRich(item.text, { x: margin + indent + 18, width: contentWidth - indent - 18, advance: false })
        }
        y -= lineHeight * 0.4
        break
      }
      case 'code': {
        const codeSize = Math.max(8, bodySize - 2)
        const maxChars = Math.max(8, Math.floor(contentWidth / (codeSize * 0.6)))
        for (const line of block.lines) {
          let rest = safe(line) || ' '
          while (rest.length > maxChars) {
            ensure(codeSize)
            page.drawText(rest.slice(0, maxChars), { x: margin, y: y - codeSize, size: codeSize, font: fonts.mono, color: rgb(0.2, 0.2, 0.2) })
            y -= codeSize * 1.45
            rest = '» ' + rest.slice(maxChars)
          }
          ensure(codeSize)
          page.drawText(rest, { x: margin, y: y - codeSize, size: codeSize, font: fonts.mono, color: rgb(0.2, 0.2, 0.2) })
          y -= codeSize * 1.45
        }
        y -= lineHeight * 0.4
        break
      }
      case 'quote': {
        const startY = y
        const startPage = page
        const drawn = drawRich(block.text, {
          x: margin + 16, width: contentWidth - 16,
          color: rgb(0.35, 0.35, 0.35), advance: false,
        })
        if (page === startPage && drawn) {
          page.drawLine({
            start: { x: margin + 4, y: startY - bodySize * 0.2 },
            end: { x: margin + 4, y: y + lineHeight * 0.45 },
            thickness: 2, color: rgb(0.6, 0.6, 0.6),
          })
        }
        y -= lineHeight * 0.4
        break
      }
      case 'table': {
        tableCount++
        const cellPad = 6
        const weights = block.headers.map((header, c) =>
          Math.min(40, Math.max(header.length, ...block.rows.map((r) => (r[c] ?? '').length), 4)))
        const totalWeight = weights.reduce((s, w) => s + w, 0) || block.headers.length
        const widths = weights.map((w) => (contentWidth * w) / totalWeight)
        const drawRow = (cells: string[], header: boolean) => {
          const wrapped = cells.map((cell, c) =>
            layoutInline(prepare(cell, header ? { bold: true } : {}), widths[c] - cellPad * 2,
              (t, run) => fontFor(run).widthOfTextAtSize(t, bodySize)))
          const rowLines = Math.max(1, ...wrapped.map((w) => w.length))
          const rowHeight = rowLines * lineHeight + 4
          ensure(Math.min(rowHeight, pageH - margin * 2))
          const rowTop = y
          cells.forEach((_, c) => {
            const x0 = margin + widths.slice(0, c).reduce((s, w) => s + w, 0) + cellPad
            let cy = rowTop
            for (const segments of wrapped[c]) {
              if (cy - bodySize < margin) { newPage(); cy = y }
              drawSegments(segments, x0, widths[c] - cellPad * 2, bodySize, ink, block.aligns[c], cy - bodySize)
              cy -= lineHeight
            }
          })
          y = Math.min(y, rowTop - rowHeight)
          page.drawLine({
            start: { x: margin, y: y + 2 }, end: { x: margin + contentWidth, y: y + 2 },
            thickness: header ? 1 : 0.4, color: rgb(0.75, 0.75, 0.75),
          })
        }
        drawRow(block.headers, true)
        for (const row of block.rows) drawRow(row, false)
        y -= lineHeight * 0.4
        break
      }
      case 'rule': {
        ensure(20)
        page.drawLine({
          start: { x: margin, y: y - 10 }, end: { x: pageW - margin, y: y - 10 },
          thickness: 0.7, color: rgb(0.7, 0.7, 0.7),
        })
        y -= lineHeight * 1.2
        break
      }
    }
  }
  return {
    bytes: await doc.save({ useObjectStreams: true }),
    pageCount, replacedChars, replacedSamples, linkCount, imagesOmitted, tableCount,
  }
}
