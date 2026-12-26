import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PDFDocument } from 'pdf-lib'
import { runQpdfWith } from './qpdf'
// @ts-ignore no types
import qpdfFactory from '@jspawn/qpdf-wasm/qpdf.mjs'

describe('real qpdf wasm through runQpdfWith', () => {
  it('encrypt/decrypt/wrong-password/already-encrypted', async () => {
    const wasmPath = fileURLToPath(new URL('../../node_modules/@jspawn/qpdf-wasm/qpdf.wasm', import.meta.url))
    const wasmBinary = readFileSync(wasmPath)
    let stderr: string[] = []
    const q = await qpdfFactory({
      noInitialRun: true, wasmBinary, print: () => {}, printErr: (s: string) => stderr.push(s),
      locateFile: () => wasmPath,
      instantiateWasm: (imports: any, success: any) => {
        WebAssembly.instantiate(wasmBinary, imports).then((r) => success(r.instance, r.module))
        return {}
      },
    })
    const doc = await PDFDocument.create(); doc.addPage([200, 200])
    const plain = await doc.save()
    const run = (op: any, args: string[], input: Uint8Array) => {
      stderr = []
      return runQpdfWith(q as any, op, args, input, `/out-${Math.random()}.pdf`, () => stderr.join('\n'))
    }
    const enc = run('encrypt', ['--encrypt', 'secret', 'secret', '256', '--', '%IN%', '%OUT%'], plain)
    expect(enc.length).toBeGreaterThan(0)
    expect(() => run('decrypt', ['--decrypt', '--password=wrong', '--', '%IN%', '%OUT%'], enc)).toThrow(/Wrong password/)
    expect(() => run('encrypt', ['--encrypt', 'x', 'x', '256', '--', '%IN%', '%OUT%'], enc)).toThrow(/already password-protected/)
    const dec = run('decrypt', ['--decrypt', '--password=secret', '--', '%IN%', '%OUT%'], enc)
    expect((await PDFDocument.load(dec)).getPageCount()).toBe(1)
    expect(() => run('repair', ['--', '%IN%', '%OUT%'], enc)).toThrow(/Unlock/)
  })
})
