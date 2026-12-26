import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { describeError, ENCRYPTED_PDF_MESSAGE, looksEncryptedPdf } from './errors'
import { classifyFile, validateFiles, MAX_FILE_BYTES } from './validation'
import { routeHomeFiles, stashPendingFiles, takePendingFiles } from './pendingFiles'
import { failureNote, runBatch } from './batch'
import { dedupeZipNames, zipEntries } from './zip'
import { classifyQpdfFailure, runQpdfWith, type QpdfModule } from './qpdf'
import { loadSourcePdf, runWorkerTask, saveChecked } from '../workers/pdfWorker'
import { lazyToolComponent } from '../pages/ToolPage'
import { tools } from '../tools/registry'

// AES-256 user-password PDF generated with the repo's qpdf-wasm (audit fixture).
const ENCRYPTED_B64 = `JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5z
aW9uTGV2ZWwgOCA+PiA+PiAvUGFnZXMgMyAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL09i
alN0bSAvTGVuZ3RoIDM2OCAvRmlsdGVyIC9GbGF0ZURlY29kZSAvTiA0IC9GaXJzdCAyMSA+PgpzdHJlYW0Ky4lQ8H8ab6rm+cA1
nSyfw6wSeJv8Hn3cPQ+wzTitWhsx4kGEanml3wsZMtufv07sNXvIJWQeZwXRSGw7zCAQkMgMjL9PdIlEDF1MY59/sOHQCHWWYvKd
ioZpI9S0SFJz8aN8/gkJPfOHMKiZ8WBpRDzIhJjUm4Qg0fY2a4waSztkVU43syZ4STkEH8aIgTP6QC0kJQYod7xZW3c+ceNxS/Q2
ic9nqUQGj8GiqwxbNh65q2tR3MDNXN8WIdK0Rl3zZ66/FZ4wTCmisYhal1OTMOy0JePiUP7/khh13r0lKN6ARsjgOj5hzjxrHeNE
oBgxL4D18ZSPZDRn8AlG2+OE6k9yJiyVs0x7i24ADPVQbzuPFJz6gUa+rnAJKcXOGWS8Nem6LmkWlRs6NhtxnYyuuSCpTeH9Rh/R
d1BtE19hMIpfth3/lmjbzI/i+ZqFpeuF0atFBJnIScduTBrm+STvucmOcsJYxaVzrcfU3YN5kgFlbmRzdHJlYW0KZW5kb2JqCjcg
MCBvYmoKPDwgL0ZpbHRlciAvRmxhdGVEZWNvZGUgL0xlbmd0aCAxMjggPj4Kc3RyZWFtCkcUdqWvDWBQRj2w9NHVVjMzK3QJghXV
mhduzHjXuwi4IFha/5f+IsbnHPI7oFJQBkf30ubXf2r7HSLbq4p2sYt6jfn+1rnn7s3P5JibuVHuajwTAkiWjPsYyaohjRt7BeBr
IsFJZ9B5QcUkexMDFBtY4WwQQmKgHmQI6Zma0C3cZW5kc3RyZWFtCmVuZG9iago4IDAgb2JqCjw8IC9DRiA8PCAvU3RkQ0YgPDwg
L0F1dGhFdmVudCAvRG9jT3BlbiAvQ0ZNIC9BRVNWMyAvTGVuZ3RoIDMyID4+ID4+IC9GaWx0ZXIgL1N0YW5kYXJkIC9MZW5ndGgg
MjU2IC9PIDxlNDdiMDNmNzIzMDhlODc0MzViZmYyNTgzMDljNzAzNDJlMWY2ZDIzZDI4ZmZjYWNjYjgxOWRlNDZiMzE1MjAyZmIy
OGUwN2M1YWNjNjFkNjczYjYxODM2MzI3OWQyZjM+IC9PRSA8ZmIzZjRhMDMzZjlhODNkNzQwMmI2NzhjZTU2MDdmNTA3MjIyOTFi
YjNlMTlmZjJmNTM5YmE2MGMxOGQyYTBjYT4gL1AgLTQgL1Blcm1zIDxjOGQ3MzdmNjY3NmY0NzRhNDlhMDEyYzM2ZDc0OTMwOD4g
L1IgNiAvU3RtRiAvU3RkQ0YgL1N0ckYgL1N0ZENGIC9VIDxiYWUwZjlhMzU1MmYwMWJhNjIxYTA2YTRhYWIxMGJmZTYxMWRhNjBk
ZDdhMDRiNWJmYjYxMDcwOTI0YjE1MzUwMDk2MmE4NjczZTU4NzM2MDgxNTRlMjM0MWI0MThlMzg+IC9VRSA8Y2ZkMzViMTdhNmRj
ODU5NWM4YTYzODg1NDM3ZTFiNjVhYmUzYjkxNDVjNTFkYmMxNzBiZDE1NzM1ZjI1MWRmYz4gL1YgNSA+PgplbmRvYmoKOSAwIG9i
ago8PCAvVHlwZSAvWFJlZiAvTGVuZ3RoIDQyIC9GaWx0ZXIgL0ZsYXRlRGVjb2RlIC9EZWNvZGVQYXJtcyA8PCAvQ29sdW1ucyA0
IC9QcmVkaWN0b3IgMTIgPj4gL1cgWyAxIDIgMSBdIC9JbmZvIDQgMCBSIC9Sb290IDEgMCBSIC9TaXplIDEwIC9JRCBbPDk0NWIz
ZGVlN2M4ZGY2MDk5OTVkNmI4Yzc4ZjgxOWEyPjw5NDViM2RlZTdjOGRmNjA5OTk1ZDZiOGM3OGY4MTlhMj5dIC9FbmNyeXB0IDgg
MCBSID4+CnN0cmVhbQp4nGNiAAImRgZ+BiYGhmIQqwHEYmBEIv4zhfxlYmA8DpRgUmYAAEiaBFsKZW5kc3RyZWFtCmVuZG9iagpz
dGFydHhyZWYKMTM0NAolJUVPRgo=`
const encryptedBytes = () => Uint8Array.from(atob(ENCRYPTED_B64.replace(/\s/g, '')), (c) => c.charCodeAt(0))

async function plainPdf(pages = 2): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) doc.addPage([200, 200])
  return doc.save()
}
const buf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
const pdfFile = async (name: string) => new File([buf(await plainPdf())], name, { type: 'application/pdf' })

describe('encrypted PDFs (H2)', () => {
  it('worker load routes to Unlock instead of the cryptic PDFDict error', async () => {
    await expect(loadSourcePdf(encryptedBytes())).rejects.toThrow(/password-protected.*Unlock/)
    await expect(
      runWorkerTask({ type: 'extractPages', file: buf(encryptedBytes()), keep: [1] }),
    ).rejects.toThrow(/Unlock/)
  })
  it('trailer scan detects encryption; plain PDFs are not flagged', async () => {
    expect(looksEncryptedPdf(encryptedBytes())).toBe(true)
    expect(looksEncryptedPdf(await plainPdf())).toBe(false)
  })
  it('describeError maps raw engine strings', () => {
    expect(describeError(new Error('Expected instance of PDFDict, but got instance of undefined'))).toBe(ENCRYPTED_PDF_MESSAGE)
    expect(describeError(new Error('PasswordException: No password given'))).toBe(ENCRYPTED_PDF_MESSAGE)
    expect(describeError(new Error('Failed to parse PDF document (line:0 col:408): No PDF header found'))).toMatch(/not a readable PDF/)
    expect(describeError(new Error('FS error'))).toMatch(/Repair or Unlock/)
    expect(describeError(new Error('report.pdf: invalid password'))).toMatch(/^report\.pdf: This PDF is password-protected/)
    expect(describeError(new Error('Pick at least 2 PDFs to merge.'))).toBe('Pick at least 2 PDFs to merge.')
  })
})

describe('file validation (H6)', () => {
  it('classifies SCAN.PDF with empty MIME as pdf', () => {
    expect(classifyFile({ name: 'SCAN.PDF', type: '' })).toBe('pdf')
    expect(classifyFile({ name: 'old.doc', type: '' })).toBe('legacy-office')
  })
  it('rejects renamed, empty and wrong-type files by name; valid siblings pass', async () => {
    const good = await pdfFile('good.pdf')
    const renamed = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])], 'fake.pdf')
    const empty = new File([], 'empty.pdf')
    const docx = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9])], 'a.docx')
    const { valid, rejected } = await validateFiles([renamed, good, empty, docx], 'application/pdf')
    expect(valid.map((f) => f.name)).toEqual(['good.pdf'])
    expect(rejected.map((r) => r.file.name)).toEqual(['fake.pdf', 'empty.pdf', 'a.docx'])
    expect(rejected[0].reason).toMatch(/fake\.pdf.*Office/)
    expect(rejected[1].reason).toMatch(/empty/)
  })
  it('rejects oversize files and legacy office with guidance', async () => {
    const big = new File([new Uint8Array(8)], 'big.pdf')
    Object.defineProperty(big, 'size', { value: MAX_FILE_BYTES + 1 })
    const legacy = new File([new Uint8Array([0xd0, 0xcf])], 'old.doc')
    const { valid, rejected } = await validateFiles([big], 'application/pdf')
    expect(valid).toEqual([])
    expect(rejected[0].reason).toMatch(/in-browser limit/)
    const r2 = await validateFiles([legacy], 'application/pdf,image/*,.docx,.pptx,.xlsx')
    expect(r2.rejected[0].reason).toMatch(/legacy Office.*\.docx/)
  })
  it('image subtype accept is honoured', async () => {
    const gif = new File([new TextEncoder().encode('GIF89a....')], 'a.gif', { type: 'image/gif' })
    const { rejected } = await validateFiles([gif], 'image/png,image/jpeg,image/webp')
    expect(rejected[0].reason).toMatch(/\.gif image; this tool accepts/)
  })
})

describe('home routing + pending handoff (H5)', () => {
  const f = (name: string, type = '') => new File(['x'], name, { type })
  it('routes homogeneous batches, case-insensitively', () => {
    expect(routeHomeFiles([f('SCAN.PDF')])).toMatchObject({ kind: 'tool', toolId: 'split' })
    expect(routeHomeFiles([f('a.pdf'), f('b.PDF')])).toMatchObject({ kind: 'tool', toolId: 'merge' })
    expect(routeHomeFiles([f('a.docx')])).toMatchObject({ kind: 'tool', toolId: 'office-to-pdf' })
    expect(routeHomeFiles([f('a.png')])).toMatchObject({ kind: 'tool', toolId: 'img-to-pdf' })
  })
  it('mixed batches ask instead of guessing; legacy is unsupported', () => {
    const mixed = routeHomeFiles([f('a.pdf'), f('b.docx')])
    expect(mixed.kind).toBe('choice')
    if (mixed.kind === 'choice') expect(mixed.groups.map((g) => g.toolId).sort()).toEqual(['office-to-pdf', 'split'])
    expect(routeHomeFiles([f('a.doc')]).kind).toBe('unsupported')
  })
  it('pending files are consumed once, only by their tool', () => {
    const files = [f('a.pdf')]
    stashPendingFiles('split', files)
    expect(takePendingFiles('merge')).toBeNull()
    expect(takePendingFiles('split')).toEqual(files)
    expect(takePendingFiles('split')).toBeNull()
  })
})

describe('batch partial success (H7)', () => {
  it('keeps successes and names failures', async () => {
    const { successes, failures } = await runBatch(
      ['a', 'bad', 'c'],
      (x) => `${x}.docx`,
      async (x) => {
        if (x === 'bad') throw new Error('corrupt zip')
        return x.toUpperCase()
      },
    )
    expect(successes.map((s) => s.value)).toEqual(['A', 'C'])
    expect(failures).toEqual([{ item: 'bad', name: 'bad.docx', reason: 'corrupt zip' }])
    expect(failureNote(failures)).toMatch(/1 file failed.*bad\.docx \(corrupt zip\)/)
  })
  it('merge names the failing file', async () => {
    const good = buf(await plainPdf())
    const bad = buf(new TextEncoder().encode('not a pdf at all, really not'))
    await expect(
      runWorkerTask({ type: 'merge', files: [good, bad], names: ['good.pdf', 'broken.pdf'] }),
    ).rejects.toThrow(/^broken\.pdf:/)
    await expect(
      runWorkerTask({ type: 'merge', files: [good, buf(encryptedBytes())], names: ['good.pdf', 'bank.pdf'] }),
    ).rejects.toThrow(/^bank\.pdf: This PDF is password-protected/)
  })
})

describe('qpdf failure classification (H4)', () => {
  it('wrong password, already-encrypted, not-a-pdf, repair-encrypted', async () => {
    const enc = encryptedBytes()
    const plain = await plainPdf()
    expect(classifyQpdfFailure('decrypt', enc, 'x.pdf: invalid password').code).toBe('wrong-password')
    expect(classifyQpdfFailure('decrypt', enc, '').message).toMatch(/Wrong password/)
    expect(classifyQpdfFailure('encrypt', enc, '').code).toBe('already-encrypted')
    expect(classifyQpdfFailure('encrypt', new TextEncoder().encode('hello'), '').code).toBe('not-a-pdf')
    expect(classifyQpdfFailure('repair', enc, '').message).toMatch(/Unlock/)
    expect(classifyQpdfFailure('decrypt', plain, '').message).toMatch(/does not appear to be password-protected/)
  })
  it('rc=2 never falls through to a bare FS error; rc=3 with output passes', async () => {
    const plain = await plainPdf()
    const fake = (rc: number, out?: Uint8Array): QpdfModule => ({
      FS: {
        writeFile: () => {},
        readFile: () => {
          if (!out) throw new Error('FS error')
          return out
        },
        unlink: () => {},
      },
      callMain: () => rc,
    })
    expect(() =>
      runQpdfWith(fake(2), 'decrypt', ['--decrypt', '%IN%', '%OUT%'], encryptedBytes(), '/out.pdf', () => 'invalid password'),
    ).toThrow(/Wrong password/)
    const ok = runQpdfWith(fake(3, plain), 'repair', ['%IN%', '%OUT%'], plain, '/out.pdf', () => 'warning')
    expect(ok.length).toBe(plain.length)
    // Encrypt that did not actually encrypt is not offered for download.
    expect(() =>
      runQpdfWith(fake(0, plain), 'encrypt', ['%IN%', '%OUT%'], plain, '/out.pdf', () => ''),
    ).toThrow(/did not take effect/)
  })
})

describe('zip without auto-download (H10) + empty guards (H11)', () => {
  it('dedupes names, sanitizes paths, rejects empty', async () => {
    expect(dedupeZipNames([
      { name: 'report.pdf', data: 'a' },
      { name: 'REPORT.pdf', data: 'b' },
      { name: '../evil.pdf', data: 'c' },
    ]).map((e) => e.name)).toEqual(['report.pdf', 'REPORT (2).pdf', 'evil.pdf'])
    await expect(zipEntries([])).rejects.toThrow(/Nothing to put in the ZIP/)
    await expect(zipEntries([{ name: 'a.pdf', data: new Uint8Array() }])).rejects.toThrow(/came out empty/)
    const blob = await zipEntries([
      { name: 'a.pdf', data: 'one' },
      { name: 'a.pdf', data: 'two' },
    ])
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    expect(Object.keys(zip.files).sort()).toEqual(['a (2).pdf', 'a.pdf'])
  })
  it('worker rejects empty selections; multi-group split returns every part', async () => {
    const file = buf(await plainPdf(3))
    await expect(runWorkerTask({ type: 'merge', files: [] })).rejects.toThrow(/at least one PDF/)
    await expect(runWorkerTask({ type: 'extractPages', file, keep: [] })).rejects.toThrow(/No pages/)
    await expect(runWorkerTask({ type: 'split', file, groups: [] })).rejects.toThrow(/No pages/)
    await expect(runWorkerTask({ type: 'removePages', file, remove: [1, 2, 3] })).rejects.toThrow(/every page/)
    // One call, file parsed once, all parts returned (M3) — nothing discarded.
    const parts = (await runWorkerTask({ type: 'split', file, groups: [[1], [2, 3]] })) as Uint8Array[]
    expect(parts).toHaveLength(2)
    expect((await PDFDocument.load(parts[0])).getPageCount()).toBe(1)
    expect((await PDFDocument.load(parts[1])).getPageCount()).toBe(2)
  })
  it('saveChecked rejects a zero-page document instead of a blank success', async () => {
    await expect(saveChecked(await PDFDocument.create())).rejects.toThrow(/no pages/)
  })
})

describe('lazy tool components + registry (H9)', () => {
  it('same component identity across calls; ids unique', () => {
    const tool = tools[0]
    expect(lazyToolComponent(tool)).toBe(lazyToolComponent(tool))
    expect(new Set(tools.map((t) => t.id)).size).toBe(tools.length)
  })
})
