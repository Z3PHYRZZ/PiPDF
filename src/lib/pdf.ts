import { PDFDocument, degrees, rgb, StandardFonts, PDFFont } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { EncryptedPdfError, isEncryptedError, describeError } from './errors'
import { assertPageCount, sniffImageFormat } from './validation'

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

export { PDFDocument }
export { downloadBlob, downloadBytes, formatBytes, outputName, baseName, pageRangeLabel } from './format'

export async function readBytes(file: File): Promise<ArrayBuffer> {
  return await file.arrayBuffer()
}

export async function loadPdfLib(bytes: ArrayBuffer | Uint8Array): Promise<PDFDocument> {
  let doc: PDFDocument
  try {
    // No ignoreEncryption: encrypted input (including owner-password-only
    // files that open fine in readers) must fail here with a route to the
    // Unlock tool, not later with pdf-lib's cryptic PDFDict error (H2).
    doc = await PDFDocument.load(bytes, { updateMetadata: false })
  } catch (e) {
    if (isEncryptedError(e)) throw new EncryptedPdfError()
    throw new Error(describeError(e))
  }
  if (doc.isEncrypted) throw new EncryptedPdfError()
  assertPageCount(doc.getPageCount())
  return doc
}

export async function loadPdfJs(
  bytes: ArrayBuffer | Uint8Array,
  password?: string,
): Promise<pdfjs.PDFDocumentProxy> {
  const data = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0))
  let doc: pdfjs.PDFDocumentProxy
  try {
    doc = await pdfjs.getDocument({ data, password }).promise
  } catch (e) {
    if (isEncryptedError(e)) throw new EncryptedPdfError()
    throw new Error(describeError(e))
  }
  try {
    assertPageCount(doc.numPages)
  } catch (e) {
    await doc.destroy().catch(() => {})
    throw e
  }
  return doc
}

/** Browser canvas ceilings (M15): past ~8192px a side or ~40MP many
 *  browsers silently produce blank canvases. Clamp the scale instead and
 *  let callers disclose it via renderScaleWasClamped. */
export const MAX_CANVAS_DIMENSION = 8192
export const MAX_CANVAS_PIXELS = 40_000_000

export function clampRenderScale(pageW: number, pageH: number, scale: number): number {
  let s = scale
  s = Math.min(s, MAX_CANVAS_DIMENSION / Math.max(pageW, 1), MAX_CANVAS_DIMENSION / Math.max(pageH, 1))
  const pixels = pageW * s * (pageH * s)
  if (pixels > MAX_CANVAS_PIXELS) s *= Math.sqrt(MAX_CANVAS_PIXELS / pixels)
  return s
}

export async function renderPageToCanvas(
  doc: pdfjs.PDFDocumentProxy,
  pageNum: number,
  scale = 1.5,
): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageNum)
  const base = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: clampRenderScale(base.width, base.height, scale) })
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
      // blob.type may differ from `type` where the format is unsupported
      // (Safari WebP -> PNG); callers must name the file from blob.type.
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

export type ParsedRanges = { pages: number[]; rejected: string[] }

/**
 * "1-3,5,8-10" -> pages [1,2,3,5,8,9,10]. Tokens that cannot be honoured
 * (typos, page 0, pages past the end, partially clamped ranges) are
 * reported in `rejected` instead of silently dropped (M16) — the caller
 * warns inline so a typo cannot quietly lose split parts.
 */
export function parseRangesDetailed(input: string, max: number): ParsedRanges {
  const out = new Set<number>()
  const rejected: string[] = []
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
      if (lo > max || hi < 1 || lo > hi) {
        rejected.push(`"${part}" is outside this ${max}-page file`)
        continue
      }
      if (lo !== Math.min(rawA, rawB) || hi !== Math.max(rawA, rawB)) {
        rejected.push(`"${part}" was clamped to ${lo}-${hi} (this file has ${max} pages)`)
      }
      for (let i = lo; i <= hi; i++) out.add(i)
    } else if (/^\d+$/.test(part)) {
      const n = parseInt(part, 10)
      if (n >= 1 && n <= max) out.add(n)
      else rejected.push(`"${part}" is outside this ${max}-page file`)
    } else {
      rejected.push(`"${part}" is not a page or range like 3 or 2-5`)
    }
  }
  return { pages: [...out].sort((a, b) => a - b), rejected }
}

export function parseRanges(input: string, max: number): number[] {
  return parseRangesDetailed(input, max).pages
}

/** Split ranges: each comma-separated range is its own output part.
 *  "1-2,3-4" must produce two parts, so ranges are parsed individually,
 *  not flattened and re-grouped by adjacency. Shared so tests exercise the
 *  shipped grouping, not a copy of it (M19). */
export function parseSplitGroups(
  input: string,
  max: number,
): { groups: number[][]; rejected: string[] } {
  const groups: number[][] = []
  const rejected: string[] = []
  for (const part of input.split(',').map((x) => x.trim()).filter(Boolean)) {
    const { pages, rejected: bad } = parseRangesDetailed(part, max)
    rejected.push(...bad)
    if (pages.length) groups.push(pages)
  }
  return { groups, rejected }
}

/** Embed a PNG/JPEG by magic bytes with a named error for other formats
 *  (L4) — shared by Sign and any main-thread image placement. */
export async function embedImageBytes(doc: PDFDocument, bytes: ArrayBuffer, label = 'image') {
  const format = sniffImageFormat(new Uint8Array(bytes.slice(0, 512)))
  if (format === 'png') return doc.embedPng(bytes)
  if (format === 'jpeg') return doc.embedJpg(bytes)
  throw new Error(
    format
      ? `That ${label} is a ${format.toUpperCase()} image; this tool needs a PNG or JPG. Convert it first.`
      : `That ${label} is not a readable PNG or JPG image.`,
  )
}

/** Copies pages from src into a fresh document, in the given order. */
export async function buildFromPages(
  srcBytes: Uint8Array | ArrayBuffer,
  pageIndices: number[],
  rotate: Record<number, number> = {},
): Promise<PDFDocument> {
  if (!pageIndices.length) throw new Error('No pages were selected.')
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
