/// <reference lib="webworker" />
import { PDFDocument, degrees, rgb, StandardFonts } from 'pdf-lib'
import { EncryptedPdfError, describeError, isEncryptedError } from '../lib/errors'
import { assertPageCount, sniffImageFormat } from '../lib/validation'
import { replacedNote, safeTextDetailed } from '../lib/textEncoding'

export type WorkerTask =
  | { type: 'merge'; files: ArrayBuffer[]; names?: string[] }
  | { type: 'split'; file: ArrayBuffer; groups: number[][] }
  | { type: 'removePages'; file: ArrayBuffer; remove: number[] }
  | { type: 'extractPages'; file: ArrayBuffer; keep: number[] }
  | { type: 'reorderPages'; file: ArrayBuffer; order: number[] }
  | { type: 'rotate'; file: ArrayBuffer; pages: number[]; angle: number }
  | { type: 'crop'; file: ArrayBuffer; pages: number[]; box: { x: number; y: number; w: number; h: number }; viewport?: { rotation: number; width: number; height: number } }
  | { type: 'nup'; file: ArrayBuffer; per: number; landscape: boolean; margin: number }
  | { type: 'watermarkText'; file: ArrayBuffer; text: string; fontSize: number; opacity: number; rotation: number; color: [number, number, number]; position: string; pages: 'all' | 'odd' | 'even' | number[] }
  | { type: 'watermarkImage'; file: ArrayBuffer; image: ArrayBuffer; opacity: number; scale: number; position: string; pages: 'all' | 'odd' | 'even' | number[] }
  | { type: 'pageNumbers'; file: ArrayBuffer; format: string; position: string; start: number; fontSize: number; margin: number }
  | { type: 'metadata'; file: ArrayBuffer; meta: Record<string, string> }
  | { type: 'flatten'; file: ArrayBuffer }
  | { type: 'toc'; file: ArrayBuffer; entries: { title: string; page: number }[] }
  | { type: 'booklet'; file: ArrayBuffer; perSheet: 2 | 4 }
  | { type: 'poster'; file: ArrayBuffer; pages: number[]; tilesX: number; tilesY: number; overlap: number }
  | { type: 'bates'; file: ArrayBuffer; prefix: string; start: number; digits: number; position: string; fontSize: number; margin: number }

export type WorkerResult = Uint8Array | Uint8Array[] | Record<string, string>

export type WorkerResponse =
  | { ok: true; result: WorkerResult; note?: string }
  | { ok: false; error: string }

export type WorkerProgress = { message: string; done: number; total: number }

type TaskContext = {
  replaced: string[]
  notes: string[]
  progress?: (p: WorkerProgress) => void
}

function addContextNote(ctx: TaskContext, note: string) {
  if (!ctx.notes.includes(note)) ctx.notes.push(note)
}

function safe(ctx: TaskContext, text: string): string {
  const { text: out, replaced } = safeTextDetailed(text)
  for (const ch of replaced) if (!ctx.replaced.includes(ch)) ctx.replaced.push(ch)
  return out
}

// --- Parameter validation (L5) -------------------------------------------
// The worker trusts nothing: a UI bug must produce a sentence, not a blank
// or nonsense PDF. Ranges are generous; they catch NaN/0/negative/absurd.
function num(value: number, label: string, min: number, max: number): number {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`)
  }
  return value
}
function int(value: number, label: string, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be a whole number between ${min} and ${max}.`)
  }
  return value
}
function pageList(pages: number[], count: number, label = 'Page'): number[] {
  for (const page of pages) int(page, label, 1, count)
  return pages
}

/**
 * Load a source PDF or fail with a human message. Encrypted input (user or
 * owner password) routes to the Unlock tool instead of pdf-lib's cryptic
 * PDFDict error (H2); page count is guardrailed (H6).
 */
export async function loadSourcePdf(bytes: ArrayBuffer | Uint8Array): Promise<PDFDocument> {
  let doc: PDFDocument
  try {
    doc = await PDFDocument.load(bytes)
  } catch (e) {
    if (isEncryptedError(e)) throw new EncryptedPdfError()
    throw new Error(describeError(e))
  }
  if (doc.isEncrypted) throw new EncryptedPdfError()
  assertPageCount(doc.getPageCount())
  return doc
}

/** Save only a document that actually has pages (H11 blank-success guard). */
export async function saveChecked(doc: PDFDocument): Promise<Uint8Array> {
  if (doc.getPageCount() < 1) {
    throw new Error('That produced a PDF with no pages, so there is nothing to download.')
  }
  const bytes = await doc.save()
  if (!bytes.length) throw new Error('That produced an empty file, so there is nothing to download.')
  return bytes
}

function anchorPosition(pos: string, W: number, H: number, tw: number, th: number, margin: number) {
  const map: Record<string, [number, number]> = {
    'top-left': [margin, H - margin - th],
    'top-center': [(W - tw) / 2, H - margin - th],
    'top-right': [W - tw - margin, H - margin - th],
    'center-left': [margin, (H - th) / 2],
    'center': [(W - tw) / 2, (H - th) / 2],
    'center-right': [W - tw - margin, (H - th) / 2],
    'bottom-left': [margin, margin],
    'bottom-center': [(W - tw) / 2, margin],
    'bottom-right': [W - tw - margin, margin],
  }
  return map[pos] ?? map['center']
}

function pageSet(pages: 'all' | 'odd' | 'even' | number[], count: number): Set<number> {
  if (pages === 'all') return new Set(Array.from({ length: count }, (_, i) => i))
  if (pages === 'odd') return new Set(Array.from({ length: count }, (_, i) => i).filter((i) => i % 2 === 0))
  if (pages === 'even') return new Set(Array.from({ length: count }, (_, i) => i).filter((i) => i % 2 === 1))
  return new Set(pages.map((p) => p - 1))
}

async function merge(files: ArrayBuffer[], names: string[] = [], ctx?: TaskContext): Promise<PDFDocument> {
  if (!files.length) throw new Error('Pick at least one PDF to merge.')
  const out = await PDFDocument.create()
  for (let i = 0; i < files.length; i++) {
    ctx?.progress?.({ message: `Merging file ${i + 1} of ${files.length}${names[i] ? `: ${names[i]}` : ''}`, done: i, total: files.length })
    try {
      const doc = await loadSourcePdf(files[i])
      const pages = await out.copyPages(doc, doc.getPageIndices())
      pages.forEach((p) => out.addPage(p))
    } catch (e) {
      // Name the failing file: a merge is all-or-nothing, but it must not
      // be anonymous about which input broke it (H7).
      const name = names[i]
      throw new Error(name ? `${name}: ${describeError(e)}` : describeError(e))
    }
  }
  return out
}

async function split(file: ArrayBuffer, groups: number[][], ctx?: TaskContext): Promise<PDFDocument[]> {
  if (!groups.length || groups.some((g) => !g.length)) {
    throw new Error('No pages were selected to split out.')
  }
  const src = await loadSourcePdf(file)
  const count = src.getPageCount()
  const docs: PDFDocument[] = []
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi]
    pageList(g, count)
    ctx?.progress?.({ message: `Splitting part ${gi + 1} of ${groups.length}`, done: gi, total: groups.length })
    const out = await PDFDocument.create()
    const copied = await out.copyPages(src, g.map((p) => p - 1))
    copied.forEach((p) => out.addPage(p))
    docs.push(out)
  }
  return docs
}

async function reorder(file: ArrayBuffer, order: number[]): Promise<PDFDocument> {
  if (!order.length) throw new Error('No pages were selected.')
  const src = await loadSourcePdf(file)
  pageList(order, src.getPageCount())
  const out = await PDFDocument.create()
  const copied = await out.copyPages(src, order.map((p) => p - 1))
  copied.forEach((p) => out.addPage(p))
  return out
}

export async function nup(file: ArrayBuffer, per: number, landscape: boolean, margin: number): Promise<PDFDocument> {
  if (![2, 4, 6, 9].includes(per)) throw new Error('Pages per sheet must be 2, 4, 6 or 9.')
  num(margin, 'Margin', 0, 200)
  const src = await loadSourcePdf(file)
  const out = await PDFDocument.create()
  const cols = per === 2 ? 1 : per === 4 ? 2 : per === 6 ? 2 : 3
  const rows = per === 2 ? 2 : per === 4 ? 2 : per === 6 ? 3 : 3
  const cellW = landscape ? 842 : 595
  const cellH = landscape ? 595 : 842
  const total = src.getPageCount()
  for (let i = 0; i < total; i += per) {
    const page = out.addPage([cellW, cellH])
    const w = (cellW - margin * 2) / cols
    const h = (cellH - margin * 2) / rows
    for (let j = 0; j < per && i + j < total; j++) {
      const srcPage = src.getPage(i + j)
      const embedded = await out.embedPage(srcPage)
      const col = j % cols
      const row = Math.floor(j / cols)
      const sw = embedded.width
      const sh = embedded.height
      // Drawn rotated 90 degrees: width comes from source height, height from source width.
      const scale = Math.min(w / sh, h / sw)
      const pw = sh * scale
      const ph = sw * scale
      await page.drawPage(embedded, {
        x: margin + col * w + (w - pw) / 2,
        y: cellH - margin - row * h - h + (h - ph) / 2,
        width: pw,
        height: ph,
        rotate: degrees(90),
      })
    }
  }
  return out
}

async function watermarkText(doc: PDFDocument, task: Extract<WorkerTask, { type: 'watermarkText' }>, ctx: TaskContext): Promise<PDFDocument> {
  num(task.fontSize, 'Font size', 1, 500)
  num(task.opacity, 'Opacity', 0, 1)
  num(task.rotation, 'Rotation', -360, 360)
  task.color.forEach((c, i) => num(c, `Colour channel ${i + 1}`, 0, 1))
  const text = safe(ctx, task.text)
  if (!text.trim()) throw new Error('Enter watermark text.')
  const font = await doc.embedFont(StandardFonts.HelveticaBold)
  const set = pageSet(task.pages, doc.getPageCount())
  const color = rgb(task.color[0], task.color[1], task.color[2])
  doc.getPages().forEach((page, i) => {
    if (!set.has(i)) return
    const { width, height } = page.getSize()
    const tw = font.widthOfTextAtSize(text, task.fontSize)
    const th = task.fontSize
    const [x, y] = anchorPosition(task.position, width, height, tw, th, 40)
    page.drawText(text, {
      x, y,
      size: task.fontSize,
      font,
      color,
      opacity: task.opacity,
      rotate: degrees(task.rotation),
    })
  })
  return doc
}

/** Embed a PNG/JPEG by magic bytes (L4). Other formats get a named error
 *  instead of whichever of the PNG/JPEG parsers failed last. */
export async function embedImage(doc: PDFDocument, bytes: ArrayBuffer, label: string) {
  const format = sniffImageFormat(new Uint8Array(bytes.slice(0, 512)))
  if (format === 'png') return doc.embedPng(bytes)
  if (format === 'jpeg') return doc.embedJpg(bytes)
  throw new Error(
    format
      ? `That ${label} is a ${format.toUpperCase()} image; this tool needs a PNG or JPG. Convert it first.`
      : `That ${label} is not a readable PNG or JPG image.`,
  )
}

async function watermarkImage(doc: PDFDocument, task: Extract<WorkerTask, { type: 'watermarkImage' }>): Promise<PDFDocument> {
  num(task.opacity, 'Opacity', 0, 1)
  num(task.scale, 'Image size', 0.01, 2)
  const img = await embedImage(doc, task.image, 'watermark image')
  const set = pageSet(task.pages, doc.getPageCount())
  doc.getPages().forEach((page, i) => {
    if (!set.has(i)) return
    const { width, height } = page.getSize()
    const w = width * task.scale
    const h = (img.height / img.width) * w
    const [x, y] = anchorPosition(task.position, width, height, w, h, 20)
    page.drawImage(img, { x, y, width: w, height: h, opacity: task.opacity })
  })
  return doc
}

async function pageNumbers(doc: PDFDocument, task: Extract<WorkerTask, { type: 'pageNumbers' }>, ctx: TaskContext): Promise<PDFDocument> {
  int(task.start, 'Start number', 0, 1_000_000)
  num(task.fontSize, 'Font size', 1, 200)
  num(task.margin, 'Margin', 0, 500)
  const format = safe(ctx, task.format)
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const pages = doc.getPages()
  pages.forEach((page, i) => {
    const n = task.start + i
    const total = task.start + pages.length - 1
    // Every occurrence (L3); bare X/Y only as standalone tokens so a word
    // like "Box" in the format is not mangled.
    const text = format
      .split('{n}').join(String(n))
      .split('{total}').join(String(total))
      .replace(/\bX\b/g, String(n))
      .replace(/\bY\b/g, String(total))
    const { width, height } = page.getSize()
    const tw = font.widthOfTextAtSize(text, task.fontSize)
    const [x, y] = anchorPosition(task.position, width, height, tw, task.fontSize, task.margin)
    page.drawText(text, { x, y, size: task.fontSize, font, color: rgb(0.15, 0.15, 0.15) })
  })
  return doc
}

async function addToc(
  doc: PDFDocument,
  entries: { title: string; page: number }[],
  ctx: TaskContext,
): Promise<PDFDocument> {
  if (!entries.length) throw new Error('Add at least one table-of-contents entry.')
  const count = doc.getPageCount()
  for (const e of entries) int(e.page, 'Contents page', 1, count)
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const perPage = 34
  const tocPages = Math.ceil(entries.length / perPage)
  let truncated = 0
  for (let t = 0; t < tocPages; t++) {
    const toc = doc.insertPage(t, [595, 842])
    const { width, height } = toc.getSize()
    toc.drawText(t === 0 ? 'Table of Contents' : 'Table of Contents (continued)', {
      x: 56, y: height - 64, size: 22, font: bold, color: rgb(0.05, 0.05, 0.05),
    })
    let y = height - 110
    for (const e of entries.slice(t * perPage, (t + 1) * perPage)) {
      // Displayed numbers account for every inserted contents page.
      const pageNum = e.page + tocPages
      let title = safe(ctx, e.title)
      const maxTitleW = width - 112 - font.widthOfTextAtSize(String(pageNum), 11) - 24
      if (font.widthOfTextAtSize(title, 11) > maxTitleW) {
        truncated++
        while (title.length && font.widthOfTextAtSize(title + '...', 11) > maxTitleW) {
          title = title.slice(0, -1)
        }
        title += '...'
      }
      const tw = font.widthOfTextAtSize(title, 11)
      const nw = font.widthOfTextAtSize(String(pageNum), 11)
      toc.drawText(title, { x: 56, y, size: 11, font, color: rgb(0.1, 0.1, 0.1) })
      toc.drawText(String(pageNum), { x: width - 56 - nw, y, size: 11, font, color: rgb(0.1, 0.1, 0.1) })
      const lineW = width - 112 - tw - nw
      if (lineW > 12) {
        toc.drawLine({ start: { x: 56 + tw + 6, y: y + 3 }, end: { x: width - 56 - nw - 6, y: y + 3 }, thickness: 0.4, color: rgb(0.7, 0.7, 0.7) })
      }
      y -= 20
    }
  }
  if (truncated) {
    addContextNote(ctx, `${truncated} long contents title${truncated === 1 ? ' was' : 's were'} shortened to fit the page.`)
  }
  if (tocPages > 1) addContextNote(ctx, `Contents spans ${tocPages} pages; page numbers account for them.`)
  return doc
}

/** Saddle-stitch page order (1-based, padded slots past `total` are blank).
 *  Exported so tests assert the shipped order, not a replica (M19). */
export function bookletOrder(total: number, perSheet: 2 | 4): number[][] {
  // 2-up needs a multiple of 4 slots; 4-up needs a multiple of 8.
  const slots = perSheet === 2 ? 4 : 8
  const padded = total + ((slots - (total % slots)) % slots)
  // 2-up sides: sheet i front is [last-2i, first+2i], back is the mirror pair.
  const sides: number[][] = []
  for (let i = 0; i < padded / 4; i++) {
    sides.push([padded - 2 * i, 1 + 2 * i], [2 + 2 * i, padded - 1 - 2 * i])
  }
  // 4-up prints two consecutive 2-up sides on one sheet, cut in half after
  // printing.
  if (perSheet === 2) return sides
  const order: number[][] = []
  for (let i = 0; i < sides.length; i += 2) {
    order.push([...sides[i], ...(sides[i + 1] ?? [])])
  }
  return order
}

/** Saddle-stitch booklet imposition: page order for folding. */
async function booklet(file: ArrayBuffer, perSheet: 2 | 4): Promise<PDFDocument> {
  if (perSheet !== 2 && perSheet !== 4) throw new Error('Booklet sheets must be 2-up or 4-up.')
  const src = await loadSourcePdf(file)
  const out = await PDFDocument.create()
  const total = src.getPageCount()
  const order = bookletOrder(total, perSheet)
  const sheetW = 842
  const sheetH = 595
  const cols = perSheet === 2 ? 2 : 4
  const rows = perSheet === 2 ? 1 : 2
  for (const group of order) {
    const page = out.addPage([sheetW, sheetH])
    const cellW = sheetW / cols
    const cellH = sheetH / rows
    for (let i = 0; i < group.length; i++) {
      const pageNum = group[i]
      if (pageNum < 1 || pageNum > total) continue
      const embedded = await out.embedPage(src.getPage(pageNum - 1))
      const scale = Math.min(cellW / embedded.width, cellH / embedded.height)
      const w = embedded.width * scale
      const h = embedded.height * scale
      const col = i % cols
      const row = Math.floor(i / cols)
      page.drawPage(embedded, {
        x: col * cellW + (cellW - w) / 2,
        y: sheetH - (row + 1) * cellH + (cellH - h) / 2,
        width: w,
        height: h,
      })
    }
  }
  return out
}

/** Tile selected pages into a grid of sheets, with overlap for gluing. */
export async function poster(
  file: ArrayBuffer,
  pages: number[],
  tilesX: number,
  tilesY: number,
  overlap: number,
): Promise<PDFDocument> {
  if (!pages.length) throw new Error('Select at least one page to tile.')
  int(tilesX, 'Tiles across', 1, 20)
  int(tilesY, 'Tiles down', 1, 20)
  num(overlap, 'Overlap', 0, 200)
  const src = await loadSourcePdf(file)
  pageList(pages, src.getPageCount())
  const out = await PDFDocument.create()
  for (const pageNum of pages) {
    const sourcePage = src.getPage(pageNum - 1)
    const source = await out.embedPage(sourcePage)
    const { width, height } = source
    const tileW = width / tilesX
    const tileH = height / tilesY
    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        const page = out.addPage([tileW + overlap * 2, tileH + overlap * 2])
        const sx = tx * tileW - overlap
        const sy = ty * tileH - overlap
        page.drawRectangle({ x: 0, y: 0, width: page.getWidth(), height: page.getHeight(), color: rgb(1, 1, 1) })
        // Draw the whole page shifted so this tile's corner lands at the page
        // origin. The page is tile + overlap on each side so the overlap prints.
        await page.drawPage(source, {
          x: overlap - sx,
          y: overlap - sy,
          width,
          height,
        })
      }
    }
  }
  return out
}

export async function runWorkerTaskDetailed(
  task: WorkerTask,
  onProgress?: (p: WorkerProgress) => void,
): Promise<{ result: WorkerResult; note?: string }> {
  const ctx: TaskContext = { replaced: [], notes: [], progress: onProgress }
  const result = await dispatch(task, ctx)
  const notes = [replacedNote(ctx.replaced), ...ctx.notes].filter(Boolean)
  return notes.length ? { result, note: notes.join(' ') } : { result }
}

export async function runWorkerTask(
  task: WorkerTask,
  onProgress?: (p: WorkerProgress) => void,
): Promise<WorkerResult> {
  return (await runWorkerTaskDetailed(task, onProgress)).result
}

async function dispatch(task: WorkerTask, ctx: TaskContext): Promise<WorkerResult> {
  switch (task.type) {
    case 'merge': {
      const doc = await merge(task.files, task.names ?? [], ctx)
      return saveChecked(doc)
    }
    case 'split': {
      // All groups in one call (M3): the file is transferred and parsed
      // once, every part returned — no silent discarding (H11).
      if (!task.groups.length || task.groups.some((g) => !g.length)) {
        throw new Error('No pages were selected to split out.')
      }
      const docs = await split(task.file, task.groups, ctx)
      const parts: Uint8Array[] = []
      for (const doc of docs) parts.push(await saveChecked(doc))
      return parts
    }
    case 'removePages': {
      const doc = await loadSourcePdf(task.file)
      pageList(task.remove, doc.getPageCount())
      const remove = new Set(task.remove.map((p) => p - 1))
      const keep = doc.getPageIndices().filter((i) => !remove.has(i))
      if (!keep.length) throw new Error('That would remove every page. Keep at least one page.')
      const out = await reorder(task.file, keep.map((i) => i + 1))
      return saveChecked(out)
    }
    case 'extractPages': {
      const out = await reorder(task.file, task.keep)
      return saveChecked(out)
    }
    case 'reorderPages': {
      const doc = await reorder(task.file, task.order)
      return saveChecked(doc)
    }
    case 'rotate': {
      num(task.angle, 'Rotation angle', -360, 360)
      const doc = await loadSourcePdf(task.file)
      pageList(task.pages, doc.getPageCount())
      const set = new Set(task.pages)
      doc.getPages().forEach((p, i) => {
        if (set.has(i + 1)) p.setRotation(degrees((p.getRotation().angle + task.angle) % 360))
      })
      return saveChecked(doc)
    }
    case 'crop': {
      num(task.box.x, 'Crop left', 0, 1)
      num(task.box.y, 'Crop top', 0, 1)
      num(task.box.w, 'Crop width', 0.001, 1)
      num(task.box.h, 'Crop height', 0.001, 1)
      if (task.box.x + task.box.w > 1.001 || task.box.y + task.box.h > 1.001) {
        throw new Error('The crop box extends past the edge of the page. Draw it inside the page.')
      }
      // box fractions are measured on the pdf.js preview of page 1, which
      // shows the page's CropBox through the page's /Rotate with Y down.
      // Convert per page through the inverse viewport transform:
      //   preview (0..vpW, 0..vpH, Y down) -> PDF space (Y up, CropBox origin)
      // A 90/270 rotation swaps the axes; the worker rotates the fractions
      // back into unrotated page space before applying them.
      const doc = await loadSourcePdf(task.file)
      pageList(task.pages, doc.getPageCount())
      const set = new Set(task.pages)
      doc.getPages().forEach((p, i) => {
        if (!set.has(i + 1)) return
        // Mixed rotations: each page uses its OWN /Rotate, not the preview
        // page's. The client viewport is only used when the page has none.
        const pageAngle = p.getRotation().angle
        const rot = (((pageAngle || task.viewport?.rotation || 0) % 360) + 360) % 360
        const crop = p.getCropBox() // { x, y, width, height } in PDF space
        const vw = crop.width
        const vh = crop.height
        // Fractions in the ROTATED preview space:
        let { x: fx, y: fy, w: fw, h: fh } = task.box
        if (rot === 90) {
          // preview x' = y, y' = vw - x - w (in fractions of swapped axes)
          const nx = fy
          const ny = 1 - fx - fw
          fx = nx
          fy = ny
          const tw = fh
          fh = fw
          fw = tw
        } else if (rot === 270) {
          const nx = 1 - fy - fh
          const ny = fx
          fx = nx
          fy = ny
          const tw = fh
          fh = fw
          fw = tw
        } else if (rot === 180) {
          fx = 1 - fx - fw
          fy = 1 - fy - fh
        }
        const x = crop.x + fx * vw
        const w = fw * vw
        const h = fh * vh
        const y = crop.y + (vh - fy * vh) - h
        p.setCropBox(x, y, w, h)
        p.setMediaBox(x, y, w, h)
      })
      return saveChecked(doc)
    }
    case 'nup': {
      const doc = await nup(task.file, task.per, task.landscape, task.margin)
      return saveChecked(doc)
    }
    case 'watermarkText': {
      const doc = await loadSourcePdf(task.file)
      const out = await watermarkText(doc, task, ctx)
      return saveChecked(out)
    }
    case 'watermarkImage': {
      const doc = await loadSourcePdf(task.file)
      const out = await watermarkImage(doc, task)
      return saveChecked(out)
    }
    case 'pageNumbers': {
      const doc = await loadSourcePdf(task.file)
      const out = await pageNumbers(doc, task, ctx)
      return saveChecked(out)
    }
    case 'metadata': {
      const doc = await loadSourcePdf(task.file)
      const m = task.meta
      for (const [key, value] of Object.entries(m)) {
        if (typeof value !== 'string' || value.length > 10_000) {
          throw new Error(`Metadata field "${key}" is too long.`)
        }
      }
      if (m.title !== undefined) doc.setTitle(m.title)
      if (m.author !== undefined) doc.setAuthor(m.author)
      if (m.subject !== undefined) doc.setSubject(m.subject)
      if (m.keywords !== undefined) doc.setKeywords(m.keywords.split(',').map((k) => k.trim()).filter(Boolean))
      if (m.creator !== undefined) doc.setCreator(m.creator)
      if (m.producer !== undefined) doc.setProducer(m.producer)
      return saveChecked(doc)
    }
    case 'flatten': {
      const doc = await loadSourcePdf(task.file)
      const form = doc.getForm()
      form.flatten()
      return saveChecked(doc)
    }
    case 'toc': {
      const doc = await loadSourcePdf(task.file)
      const out = await addToc(doc, task.entries, ctx)
      return saveChecked(out)
    }
    case 'booklet': {
      const doc = await booklet(task.file, task.perSheet)
      return saveChecked(doc)
    }
    case 'poster': {
      const doc = await poster(task.file, task.pages, task.tilesX, task.tilesY, task.overlap)
      return saveChecked(doc)
    }
    case 'bates': {
      int(task.start, 'Start number', 0, 1_000_000_000)
      int(task.digits, 'Digits', 1, 12)
      num(task.fontSize, 'Font size', 1, 200)
      num(task.margin, 'Margin', 0, 500)
      const prefix = safe(ctx, task.prefix)
      const doc = await loadSourcePdf(task.file)
      const font = await doc.embedFont(StandardFonts.Helvetica)
      const pages = doc.getPages()
      pages.forEach((page, i) => {
        const label = prefix + String(task.start + i).padStart(task.digits, '0')
        const { width, height } = page.getSize()
        const tw = font.widthOfTextAtSize(label, task.fontSize)
        const [x, y] = anchorPosition(task.position, width, height, tw, task.fontSize, task.margin)
        page.drawText(label, { x, y, size: task.fontSize, font, color: rgb(0.15, 0.15, 0.15) })
      })
      return saveChecked(doc)
    }
    default:
      throw new Error('unknown task')
  }
}

if (typeof self !== 'undefined' && 'onmessage' in self) {
  // Serialize tasks (M11): concurrent messages used to interleave on the
  // single worker thread, competing for CPU/memory with nondeterministic
  // completion. The client also queues; this is belt-and-braces.
  let chain: Promise<unknown> = Promise.resolve()
  self.onmessage = (e: MessageEvent<{ id: number; task: WorkerTask }>) => {
    const { id, task } = e.data
    chain = chain.then(async () => {
      try {
        const { result, note } = await runWorkerTaskDetailed(task, (progress) => {
          self.postMessage({ id, progress })
        })
        const resp: WorkerResponse = { ok: true, result, note }
        // Transfer result buffers back instead of cloning them (M3).
        const transfer: Transferable[] = []
        if (result instanceof Uint8Array) transfer.push(result.buffer as ArrayBuffer)
        else if (Array.isArray(result)) {
          for (const part of result) transfer.push(part.buffer as ArrayBuffer)
        }
        self.postMessage({ id, ...resp }, { transfer })
      } catch (err) {
        const resp: WorkerResponse = { ok: false, error: describeError(err) }
        self.postMessage({ id, ...resp })
      }
    })
  }
}

export {}
