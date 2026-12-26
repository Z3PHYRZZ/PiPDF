import { describe, expect, it, vi } from 'vitest'
import { PDFDocument } from 'pdf-lib'

// vi.mock is hoisted above static imports, so the factory loads these itself.
vi.mock('@jspawn/qpdf-wasm/qpdf.js', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const actual = await vi.importActual<{ default: (opts?: Record<string, unknown>) => Promise<unknown> }>(
    '@jspawn/qpdf-wasm/qpdf.js',
  )
  const wasmPath = fileURLToPath(new URL('../../node_modules/@jspawn/qpdf-wasm/qpdf.wasm', import.meta.url))
  const wasmBinary = readFileSync(wasmPath)
  return {
    default: (opts: Record<string, unknown> = {}) =>
      actual.default({
        ...opts,
        wasmBinary,
        locateFile: () => wasmPath,
        instantiateWasm: (imports: WebAssembly.Imports, success: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => {
          WebAssembly.instantiate(wasmBinary, imports).then((r) => success(r.instance, r.module))
          return {}
        },
      }),
  }
})

import { decryptPdf, encryptPdf, repairPdfWithQpdf } from './qpdf'

describe('real qpdf wasm through public API', () => {
  it('encrypt/decrypt/wrong-password/already-encrypted/repair', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([200, 200])
    const plain = await doc.save()

    const enc = await encryptPdf(plain, 'secret', '')
    expect(enc.length).toBeGreaterThan(0)
    expect(enc).not.toEqual(plain)

    await expect(decryptPdf(enc, 'wrong')).rejects.toMatchObject({ code: 'wrong-password' })
    await expect(encryptPdf(enc, 'x', 'x')).rejects.toMatchObject({ code: 'already-encrypted' })
    await expect(repairPdfWithQpdf(enc)).rejects.toMatchObject({ code: 'encrypted' })

    const dec = await decryptPdf(enc, 'secret')
    expect((await PDFDocument.load(dec)).getPageCount()).toBe(1)

    const repaired = await repairPdfWithQpdf(plain)
    expect((await PDFDocument.load(repaired)).getPageCount()).toBe(1)
  })
})
