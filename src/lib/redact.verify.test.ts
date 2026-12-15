import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { redactPdf } from './redact'

async function fixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const p1 = doc.addPage([595, 842])
  p1.drawText('Customer: AHMAD BIN ALI', { x: 60, y: 760, size: 12, font, color: rgb(0, 0, 0) })
  p1.drawText('IC: 900101-14-5567', { x: 60, y: 730, size: 12, font })
  p1.drawText('Amount: RM 1200.00', { x: 60, y: 700, size: 12, font })
  const p2 = doc.addPage([595, 842])
  p2.drawText('Page two keeps this line.', { x: 60, y: 760, size: 12, font })
  return new Uint8Array(await doc.save())
}

describe('redactPdf', () => {
  it('removes the target text and keeps everything else', async () => {
    const input = await fixture()
    const report = await redactPdf(input, { patterns: ['900101-14-5567'], blackBoxes: false })

    expect(report.remaining).toEqual([])
    expect(report.found['900101-14-5567']).toBeGreaterThan(0)
    expect(report.pagesTouched).toBe(1)

    const mupdf = await import('mupdf')
    const check = mupdf.Document.openDocument(new Uint8Array(report.bytes), 'application/pdf')
    let text = ''
    for (let i = 0; i < check.countPages(); i++) {
      const page = check.loadPage(i) as import('mupdf').PDFPage
      text += page.toStructuredText('preserve-whitespace').asText()
    }
    // The redacted value is gone...
    expect(text).not.toContain('900101')
    // ...but the untouched content survived: this is the bug that made a
    // whole page disappear in an earlier attempt.
    expect(text).toContain('AHMAD')
    expect(text).toContain('1200')
    expect(text).toContain('Page two')
  })

  it('redacts case-insensitively for literal terms', async () => {
    const input = await fixture()
    const report = await redactPdf(input, { patterns: ['ahmad bin ali'], blackBoxes: false })
    expect(report.remaining).toEqual([])
    const mupdf = await import('mupdf')
    const check = mupdf.Document.openDocument(new Uint8Array(report.bytes), 'application/pdf')
    const text = (check.loadPage(0) as import('mupdf').PDFPage)
      .toStructuredText('preserve-whitespace')
      .asText()
    expect(text.toLowerCase()).not.toContain('ahmad')
  })

  it('supports /regex/flags patterns', async () => {
    const input = await fixture()
    const report = await redactPdf(input, { patterns: ['/\\d{6}-\\d{2}-\\d{4}/g'], blackBoxes: false })
    expect(report.remaining).toEqual([])
    const mupdf = await import('mupdf')
    const check = mupdf.Document.openDocument(new Uint8Array(report.bytes), 'application/pdf')
    const text = (check.loadPage(0) as import('mupdf').PDFPage)
      .toStructuredText('preserve-whitespace')
      .asText()
    expect(text).not.toContain('900101')
  })

  it('refuses to return a file when a term cannot be found', async () => {
    const input = await fixture()
    await expect(
      redactPdf(input, { patterns: ['NOT-IN-THIS-DOCUMENT'], blackBoxes: false }),
    ).rejects.toThrow(/None of those terms/)
  })
})
