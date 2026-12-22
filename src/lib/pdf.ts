import { PDFDocument, degrees, rgb, StandardFonts, PDFFont } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

export { PDFDocument }

export async function readBytes(file: File): Promise<ArrayBuffer> {
  return await file.arrayBuffer()
}

export async function loadPdfLib(bytes: ArrayBuffer | Uint8Array): Promise<PDFDocument> {
  return await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
}

export async function loadPdfJs(
  bytes: ArrayBuffer | Uint8Array,
  password?: string,
): Promise<pdfjs.PDFDocumentProxy> {
  const data = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0))
  return await pdfjs.getDocument({ data, password }).promise
}

export async function renderPageToCanvas(
  doc: pdfjs.PDFDocumentProxy,
  pageNum: number,
  scale = 1.5,
): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageNum)
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvasContext: ctx, viewport }).promise
  return canvas
}

export async function renderPageToBlob(
  doc: pdfjs.PDFDocumentProxy,
  pageNum: number,
  scale: number,
  type: 'image/jpeg' | 'image/png' | 'image/webp' = 'image/jpeg',
  quality = 0.9,
): Promise<Blob> {
  const canvas = await renderPageToCanvas(doc, pageNum, scale)
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('canvas encode failed'))),
      type,
      quality,
    )
  })
}

export async function canvasToJpegBytes(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/jpeg', quality)
  })
  return new Uint8Array(await blob.arrayBuffer())
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export function downloadBytes(bytes: Uint8Array, filename: string, mime = 'application/pdf') {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  downloadBlob(new Blob([ab], { type: mime }), filename)
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

// "1-3,5,8-10" -> [1,2,3,5,8,9,10]
export function parseRanges(input: string, max: number): number[] {
  const out = new Set<number>()
  for (const part of input.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)\s*-\s*(\d+)$/)
    if (m) {
      const rawA = parseInt(m[1], 10)
      const rawB = parseInt(m[2], 10)
      // One-sided clamping creates reversed bounds ("9-12" on 5 pages would
      // become 5-9). Validate first: a range entirely past the last page is
      // dropped; a range partially past is clamped on both ends before the
      // min/max swap, so no out-of-range page is ever emitted.
      const lo = Math.max(1, Math.min(rawA, rawB))
      const hi = Math.min(max, Math.max(rawA, rawB))
      if (lo > max || hi < 1 || lo > hi) continue
      for (let i = lo; i <= hi; i++) out.add(i)
    } else if (/^\d+$/.test(part)) {
      const n = parseInt(part, 10)
      if (n >= 1 && n <= max) out.add(n)
    }
  }
  return [...out].sort((a, b) => a - b)
}

/** Copies pages from src into a fresh document, in the given order. */
export async function buildFromPages(
  srcBytes: Uint8Array | ArrayBuffer,
  pageIndices: number[],
  rotate: Record<number, number> = {},
): Promise<PDFDocument> {
  const src = await loadPdfLib(srcBytes)
  const out = await PDFDocument.create()
  const copied = await out.copyPages(src, pageIndices)
  copied.forEach((p, i) => {
    const idx = pageIndices[i]
    const extra = rotate[idx] ?? 0
    if (extra) p.setRotation(degrees((p.getRotation().angle + extra) % 360))
    out.addPage(p)
  })
  return out
}

export async function getStandardFont(doc: PDFDocument, bold = false): Promise<PDFFont> {
  return await doc.embedFont(bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica)
}

export { rgb, degrees, StandardFonts, pdfjs }
