/**
 * Extract Images helpers.
 *
 * pdf.js hands decoded images back in one of two shapes:
 *  - `{ bitmap: ImageBitmap, data: null }` when OffscreenCanvas is available
 *    (Chrome, Firefox, modern Safari). An ImageBitmap has NO toBlob /
 *    convertToBlob of its own — those live on canvas elements — so it must
 *    be drawn onto a canvas before it can be encoded.
 *  - `{ data: Uint8ClampedArray, kind }` raw pixels otherwise. `kind` is
 *    pdf.js ImageKind: 1 = grayscale 1bpp (packed bits), 2 = RGB 24bpp,
 *    3 = RGBA 32bpp. Treating every buffer as RGBA garbles the common
 *    RGB (JPEG) case, so raw data is always expanded by kind.
 *
 * Image objects also live in two pools: page-local `objs`, and `commonObjs`
 * for images shared between pages, whose ids are prefixed `g_`.
 * `PDFObjects.get(id)` without a callback THROWS when the object is not
 * resolved yet (it never returns null), so resolution always uses the
 * callback form against the pool the id belongs to.
 */
import { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFRef, PDFNumber } from 'pdf-lib'

export type PdfImageData = {
  width: number
  height: number
  /** pdf.js ImageKind: 1 grayscale-1bpp, 2 RGB-24bpp, 3 RGBA-32bpp. */
  kind?: number
  data?: Uint8ClampedArray | Uint8Array | null
  bitmap?: ImageBitmap | null
  canvas?: HTMLCanvasElement | OffscreenCanvas | null
  inverseDecode?: boolean
  /** Crop rectangle inside `atlas` (inline-image group atlases, op 87). */
  crop?: { x: number; y: number }
  atlas?: PdfImageData
}

type ObjectPool = {
  get: (id: string, callback?: (obj: PdfImageData) => void) => PdfImageData | null
  has?: (id: string) => boolean
}

export type ImageOp =
  | { kind: 'named'; name: string }
  | { kind: 'inline'; image: PdfImageData }
  | { kind: 'group'; images: PdfImageData[] }
  | { kind: 'unsupported'; reason?: string }
  | null

// pdf.js OPS codes for image painting.
const PAINT_IMAGE_MASK = 83
const PAINT_IMAGE_MASK_GROUP = 84
const PAINT_IMAGE = 85
const PAINT_INLINE_IMAGE = 86
const PAINT_INLINE_IMAGE_GROUP = 87
const PAINT_IMAGE_REPEAT = 88
const PAINT_IMAGE_MASK_REPEAT = 89
const PAINT_SOLID_COLOR_MASK = 90

const isImage = (v: unknown): v is PdfImageData => {
  const img = v as PdfImageData | undefined
  return Boolean(img && typeof img === 'object' && img.width > 0 && img.height > 0)
}

/** Classify one operator-list entry; null means "not an image op". */
export function classifyImageOp(fn: number, args: unknown[] | undefined): ImageOp {
  switch (fn) {
    case PAINT_IMAGE:
    case PAINT_IMAGE_REPEAT: {
      const name = args?.[0]
      return typeof name === 'string' ? { kind: 'named', name } : { kind: 'unsupported' }
    }
    case PAINT_INLINE_IMAGE:
    case PAINT_IMAGE_MASK:
    case PAINT_IMAGE_MASK_REPEAT: {
      // 89 repeats one mask at many positions; extract it once.
      const image = args?.[0]
      return isImage(image) ? { kind: 'inline', image } : { kind: 'unsupported' }
    }
    case PAINT_IMAGE_MASK_GROUP: {
      // args[0] is an array of 1bpp mask images (pdf.js operator-list
      // optimizer groups >=10 consecutive masks).
      const images = Array.isArray(args?.[0]) ? (args[0] as unknown[]).filter(isImage) : []
      return images.length
        ? { kind: 'group', images: images.map((image) => ({ kind: 1, ...image })) }
        : { kind: 'unsupported' }
    }
    case PAINT_INLINE_IMAGE_GROUP: {
      // args = [atlasImage, map] where map entries locate each original
      // inline image inside the combined atlas.
      const atlas = args?.[0]
      const map = args?.[1]
      if (!isImage(atlas) || !Array.isArray(map)) return { kind: 'unsupported' }
      const images = (map as { x: number; y: number; w: number; h: number }[])
        .filter((e) => e && e.w > 0 && e.h > 0)
        .map((e) => ({ width: e.w, height: e.h, crop: { x: e.x, y: e.y }, atlas }))
      return images.length ? { kind: 'group', images } : { kind: 'unsupported' }
    }
    case PAINT_SOLID_COLOR_MASK:
      // A mask filled with a solid colour: there is no picture to extract.
      return { kind: 'unsupported', reason: 'solid-colour mask' }
    default:
      return null
  }
}

/**
 * Resolve an image object from the correct pdf.js pool. Rejects on timeout
 * instead of hanging forever on an object that never decodes.
 */
export function resolvePdfImage(
  page: { objs: ObjectPool; commonObjs: ObjectPool },
  name: string,
  timeoutMs = 10000,
): Promise<PdfImageData> {
  const pool = name.startsWith('g_') ? page.commonObjs : page.objs
  return new Promise<PdfImageData>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        reject(new Error(`image ${name} did not decode within ${Math.round(timeoutMs / 1000)}s`))
      }
    }, timeoutMs)
    try {
      // Callback form: fires once the object resolves, immediately if it
      // already has. The no-callback form throws while unresolved.
      pool.get(name, (obj) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (obj) resolve(obj)
        else reject(new Error(`image ${name} resolved empty`))
      })
    } catch (e) {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    }
  })
}

/** Expand raw pdf.js pixel data (any ImageKind) to an RGBA buffer. */
export function expandToRgba(image: PdfImageData): Uint8ClampedArray {
  const { width, height, data } = image
  if (!data) throw new Error('image has no pixel data')
  const pixels = width * height
  // Trust `kind` when present; otherwise infer from the buffer length.
  let kind = image.kind
  if (kind !== 1 && kind !== 2 && kind !== 3) {
    if (data.length >= pixels * 4) kind = 3
    else if (data.length >= pixels * 3) kind = 2
    else kind = 1
  }
  const out = new Uint8ClampedArray(pixels * 4)
  if (kind === 3) {
    if (data.length < pixels * 4) throw new Error('RGBA image data is truncated')
    out.set(data.subarray(0, pixels * 4))
    return out
  }
  if (kind === 2) {
    if (data.length < pixels * 3) throw new Error('RGB image data is truncated')
    for (let i = 0, j = 0; i < pixels; i++, j += 3) {
      const o = i * 4
      out[o] = data[j]
      out[o + 1] = data[j + 1]
      out[o + 2] = data[j + 2]
      out[o + 3] = 255
    }
    return out
  }
  // Grayscale 1bpp: bits packed MSB-first, each row byte-aligned.
  // Bit 1 is white, bit 0 black (flipped for image masks, where pdf.js
  // sets inverseDecode); mirrors pdf.js convertBlackAndWhiteToRGBA.
  const rowBytes = Math.ceil(width / 8)
  if (data.length < rowBytes * height) throw new Error('1bpp image data is truncated')
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const byte = data[y * rowBytes + (x >> 3)]
      const bit = (byte >> (7 - (x & 7))) & 1
      const white = image.inverseDecode ? bit === 0 : bit === 1
      const o = (y * width + x) * 4
      const v = white ? 255 : 0
      out[o] = out[o + 1] = out[o + 2] = v
      out[o + 3] = 255
    }
  }
  return out
}

export type CanvasLike = {
  width: number
  height: number
  getContext: (type: '2d') => {
    drawImage: (source: unknown, ...coords: number[]) => void
    createImageData: (w: number, h: number) => { data: Uint8ClampedArray }
    putImageData: (imageData: unknown, x: number, y: number) => void
    fillStyle?: string
    fillRect?: (x: number, y: number, w: number, h: number) => void
  } | null
  convertToBlob?: (options?: { type: string; quality?: number }) => Promise<Blob>
  toBlob?: (callback: (blob: Blob | null) => void, type?: string, quality?: number) => void
}

function defaultCanvas(width: number, height: number): CanvasLike {
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(width, height) as unknown as CanvasLike
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas as unknown as CanvasLike
}

/** True when raw RGBA data carries any non-opaque pixel. */
export function imageHasAlpha(image: PdfImageData): boolean {
  if (!image.data || image.kind !== 3) return false
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] < 255) return true
  return false
}

/**
 * Encode a decoded pdf.js image as PNG or JPEG. Bitmaps/canvases are drawn
 * onto a fresh canvas first (an ImageBitmap cannot encode itself); raw
 * buffers go through expandToRgba so RGB and 1bpp data are not garbled.
 * JPEG has no alpha, so it is composited on white first. Atlas crops
 * (inline-image groups) are cut out of the combined image.
 */
export async function encodeImage(
  image: PdfImageData,
  format: 'png' | 'jpeg' = 'png',
  makeCanvas: (width: number, height: number) => CanvasLike = defaultCanvas,
): Promise<Blob> {
  const width = image.crop ? image.width : (image.bitmap?.width ?? image.width)
  const height = image.crop ? image.height : (image.bitmap?.height ?? image.height)
  if (!width || !height) throw new Error('image has no dimensions')
  const canvas = makeCanvas(width, height)
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('could not create a 2D canvas context')
  if (format === 'jpeg') {
    ctx.fillStyle = '#fff'
    ctx.fillRect?.(0, 0, width, height)
  }
  const atlas = image.crop ? image.atlas : undefined
  const source = atlas ? (atlas.bitmap ?? atlas.canvas) : (image.bitmap ?? image.canvas)
  if (source) {
    if (image.crop) {
      ctx.drawImage(source, image.crop.x, image.crop.y, width, height, 0, 0, width, height)
    } else {
      ctx.drawImage(source, 0, 0)
    }
  } else if (atlas?.data) {
    // Raw RGBA atlas: slice the crop rows out.
    const rgba = expandToRgba(atlas)
    const imageData = ctx.createImageData(width, height)
    for (let row = 0; row < height; row++) {
      const src = ((image.crop!.y + row) * atlas.width + image.crop!.x) * 4
      imageData.data.set(rgba.subarray(src, src + width * 4), row * width * 4)
    }
    ctx.putImageData(imageData, 0, 0)
  } else {
    const imageData = ctx.createImageData(width, height)
    imageData.data.set(expandToRgba(image))
    ctx.putImageData(imageData, 0, 0)
  }
  const type = format === 'jpeg' ? 'image/jpeg' : 'image/png'
  const blob =
    typeof canvas.convertToBlob === 'function'
      ? await canvas.convertToBlob({ type, quality: 0.92 })
      : await new Promise<Blob | null>((resolve) => canvas.toBlob?.(resolve, type, 0.92))
  if (!blob) throw new Error(`${format.toUpperCase()} encode failed`)
  return blob
}

export function encodeImageToPng(
  image: PdfImageData,
  makeCanvas: (width: number, height: number) => CanvasLike = defaultCanvas,
): Promise<Blob> {
  return encodeImage(image, 'png', makeCanvas)
}

/**
 * Cheap content fingerprint (FNV-1a + length) of an encoded image, used to
 * avoid extracting the same picture twice when pdf.js gives it a page-local
 * id on first use and a shared `g_` id afterwards.
 */
export function imageFingerprint(bytes: Uint8Array): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]
    hash = Math.imul(hash, 0x01000193)
  }
  return `${bytes.length}:${(hash >>> 0).toString(16)}`
}

export type RawJpegImage = {
  /** 1-based page the image XObject is referenced from. */
  page: number
  width: number
  height: number
  /** The original embedded JPEG codestream, byte for byte. */
  bytes: Uint8Array
}

/**
 * Find embedded JPEGs (DCTDecode image XObjects) whose original bytes can
 * be handed back untouched instead of a 5-10x larger PNG re-encode.
 * Only plain 8-bit DeviceRGB/DeviceGray images without an SMask qualify:
 * CMYK/ICC/alpha images go through the decoded-PNG path so their colour
 * and transparency survive. Encrypted input is rejected by the loader
 * (no ignoreEncryption).
 */
export async function extractRawJpegImages(pdfBytes: Uint8Array): Promise<RawJpegImage[]> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false })
  if (doc.isEncrypted) {
    throw new Error('This PDF is password-protected. Unlock it first with the Unlock PDF tool, then try again.')
  }
  const out: RawJpegImage[] = []
  const seenRefs = new Set<string>()

  const nameOf = (dict: PDFDict, key: string): string | undefined => {
    const value = dict.lookup(PDFName.of(key))
    return value instanceof PDFName ? value.asString().replace(/^\//, '') : undefined
  }
  const numberOf = (dict: PDFDict, key: string): number | undefined => {
    const value = dict.lookup(PDFName.of(key))
    return value instanceof PDFNumber ? value.asNumber() : undefined
  }

  const walkResources = (resources: unknown, page: number, depth: number) => {
    if (depth > 6 || !(resources instanceof PDFDict)) return
    const xobjects = resources.lookup(PDFName.of('XObject'))
    if (!(xobjects instanceof PDFDict)) return
    for (const [, value] of xobjects.entries()) {
      const stream = value instanceof PDFRef ? doc.context.lookup(value) : value
      if (!(stream instanceof PDFRawStream)) continue
      const dict = stream.dict
      const subtype = nameOf(dict, 'Subtype')
      if (subtype === 'Form') {
        walkResources(dict.lookup(PDFName.of('Resources')), page, depth + 1)
        continue
      }
      if (subtype !== 'Image') continue
      const refKey = value instanceof PDFRef ? value.toString() : ''
      if (refKey && seenRefs.has(refKey)) continue
      if (nameOf(dict, 'Filter') !== 'DCTDecode') continue
      const colorSpace = nameOf(dict, 'ColorSpace')
      if (colorSpace !== 'DeviceRGB' && colorSpace !== 'DeviceGray') continue
      if (dict.has(PDFName.of('SMask')) || dict.has(PDFName.of('Mask'))) continue
      if ((numberOf(dict, 'BitsPerComponent') ?? 8) !== 8) continue
      const width = numberOf(dict, 'Width') ?? 0
      const height = numberOf(dict, 'Height') ?? 0
      if (!width || !height) continue
      if (refKey) seenRefs.add(refKey)
      out.push({ page, width, height, bytes: stream.getContents().slice() })
    }
  }

  doc.getPages().forEach((page, index) => {
    walkResources(page.node.lookup(PDFName.of('Resources')), index + 1, 0)
  })
  return out
}
