// File-type validation shared by every Dropzone (H6). The `accept` attribute
// only filters the OS picker; drag-and-drop bypasses it, so dropped files are
// checked here by extension/MIME *and* magic bytes before any tool reads them
// into memory. Dependency-free on purpose (home page bundle).
import { ENCRYPTED_PDF_MESSAGE, looksEncryptedPdf } from './errors'

/** Guardrails, not product limits: past these a browser tab is likely to die
 *  mid-conversion and lose the user's work, so fail early with a sentence. */
export const MAX_FILE_BYTES = 250 * 1024 * 1024
export const MAX_BATCH_BYTES = 500 * 1024 * 1024
export const MAX_PAGES = 5000

export type FileKind = 'pdf' | 'image' | 'office' | 'legacy-office' | 'text' | 'unknown'

const OFFICE_EXTS = [
  'docx', 'docm', 'dotx', 'dotm',
  'pptx', 'pptm', 'potx', 'potm', 'ppsx', 'ppsm',
  'xlsx', 'xlsm', 'xltx', 'xltm', 'xlsb',
  'rtf', 'odt', 'odp',
]
/** Binary Word/Excel: text is not recoverable here, so these stay rejected. */
const LEGACY_OFFICE_EXTS = ['doc', 'xls']
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif']

export function fileExtension(name: string): string {
  const m = name.toLowerCase().match(/\.([a-z0-9]+)$/)
  return m ? m[1] : ''
}

/** Classify by lowercased extension first (MIME is often empty on Windows /
 *  Android pickers, and SCAN.PDF must still be a PDF), then MIME. */
export function classifyFile(file: { name: string; type: string }): FileKind {
  const ext = fileExtension(file.name)
  if (ext === 'pdf') return 'pdf'
  if (OFFICE_EXTS.includes(ext)) return 'office'
  // .ppt/.ptt convert through the legacy text reader; .doc/.xls stay
  // rejected because binary Word/Excel text is not recoverable here.
  if (ext === 'ppt' || ext === 'ptt') return 'office'
  if (LEGACY_OFFICE_EXTS.includes(ext)) return 'legacy-office'
  if (IMAGE_EXTS.includes(ext)) return 'image'
  if (['md', 'markdown', 'txt'].includes(ext)) return 'text'
  if (file.type === 'application/pdf') return 'pdf'
  if (file.type.startsWith('image/')) return 'image'
  if (/wordprocessingml|presentationml|spreadsheetml/.test(file.type)) return 'office'
  if (file.type.startsWith('text/')) return 'text'
  return 'unknown'
}

function startsWith(bytes: Uint8Array, sig: number[], offset = 0): boolean {
  return sig.every((b, i) => bytes[offset + i] === b)
}

function ascii(bytes: Uint8Array, from: number, to: number): string {
  return new TextDecoder('latin1').decode(bytes.subarray(from, to))
}

/** Sniff the real type from magic bytes; null when unrecognized. */
export function sniffKind(head: Uint8Array): FileKind | null {
  if (ascii(head, 0, Math.min(head.length, 1024)).includes('%PDF-')) return 'pdf'
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47])) return 'image' // PNG
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image' // JPEG
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'image'
  if (ascii(head, 0, 4) === 'GIF8') return 'image'
  if (ascii(head, 0, 2) === 'BM') return 'image' // BMP
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) return 'office' // ZIP-based OOXML
  // OLE2 compound file: a legacy .ppt (or .doc/.xls, distinguished by
  // extension before this point).
  if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0])) return 'office'
  if (ascii(head, 0, 5) === '{\\rtf') return 'office'
  const text = ascii(head, 0, Math.min(head.length, 512)).trimStart().toLowerCase()
  if (text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg'))) return 'image'
  return null
}

export type ImageFormat = 'png' | 'jpeg' | 'webp' | 'gif' | 'bmp' | 'svg' | 'avif'

/** Sniff the concrete image format from magic bytes (L4: embed errors used
 *  to mask the real format behind a JPEG fallback message). */
export function sniffImageFormat(head: Uint8Array): ImageFormat | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47])) return 'png'
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'jpeg'
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'webp'
  if (ascii(head, 0, 4) === 'GIF8') return 'gif'
  if (ascii(head, 0, 2) === 'BM') return 'bmp'
  if (ascii(head, 4, 8) === 'ftyp' && /avif|avis/.test(ascii(head, 8, 16))) return 'avif'
  const text = ascii(head, 0, Math.min(head.length, 512)).trimStart().toLowerCase()
  if (text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg'))) return 'svg'
  return null
}

export type OfficeSubtype = 'docx' | 'pptx' | 'xlsx'

const OFFICE_MAIN_PARTS: Record<OfficeSubtype, string> = {
  docx: 'word/document.xml',
  pptx: 'ppt/presentation.xml',
  xlsx: 'xl/workbook.xml',
}
/** Extensions that must be a real OOXML package, not any ZIP. */
const OOXML_EXTS = [
  'docx', 'docm', 'dotx', 'dotm',
  'pptx', 'pptm', 'potx', 'potm', 'ppsx', 'ppsm',
  'xlsx', 'xlsm', 'xltx', 'xltm', 'xlsb',
]

/** An OpenDocument package: content.xml at the root plus an ODF mimetype. */
async function hasOdfContent(file: File): Promise<boolean> {
  const names = await zipEntryNames(file).catch(() => null)
  return !!names && names.includes('content.xml') && names.includes('mimetype')
}

/** Entry names from a ZIP central directory. Names are stored uncompressed
 *  there, so this needs no unzip library (keeps the entry chunk lean) and
 *  only reads the tail + central directory slices, never the whole file. */
export async function zipEntryNames(file: File): Promise<string[] | null> {
  const tailSize = Math.min(file.size, 65_557) // max EOCD (22 + 65535 comment)
  const tail = new Uint8Array(await file.slice(file.size - tailSize).arrayBuffer())
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) return null
  const count = view.getUint16(eocd + 10, true)
  const cdSize = view.getUint32(eocd + 12, true)
  const cdOffset = view.getUint32(eocd + 16, true)
  // ZIP64 sentinel values: give up rather than guess (converter will judge).
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return null
  let cd: Uint8Array
  const cdStartInTail = cdOffset - (file.size - tailSize)
  if (cdStartInTail >= 0 && cdStartInTail + cdSize <= tail.length) {
    cd = tail.subarray(cdStartInTail, cdStartInTail + cdSize)
  } else {
    cd = new Uint8Array(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer())
  }
  const cdView = new DataView(cd.buffer, cd.byteOffset, cd.byteLength)
  const names: string[] = []
  let pos = 0
  for (let n = 0; n < count && pos + 46 <= cd.length; n++) {
    if (cdView.getUint32(pos, true) !== 0x02014b50) break
    const nameLen = cdView.getUint16(pos + 28, true)
    const extraLen = cdView.getUint16(pos + 30, true)
    const commentLen = cdView.getUint16(pos + 32, true)
    names.push(ascii(cd, pos + 46, pos + 46 + nameLen))
    pos += 46 + nameLen + extraLen + commentLen
  }
  return names.length ? names : null
}

/** Which Office app an OOXML file really is, from its main part — a PPTX
 *  renamed .docx is caught here instead of reaching the wrong converter. */
export async function officeSubtype(file: File): Promise<OfficeSubtype | null> {
  const names = await zipEntryNames(file).catch(() => null)
  if (!names) return null
  for (const [subtype, part] of Object.entries(OFFICE_MAIN_PARTS) as [OfficeSubtype, string][]) {
    if (names.includes(part)) return subtype
  }
  return null
}

type AcceptSpec = {
  kinds: Set<FileKind>
  exts: Set<string>
  /** Specific image subtypes when accept names them (png/jpeg/webp). */
  imageExts: Set<string> | null
  label: string
}

export function parseAccept(accept: string): AcceptSpec {
  const kinds = new Set<FileKind>()
  const exts = new Set<string>()
  let imageExts: Set<string> | null = null
  for (const raw of accept.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (raw.startsWith('.')) {
      const ext = raw.slice(1)
      exts.add(ext)
      if (ext === 'pdf') kinds.add('pdf')
      else if (OFFICE_EXTS.includes(ext)) kinds.add('office')
      else if (IMAGE_EXTS.includes(ext)) kinds.add('image')
      else if (['md', 'markdown', 'txt'].includes(ext)) kinds.add('text')
    } else if (raw === 'application/pdf') {
      kinds.add('pdf')
      exts.add('pdf')
    } else if (raw === 'image/*') {
      kinds.add('image')
    } else if (raw.startsWith('image/')) {
      kinds.add('image')
      imageExts ??= new Set()
      const sub = raw.slice(6)
      imageExts.add(sub === 'jpeg' ? 'jpg' : sub)
      if (sub === 'jpeg') imageExts.add('jpeg')
    } else if (/wordprocessingml/.test(raw)) {
      kinds.add('office'); exts.add('docx')
    } else if (/presentationml/.test(raw)) {
      kinds.add('office'); exts.add('pptx')
    } else if (/spreadsheetml/.test(raw)) {
      kinds.add('office'); exts.add('xlsx')
    } else if (raw.startsWith('text/')) {
      kinds.add('text')
    }
  }
  const label = [...kinds]
    .map((k) => (k === 'pdf' ? 'PDF' : k === 'image' ? 'image' : k === 'office' ? 'Word/Excel/PowerPoint' : 'text'))
    .join(' or ')
  return { kinds, exts, imageExts, label: label || 'supported' }
}

export type RejectedFile = { file: File; reason: string }
export type ValidationResult = { valid: File[]; rejected: RejectedFile[] }

async function readHead(file: File, n = 1024): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(0, n).arrayBuffer())
}

/**
 * Validate dropped/picked files against a Dropzone `accept` string.
 * Valid files are returned even when siblings are rejected, so one bad file
 * in a batch does not discard the rest; rejections name the file and why.
 */
export async function validateFiles(files: File[], accept: string): Promise<ValidationResult> {
  const spec = parseAccept(accept)
  const valid: File[] = []
  const rejected: RejectedFile[] = []
  let total = 0
  for (const file of files) {
    const reject = (reason: string) => rejected.push({ file, reason })
    if (file.size === 0) {
      reject(`${file.name} is empty (0 bytes) — it may be a folder or a failed download.`)
      continue
    }
    if (file.size > MAX_FILE_BYTES) {
      reject(
        `${file.name} is ${(file.size / 1024 / 1024).toFixed(0)} MB, over the ${MAX_FILE_BYTES / 1024 / 1024} MB in-browser limit. Split it first or use a desktop tool.`,
      )
      continue
    }
    total += file.size
    if (total > MAX_BATCH_BYTES) {
      reject(`${file.name} pushes the batch over the ${MAX_BATCH_BYTES / 1024 / 1024} MB in-browser limit. Convert in smaller batches.`)
      continue
    }
    const kind = classifyFile(file)
    if (kind === 'legacy-office') {
      reject(
        `${file.name} is a legacy Office file (.${fileExtension(file.name)}). Save it as .docx/.pptx/.xlsx or .rtf first.`,
      )
      continue
    }
    if (!spec.kinds.has(kind)) {
      reject(`${file.name} is not a ${spec.label} file, so this tool cannot use it.`)
      continue
    }
    // Extension-level check when accept names specific extensions (e.g. an
    // .xlsx dropped on a .docx-only slot, or .gif where only png/jpeg fit).
    const ext = fileExtension(file.name)
    if (kind === 'image' && spec.imageExts && ext && !spec.imageExts.has(ext)) {
      reject(`${file.name} is a .${ext} image; this tool accepts ${[...spec.imageExts].join(', ')}.`)
      continue
    }
    if (kind === 'office' && spec.exts.size && ext && !spec.exts.has(ext)) {
      reject(`${file.name} is not one of the accepted Office types (${[...spec.exts].map((e) => '.' + e).join(', ')}).`)
      continue
    }
    // Magic bytes: catches renamed files (a DOCX called .pdf, etc.).
    if (kind !== 'text') {
      const head = await readHead(file)
      const sniffed = sniffKind(head)
      if (sniffed && sniffed !== kind) {
        reject(
          `${file.name} looks like a ${sniffed === 'office' ? 'Office/ZIP' : sniffed} file inside, not a ${kind}. Rename it correctly or pick the matching tool.`,
        )
        continue
      }
      if (!sniffed && kind !== 'image') {
        reject(`${file.name} does not look like a real ${kind === 'pdf' ? 'PDF' : 'Office'} file — it may be damaged or renamed.`)
        continue
      }
      if (!sniffed && kind === 'image' && ext !== 'avif') {
        reject(`${file.name} does not look like a readable image — it may be damaged or renamed.`)
        continue
      }
    }
    // Deep OOXML subtype: extension and PK magic cannot tell a renamed
    // PPTX-as-DOCX from a real DOCX; the main part inside the ZIP can.
    // ODF packages carry content.xml instead of an OOXML main part.
    if (kind === 'office' && OOXML_EXTS.includes(ext)) {
      const actual = await officeSubtype(file)
      if (actual && actual !== ext) {
        reject(
          `${file.name} is really a .${actual} file renamed to .${ext}. Rename it back to .${actual} and drop it again.`,
        )
        continue
      }
      if (!actual) {
        const odf = await hasOdfContent(file)
        if (!odf) {
          reject(`${file.name} does not contain a Word, Excel or PowerPoint document inside — it may be a plain ZIP renamed to .${ext}, or damaged.`)
          continue
        }
      }
    }
    valid.push(file)
  }
  return { valid, rejected }
}

/** Page-count guardrail used by the shared PDF loaders. */
export function assertPageCount(numPages: number): void {
  if (!Number.isFinite(numPages) || numPages < 1) {
    throw new Error('That PDF has no pages to process.')
  }
  if (numPages > MAX_PAGES) {
    throw new Error(
      `That PDF has ${numPages} pages, over the ${MAX_PAGES}-page in-browser limit. Split it into smaller parts first.`,
    )
  }
}

/** Early encrypted check for byte buffers about to enter a converter. */
export function assertNotEncrypted(bytes: Uint8Array, filename?: string): void {
  if (looksEncryptedPdf(bytes)) {
    throw new Error(filename ? `${filename}: ${ENCRYPTED_PDF_MESSAGE}` : ENCRYPTED_PDF_MESSAGE)
  }
}
