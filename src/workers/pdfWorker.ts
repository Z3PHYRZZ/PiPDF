/// <reference lib="webworker" />
import { PDFDocument, degrees, rgb, StandardFonts, PDFFont, PDFName, PDFArray, PDFDict, PDFNumber } from 'pdf-lib'

export type WorkerTask =
  | { type: 'merge'; files: ArrayBuffer[] }
  | { type: 'split'; file: ArrayBuffer; groups: number[][] }
  | { type: 'removePages'; file: ArrayBuffer; remove: number[] }
  | { type: 'extractPages'; file: ArrayBuffer; keep: number[] }
  | { type: 'reorderPages'; file: ArrayBuffer; order: number[] }
  | { type: 'rotate'; file: ArrayBuffer; pages: number[]; angle: number }
  | { type: 'crop'; file: ArrayBuffer; pages: number[]; box: { x: number; y: number; w: number; h: number }; viewport?: { rotation: number; width: number; height: number } }
  | { type: 'nup'; file: ArrayBuffer; per: number; landscape: boolean; margin: number }
  | { type: 'buildFromRenders'; images: ArrayBuffer[]; landscape: boolean }
  | { type: 'watermarkText'; file: ArrayBuffer; text: string; fontSize: number; opacity: number; rotation: number; color: [number, number, number]; position: string; pages: 'all' | 'odd' | 'even' | number[] }
  | { type: 'watermarkImage'; file: ArrayBuffer; image: ArrayBuffer; opacity: number; scale: number; position: string; pages: 'all' | 'odd' | 'even' | number[] }
  | { type: 'pageNumbers'; file: ArrayBuffer; format: string; position: string; start: number; fontSize: number; margin: number }
  | { type: 'metadata'; file: ArrayBuffer; meta: Record<string, string> }
  | { type: 'flatten'; file: ArrayBuffer }
  | { type: 'toc'; file: ArrayBuffer; entries: { title: string; page: number }[] }
  | { type: 'booklet'; file: ArrayBuffer; perSheet: 2 | 4 }
  | { type: 'poster'; file: ArrayBuffer; pages: number[]; tilesX: number; tilesY: number; overlap: number }
  | { type: 'bates'; file: ArrayBuffer; prefix: string; start: number; digits: number; position: string; fontSize: number; margin: number }

export type WorkerResponse =
  | { ok: true; result: Uint8Array | Record<string, string> }
  | { ok: false; error: string }

const P = { pos: (p: string) => p, ...{} }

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

async function merge(files: ArrayBuffer[]): Promise<PDFDocument> {
  const out = await PDFDocument.create()
  for (const f of files) {
    const doc = await PDFDocument.load(f, { ignoreEncryption: true })
    const pages = await out.copyPages(doc, doc.getPageIndices())
    pages.forEach((p) => out.addPage(p))
  }
  return out
}

async function split(file: ArrayBuffer, groups: number[][]): Promise<PDFDocument[]> {
  const src = await PDFDocument.load(file, { ignoreEncryption: true })
  const docs: PDFDocument[] = []
  for (const g of groups) {
    const out = await PDFDocument.create()
    const copied = await out.copyPages(src, g.map((p) => p - 1))
    copied.forEach((p) => out.addPage(p))
    docs.push(out)
  }
  return docs
}

async function reorder(file: ArrayBuffer, order: number[]): Promise<PDFDocument> {
  const src = await PDFDocument.load(file, { ignoreEncryption: true })
  const out = await PDFDocument.create()
  const copied = await out.copyPages(src, order.map((p) => p - 1))
  copied.forEach((p) => out.addPage(p))
  return out
}

export async function nup(file: ArrayBuffer, per: number, landscape: boolean, margin: number): Promise<PDFDocument> {
  const src = await PDFDocument.load(file, { ignoreEncryption: true })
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

async function watermarkText(doc: PDFDocument, task: Extract<WorkerTask, { type: 'watermarkText' }>): Promise<PDFDocument> {
  const font = await doc.embedFont(StandardFonts.HelveticaBold)
  const set = pageSet(task.pages, doc.getPageCount())
  const color = rgb(task.color[0], task.color[1], task.color[2])
  doc.getPages().forEach((page, i) => {
    if (!set.has(i)) return
    const { width, height } = page.getSize()
    const tw = font.widthOfTextAtSize(task.text, task.fontSize)
    const th = task.fontSize
    const [x, y] = anchorPosition(task.position, width, height, tw, th, 40)
    page.drawText(task.text, {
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

async function watermarkImage(doc: PDFDocument, task: Extract<WorkerTask, { type: 'watermarkImage' }>): Promise<PDFDocument> {
  let img
  try {
    img = await doc.embedPng(task.image)
  } catch {
    img = await doc.embedJpg(task.image)
  }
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

async function pageNumbers(doc: PDFDocument, task: Extract<WorkerTask, { type: 'pageNumbers' }>): Promise<PDFDocument> {
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const pages = doc.getPages()
  pages.forEach((page, i) => {
    const n = task.start + i
    const total = task.start + pages.length - 1
    const text = task.format
      .replace('{n}', String(n))
      .replace('{total}', String(total))
      .replace('X', String(n))
      .replace('Y', String(total))
    const { width, height } = page.getSize()
    const tw = font.widthOfTextAtSize(text, task.fontSize)
    const [x, y] = anchorPosition(task.position, width, height, tw, task.fontSize, task.margin)
    page.drawText(text, { x, y, size: task.fontSize, font, color: rgb(0.15, 0.15, 0.15) })
  })
  return doc
}

async function addToc(doc: PDFDocument, entries: { title: string; page: number }[]): Promise<PDFDocument> {
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const toc = doc.insertPage(0, [595, 842])
  const { width, height } = toc.getSize()
  toc.drawText('Table of Contents', { x: 56, y: height - 64, size: 22, font: bold, color: rgb(0.05, 0.05, 0.05) })
  let y = height - 110
  for (const e of entries) {
    if (y < 60) break
    const pageNum = e.page + 1
    const title = e.title.slice(0, 80)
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
  return doc
}

/** Saddle-stitch booklet imposition: page order for folding. */
async function booklet(file: ArrayBuffer, perSheet: 2 | 4): Promise<PDFDocument> {
  const src = await PDFDocument.load(file, { ignoreEncryption: true })
  const out = await PDFDocument.create()
  const total = src.getPageCount()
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
  const order: number[][] = []
  if (perSheet === 2) {
    order.push(...sides)
  } else {
    for (let i = 0; i < sides.length; i += 2) {
      order.push([...sides[i], ...(sides[i + 1] ?? [])])
    }
  }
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
  const src = await PDFDocument.load(file, { ignoreEncryption: true })
  const out = await PDFDocument.create()
  for (const pageNum of pages) {
    const sourcePage = src.getPage(pageNum - 1)
    if (!sourcePage) continue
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

async function run(task: WorkerTask): Promise<Uint8Array | Record<string, string>> {
  switch (task.type) {
    case 'merge': {
      const doc = await merge(task.files)
      return await doc.save()
    }
    case 'split': {
      const docs = await split(task.file, task.groups)
      return docs[0] ? await docs[0].save() : new Uint8Array()
    }
    case 'removePages': {
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
      const remove = new Set(task.remove.map((p) => p - 1))
      const keep = doc.getPageIndices().filter((i) => !remove.has(i))
      const out = await reorder(task.file, keep.map((i) => i + 1))
      return await out.save()
    }
    case 'extractPages': {
      const out = await reorder(task.file, task.keep)
      return await out.save()
    }
    case 'reorderPages': {
      const doc = await reorder(task.file, task.order)
      return await doc.save()
    }
    case 'rotate': {
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
      const set = new Set(task.pages)
      doc.getPages().forEach((p, i) => {
        if (set.has(i + 1)) p.setRotation(degrees((p.getRotation().angle + task.angle) % 360))
      })
      return await doc.save()
    }
    case 'crop': {
      // box fractions are measured on the pdf.js preview of page 1, which
      // shows the page's CropBox through the page's /Rotate with Y down.
      // Convert per page through the inverse viewport transform:
      //   preview (0..vpW, 0..vpH, Y down) -> PDF space (Y up, CropBox origin)
      // A 90/270 rotation swaps the axes; the worker rotates the fractions
      // back into unrotated page space before applying them.
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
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
      return await doc.save()
    }
    case 'nup': {
      const doc = await nup(task.file, task.per, task.landscape, task.margin)
      return await doc.save()
    }
    case 'buildFromRenders': {
      const doc = await PDFDocument.create()
      for (const img of task.images) {
        let image
        try {
          image = await doc.embedPng(img)
        } catch {
          image = await doc.embedJpg(img)
        }
        const isLandscape = image.width > image.height
        const page = doc.addPage(isLandscape ? [842, 595] : [595, 842])
        const { width, height } = page.getSize()
        const scale = Math.min(width / image.width, height / image.height)
        const w = image.width * scale
        const h = image.height * scale
        page.drawImage(image, { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h })
      }
      return await doc.save()
    }
    case 'watermarkText': {
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
      const out = await watermarkText(doc, task)
      return await out.save()
    }
    case 'watermarkImage': {
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
      const out = await watermarkImage(doc, task)
      return await out.save()
    }
    case 'pageNumbers': {
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
      const out = await pageNumbers(doc, task)
      return await out.save()
    }
    case 'metadata': {
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
      const m = task.meta
      if (m.title !== undefined) doc.setTitle(m.title)
      if (m.author !== undefined) doc.setAuthor(m.author)
      if (m.subject !== undefined) doc.setSubject(m.subject)
      if (m.keywords !== undefined) doc.setKeywords(m.keywords.split(',').map((k) => k.trim()).filter(Boolean))
      if (m.creator !== undefined) doc.setCreator(m.creator)
      if (m.producer !== undefined) doc.setProducer(m.producer)
      return await doc.save()
    }
    case 'flatten': {
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
      const form = doc.getForm()
      form.flatten()
      return await doc.save()
    }
    case 'toc': {
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
      const out = await addToc(doc, task.entries)
      return await out.save()
    }
    case 'booklet': {
      const doc = await booklet(task.file, task.perSheet)
      return await doc.save()
    }
    case 'poster': {
      const doc = await poster(task.file, task.pages, task.tilesX, task.tilesY, task.overlap)
      return await doc.save()
    }
    case 'bates': {
      const doc = await PDFDocument.load(task.file, { ignoreEncryption: true })
      const font = await doc.embedFont(StandardFonts.Helvetica)
      const pages = doc.getPages()
      pages.forEach((page, i) => {
        const label = task.prefix + String(task.start + i).padStart(task.digits, '0')
        const { width, height } = page.getSize()
        const tw = font.widthOfTextAtSize(label, task.fontSize)
        const [x, y] = anchorPosition(task.position, width, height, tw, task.fontSize, task.margin)
        page.drawText(label, { x, y, size: task.fontSize, font, color: rgb(0.15, 0.15, 0.15) })
      })
      return await doc.save()
    }
    default:
      throw new Error('unknown task')
  }
}

if (typeof self !== 'undefined' && 'onmessage' in self) {
  self.onmessage = async (e: MessageEvent<{ id: number; task: WorkerTask }>) => {
    const { id, task } = e.data
    try {
      const result = await run(task)
      const resp: WorkerResponse = { ok: true, result }
      self.postMessage({ id, ...resp })
    } catch (err) {
      const resp: WorkerResponse = { ok: false, error: err instanceof Error ? err.message : String(err) }
      self.postMessage({ id, ...resp })
    }
  }
}

export {}
