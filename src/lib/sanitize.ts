import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib'
import { EncryptedPdfError, isEncryptedError } from './errors'

export type SanitizeKey = 'metadata' | 'annotations' | 'javascript' | 'attachments' | 'links' | 'thumbnails'

export type SanitizeResult = { bytes: Uint8Array; removed: string[] }

/**
 * Delete an indirect object and everything it references, so its bytes do not
 * survive in the saved file after only its dictionary entry was removed
 * (pdf-lib serializes every remaining indirect object on save).
 */
function dropIndirect(doc: PDFDocument, ref: PDFRef, seen = new Set<PDFRef>()): void {
  if (seen.has(ref)) return
  seen.add(ref)
  const obj = doc.context.lookup(ref)
  if (obj instanceof PDFDict) {
    for (const key of obj.keys()) dropValue(doc, obj.get(key), seen)
  } else if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) dropValue(doc, obj.get(i), seen)
  }
  doc.context.delete(ref)
}

function dropValue(doc: PDFDocument, value: unknown, seen = new Set<PDFRef>()): void {
  if (value instanceof PDFRef) {
    dropIndirect(doc, value, seen)
  } else if (value instanceof PDFDict) {
    for (const key of value.keys()) dropValue(doc, value.get(key), seen)
  } else if (value instanceof PDFArray) {
    for (let i = 0; i < value.size(); i++) dropValue(doc, value.get(i), seen)
  }
}

/** Remove a key from a dictionary and any indirect objects it referenced. */
function dropEntry(doc: PDFDocument, dict: PDFDict, key: string): void {
  const name = PDFName.of(key)
  dropValue(doc, dict.get(name))
  dict.delete(name)
}

/**
 * Strip selected identifying/active content from a loaded PDF in place.
 * `metadata` clears the info dictionary (including dates) and the XMP stream.
 */
export function sanitizeDocument(doc: PDFDocument, selected: Set<string>): string[] {
  const removed: string[] = []

  if (selected.has('metadata')) {
    doc.setTitle('')
    doc.setAuthor('')
    doc.setSubject('')
    doc.setKeywords([])
    doc.setCreator('')
    doc.setProducer('')
    // Clear dates and any remaining info-dictionary entries (incl. CreationDate/ModDate).
    const infoRef = doc.context.trailerInfo.Info
    const info = infoRef ? doc.context.lookup(infoRef) : null
    if (info && info instanceof PDFDict) {
      for (const key of info.keys()) info.delete(key)
    }
    // Strip the XMP metadata stream (often carries author/creator/dates).
    dropEntry(doc, doc.catalog, 'Metadata')
    removed.push('metadata + XMP')
  }
  if (selected.has('annotations')) {
    let count = 0
    for (const page of doc.getPages()) {
      if (page.node.Annots()) {
        dropEntry(doc, page.node, 'Annots')
        count++
      }
    }
    removed.push(`annotations on ${count} pages`)
  }
  if (selected.has('javascript')) {
    const catalog = doc.catalog
    dropEntry(doc, catalog, 'JavaScript')
    dropEntry(doc, catalog, 'OpenAction')
    dropEntry(doc, catalog, 'AA')
    removed.push('javascript + open actions')
  }
  if (selected.has('attachments')) {
    dropEntry(doc, doc.catalog, 'EmbeddedFiles')
    dropEntry(doc, doc.catalog, 'Collection')
    removed.push('embedded files')
  }
  if (selected.has('thumbnails')) {
    const pages = doc.getPages()
    for (const page of pages) dropEntry(doc, page.node, 'Thumb')
    removed.push('thumbnails')
  }
  return removed
}

export async function sanitizePdf(bytes: ArrayBuffer | Uint8Array, selected: Set<string>): Promise<SanitizeResult> {
  let doc: PDFDocument
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false })
  } catch (e) {
    if (isEncryptedError(e)) throw new EncryptedPdfError()
    throw e
  }
  if (doc.isEncrypted) throw new EncryptedPdfError()
  const removed = sanitizeDocument(doc, selected)
  return { bytes: await doc.save({ useObjectStreams: true }), removed }
}
