import { PDFDocument } from '../pdf'
import { docxToPdf } from './docx'
import { pptxToPdf } from './pptx'
import { xlsxToPdf } from './xlsx'

export type OfficeKind = 'docx' | 'pptx' | 'xlsx'

export const OFFICE_ACCEPT =
  '.docx,.pptx,.xlsx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export function officeKind(fileName: string): OfficeKind | null {
  const ext = fileName.toLowerCase().split('.').pop()
  return ext === 'docx' || ext === 'pptx' || ext === 'xlsx' ? ext : null
}

export async function convertOffice(
  kind: OfficeKind,
  bytes: Uint8Array,
): Promise<{ bytes: Uint8Array; pages: number }> {
  if (kind === 'docx') return await docxToPdf(bytes)
  if (kind === 'pptx') return await pptxToPdf(bytes)
  return await xlsxToPdf(bytes)
}

export async function mergePdfs(parts: Uint8Array[]): Promise<{ bytes: Uint8Array; pages: number }> {
  if (parts.length === 1) {
    const single = await PDFDocument.load(parts[0])
    return { bytes: parts[0], pages: single.getPageCount() }
  }
  const out = await PDFDocument.create()
  let pages = 0
  for (const part of parts) {
    const src = await PDFDocument.load(part)
    const copied = await out.copyPages(src, src.getPageIndices())
    for (const p of copied) out.addPage(p)
    pages += copied.length
  }
  return { bytes: await out.save({ useObjectStreams: true }), pages }
}
