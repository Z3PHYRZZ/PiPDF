import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib'
import { runWorkerTask } from '../workers/pdfWorker'

// Exercises the shipped worker crop task (M19) — previously this file
// re-implemented the transform inline and could pass while the worker
// diverged.
async function makePdf(w = 400, h = 200, rotation = 0): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([w, h])
  page.drawText('Crop me', { x: 20, y: h - 30, size: 14, font })
  if (rotation) page.setRotation(degrees(rotation))
  const bytes = await doc.save()
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

describe('worker crop task', () => {
  it('top-half preview box yields upper-half crop box', async () => {
    const out = (await runWorkerTask({
      type: 'crop',
      file: await makePdf(),
      pages: [1],
      box: { x: 0, y: 0, w: 1, h: 0.5 },
    })) as Uint8Array
    const cb = (await PDFDocument.load(out)).getPage(0).getCropBox()
    expect(cb.y).toBeCloseTo(100, 5)
    expect(cb.height).toBeCloseTo(100, 5)
    expect(cb.width).toBeCloseTo(400, 5)
  })

  it('bottom-half preview box yields lower-half crop box', async () => {
    const out = (await runWorkerTask({
      type: 'crop',
      file: await makePdf(),
      pages: [1],
      box: { x: 0.1, y: 0.5, w: 0.8, h: 0.4 },
    })) as Uint8Array
    const cb = (await PDFDocument.load(out)).getPage(0).getCropBox()
    expect(cb.x).toBeCloseTo(40, 5)
    expect(cb.y).toBeCloseTo(20, 5)
    expect(cb.width).toBeCloseTo(320, 5)
    expect(cb.height).toBeCloseTo(80, 5)
  })

  it('rejects boxes past the page edge and bad pages (L5)', async () => {
    await expect(
      runWorkerTask({ type: 'crop', file: await makePdf(), pages: [1], box: { x: 0.5, y: 0, w: 0.8, h: 0.5 } }),
    ).rejects.toThrow(/past the edge/)
    await expect(
      runWorkerTask({ type: 'crop', file: await makePdf(), pages: [9], box: { x: 0, y: 0, w: 1, h: 1 } }),
    ).rejects.toThrow(/between 1 and 1/)
  })
})
