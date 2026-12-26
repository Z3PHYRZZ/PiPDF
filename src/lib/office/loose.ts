import { PDFDocument } from '../pdf'
import { attr, descendant, localName, type XmlNode } from './xml'
import { openOoxml, readXml } from './ooxml'
import {
  INK,
  applyMetadata,
  drawLines,
  embedImageBytes,
  linesHeight,
  loadOfficeFonts,
  resetSafeTextStats,
  safeTextWarning,
  wrapRuns,
  type OfficeFonts,
  type Run,
} from './render'
import type { PDFPage } from 'pdf-lib'

/** A source this module can flatten: RTF text, ODF documents/presentations. */
export type LooseKind = 'rtf' | 'odt' | 'odp' | 'ppt'

type Block = { kind: 'para'; runs: Run[]; heading?: number } | { kind: 'pageBreak' } | { kind: 'image'; bytes: Uint8Array; w: number; h: number }

const PAGE_W = 595.28
const PAGE_H = 841.89
const MARGIN = 56

// --- RTF -----------------------------------------------------------------

/** RTF control words that only carry metadata; their text is not body copy. */
const RTF_SKIP_DESTINATIONS: Record<string, true> = {
  fonttbl: true, colortbl: true, stylesheet: true, info: true, pict: true, object: true,
  header: true, footer: true, footnote: true, annotation: true, fldinst: true,
  listtable: true, listoverridetable: true, rsidtbl: true, generator: true,
  themedata: true, colorschememapping: true, datastore: true, latentstyles: true,
  xmlnstbl: true, mmathPr: true, wgrffmtfilter: true, panose: true, falt: true,
  filetbl: true, revtbl: true, bkmkstart: true, bkmkend: true,
}

type RtfState = { bold: boolean; italic: boolean; underline: boolean; size: number; skip: number }

/**
 * RTF reader for the shapes Word, WordPad and LibreOffice write: groups,
 * `\b`/`\i`/`\ul`, `\fs` half-point sizes, `\par`/`\line`, `\uN` Unicode
 * escapes, `\'xx` code-page bytes, and `\pict` PNG/JPEG hex payloads.
 * Tables collapse to one paragraph per cell row, which is honest for a
 * flattening converter.
 */
export function readRtf(bytes: Uint8Array): Block[] {
  const text = new TextDecoder('latin1').decode(bytes)
  const blocks: Block[] = []
  let para: Run[] = []
  let state: RtfState = { bold: false, italic: false, underline: false, size: 11 * 2, skip: 0 }
  const stack: RtfState[] = []
  let heading: number | undefined
  let pendingText = ''
  let ucSkip = 1

  const flushText = () => {
    if (!pendingText) return
    para.push({
      text: pendingText,
      bold: state.bold,
      italic: state.italic,
      underline: state.underline,
      size: state.size / 2,
    })
    pendingText = ''
  }
  const flushPara = () => {
    flushText()
    if (para.length) blocks.push({ kind: 'para', runs: para, heading })
    para = []
    heading = undefined
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      const next = text[i + 1]
      if (next === undefined) break
      if (next === '\\' || next === '{' || next === '}') {
        pendingText += next
        i++
        continue
      }
      if (next === "'") {
        const hex = text.slice(i + 2, i + 4)
        const code = parseInt(hex, 16)
        if (Number.isFinite(code)) {
          // Code-page bytes above 0x7f: the document's \ansicpg is
          // usually 1252, which maps 1:1 to Latin-1 for our purposes.
          pendingText += String.fromCharCode(code)
        }
        i += 3
        continue
      }
      if (next === '*') {
        // Ignorable destination: skip its group entirely.
        let depth = 1
        let j = i + 2
        while (j < text.length && depth > 0) {
          if (text[j] === '\\') j++
          else if (text[j] === '{') depth++
          else if (text[j] === '}') depth--
          j++
        }
        i = j - 1
        continue
      }
      if (next === 'u') {
        const m = /^u(-?\d+)\s?/.exec(text.slice(i + 1))
        if (m) {
          let code = Number(m[1])
          if (code < 0) code += 65536
          pendingText += String.fromCharCode(code)
          i += m[0].length
          // \ucN sets how many following bytes to discard.
          state.skip = ucSkip
          continue
        }
      }
      const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(text.slice(i + 1))
      if (!m) {
        i++
        continue
      }
      const word = m[1]
      const param = m[2]
      i += m[0].length
      if (RTF_SKIP_DESTINATIONS[word]) {
        // Skip to the end of this destination group.
        let depth = 1
        let j = i + 1
        while (j < text.length && depth > 0) {
          if (text[j] === '\\') j++
          else if (text[j] === '{') depth++
          else if (text[j] === '}') depth--
          j++
        }
        i = j - 1
        continue
      }
      switch (word) {
        case 'par':
        case 'sect':
        case 'row':
          flushPara()
          break
        case 'line':
        case 'softline':
          flushText()
          para.push({ text: '\n', size: state.size / 2 })
          break
        case 'page':
          flushPara()
          blocks.push({ kind: 'pageBreak' })
          break
        case 'tab':
          pendingText += '\t'
          break
        // Inline style switches start a new run: text collected before
        // the switch keeps the style it was written with.
        case 'b':
          flushText()
          state.bold = param !== '0'
          break
        case 'i':
          flushText()
          state.italic = param !== '0'
          break
        case 'ul':
          flushText()
          state.underline = param !== '0'
          break
        case 'ulnone':
          flushText()
          state.underline = false
          break
        case 'fs':
          flushText()
          if (param) state.size = Number(param) || state.size
          break
        case 'pard':
          flushText()
          state = { ...state, bold: false, italic: false, underline: false }
          break
        case 'outlinelevel':
          if (param) heading = Math.min(6, Number(param) + 1)
          break
        case 'title':
          heading = 1
          break
        case 'uc':
          if (param) ucSkip = Number(param)
          break
        case 'pict': {
          // \pict{\*\pngblip <hex>} — pull the hex payload.
          const rest = text.slice(i)
          const hex = /([0-9a-fA-F\s]{40,}?)\}/.exec(rest)
          if (hex) {
            const clean = hex[1].replace(/\s+/g, '')
            if (clean.length % 2 === 0) {
              const raw = new Uint8Array(clean.length / 2)
              for (let k = 0; k < raw.length; k++) raw[k] = parseInt(clean.slice(k * 2, k * 2 + 2), 16)
              blocks.push({ kind: 'image', bytes: raw, w: 240, h: 180 })
            }
          }
          break
        }
        default:
          break
      }
      continue
    }
    if (ch === '{') {
      stack.push({ ...state })
      continue
    }
    if (ch === '}') {
      flushText()
      const prev = stack.pop()
      if (prev) state = prev
      continue
    }
    if (ch === '\r' || ch === '\n') continue
    // \ucN: the N bytes after a \u escape are a code-page fallback for
    // readers without Unicode; drop exactly those characters.
    if (state.skip > 0) {
      state.skip--
      continue
    }
    pendingText += ch
  }
  flushPara()
  return blocks
}

// --- ODF -----------------------------------------------------------------

/** Paragraph style names of an ODF document mapped to heading levels. */
function odfHeading(textStyle: string | undefined): number | undefined {
  if (!textStyle) return undefined
  const m = /^heading_?(\d+)$/i.exec(textStyle)
  if (m) return Math.min(6, Number(m[1]))
  if (/^title$/i.test(textStyle)) return 1
  if (/^subtitle$/i.test(textStyle)) return 2
  return undefined
}

function odfRuns(node: XmlNode, inherited: Partial<Run>): Run[] {
  const out: Run[] = []
  // Text directly inside the paragraph precedes its child elements; the
  // parser keeps it on the node, not in a wrapper child.
  if (node.text) out.push({ ...inherited, text: node.text })
  for (const c of node.children) {
    const name = localName(c.name)
    if (name === 'p' || name === 'h') continue
    if (name === 'span') {
      const style = attr(c, 'style-name') ?? ''
      const bold = inherited.bold || /bold|strong|heading/i.test(style)
      const italic = inherited.italic || /italic|emphasis/i.test(style)
      out.push(...odfRuns(c, { ...inherited, bold, italic }))
      continue
    }
    if (name === 's') {
      const count = Math.max(1, Number(attr(c, 'c') ?? '1') || 1)
      out.push({ ...inherited, text: ' '.repeat(count) })
      continue
    }
    if (name === 'tab') {
      out.push({ ...inherited, text: '\t' })
      continue
    }
    if (name === 'line-break') {
      out.push({ ...inherited, text: '\n' })
      continue
    }
    if (name === 'a') {
      out.push(...odfRuns(c, inherited))
      continue
    }
    const text = c.text
    if (text) out.push({ ...inherited, text })
    if (c.children.length) out.push(...odfRuns(c, inherited))
  }
  return out
}

/** ODT/ODP reader: paragraphs, headings, list items and page breaks. */
export async function readOdf(bytes: Uint8Array): Promise<Block[]> {
  const zip = await openOoxml(bytes)
  const xml = await readXml(zip, 'content.xml')
  if (!xml) throw new Error('This OpenDocument file has no content.xml part.')
  const blocks: Block[] = []
  const body = descendant(xml, 'body')
  const root = body ?? xml
  const visit = (node: XmlNode) => {
    for (const c of node.children) {
      const name = localName(c.name)
      if (name === 'p' || name === 'h') {
        const style = attr(c, 'style-name')
        const runs = odfRuns(c, { size: 11, color: INK })
        if (runs.length) blocks.push({ kind: 'para', runs, heading: odfHeading(style) })
        continue
      }
      if (name === 'page') {
        // ODP slides are pages; each starts a new PDF page.
        blocks.push({ kind: 'pageBreak' })
        visit(c)
        continue
      }
      visit(c)
    }
  }
  visit(root)
  return blocks
}

// --- Legacy PowerPoint ---------------------------------------------------

/** PowerPoint 97–2003 record types we read. */
const RT_DOCUMENT = 0x03e8
const RT_TEXT_CHARS = 0x0fa0
const RT_TEXT_BYTES = 0x0fa8
const RT_SLIDE_LIST_WITH_TEXT = 0x0ff0
const RT_SLIDE_PERSIST_ATOM = 0x03f3

type OleEntry = { name: string; type: number; start: number; size: number }

/** Minimal OLE2 (compound file) reader: FAT, mini-FAT, directory, streams. */
function readOleStreams(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (o: number) => view.getUint16(o, true)
  const u32 = (o: number) => view.getUint32(o, true)
  if (u32(0) !== 0xe011cfd0 || u32(4) !== 0xe11ab1a1) throw new Error('not an OLE2 compound file')
  const sectorSize = 1 << u16(30)
  const miniSize = 1 << u16(32)
  const dirStart = u32(48)
  const miniCutoff = u32(56)
  const miniFatStart = u32(60)
  const difatStart = u32(68)
  const numDifat = u32(72)
  const sectorOffset = (s: number) => (s + 1) * sectorSize

  const fatSectors: number[] = []
  for (let i = 0; i < 109; i++) {
    const s = u32(76 + i * 4)
    if (s < 0xfffffffa) fatSectors.push(s)
  }
  let difat = difatStart
  for (let n = 0; n < numDifat && difat < 0xfffffffa; n++) {
    const off = sectorOffset(difat)
    const per = sectorSize / 4 - 1
    for (let i = 0; i < per; i++) {
      const s = u32(off + i * 4)
      if (s < 0xfffffffa) fatSectors.push(s)
    }
    difat = u32(off + per * 4)
  }
  const fat: number[] = []
  for (const s of fatSectors) {
    const off = sectorOffset(s)
    for (let i = 0; i < sectorSize / 4; i++) fat.push(u32(off + i * 4))
  }
  const chain = (start: number): number[] => {
    const out: number[] = []
    let s = start
    while (s < 0xfffffffa && out.length < 1_000_000) {
      out.push(s)
      s = fat[s] ?? 0xfffffffe
    }
    return out
  }
  const readChain = (start: number, size?: number): Uint8Array => {
    const parts = chain(start)
    const out = new Uint8Array(parts.length * sectorSize)
    let off = 0
    for (const s of parts) {
      out.set(bytes.subarray(sectorOffset(s), sectorOffset(s) + sectorSize), off)
      off += sectorSize
    }
    return size === undefined ? out : out.subarray(0, Math.min(size, out.length))
  }

  // The directory is read into its own buffer, so it needs its own
  // little-endian reader: the file-level helpers index the file, not this
  // copy, and mixing them read sector bytes as directory entries.
  const dirReader = (() => {
    const dir = readChain(dirStart)
    const dirView = new DataView(dir.buffer, dir.byteOffset, dir.byteLength)
    return {
      dir,
      u16: (o: number) => dirView.getUint16(o, true),
      u32: (o: number) => dirView.getUint32(o, true),
    }
  })()
  const entries: OleEntry[] = []
  for (let off = 0; off + 128 <= dirReader.dir.length; off += 128) {
    const nameLen = dirReader.u16(off + 64)
    // Name length counts the UTF-16 terminator and fits the 64-byte field.
    if (!nameLen || nameLen > 64 || nameLen % 2) continue
    const type = dirReader.dir[off + 66]
    if (type !== 1 && type !== 2 && type !== 5) continue
    let name = ''
    for (let i = 0; i + 1 < nameLen - 1; i += 2) name += String.fromCharCode(dirReader.u16(off + i))
    if (!name) continue
    entries.push({
      name,
      type,
      start: dirReader.u32(off + 116),
      size: dirReader.u32(off + 120) + dirReader.u32(off + 124) * 2 ** 32,
    })
  }
  const root = entries.find((e) => e.type === 5)
  const miniFatRaw = miniFatStart < 0xfffffffa ? readChain(miniFatStart) : new Uint8Array(0)
  const miniFat: number[] = []
  const miniView = new DataView(miniFatRaw.buffer, miniFatRaw.byteOffset, miniFatRaw.byteLength)
  for (let i = 0; i + 4 <= miniFatRaw.length; i += 4) miniFat.push(miniView.getUint32(i, true))
  const miniStream = root?.size ? readChain(root.start, root.size) : new Uint8Array(0)
  const readMini = (start: number, size: number): Uint8Array => {
    const out = new Uint8Array(Math.ceil(size / miniSize) * miniSize)
    let s = start
    let off = 0
    while (s < 0xfffffffa && off < out.length) {
      const from = s * miniSize
      if (from >= miniStream.length) break
      out.set(miniStream.subarray(from, from + miniSize), off)
      off += miniSize
      s = miniFat[s] ?? 0xfffffffe
    }
    return out.subarray(0, Math.min(size, out.length))
  }
  // The PowerPoint stream can be either large (FAT) or small (mini-FAT);
  // the directory size decides, and the declared size is the source of
  // truth for both.
  const streams = new Map<string, Uint8Array>()
  for (const e of entries) {
    if (e.type !== 2 || !e.name || !e.size) continue
    const data = e.size < miniCutoff ? readMini(e.start, e.size) : readChain(e.start, e.size)
    // Guard against a directory claiming more than the file holds.
    if (data.length) streams.set(e.name, data)
  }
  return streams
}

type PptRecord = { kind: number; instance: number; body: Uint8Array; children: PptRecord[] }

function readPptRecords(buf: Uint8Array): PptRecord[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const out: PptRecord[] = []
  const walk = (from: number, to: number, into: PptRecord[]) => {
    for (let off = from; off + 8 <= to; ) {
      const verInst = view.getUint16(off, true)
      const kind = view.getUint16(off + 2, true)
      const len = view.getUint32(off + 4, true)
      if (len > to - off - 8) break
      const body = buf.subarray(off + 8, off + 8 + len)
      const rec: PptRecord = { kind, instance: verInst >> 4, body, children: [] }
      into.push(rec)
      // Container records carry ver=0xF and contain further records.
      if ((verInst & 0xf) === 0xf) walk(off + 8, off + 8 + len, rec.children)
      off += 8 + len
    }
  }
  walk(0, buf.length, out)
  return out
}

/** Slide text of a legacy .ppt: text atoms grouped per slide in order. */
function pptSlideTexts(records: PptRecord[]): string[][] {
  const slides: string[][] = []
  const find = (list: PptRecord[], kind: number): PptRecord[] => {
    const out: PptRecord[] = []
    for (const r of list) {
      if (r.kind === kind) out.push(r)
      out.push(...find(r.children, kind))
    }
    return out
  }
  // SlideListWithText (0x0FF0) instance 0 lists the real slides; instance
  // 1 and 2 carry the master and notes. Each list is a flat run of
  // SlidePersistAtom followed by its SlideTextAtom (0x0FA0/0x0FA8) text.
  const lists = find(records, RT_SLIDE_LIST_WITH_TEXT)
  const mainList = lists.find((r) => r.instance === 0) ?? lists[0]
  if (mainList) {
    let current: string[] | null = null
    for (const child of mainList.children) {
      if (child.kind === RT_SLIDE_PERSIST_ATOM) {
        current = []
        slides.push(current)
        continue
      }
      if (!current) continue
      if (child.kind === RT_TEXT_CHARS) {
        current.push(new TextDecoder('utf-16le').decode(child.body))
      } else if (child.kind === RT_TEXT_BYTES) {
        current.push(new TextDecoder('latin1').decode(child.body))
      }
    }
  }
  if (!slides.length) {
    // Fallback: every text atom in document order, one flowing document.
    const all: string[] = []
    for (const r of find(records, RT_DOCUMENT)) {
      for (const atom of find(r.children, RT_TEXT_CHARS)) {
        all.push(new TextDecoder('utf-16le').decode(atom.body))
      }
    }
    if (all.length) slides.push(all)
  }
  return slides.filter((s) => s.some((t) => t.trim()))
}

export function readLegacyPpt(bytes: Uint8Array): string[][] {
  const streams = oleStreamNames(bytes)
  const doc = streams.get('PowerPoint Document')
  if (!doc) {
    const found = [...streams.keys()].join(', ')
    throw new Error(`This .ppt file has no PowerPoint Document stream (found: ${found || 'none'}).`)
  }
  const records = readPptRecords(doc)
  // Slides live in slide containers (0x03EE) in document order, each
  // carrying its text atoms; the SlideListWithText index only names them.
  const slides: string[][] = []
  const collectSlides = (list: PptRecord[]) => {
    for (const record of list) {
      if (record.kind === 0x03ee) {
        const texts: string[] = []
        const collectText = (nodes: PptRecord[]) => {
          for (const node of nodes) {
            if (node.kind === RT_TEXT_CHARS) {
              texts.push(new TextDecoder('utf-16le').decode(node.body))
            } else if (node.kind === RT_TEXT_BYTES) {
              texts.push(new TextDecoder('latin1').decode(node.body))
            }
            if (node.children.length) collectText(node.children)
          }
        }
        collectText(record.children)
        if (texts.some((t) => t.trim())) slides.push(texts)
        continue
      }
      if (record.children.length) collectSlides(record.children)
    }
  }
  collectSlides(records)
  return slides.length ? slides : pptSlideTexts(records)
}

/** The compound file's streams, for tests and error messages. */
export function oleStreamNames(bytes: Uint8Array): Map<string, Uint8Array> {
  return readOleStreams(bytes)
}

// --- PDF layout ----------------------------------------------------------

export async function looseToPdf(
  blocks: Block[],
  meta: { title?: string; author?: string; slideMode?: boolean },
): Promise<{ bytes: Uint8Array; pages: number; excludedHidden: number; warnings: string[] }> {
  resetSafeTextStats()
  const doc = await PDFDocument.create()
  const fonts: OfficeFonts = await loadOfficeFonts(doc)
  const warnings: string[] = []
  const slideMode = meta.slideMode === true
  const pageW = slideMode ? PAGE_H : PAGE_W
  const pageH = slideMode ? PAGE_W : PAGE_H
  const margin = slideMode ? 36 : MARGIN
  const contentW = pageW - margin * 2
  let page: PDFPage = doc.addPage([pageW, pageH])
  let y = pageH - margin
  let pages = 1
  const newPage = () => {
    page = doc.addPage([pageW, pageH])
    pages++
    y = pageH - margin
  }
  const ensure = (h: number) => {
    if (y - h < margin) newPage()
  }
  for (const block of blocks) {
    if (block.kind === 'pageBreak') {
      newPage()
      continue
    }
    if (block.kind === 'image') {
      const img = await embedImageBytes(doc, block.bytes)
      if (!img) {
        warnings.push('an inline picture could not be embedded')
        continue
      }
      ensure(block.h)
      page.drawImage(img, { x: margin, y: y - img.height, width: img.width, height: img.height })
      y -= img.height + 8
      continue
    }
    const size = block.runs.reduce((max, r) => Math.max(max, r.size ?? 11), 11)
    const headingSize = block.heading ? Math.max(13, 22 - (block.heading - 1) * 2) : undefined
    const runs = headingSize ? block.runs.map((r) => ({ ...r, size: headingSize, bold: r.bold ?? true })) : block.runs
    const lines = wrapRuns(runs, contentW, fonts, { size })
    ensure(linesHeight(lines, size) + 4)
    const used = drawLines(page, lines, margin, y, contentW, 'left')
    y -= used + (block.heading ? 8 : 4)
  }
  applyMetadata(doc, meta)
  const warning = safeTextWarning()
  if (warning) warnings.push(warning)
  return {
    bytes: await doc.save({ useObjectStreams: true }),
    pages,
    excludedHidden: 0,
    warnings: [...new Set(warnings)],
  }
}
