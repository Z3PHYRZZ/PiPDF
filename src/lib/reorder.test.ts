import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { runWorkerTask } from '../workers/pdfWorker'

// Exercises the shipped worker reorder task (M19) with distinct page sizes
// so the resulting order is observable, not just the page count.
async function makePdf(widths: number[]): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  widths.forEach((w, i) => {
    const page = doc.addPage([w, 100])
    page.drawText(`Page ${i + 1}`, { x: 10, y: 50, size: 12, font })
  })
  const bytes = await doc.save()
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

describe('worker reorder task', () => {
  it('reverses 5 pages and drops none', async () => {
    const out = (await runWorkerTask({
      type: 'reorderPages',
      file: await makePdf([100, 200, 300, 400, 500]),
      order: [5, 4, 3, 2, 1],
    })) as Uint8Array
    const doc = await PDFDocument.load(out)
    expect(doc.getPageCount()).toBe(5)
    expect(doc.getPages().map((p) => p.getWidth())).toEqual([500, 400, 300, 200, 100])
  })

  it('rejects out-of-range pages instead of producing nonsense (L5)', async () => {
    await expect(
      runWorkerTask({ type: 'reorderPages', file: await makePdf([100, 200]), order: [1, 7] }),
    ).rejects.toThrow(/between 1 and 2/)
  })
})
