import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import {
  buildImagesPdf,
  displaySize,
  exifDrawOptions,
  parseExifOrientation,
  sniffImageType,
} from './imagesToPdf'

// 40x20 JPEG, left half red, right half blue (PIL-generated).
const JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAUACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD50ooor8MP9Uzgfir/AMwv/tv/AOyVwFd/8Vf+YX/23/8AZK4Cv9VPo3f8mwyz/uN/6kVT/Nfx+/5OJmP/AHB/9MUgooor9yPxw99ooor/AA5P9izgfir/AMwv/tv/AOyVwFFFf6qfRu/5Nhln/cb/ANSKp/mv4/f8nEzH/uD/AOmKQUUUV+5H44f/2Q=='
// Same image with EXIF Orientation 6 (portrait phone photo).
const JPEG_EXIF6_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAUACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD50ooor8MP9Uzgfir/AMwv/tv/AOyVwFd/8Vf+YX/23/8AZK4Cv9VPo3f8mwyz/uN/6kVT/Nfx+/5OJmP/AHB/9MUgooor9yPxw99ooor/AA5P9izgfir/AMwv/tv/AOyVwFFFf6qfRu/5Nhln/cb/ANSKp/mv4/f8nEzH/uD/AOmKQUUUV+5H44f/2Q=='
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAGCAYAAAD68A/GAAAAFklEQVR4nGNkOMHQwEAEYCJG0VBRCAA+aQFUyb17ewAAAABJRU5ErkJggg=='
const WEBP_B64 =
  'UklGRoAAAABXRUJQVlA4IHQAAABQBQCdASooABQAPjEUiEKiISEYBAAgAwSgDIxoB+EH4AbgBhgPwArv/cAAL3mDP7VLOQAA/veil/+vRQy8jgt//4WZ/CzP4WZ/8K4/iENIyxBKEj/D/t89Jd5q//D/mviWtYB5m+18S1rA7YH8DfMkxpAAAA=='

const fromB64 = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'))

/** Insert a minimal EXIF APP1 segment with the given orientation. */
function withExifOrientation(jpeg: Uint8Array, orientation: number, littleEndian = true) {
  const tiff = littleEndian
    ? [0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0]
    : [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]
  const app1 = [0xff, 0xe1, 0, 8 + tiff.length, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]
  return new Uint8Array([...jpeg.subarray(0, 2), ...app1, ...jpeg.subarray(2)])
}

describe('sniffImageType', () => {
  it('recognises jpeg/png/webp and rejects junk', () => {
    expect(sniffImageType(fromB64(JPEG_B64))).toBe('jpeg')
    expect(sniffImageType(fromB64(PNG_B64))).toBe('png')
    expect(sniffImageType(fromB64(WEBP_B64))).toBe('webp')
    expect(sniffImageType(new Uint8Array([1, 2, 3]))).toBe('unknown')
  })
})

describe('parseExifOrientation', () => {
  it('reads orientation 1-8 in both TIFF byte orders', () => {
    const jpeg = fromB64(JPEG_B64)
    for (let orientation = 1; orientation <= 8; orientation++) {
      expect(parseExifOrientation(withExifOrientation(jpeg, orientation, true))).toBe(orientation)
      expect(parseExifOrientation(withExifOrientation(jpeg, orientation, false))).toBe(orientation)
    }
  })

  it('reads a real PIL-written EXIF block', () => {
    expect(parseExifOrientation(fromB64(JPEG_EXIF6_B64))).toBe(6)
  })

  it('defaults to 1 without EXIF or on garbage', () => {
    expect(parseExifOrientation(fromB64(JPEG_B64))).toBe(1)
    expect(parseExifOrientation(fromB64(PNG_B64))).toBe(1)
    expect(parseExifOrientation(new Uint8Array([0xff, 0xd8, 0xff]))).toBe(1)
  })
})

describe('exifDrawOptions', () => {
  // Stored corners in image space: BL=(0,0), BR=(1,0), TL=(0,1), TR=(1,1).
  // pdf-lib maps (u,v) -> (x,y) + R(rotateDeg) * (width*u, height*v).
  function mapCorner(
    draw: ReturnType<typeof exifDrawOptions>,
    u: number,
    v: number,
  ): [number, number] {
    const rad = (draw.rotateDeg * Math.PI) / 180
    const px = draw.width * u
    const py = draw.height * v
    return [
      Math.round(draw.x + px * Math.cos(rad) - py * Math.sin(rad)),
      Math.round(draw.y + px * Math.sin(rad) + py * Math.cos(rad)),
    ]
  }

  it('lands every stored corner on the right display corner for 1-8', () => {
    const rect = { x: 10, y: 20, width: 200, height: 100 }
    const TL: [number, number] = [10, 120]
    const TR: [number, number] = [210, 120]
    const BR: [number, number] = [210, 20]
    const BL: [number, number] = [10, 20]
    // [stored BL, stored BR, stored TL, stored TR] destinations per EXIF spec
    // (row 0 / column 0 placement), derived in imagesToPdf.ts.
    const expected: Record<number, [number, number][]> = {
      1: [BL, BR, TL, TR],
      2: [BR, BL, TR, TL],
      3: [TR, TL, BR, BL],
      4: [TL, TR, BL, BR],
      5: [TR, BR, TL, BL],
      6: [TL, BL, TR, BR],
      7: [BL, TL, BR, TR],
      8: [BR, TR, BL, TL],
    }
    // For 5-8 the display rect is the swapped one; use a square-ish rect
    // whose width/height already reflect the swap.
    for (let orientation = 1; orientation <= 8; orientation++) {
      const r =
        orientation >= 5 ? { x: 10, y: 20, width: 100, height: 200 } : rect
      const corners: [number, number][] =
        orientation >= 5
          ? [
              [10, 220],
              [110, 220],
              [110, 20],
              [10, 20],
            ]
          : [TL, TR, BR, BL]
      const [eTL, eTR, eBR, eBL] = corners
      const table: Record<string, [number, number]> = { TL: eTL, TR: eTR, BR: eBR, BL: eBL }
      const names = ['BL', 'BR', 'TL', 'TR']
      const draw = exifDrawOptions(orientation, r)
      const stored: [number, number][] = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ]
      stored.forEach(([u, v], i) => {
        const want = expected[orientation][i]
        const wantNamed =
          want === TL ? table.TL : want === TR ? table.TR : want === BR ? table.BR : table.BL
        expect(mapCorner(draw, u, v), `orientation ${orientation} stored ${names[i]}`).toEqual(
          wantNamed,
        )
      })
    }
  })

  it('swaps display size only for orientations 5-8', () => {
    expect(displaySize(40, 20, 1)).toEqual({ width: 40, height: 20 })
    expect(displaySize(40, 20, 3)).toEqual({ width: 40, height: 20 })
    expect(displaySize(40, 20, 6)).toEqual({ width: 20, height: 40 })
    expect(displaySize(40, 20, 8)).toEqual({ width: 20, height: 40 })
  })
})

describe('buildImagesPdf', () => {
  it('puts an EXIF-6 phone photo upright on a portrait page', async () => {
    const out = await buildImagesPdf([
      { name: 'phone.jpg', bytes: fromB64(JPEG_EXIF6_B64) },
    ])
    expect(out.pageCount).toBe(1)
    expect(out.reoriented).toEqual(['phone.jpg'])
    expect(out.failed).toEqual([])
    const doc = await PDFDocument.load(out.bytes)
    const page = doc.getPage(0)
    expect(page.getWidth()).toBeLessThan(page.getHeight()) // portrait

    // Render and check pixels: stored left (red) must end up on top,
    // stored right (blue) at the bottom for orientation 6.
    const mupdf = await import('mupdf')
    const rendered = mupdf.Document.openDocument(out.bytes, 'application/pdf')
    const pixmap = (rendered.loadPage(0) as import('mupdf').PDFPage).toPixmap(
      mupdf.Matrix.scale(0.5, 0.5),
      mupdf.ColorSpace.DeviceRGB,
      false,
    )
    const pixels = pixmap.getPixels()
    const w = pixmap.getWidth()
    const sample = (fx: number, fy: number) => {
      const x = Math.floor(pixmap.getWidth() * fx)
      const y = Math.floor(pixmap.getHeight() * fy)
      const o = (y * w + x) * 3
      return [pixels[o], pixels[o + 1], pixels[o + 2]]
    }
    const top = sample(0.5, 0.3)
    const bottom = sample(0.5, 0.7)
    expect(top[0]).toBeGreaterThan(150) // red channel dominant on top
    expect(top[2]).toBeLessThan(100)
    expect(bottom[2]).toBeGreaterThan(150) // blue at the bottom
    expect(bottom[0]).toBeLessThan(100)
  })

  it('keeps a plain landscape JPEG on a landscape page, unrotated', async () => {
    const out = await buildImagesPdf([{ name: 'a.jpg', bytes: fromB64(JPEG_B64) }])
    expect(out.reoriented).toEqual([])
    const doc = await PDFDocument.load(out.bytes)
    expect(doc.getPage(0).getWidth()).toBeGreaterThan(doc.getPage(0).getHeight())
  })

  it('names a WebP it cannot embed instead of the cryptic SOI error, and still converts the rest', async () => {
    const out = await buildImagesPdf([
      { name: 'photo.webp', bytes: fromB64(WEBP_B64) },
      { name: 'ok.png', bytes: fromB64(PNG_B64) },
    ])
    expect(out.pageCount).toBe(1)
    expect(out.failed).toHaveLength(1)
    expect(out.failed[0].name).toBe('photo.webp')
    expect(out.failed[0].error).toMatch(/WEBP/)
    expect(out.failed[0].error).not.toMatch(/SOI/)
  })

  it('fails with filenames when nothing converts', async () => {
    await expect(
      buildImagesPdf([{ name: 'junk.bin', bytes: new Uint8Array([1, 2, 3, 4]) }]),
    ).rejects.toThrow(/junk\.bin/)
  })
})

describe('page size / density / transcode guardrails (M13)', () => {
  it('original size uses density metadata, else assumes 96 DPI and says so', async () => {
    const { buildImagesPdf: build, parseImageDensityDpi } = await import('./imagesToPdf')
    const png = fromB64(PNG_B64) // 10x6, no pHYs
    const out = await build([{ name: 'a.png', bytes: png }], { pageSize: 'original' })
    expect(out.assumedDensity).toEqual(['a.png'])
    expect(out.pageSizes[0].width).toBeCloseTo((10 / 96) * 72)
    // JFIF APP0 with 300 DPI inserted after SOI.
    const jpeg = fromB64(JPEG_B64)
    const app0 = [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, 1, 44, 1, 44, 0, 0]
    const withDensity = new Uint8Array([...jpeg.subarray(0, 2), ...app0, ...jpeg.subarray(2)])
    expect(parseImageDensityDpi(withDensity)).toBe(300)
    const sized = await build([{ name: 'b.jpg', bytes: withDensity }], { pageSize: 'original' })
    expect(sized.assumedDensity).toEqual([])
    expect(sized.pageSizes[0].width).toBeCloseTo((40 / 300) * 72)
  })

  it('flags low effective DPI and honours margin/fill page geometry', async () => {
    const { buildImagesPdf: build } = await import('./imagesToPdf')
    const out = await build([{ name: 'small.jpg', bytes: fromB64(JPEG_B64) }], {
      pageSize: 'a4', margin: 36, fit: 'fill',
    })
    expect(out.pageSizes[0]).toEqual({ width: 842, height: 595 }) // landscape A4
    expect(out.lowResolution).toEqual(['small.jpg'])
  })

  it('names CMYK JPEG and animated PNG as needing transcode, batch continues', async () => {
    const { buildImagesPdf: build, jpegComponentCount, isAnimatedPng } = await import('./imagesToPdf')
    // Minimal JPEG header whose SOF0 declares 4 components (CMYK/YCCK).
    const cmyk = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 20, 0, 40, 4, 1, 0x11, 0])
    expect(jpegComponentCount(cmyk)).toBe(4)
    const png = fromB64(PNG_B64)
    const actl = [0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4c, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]
    const animated = new Uint8Array([...png.subarray(0, 33), ...actl, ...png.subarray(33)])
    expect(isAnimatedPng(animated)).toBe(true)
    const out = await build([
      { name: 'cmyk.jpg', bytes: cmyk },
      { name: 'anim.png', bytes: animated },
      { name: 'ok.jpg', bytes: fromB64(JPEG_B64) },
    ])
    expect(out.pageCount).toBe(1)
    expect(out.failed.map((f) => f.name)).toEqual(['cmyk.jpg', 'anim.png'])
    expect(out.failed[0].error).toMatch(/CMYK/)
    expect(out.failed[1].error).toMatch(/animated/)
  })
})
