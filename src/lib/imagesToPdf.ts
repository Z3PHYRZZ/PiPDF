import { PDFDocument, degrees } from 'pdf-lib'

/**
 * Images to PDF core.
 *
 * JPEG and PNG bytes are embedded untouched (no quality loss). JPEGs carry
 * EXIF orientation — portrait phone photos are usually stored landscape
 * with Orientation 6/8 — so the draw transform honours it instead of
 * landing the photo sideways. Anything else (WebP, GIF, BMP, AVIF…) cannot
 * be embedded by pdf-lib and must be transcoded by the caller first (the
 * tool decodes via createImageBitmap); here it is a named, per-file error
 * rather than pdf-lib's "SOI not found in JPEG".
 */

export type ImageInput = { name: string; bytes: Uint8Array }
export type ImageFailure = { name: string; error: string }

export type ImagesToPdfOptions = {
  /** 'original' sizes each page from the image's density metadata. */
  pageSize?: 'a4' | 'letter' | 'original'
  /** Page margin in points (ignored for 'original'). */
  margin?: number
  /** fit = whole image visible; fill = cover page, crop overflow. */
  fit?: 'fit' | 'fill'
}

export type ImagesToPdfResult = {
  bytes: Uint8Array
  pageCount: number
  /** Files whose EXIF orientation was applied (not 1/absent). */
  reoriented: string[]
  /** Files that could not be embedded; the rest still converted. */
  failed: ImageFailure[]
  /** Files placed below ~96 effective DPI (will print soft). */
  lowResolution: string[]
  /** 'original' pages where no density metadata existed (96 DPI assumed). */
  assumedDensity: string[]
  pageSizes: { width: number; height: number }[]
}

export type SniffedType = 'jpeg' | 'png' | 'webp' | 'gif' | 'bmp' | 'avif' | 'unknown'

export function sniffImageType(bytes: Uint8Array): SniffedType {
  const b = bytes
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (
    b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  )
    return 'png'
  const ascii = (start: number, text: string) =>
    b.length >= start + text.length &&
    [...text].every((ch, i) => b[start + i] === ch.charCodeAt(0))
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'webp'
  if (ascii(0, 'GIF8')) return 'gif'
  if (ascii(0, 'BM')) return 'bmp'
  if (ascii(4, 'ftyp') && (ascii(8, 'avif') || ascii(8, 'avis'))) return 'avif'
  return 'unknown'
}

/**
 * Read EXIF Orientation (tag 0x0112) from JPEG APP1. Returns 1–8, or 1
 * when absent/unparseable (a malformed EXIF block must not fail the file).
 */
export function parseExifOrientation(bytes: Uint8Array): number {
  try {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1
    let offset = 2
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) return 1
      const marker = bytes[offset + 1]
      // Standalone markers carry no length; SOS starts the compressed data.
      if (marker === 0xda || marker === 0xd9) return 1
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
      if (length < 2 || offset + 2 + length > bytes.length) return 1
      if (marker === 0xe1 && length >= 8) {
        const app1 = offset + 4
        // "Exif\0\0" then a TIFF header.
        if (
          bytes[app1] === 0x45 && bytes[app1 + 1] === 0x78 &&
          bytes[app1 + 2] === 0x69 && bytes[app1 + 3] === 0x66 &&
          bytes[app1 + 4] === 0 && bytes[app1 + 5] === 0
        ) {
          return readTiffOrientation(bytes, app1 + 6, offset + 2 + length)
        }
      }
      offset += 2 + length
    }
    return 1
  } catch {
    return 1
  }
}

function readTiffOrientation(bytes: Uint8Array, tiff: number, end: number): number {
  if (tiff + 8 > end) return 1
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49 // "II"
  const big = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d // "MM"
  if (!little && !big) return 1
  const u16 = (at: number) =>
    little ? bytes[at] | (bytes[at + 1] << 8) : (bytes[at] << 8) | bytes[at + 1]
  const u32 = (at: number) =>
    little
      ? (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0
      : ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0
  if (u16(tiff + 2) !== 42) return 1
  const ifd = tiff + u32(tiff + 4)
  if (ifd + 2 > end) return 1
  const entries = u16(ifd)
  for (let i = 0; i < entries; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > end) return 1
    if (u16(entry) === 0x0112) {
      // SHORT, count 1: value sits in the first two bytes of the value field.
      const value = u16(entry + 8)
      return value >= 1 && value <= 8 ? value : 1
    }
  }
  return 1
}

export type DrawRect = { x: number; y: number; width: number; height: number }
export type ImageDrawOptions = DrawRect & { rotateDeg: number }

/**
 * pdf-lib drawImage options that place a stored image into the display
 * rect (PDF coords, y up) honouring EXIF orientation. pdf-lib transforms
 * the unit square by translate(x,y) · rotate(θ) · scale(width,height),
 * and signed width/height give the mirrored orientations. Derived from
 * where each stored corner lands for orientations 1–8; corner mapping is
 * asserted in imagesToPdf.test.ts.
 */
export function exifDrawOptions(orientation: number, rect: DrawRect): ImageDrawOptions {
  const { x, y, width: dw, height: dh } = rect
  switch (orientation) {
    case 2: // flip horizontal
      return { x: x + dw, y, width: -dw, height: dh, rotateDeg: 0 }
    case 3: // rotate 180
      return { x: x + dw, y: y + dh, width: -dw, height: -dh, rotateDeg: 0 }
    case 4: // flip vertical
      return { x, y: y + dh, width: dw, height: -dh, rotateDeg: 0 }
    case 5: // transpose
      return { x: x + dw, y: y + dh, width: dh, height: -dw, rotateDeg: -90 }
    case 6: // stored row 0 is the display's right side (portrait phone photo)
      return { x, y: y + dh, width: dh, height: dw, rotateDeg: -90 }
    case 7: // transverse
      return { x, y, width: dh, height: -dw, rotateDeg: 90 }
    case 8: // stored row 0 is the display's left side
      return { x: x + dw, y, width: dh, height: dw, rotateDeg: 90 }
    default: // 1 and anything unexpected
      return { x, y, width: dw, height: dh, rotateDeg: 0 }
  }
}

/** PNG eXIf chunk orientation (same TIFF layout as JPEG EXIF). */
export function parsePngOrientation(bytes: Uint8Array): number {
  try {
    if (sniffImageType(bytes) !== 'png') return 1
    let offset = 8
    while (offset + 12 <= bytes.length) {
      const length =
        ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
      if (type === 'eXIf') return readTiffOrientation(bytes, offset + 8, offset + 8 + length)
      if (type === 'IDAT' || type === 'IEND') break
      offset += 12 + length
    }
    return 1
  } catch {
    return 1
  }
}

/** Animated PNG (acTL chunk): pdf-lib cannot embed it; transcode first. */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  if (sniffImageType(bytes) !== 'png') return false
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length =
      ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    if (type === 'acTL') return true
    if (type === 'IDAT' || type === 'IEND') return false
    offset += 12 + length
  }
  return false
}

/**
 * JPEG component count from the SOF marker. 4 components = CMYK/YCCK:
 * pdf-lib tags DeviceCMYK but ignores the Adobe APP14 transform, so
 * YCCK (Photoshop) files render with wrong colours — transcode instead.
 */
export function jpegComponentCount(bytes: Uint8Array): number {
  try {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 0
    let offset = 2
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) return 0
      const marker = bytes[offset + 1]
      if (marker === 0xda || marker === 0xd9) return 0
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
      if (length < 2) return 0
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isSof) return bytes[offset + 9] ?? 0
      offset += 2 + length
    }
    return 0
  } catch {
    return 0
  }
}

/**
 * Physical density in DPI from JFIF APP0 (JPEG) or pHYs (PNG), or null
 * when the file carries none. EXIF resolution is not consulted: phone
 * photos routinely claim 72 DPI regardless of sensor size.
 */
export function parseImageDensityDpi(bytes: Uint8Array): number | null {
  try {
    const type = sniffImageType(bytes)
    if (type === 'jpeg') {
      let offset = 2
      while (offset + 4 <= bytes.length) {
        if (bytes[offset] !== 0xff) return null
        const marker = bytes[offset + 1]
        if (marker === 0xda || marker === 0xd9) return null
        const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
        if (length < 2 || offset + 2 + length > bytes.length) return null
        if (marker === 0xe0 && length >= 16) {
          const app0 = offset + 4
          const jfif = String.fromCharCode(...bytes.subarray(app0, app0 + 4)) === 'JFIF'
          if (jfif) {
            const units = bytes[app0 + 7]
            const xd = (bytes[app0 + 8] << 8) | bytes[app0 + 9]
            if (!xd) return null
            if (units === 1) return xd
            if (units === 2) return Math.round(xd * 2.54)
            return null
          }
        }
        offset += 2 + length
      }
      return null
    }
    if (type === 'png') {
      let offset = 8
      while (offset + 12 <= bytes.length) {
        const length =
          ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
        const chunkType = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
        if (chunkType === 'pHYs' && length >= 9) {
          const data = offset + 8
          const ppux =
            ((bytes[data] << 24) | (bytes[data + 1] << 16) | (bytes[data + 2] << 8) | bytes[data + 3]) >>> 0
          const unit = bytes[data + 8]
          if (unit === 1 && ppux > 0) return Math.round(ppux * 0.0254)
          return null
        }
        if (chunkType === 'IDAT' || chunkType === 'IEND') return null
        offset += 12 + length
      }
    }
    return null
  } catch {
    return null
  }
}

/** Display dimensions after EXIF orientation (5–8 swap width/height). */
export function displaySize(
  width: number,
  height: number,
  orientation: number,
): { width: number; height: number } {
  return orientation >= 5 && orientation <= 8
    ? { width: height, height: width }
    : { width, height }
}

/**
 * Sequential builder: add one image at a time so the caller can read,
 * transcode and release each file before touching the next, instead of
 * holding every file's bytes (plus clones) in memory at once.
 */
export class ImagesPdfBuilder {
  private docPromise = PDFDocument.create()
  private reoriented: string[] = []
  private failed: ImageFailure[] = []
  private lowResolution: string[] = []
  private assumedDensity: string[] = []
  private pageSizes: { width: number; height: number }[] = []
  private pageCount = 0

  constructor(private options: ImagesToPdfOptions = {}) {}

  /** Returns true when the image became a page; failures are recorded. */
  async add(input: ImageInput): Promise<boolean> {
    const doc = await this.docPromise
    const type = sniffImageType(input.bytes)
    try {
      if (type !== 'jpeg' && type !== 'png') {
        throw new Error(
          type === 'unknown'
            ? 'not a recognised image file'
            : `${type.toUpperCase()} cannot be embedded directly and was not transcoded`,
        )
      }
      if (type === 'jpeg' && jpegComponentCount(input.bytes) === 4) {
        throw new Error('CMYK JPEG was not transcoded (colours would shift)')
      }
      if (type === 'png' && isAnimatedPng(input.bytes)) {
        throw new Error('animated PNG was not transcoded')
      }
      const image =
        type === 'jpeg' ? await doc.embedJpg(input.bytes) : await doc.embedPng(input.bytes)
      const orientation =
        type === 'jpeg' ? parseExifOrientation(input.bytes) : parsePngOrientation(input.bytes)
      const display = displaySize(image.width, image.height, orientation)
      const pageSize = this.options.pageSize ?? 'a4'
      const margin = Math.max(0, Math.min(144, this.options.margin ?? 0))
      let pageW: number
      let pageH: number
      let rect: DrawRect
      if (pageSize === 'original') {
        const dpi = parseImageDensityDpi(input.bytes)
        if (!dpi) this.assumedDensity.push(input.name)
        const effectiveDpi = dpi && dpi >= 20 && dpi <= 2400 ? dpi : 96
        pageW = (display.width / effectiveDpi) * 72
        pageH = (display.height / effectiveDpi) * 72
        // PDF page dimension limit is 14400pt; scale down proportionally.
        const cap = Math.min(1, 14400 / Math.max(pageW, pageH))
        pageW *= cap; pageH *= cap
        rect = { x: 0, y: 0, width: pageW, height: pageH }
      } else {
        const [short, long] = pageSize === 'letter' ? [612, 792] : [595, 842]
        const isLandscape = display.width > display.height
        pageW = isLandscape ? long : short
        pageH = isLandscape ? short : long
        const availW = pageW - margin * 2
        const availH = pageH - margin * 2
        const scale =
          this.options.fit === 'fill'
            ? Math.max(availW / display.width, availH / display.height)
            : Math.min(availW / display.width, availH / display.height)
        rect = {
          x: (pageW - display.width * scale) / 2,
          y: (pageH - display.height * scale) / 2,
          width: display.width * scale,
          height: display.height * scale,
        }
        const effectiveDpi = display.width / (rect.width / 72)
        if (effectiveDpi < 96) this.lowResolution.push(input.name)
      }
      const page = doc.addPage([pageW, pageH])
      const draw = exifDrawOptions(orientation, rect)
      page.drawImage(image, {
        x: draw.x, y: draw.y, width: draw.width, height: draw.height,
        rotate: degrees(draw.rotateDeg),
      })
      if (orientation !== 1) this.reoriented.push(input.name)
      this.pageSizes.push({ width: pageW, height: pageH })
      this.pageCount++
      return true
    } catch (e) {
      this.failed.push({
        name: input.name,
        error: e instanceof Error ? e.message : String(e),
      })
      return false
    }
  }

  async finish(): Promise<ImagesToPdfResult> {
    if (this.pageCount === 0) {
      const detail = this.failed.map((f) => `${f.name}: ${f.error}`).join('; ')
      throw new Error(detail ? `No images could be converted. ${detail}` : 'No images given.')
    }
    const doc = await this.docPromise
    return {
      bytes: await doc.save(),
      pageCount: this.pageCount,
      reoriented: this.reoriented,
      failed: this.failed,
      lowResolution: this.lowResolution,
      assumedDensity: this.assumedDensity,
      pageSizes: this.pageSizes,
    }
  }
}

export async function buildImagesPdf(
  images: ImageInput[],
  options: ImagesToPdfOptions = {},
): Promise<ImagesToPdfResult> {
  const builder = new ImagesPdfBuilder(options)
  for (const input of images) await builder.add(input)
  return builder.finish()
}
