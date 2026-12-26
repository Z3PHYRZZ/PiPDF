import { describe, expect, it } from 'vitest'
import {
  classifyImageOp,
  encodeImageToPng,
  expandToRgba,
  resolvePdfImage,
  type CanvasLike,
  type PdfImageData,
} from './extractImages'

describe('expandToRgba', () => {
  it('expands RGB 24bpp (the common JPEG case) instead of treating it as RGBA', () => {
    // 2x1: red, green. The old code copied this into an RGBA buffer,
    // shifting channels and leaving the last quarter transparent.
    const rgba = expandToRgba({
      width: 2,
      height: 1,
      kind: 2,
      data: new Uint8ClampedArray([255, 0, 0, 0, 255, 0]),
    })
    expect([...rgba]).toEqual([255, 0, 0, 255, 0, 255, 0, 255])
  })

  it('passes RGBA 32bpp through', () => {
    const rgba = expandToRgba({
      width: 1,
      height: 1,
      kind: 3,
      data: new Uint8ClampedArray([10, 20, 30, 40]),
    })
    expect([...rgba]).toEqual([10, 20, 30, 40])
  })

  it('unpacks grayscale 1bpp, MSB first, rows byte-aligned', () => {
    // 10x2: row 0 = 10101010 11......, row 1 = all zero.
    const rgba = expandToRgba({
      width: 10,
      height: 2,
      kind: 1,
      data: new Uint8ClampedArray([0b10101010, 0b11000000, 0, 0]),
    })
    const row0 = Array.from({ length: 10 }, (_, x) => rgba[x * 4])
    expect(row0).toEqual([255, 0, 255, 0, 255, 0, 255, 0, 255, 255])
    const row1 = Array.from({ length: 10 }, (_, x) => rgba[(10 + x) * 4])
    expect(row1).toEqual(new Array(10).fill(0))
    expect(rgba[3]).toBe(255)
  })

  it('flips 1bpp for image masks (inverseDecode)', () => {
    const rgba = expandToRgba({
      width: 2,
      height: 1,
      kind: 1,
      inverseDecode: true,
      data: new Uint8ClampedArray([0b10000000]),
    })
    expect([rgba[0], rgba[4]]).toEqual([0, 255])
  })

  it('infers kind from buffer length when pdf.js omits it', () => {
    const rgba = expandToRgba({
      width: 1,
      height: 1,
      data: new Uint8ClampedArray([1, 2, 3]),
    })
    expect([...rgba]).toEqual([1, 2, 3, 255])
  })

  it('throws on truncated data instead of producing garbage', () => {
    expect(() =>
      expandToRgba({ width: 4, height: 4, kind: 2, data: new Uint8ClampedArray(3) }),
    ).toThrow(/truncated/)
  })
})

describe('resolvePdfImage', () => {
  // Mimics pdf.js PDFObjects: get(id) without callback throws while
  // unresolved; with callback it fires when the object resolves.
  function fakePool(resolved: Record<string, PdfImageData>, delayMs = 0) {
    const waiters = new Map<string, ((obj: PdfImageData) => void)[]>()
    return {
      get(id: string, callback?: (obj: PdfImageData) => void) {
        if (!callback) {
          if (!(id in resolved)) {
            throw new Error(`Requesting object that isn't resolved yet ${id}.`)
          }
          return resolved[id]
        }
        const fire = () => callback(resolved[id])
        if (delayMs) setTimeout(fire, delayMs)
        else if (id in resolved) fire()
        else waiters.set(id, [...(waiters.get(id) ?? []), callback])
        return null
      },
      has: (id: string) => id in resolved,
    }
  }

  it('resolves a page-local image via the callback form', async () => {
    const img = { width: 2, height: 2 }
    const page = { objs: fakePool({ img_p0_1: img }), commonObjs: fakePool({}) }
    await expect(resolvePdfImage(page, 'img_p0_1')).resolves.toBe(img)
  })

  it('resolves a shared (g_) image from commonObjs, not objs', async () => {
    const img = { width: 2, height: 2 }
    const page = { objs: fakePool({}), commonObjs: fakePool({ g_d0_img_p1_1: img }) }
    await expect(resolvePdfImage(page, 'g_d0_img_p1_1')).resolves.toBe(img)
  })

  it('waits for an image that is still decoding', async () => {
    const img = { width: 2, height: 2 }
    const page = { objs: fakePool({ img_p0_2: img }, 20), commonObjs: fakePool({}) }
    await expect(resolvePdfImage(page, 'img_p0_2', 1000)).resolves.toBe(img)
  })

  it('times out instead of hanging on an image that never resolves', async () => {
    const page = { objs: fakePool({}), commonObjs: fakePool({}) }
    await expect(resolvePdfImage(page, 'img_missing', 30)).rejects.toThrow(/did not decode/)
  })
})

describe('classifyImageOp', () => {
  it('classifies named, inline, mask and unsupported image ops', () => {
    expect(classifyImageOp(85, ['img_p0_1'])).toEqual({ kind: 'named', name: 'img_p0_1' })
    expect(classifyImageOp(88, ['g_d0_img_p1_1'])).toEqual({
      kind: 'named',
      name: 'g_d0_img_p1_1',
    })
    const inline = { width: 4, height: 4 }
    expect(classifyImageOp(86, [inline])).toEqual({ kind: 'inline', image: inline })
    expect(classifyImageOp(83, [inline])).toEqual({ kind: 'inline', image: inline })
    expect(classifyImageOp(84, [[]])).toEqual({ kind: 'unsupported' })
    expect(classifyImageOp(87, [[]])).toEqual({ kind: 'unsupported' })
    expect(classifyImageOp(89, ['x'])).toEqual({ kind: 'unsupported' })
    expect(classifyImageOp(85, [42])).toEqual({ kind: 'unsupported' })
    expect(classifyImageOp(44, [])).toBeNull() // e.g. showText: not an image
  })
})

describe('encodeImageToPng', () => {
  function fakeCanvas() {
    const calls: { drawn?: unknown; put?: unknown } = {}
    const canvas: CanvasLike = {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: (source) => {
          calls.drawn = source
        },
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (imageData) => {
          calls.put = imageData
        },
      }),
      convertToBlob: async ({ type } = { type: 'image/png' }) =>
        new Blob(['png'], { type }),
    }
    return { canvas, calls }
  }

  it('draws an ImageBitmap onto a canvas (bitmaps cannot encode themselves)', async () => {
    const { canvas, calls } = fakeCanvas()
    const bitmap = { width: 200, height: 100 } as ImageBitmap
    const blob = await encodeImageToPng(
      { width: 200, height: 100, bitmap, data: null },
      () => canvas,
    )
    expect(calls.drawn).toBe(bitmap)
    expect(canvas.width).toBe(200)
    expect(canvas.height).toBe(100)
    expect(blob.type).toBe('image/png')
  })

  it('expands raw RGB data before putImageData', async () => {
    const { canvas, calls } = fakeCanvas()
    await encodeImageToPng(
      { width: 1, height: 1, kind: 2, data: new Uint8ClampedArray([9, 8, 7]) },
      () => canvas,
    )
    const put = calls.put as { data: Uint8ClampedArray }
    expect([...put.data]).toEqual([9, 8, 7, 255])
  })
})

describe('imageFingerprint', () => {
  it('is stable for identical bytes and differs for different bytes', async () => {
    const { imageFingerprint } = await import('./extractImages')
    expect(imageFingerprint(new Uint8Array([1, 2, 3]))).toBe(
      imageFingerprint(new Uint8Array([1, 2, 3])),
    )
    expect(imageFingerprint(new Uint8Array([1, 2, 3]))).not.toBe(
      imageFingerprint(new Uint8Array([1, 2, 4])),
    )
    expect(imageFingerprint(new Uint8Array([1, 2, 3]))).not.toBe(
      imageFingerprint(new Uint8Array([1, 2, 3, 0])),
    )
  })
})

describe('classifyImageOp groups (M4)', () => {
  it('extracts grouped masks, repeated masks and inline atlases', async () => {
    const { classifyImageOp: classify } = await import('./extractImages')
    const mask = { width: 8, height: 8, data: new Uint8Array(8) }
    const group = classify(84, [[mask, mask]])
    expect(group?.kind).toBe('group')
    if (group?.kind === 'group') expect(group.images).toHaveLength(2)
    expect(classify(89, [mask, 1, 0, 0, 1, new Float32Array(4)])?.kind).toBe('inline')
    const atlas = { width: 100, height: 50, kind: 3, data: new Uint8ClampedArray(100 * 50 * 4) }
    const inlineGroup = classify(87, [atlas, [{ x: 1, y: 1, w: 10, h: 5 }, { x: 13, y: 1, w: 8, h: 5 }]])
    expect(inlineGroup?.kind).toBe('group')
    if (inlineGroup?.kind === 'group') {
      expect(inlineGroup.images.map((i) => [i.width, i.height])).toEqual([[10, 5], [8, 5]])
      expect(inlineGroup.images[0].crop).toEqual({ x: 1, y: 1 })
    }
    expect(classify(90, [])).toEqual({ kind: 'unsupported', reason: 'solid-colour mask' })
  })

  it('crops atlas images and encodes JPEG on white', async () => {
    const { encodeImage } = await import('./extractImages')
    const atlasData = new Uint8ClampedArray(4 * 2 * 4)
    for (let i = 0; i < atlasData.length; i += 4) {
      atlasData[i] = 200; atlasData[i + 3] = 255
    }
    const calls: unknown[] = []
    const makeCanvas = (): CanvasLike => ({
      width: 0, height: 0,
      getContext: () => ({
        drawImage: (...args: unknown[]) => { calls.push(args) },
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (img) => { calls.push(img) },
        fillStyle: '',
        fillRect: (...args: number[]) => { calls.push(['fill', ...args]) },
      }),
      convertToBlob: async ({ type } = { type: 'image/png' }) => new Blob(['x'], { type }),
    })
    const blob = await encodeImage(
      { width: 2, height: 1, crop: { x: 1, y: 0 }, atlas: { width: 4, height: 2, kind: 3, data: atlasData } },
      'jpeg',
      makeCanvas,
    )
    expect(blob.type).toBe('image/jpeg')
    expect(calls[0]).toEqual(['fill', 0, 0, 2, 1])
  })
})

describe('extractRawJpegImages (M5)', () => {
  it('returns embedded JPEG bytes untouched, skips PNG/SMask images', async () => {
    const { PDFDocument } = await import('pdf-lib')
    const { extractRawJpegImages } = await import('./extractImages')
    // 40x20 JPEG (PIL) and 10x6 PNG fixtures.
    const jpeg = new Uint8Array(Buffer.from(
      '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAUACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD50ooor8MP9Uzgfir/AMwv/tv/AOyVwFd/8Vf+YX/23/8AZK4Cv9VPo3f8mwyz/uN/6kVT/Nfx+/5OJmP/AHB/9MUgooor9yPxw99ooor/AA5P9izgfir/AMwv/tv/AOyVwFFFf6qfRu/5Nhln/cb/ANSKp/mv4/f8nEzH/uD/AOmKQUUUV+5H44f/2Q==',
      'base64',
    ))
    const png = new Uint8Array(Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAGCAYAAAD68A/GAAAAFklEQVR4nGNkOMHQwEAEYCJG0VBRCAA+aQFUyb17ewAAAABJRU5ErkJggg==',
      'base64',
    ))
    const doc = await PDFDocument.create()
    const page = doc.addPage([300, 300])
    page.drawImage(await doc.embedJpg(jpeg), { x: 0, y: 0, width: 40, height: 20 })
    page.drawImage(await doc.embedPng(png), { x: 0, y: 50, width: 10, height: 6 })
    const raw = await extractRawJpegImages(await doc.save())
    expect(raw).toHaveLength(1)
    expect(raw[0]).toMatchObject({ page: 1, width: 40, height: 20 })
    expect(raw[0].bytes).toEqual(jpeg)
  })
})
