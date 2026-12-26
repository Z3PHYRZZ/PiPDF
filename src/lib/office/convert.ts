import { PDFDocument } from '../pdf'
import { docxToPdf } from './docx'
import { openOoxml, sniffOfficeKind } from './ooxml'
import { pptxToPdf } from './pptx'
import { setOutline } from './render'
import { xlsxToPdf } from './xlsx'

export type OfficeKind = 'docx' | 'pptx' | 'xlsx'

export const OFFICE_ACCEPT =
  '.docx,.docm,.dotx,.pptx,.pptm,.potx,.ppsx,.xlsx,.xlsm,.xltx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Per-file guardrail: Office files beyond this are refused with a
 *  clear message instead of exhausting the tab's memory. */
export const MAX_OFFICE_BYTES = 100 * 1024 * 1024

const EXTENSION_KINDS: Record<string, OfficeKind> = {
  docx: 'docx',
  docm: 'docx',
  dotx: 'docx',
  dotm: 'docx',
  pptx: 'pptx',
  pptm: 'pptx',
  potx: 'pptx',
  potm: 'pptx',
  ppsx: 'pptx',
  ppsm: 'pptx',
  xlsx: 'xlsx',
  xlsm: 'xlsx',
  xltx: 'xlsx',
  xltm: 'xlsx',
  xlsb: 'xlsx',
}

export function officeKind(fileName: string): OfficeKind | null {
  const trimmed = fileName.trim().toLowerCase()
  const ext = trimmed.split('.').pop() ?? ''
  return EXTENSION_KINDS[ext] ?? null
}

/**
 * Kind from package contents, falling back to the extension. A renamed
 * file (xlsx saved as .docx) or a macro-enabled file converts as what
 * it is; content wins over the name.
 */
export async function sniffOffice(bytes: Uint8Array, fileName?: string): Promise<OfficeKind | null> {
  try {
    const zip = await openOoxml(bytes)
    const sniffed = await sniffOfficeKind(zip)
    if (sniffed) return sniffed
  } catch {
    // Not a zip at all: fall through to the extension so the converter
    // produces its usual clear error.
  }
  return fileName ? officeKind(fileName) : null
}

export async function convertOffice(
  kind: OfficeKind,
  bytes: Uint8Array,
): Promise<{ bytes: Uint8Array; pages: number; excludedHidden: number; warnings: string[] }> {
  if (bytes.length > MAX_OFFICE_BYTES) {
    throw new Error('This file is larger than 100 MB and was refused.')
  }
  if (kind === 'docx') return await docxToPdf(bytes)
  if (kind === 'pptx') return await pptxToPdf(bytes)
  return await xlsxToPdf(bytes)
}

/** Sniff-then-convert: the entry point the tool uses. */
export async function convertOfficeBytes(
  bytes: Uint8Array,
  fileName?: string,
): Promise<{ bytes: Uint8Array; pages: number; excludedHidden: number; warnings: string[]; kind: OfficeKind }> {
  const kind = await sniffOffice(bytes, fileName)
  if (!kind) {
    throw new Error('only Word (.docx/.docm), PowerPoint (.pptx/.pptm) and Excel (.xlsx/.xlsm) files are supported.')
  }
  return { ...(await convertOffice(kind, bytes)), kind }
}

export async function mergePdfs(
  parts: Uint8Array[],
  titles?: string[],
): Promise<{ bytes: Uint8Array; pages: number }> {
  if (parts.length === 1 && !titles?.length) {
    const single = await PDFDocument.load(parts[0])
    return { bytes: parts[0], pages: single.getPageCount() }
  }
  const out = await PDFDocument.create()
  let pages = 0
  const outline: { title: string; level: number; pageIndex: number }[] = []
  for (let i = 0; i < parts.length; i++) {
    const src = await PDFDocument.load(parts[i])
    if (titles?.[i]) outline.push({ title: titles[i], level: 1, pageIndex: pages })
    const copied = await out.copyPages(src, src.getPageIndices())
    for (const p of copied) out.addPage(p)
    pages += copied.length
  }
  // One bookmark per source file so a combined PDF stays navigable.
  if (outline.length > 1) setOutline(out, outline)
  return { bytes: await out.save({ useObjectStreams: true }), pages }
}
