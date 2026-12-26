import qpdfFactory from '@jspawn/qpdf-wasm/qpdf.mjs'
import wasmUrl from '@jspawn/qpdf-wasm/qpdf.wasm?url'
import { ENCRYPTED_PDF_MESSAGE, looksEncryptedPdf, looksLikePdf } from './errors'

type QpdfFS = {
  writeFile: (path: string, data: Uint8Array) => void
  readFile: (path: string) => Uint8Array
  unlink?: (path: string) => void
}

export type QpdfModule = {
  FS: QpdfFS
  callMain: (args: string[]) => number
}

export type QpdfOp = 'encrypt' | 'decrypt' | 'repair'

export class QpdfError extends Error {
  code: 'wrong-password' | 'not-a-pdf' | 'already-encrypted' | 'encrypted' | 'failed'
  constructor(code: QpdfError['code'], message: string) {
    super(message)
    this.name = 'QpdfError'
    this.code = code
  }
}

// stderr of the currently running qpdf call. Runs are serialized below, so a
// single buffer is safe. In the browser Emscripten routes fd 2 through
// printErr; classification also falls back to the operation + input shape,
// so a missing stderr (some environments) still yields a clear message.
let stderrLines: string[] = []

let modulePromise: Promise<QpdfModule> | null = null

function loadQpdf(): Promise<QpdfModule> {
  if (!modulePromise) {
    modulePromise = (qpdfFactory as any)({
      locateFile: () => wasmUrl,
      noInitialRun: true,
      print: () => {},
      printErr: (line: string) => stderrLines.push(line),
    }) as Promise<QpdfModule>
    // A failed WASM fetch/instantiate must not poison every later attempt.
    modulePromise.catch(() => {
      modulePromise = null
    })
  }
  return modulePromise
}

function tmpPath(ext: string): string {
  return `/pipdf-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`
}

/**
 * Map a qpdf failure to a human, typed error (H4). qpdf exits 2 on error
 * and 3 on warnings-with-output; stderr names the cause when available.
 */
export function classifyQpdfFailure(
  op: QpdfOp,
  input: Uint8Array,
  stderr: string,
): QpdfError {
  const err = stderr.toLowerCase()
  if (!looksLikePdf(input) || /can't find pdf header|not a pdf|invalid pdf/.test(err)) {
    return new QpdfError('not-a-pdf', 'That file is not a readable PDF, so it cannot be processed here.')
  }
  if (/invalid password|incorrect password|password.*required|no password/.test(err)) {
    if (op === 'encrypt') {
      return new QpdfError(
        'already-encrypted',
        'That PDF is already password-protected. Unlock it first with the Unlock PDF tool, then protect it again.',
      )
    }
    if (op === 'decrypt') {
      return new QpdfError('wrong-password', 'Wrong password, or the file is damaged. Check the password and try again.')
    }
    return new QpdfError('encrypted', ENCRYPTED_PDF_MESSAGE)
  }
  // No usable stderr: infer from the operation and the input's shape.
  const encrypted = looksEncryptedPdf(input)
  if (op === 'decrypt' && encrypted) {
    return new QpdfError('wrong-password', 'Wrong password, or the file is damaged. Check the password and try again.')
  }
  if (op === 'decrypt' && !encrypted) {
    return new QpdfError('failed', 'That PDF does not appear to be password-protected, or it is damaged.')
  }
  if (op === 'encrypt' && encrypted) {
    return new QpdfError(
      'already-encrypted',
      'That PDF is already password-protected. Unlock it first with the Unlock PDF tool, then protect it again.',
    )
  }
  if (op === 'repair' && encrypted) {
    return new QpdfError('encrypted', `Repair cannot decrypt a file. ${ENCRYPTED_PDF_MESSAGE}`)
  }
  const detail = stderr.split('\n').map((l) => l.replace(/^[^:]*\.pdf:\s*/, '').trim()).find(Boolean)
  return new QpdfError(
    'failed',
    `The PDF engine could not ${op} that file${detail ? `: ${detail}` : '. It may be damaged or truncated.'}`,
  )
}

// Serialize qpdf calls: one WASM module, one stderr buffer, temp files.
let queue: Promise<unknown> = Promise.resolve()
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

/** Core runner, exported for tests with a fake module. */
export function runQpdfWith(
  qpdf: QpdfModule,
  op: QpdfOp,
  args: string[],
  input: Uint8Array,
  outPath: string,
  getStderr: () => string,
): Uint8Array {
  const inPath = tmpPath('pdf')
  try {
    qpdf.FS.writeFile(inPath, input)
    const full = args.map((a) => (a === '%IN%' ? inPath : a === '%OUT%' ? outPath : a))
    const rc = qpdf.callMain(full)
    // rc 0 = ok, 3 = warnings but output written. Anything else is failure:
    // never fall through to readFile, whose bare "FS error" was the old UX.
    if (rc !== 0 && rc !== 3) throw classifyQpdfFailure(op, input, getStderr())
    let out: Uint8Array
    try {
      out = qpdf.FS.readFile(outPath)
    } catch {
      throw classifyQpdfFailure(op, input, getStderr())
    }
    if (!out || !out.length || !looksLikePdf(out)) {
      throw new QpdfError('failed', `The PDF engine produced no usable output while trying to ${op} that file.`)
    }
    // Verify the output is what the operation promised before download.
    if (op === 'encrypt' && !looksEncryptedPdf(out)) {
      throw new QpdfError('failed', 'Encryption did not take effect, so the unprotected file was not offered for download.')
    }
    if (op === 'decrypt' && looksEncryptedPdf(out)) {
      throw new QpdfError('wrong-password', 'Wrong password, or the file is damaged. Check the password and try again.')
    }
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

async function runQpdf(op: QpdfOp, args: string[], input: Uint8Array): Promise<Uint8Array> {
  if (!input.length) throw new QpdfError('not-a-pdf', 'That file is empty, so there is nothing to process.')
  if (!looksLikePdf(input)) {
    throw new QpdfError('not-a-pdf', 'That file is not a readable PDF, so it cannot be processed here.')
  }
  return serialized(async () => {
    const qpdf = await loadQpdf()
    stderrLines = []
    return runQpdfWith(qpdf, op, args, input, tmpPath('pdf'), () => stderrLines.join('\n'))
  })
}

/** AES-256 encrypt. Empty owner password reuses the user password. */
export async function encryptPdf(
  input: Uint8Array,
  userPassword: string,
  ownerPassword: string,
): Promise<Uint8Array> {
  return runQpdf(
    'encrypt',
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
      '%OUT%',
    ],
    input,
  )
}

export async function decryptPdf(input: Uint8Array, password: string): Promise<Uint8Array> {
  return runQpdf('decrypt', ['--decrypt', `--password=${password}`, '--', '%IN%', '%OUT%'], input)
}

/**
 * Rewrite a PDF through qpdf. qpdf parses the object graph and writes a fresh
 * file, which repairs a broken cross-reference table and drops unreachable
 * objects. No passwords are involved: this only works on unencrypted input.
 */
export async function repairPdfWithQpdf(input: Uint8Array): Promise<Uint8Array> {
  return runQpdf('repair', ['--', '%IN%', '%OUT%'], input)
}
