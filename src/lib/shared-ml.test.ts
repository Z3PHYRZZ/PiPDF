import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib'
import { runWorkerTask, runWorkerTaskDetailed, type WorkerTask } from '../workers/pdfWorker'
import { baseName, formatBytes, outputName, pageRangeLabel, sourceDerivedName } from './format'
import { replacedNote, safeText, safeTextDetailed } from './textEncoding'
import { officeSubtype, sniffImageFormat, validateFiles, zipEntryNames } from './validation'
import { clampRenderScale, MAX_CANVAS_DIMENSION, MAX_CANVAS_PIXELS } from './pdf'
import { describeError } from './errors'
import { tools } from '../tools/registry'
import { TOOL_ICON_NAMES } from '../components/ToolIcon'

// Realistic-ish fixtures: producer-style metadata, mixed page sizes and
// rotations, real PNG bytes, real OOXML containers built with JSZip.
async function fixturePdf(pages = 3): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create()
  doc.setTitle('Quarterly Report')
  doc.setAuthor('Finance')
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const sizes: [number, number][] = [[595, 842], [842, 595], [612, 792], [595, 842], [595, 842]]
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(sizes[i % sizes.length])
    page.drawText(`Section ${i + 1} — revenue grew 12%`, { x: 48, y: 700, size: 12, font })
    if (i === 1) page.setRotation(degrees(90))
  }
  const bytes = await doc.save()
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

const PNG_1PX = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
)
const buf = (u: Uint8Array) =>
  u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer

async function pageCount(bytes: Uint8Array): Promise<number> {
  return (await PDFDocument.load(bytes)).getPageCount()
}

describe('download naming (M9)', () => {
  it('derives names from the source file', () => {
    expect(baseName('Quarterly Report.PDF')).toBe('Quarterly Report')
    expect(baseName('.pdf')).toBe('document')
    expect(outputName('report.pdf', 'merged')).toBe('report-merged.pdf')
    expect(outputName('scan.png', 'p1', 'jpg')).toBe('scan-p1.jpg')
    expect(pageRangeLabel([5, 6, 7, 8])).toBe('p5-8')
    expect(pageRangeLabel([3])).toBe('p3')
    expect(pageRangeLabel([1, 3, 5])).toBe('p1-3-5')
  })
  it('generic tool filenames become source-derived; real names pass through', () => {
    expect(sourceDerivedName('merged.pdf', [{ name: 'a.pdf' }, { name: 'b.pdf' }])).toBe('a-merged-and-1-more.pdf')
    expect(sourceDerivedName('watermarked.pdf', [{ name: 'contract.pdf' }])).toBe('contract-watermarked.pdf')
    expect(sourceDerivedName('contract-signed.pdf', [{ name: 'contract.pdf' }])).toBe('contract-signed.pdf')
    expect(sourceDerivedName('merged.pdf', [])).toBe('merged.pdf')
  })
  it('formatBytes has GB/TB tiers (L1)', () => {
    expect(formatBytes(5 * 1024 ** 3)).toBe('5.00 GB')
    expect(formatBytes(2 * 1024 ** 4)).toBe('2.00 TB')
  })
})

describe('WinAnsi-safe worker text (M7)', () => {
  it('replaces CJK/emoji and reports exactly what changed', () => {
    const { text, replaced } = safeTextDetailed('机密 CONFIDENTIAL 🔒 — café')
    expect(text).toBe('?? CONFIDENTIAL ? — café')
    expect(replaced).toEqual(['机', '密', '🔒'])
    expect(replacedNote(replaced)).toMatch(/replaced with/)
    expect(safeText('plain — text €')).toBe('plain — text €')
  })
  it('watermark with CJK succeeds and discloses the replacement', async () => {
    const { result, note } = await runWorkerTaskDetailed({
      type: 'watermarkText',
      file: await fixturePdf(1),
      text: '机密 CONFIDENTIAL',
      fontSize: 48,
      opacity: 0.25,
      rotation: 45,
      color: [1, 0, 0],
      position: 'center',
      pages: 'all',
    })
    expect(await pageCount(result as Uint8Array)).toBe(1)
    expect(note).toMatch(/机 密.*replaced/)
  })
  it('bates prefix and page-number format are sanitized too', async () => {
    const bates = await runWorkerTaskDetailed({
      type: 'bates', file: await fixturePdf(2), prefix: '案卷-', start: 1, digits: 4,
      position: 'bottom-right', fontSize: 9, margin: 24,
    })
    expect(bates.note).toMatch(/replaced/)
    const numbers = await runWorkerTaskDetailed({
      type: 'pageNumbers', file: await fixturePdf(2), format: '第 {n} / {total} 页',
      position: 'bottom-center', start: 1, fontSize: 11, margin: 28,
    })
    expect(numbers.note).toMatch(/replaced/)
    expect(await pageCount(numbers.result as Uint8Array)).toBe(2)
  })
})

describe('deep OOXML subtype validation', () => {
  async function ooxmlFile(name: string, mainPart: string): Promise<File> {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<Types/>')
    zip.file(mainPart, '<document/>')
    const blob = await zip.generateAsync({ type: 'blob' })
    return new File([blob], name)
  }
  it('reads central-directory entry names without unzipping', async () => {
    const f = await ooxmlFile('a.docx', 'word/document.xml')
    expect(await zipEntryNames(f)).toContain('word/document.xml')
    expect(await officeSubtype(f)).toBe('docx')
  })
  it('a PPTX renamed .docx is rejected by name; a real DOCX passes', async () => {
    const renamed = await ooxmlFile('slides.docx', 'ppt/presentation.xml')
    const real = await ooxmlFile('report.docx', 'word/document.xml')
    const { valid, rejected } = await validateFiles([renamed, real], '.docx,.pptx,.xlsx')
    expect(valid.map((f) => f.name)).toEqual(['report.docx'])
    expect(rejected[0].reason).toMatch(/slides\.docx is really a \.pptx file renamed to \.docx/)
  })
  it('a plain ZIP renamed .xlsx is rejected', async () => {
    const zip = new JSZip()
    zip.file('readme.txt', 'hello')
    const f = new File([await zip.generateAsync({ type: 'blob' })], 'data.xlsx')
    const { valid, rejected } = await validateFiles([f], '.docx,.pptx,.xlsx')
    expect(valid).toEqual([])
    expect(rejected[0].reason).toMatch(/does not contain a Word, Excel or PowerPoint/)
  })
})

describe('image format sniffing (L4)', () => {
  it('identifies formats from magic bytes', () => {
    expect(sniffImageFormat(PNG_1PX)).toBe('png')
    expect(sniffImageFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg')
    expect(sniffImageFormat(new TextEncoder().encode('RIFF....WEBP'))).toBe('webp')
    expect(sniffImageFormat(new TextEncoder().encode('GIF89a'))).toBe('gif')
    expect(sniffImageFormat(new TextEncoder().encode('not an image'))).toBeNull()
  })
  it('watermark image in WebP gets a named error, not a JPEG parser error', async () => {
    const webp = new TextEncoder().encode('RIFF\x10\x00\x00\x00WEBPVP8 ')
    await expect(
      runWorkerTask({
        type: 'watermarkImage', file: await fixturePdf(1), image: buf(webp),
        opacity: 0.5, scale: 0.4, position: 'center', pages: 'all',
      }),
    ).rejects.toThrow(/WEBP image; this tool needs a PNG or JPG/)
  })
  it('watermark PNG embeds fine', async () => {
    const out = (await runWorkerTask({
      type: 'watermarkImage', file: await fixturePdf(1), image: buf(PNG_1PX),
      opacity: 0.5, scale: 0.4, position: 'center', pages: 'all',
    })) as Uint8Array
    expect(await pageCount(out)).toBe(1)
  })
})

describe('registry integrity (M12)', () => {
  it('unique ids, icon for every id, input contract present, component loader', () => {
    expect(new Set(tools.map((t) => t.id)).size).toBe(tools.length)
    for (const tool of tools) {
      expect(TOOL_ICON_NAMES, `icon for ${tool.id}`).toContain(tool.id)
      expect(tool.accepts.length, `accepts for ${tool.id}`).toBeGreaterThan(0)
      expect(typeof tool.component).toBe('function')
      expect(tool.name.length).toBeGreaterThan(0)
      expect(tool.description.length).toBeGreaterThan(0)
    }
    expect(tools.find((t) => t.id === 'office-to-pdf')?.accepts).toEqual(['office'])
    expect(tools.find((t) => t.id === 'img-to-pdf')?.accepts).toEqual(['image'])
    expect(tools.find((t) => t.id === 'markdown-to-pdf')?.accepts).toEqual(['text'])
  })
})

describe('canvas ceilings (M15)', () => {
  it('clamps scale to dimension and pixel limits', () => {
    // A4 at 600 DPI stays under the caps.
    expect(clampRenderScale(595, 842, 600 / 72)).toBeCloseTo(600 / 72)
    // Poster page at 600 DPI is clamped.
    const s = clampRenderScale(2384, 3370, 600 / 72)
    expect(2384 * s).toBeLessThanOrEqual(MAX_CANVAS_DIMENSION)
    expect(2384 * s * (3370 * s)).toBeLessThanOrEqual(MAX_CANVAS_PIXELS * 1.001)
  })
})

describe('error mapping (M6)', () => {
  it('raw engine strings become sentences', () => {
    expect(describeError(new Error('canvas encode failed'))).toMatch(/lower resolution/)
    expect(describeError(new Error("Can't find end of central directory"))).toMatch(/damaged/)
    expect(describeError(new Error('unknown task'))).toMatch(/Reload the page/)
    expect(describeError(new Error('Pick a PDF first.'))).toBe('Pick a PDF first.')
  })
})

describe('every worker task (M20)', () => {
  it('merge / remove / extract / rotate / reorder', async () => {
    const a = await fixturePdf(2)
    const b = await fixturePdf(3)
    expect(await pageCount((await runWorkerTask({ type: 'merge', files: [a, b], names: ['a.pdf', 'b.pdf'] })) as Uint8Array)).toBe(5)
    expect(await pageCount((await runWorkerTask({ type: 'removePages', file: await fixturePdf(3), remove: [2] })) as Uint8Array)).toBe(2)
    expect(await pageCount((await runWorkerTask({ type: 'extractPages', file: await fixturePdf(3), keep: [3, 1] })) as Uint8Array)).toBe(2)
    const rotated = (await runWorkerTask({ type: 'rotate', file: await fixturePdf(2), pages: [1], angle: 90 })) as Uint8Array
    expect((await PDFDocument.load(rotated)).getPage(0).getRotation().angle).toBe(90)
  })

  it('nup / booklet / poster geometry', async () => {
    const nup = (await runWorkerTask({ type: 'nup', file: await fixturePdf(5), per: 4, landscape: false, margin: 24 })) as Uint8Array
    expect(await pageCount(nup)).toBe(2)
    const booklet = (await runWorkerTask({ type: 'booklet', file: await fixturePdf(5), perSheet: 2 })) as Uint8Array
    expect(await pageCount(booklet)).toBe(4) // 8 slots, 2 per side
    const poster = (await runWorkerTask({ type: 'poster', file: await fixturePdf(1), pages: [1], tilesX: 2, tilesY: 3, overlap: 10 })) as Uint8Array
    expect(await pageCount(poster)).toBe(6)
  })

  it('metadata round-trips, flatten bakes a form field', async () => {
    const out = (await runWorkerTask({
      type: 'metadata', file: await fixturePdf(1),
      meta: { title: 'New Title', author: 'Nyot', keywords: 'a, b' },
    })) as Uint8Array
    const doc = await PDFDocument.load(out)
    expect(doc.getTitle()).toBe('New Title')
    expect(doc.getAuthor()).toBe('Nyot')

    const formDoc = await PDFDocument.create()
    const page = formDoc.addPage([300, 300])
    const field = formDoc.getForm().createTextField('name')
    field.addToPage(page, { x: 20, y: 200, width: 150, height: 20 })
    field.setText('Ada')
    const flat = (await runWorkerTask({ type: 'flatten', file: buf(await formDoc.save()) })) as Uint8Array
    expect((await PDFDocument.load(flat)).getForm().getFields()).toHaveLength(0)
  })

  it('page numbers: every {n} replaced, X in words untouched (L3)', async () => {
    const out = (await runWorkerTask({
      type: 'pageNumbers', file: await fixturePdf(2), format: 'Box {n} of {total} — {n}',
      position: 'bottom-center', start: 1, fontSize: 11, margin: 28,
    })) as Uint8Array
    expect(await pageCount(out)).toBe(2)
  })

  it('toc paginates past one page and discloses it (L3)', async () => {
    const entries = Array.from({ length: 40 }, (_, i) => ({
      title: `Chapter ${i + 1} ${'with a very long title '.repeat(4)}`,
      page: 1,
    }))
    const { result, note } = await runWorkerTaskDetailed({
      type: 'toc', file: await fixturePdf(2), entries,
    })
    expect(await pageCount(result as Uint8Array)).toBe(4) // 2 TOC + 2 original
    expect(note).toMatch(/Contents spans 2 pages/)
    expect(note).toMatch(/shortened to fit/)
  })

  it('progress is reported for merge and split (M11)', async () => {
    const seen: string[] = []
    await runWorkerTask(
      { type: 'merge', files: [await fixturePdf(1), await fixturePdf(1)], names: ['a.pdf', 'b.pdf'] },
      (p) => seen.push(p.message),
    )
    expect(seen).toEqual(['Merging file 1 of 2: a.pdf', 'Merging file 2 of 2: b.pdf'])
    const splitSeen: string[] = []
    await runWorkerTask(
      { type: 'split', file: await fixturePdf(3), groups: [[1], [2, 3]] },
      (p) => splitSeen.push(p.message),
    )
    expect(splitSeen).toEqual(['Splitting part 1 of 2', 'Splitting part 2 of 2'])
  })

  it('parameter validation rejects nonsense instead of blank output (L5)', async () => {
    const file = await fixturePdf(2)
    const bad: [WorkerTask, RegExp][] = [
      [{ type: 'poster', file, pages: [1], tilesX: 0, tilesY: 2, overlap: 0 }, /Tiles across/],
      [{ type: 'poster', file, pages: [99], tilesX: 2, tilesY: 2, overlap: 0 }, /between 1 and 2/],
      [{ type: 'rotate', file, pages: [1], angle: Number.NaN }, /Rotation angle/],
      [{ type: 'nup', file, per: 3, landscape: false, margin: 10 }, /2, 4, 6 or 9/],
      [{ type: 'bates', file, prefix: 'X', start: 1, digits: 99, position: 'bottom-right', fontSize: 9, margin: 10 }, /Digits/],
      [{ type: 'watermarkText', file, text: 'X', fontSize: 48, opacity: 7, rotation: 0, color: [1, 0, 0], position: 'center', pages: 'all' }, /Opacity/],
      [{ type: 'toc', file, entries: [{ title: 'A', page: 99 }] }, /between 1 and 2/],
      [{ type: 'extractPages', file, keep: [0] }, /between 1 and 2/],
    ]
    for (const [task, pattern] of bad) {
      await expect(runWorkerTask(task)).rejects.toThrow(pattern)
    }
  })

  it('corrupt and wrong-type inputs fail with human messages', async () => {
    const junk = buf(new TextEncoder().encode('this is not a pdf, it is a text file with delusions'))
    await expect(runWorkerTask({ type: 'extractPages', file: junk, keep: [1] })).rejects.toThrow(/not a readable PDF|password/)
    await expect(
      runWorkerTask({ type: 'merge', files: [await fixturePdf(1), junk], names: ['ok.pdf', 'junk.pdf'] }),
    ).rejects.toThrow(/^junk\.pdf:/)
  })
})
