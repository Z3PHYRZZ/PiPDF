import qpdfFactory from '@jspawn/qpdf-wasm/qpdf.mjs'
import wasmUrl from '@jspawn/qpdf-wasm/qpdf.wasm?url'

type QpdfFS = {
  writeFile: (path: string, data: Uint8Array) => void
  readFile: (path: string) => Uint8Array
  unlink?: (path: string) => void
}

type QpdfModule = {
  FS: QpdfFS
  callMain: (args: string[]) => void
}

let modulePromise: Promise<QpdfModule> | null = null

function loadQpdf(): Promise<QpdfModule> {
  if (!modulePromise) {
    modulePromise = (qpdfFactory as any)({
      locateFile: () => wasmUrl,
      noInitialRun: true,
      print: () => {},
      printErr: () => {},
    }) as Promise<QpdfModule>
  }
  return modulePromise
}

function tmpPath(ext: string): string {
  return `/pipdf-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`
}

async function runQpdf(args: string[], input: Uint8Array, outPath: string): Promise<Uint8Array> {
  const qpdf = await loadQpdf()
  const inPath = tmpPath('pdf')
  try {
    qpdf.FS.writeFile(inPath, input)
    const full = args.map((a) => (a === '%IN%' ? inPath : a === '%OUT%' ? outPath : a))
    qpdf.callMain(full)
    const out = qpdf.FS.readFile(outPath)
    if (!out || !out.length) throw new Error('qpdf produced no output')
    return out
  } finally {
    try {
      qpdf.FS.unlink?.(inPath)
      qpdf.FS.unlink?.(outPath)
    } catch {
      // ignore cleanup failures
    }
  }
}

/** AES-256 encrypt. Empty owner password reuses the user password. */
export async function encryptPdf(
  input: Uint8Array,
  userPassword: string,
  ownerPassword: string,
): Promise<Uint8Array> {
  const outPath = tmpPath('pdf')
  return runQpdf(
    [
      '--encrypt',
      userPassword,
      ownerPassword || userPassword,
      '256',
      '--print=low',
      '--modify=none',
      '--extract=n',
      '--annotate=disabled',
      '--form=disabled',
      '--',
      '%IN%',
      outPath,
    ],
    input,
    outPath,
  )
}

export async function decryptPdf(input: Uint8Array, password: string): Promise<Uint8Array> {
  const outPath = tmpPath('pdf')
  return runQpdf(['--decrypt', `--password=${password}`, '--', '%IN%', outPath], input, outPath)
}

/**
 * Rewrite a PDF through qpdf. qpdf parses the object graph and writes a fresh
 * file, which repairs a broken cross-reference table and drops unreachable
 * objects. No passwords are involved: this only works on unencrypted input.
 */
export async function repairPdfWithQpdf(input: Uint8Array): Promise<Uint8Array> {
  const outPath = tmpPath('pdf')
  return runQpdf(['--', '%IN%', outPath], input, outPath)
}
