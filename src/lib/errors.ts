// Shared, dependency-free error mapping. Every tool surfaces errors through
// useToolRun, so mapping raw engine strings here fixes the message in tools
// this module's authors never touch. Keep it free of pdf-lib/pdf.js imports:
// the home page and Dropzone pull it in and must not drag the engines along.

export const ENCRYPTED_PDF_MESSAGE =
  'This PDF is password-protected. Unlock it first with the Unlock PDF tool, then try again.'

export const NOT_A_PDF_MESSAGE =
  'That file is not a readable PDF. It may be damaged, truncated, or a different file type renamed to .pdf.'

export class EncryptedPdfError extends Error {
  constructor(message = ENCRYPTED_PDF_MESSAGE) {
    super(message)
    this.name = 'EncryptedPdfError'
  }
}

const ENCRYPTED_PATTERNS = [
  /password-protected/i,
  /PasswordException/,
  /input document to `PDFDocument\.load` is encrypted/i,
  /is encrypted/i,
  /invalid password/i,
  /needs? (a )?password/i,
  /no password given/i,
]

const NOT_A_PDF_PATTERNS = [
  /no PDF header found/i,
  /failed to parse PDF document/i,
  /invalid PDF/i,
  /missing PDF header/i,
  /can't find PDF header/i,
]

/**
 * Turn a raw engine error into a sentence a person can act on. Already-human
 * messages (our own validation/tool errors) pass through unchanged.
 */
export function describeError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  if (!raw) return 'Something went wrong. Try again.'
  if (e instanceof EncryptedPdfError) return raw
  // pdf-lib's cryptic failure on encrypted input (ignoreEncryption path):
  // "Expected instance of PDFDict, but got instance of undefined".
  if (/Expected instance of PDFDict, but got instance of undefined/.test(raw)) {
    return ENCRYPTED_PDF_MESSAGE
  }
  if (ENCRYPTED_PATTERNS.some((p) => p.test(raw))) {
    // Preserve a leading "filename: " prefix from batch tools.
    const prefix = raw.match(/^[^:]{1,120}\.[a-z0-9]{2,5}: /i)?.[0]
    return prefix && !raw.startsWith('This PDF') ? `${prefix}${ENCRYPTED_PDF_MESSAGE}` : ENCRYPTED_PDF_MESSAGE
  }
  if (NOT_A_PDF_PATTERNS.some((p) => p.test(raw))) return NOT_A_PDF_MESSAGE
  if (/^FS error$/.test(raw.trim())) {
    return 'The PDF engine could not process that file. It may be damaged or password-protected — try the Repair or Unlock tool.'
  }
  if (/SOI not found in JPEG|Invalid JPEG|not a PNG|Invalid PNG/i.test(raw)) {
    return 'One of the images is not a readable JPG or PNG. Check the file and try again.'
  }
  if (/WinAnsi cannot encode/i.test(raw)) {
    return 'That text contains characters the built-in PDF font cannot draw (for example CJK or emoji). Remove them and try again.'
  }
  // Raw engine strings that must never reach the user verbatim (M6).
  if (/canvas encode failed|encode failed/i.test(raw)) {
    return 'The browser could not encode that page as an image — it may be too large. Try a lower resolution.'
  }
  if (/DataCloneError|could not be cloned|detached ArrayBuffer/i.test(raw)) {
    return 'The PDF engine could not receive that file. Try again, or reload the page if it keeps happening.'
  }
  if (/out of memory|allocation failed|memory access out of bounds/i.test(raw)) {
    return 'That file is too large for this browser tab to process. Split it into smaller parts first.'
  }
  if (/can't find end of central directory|invalid zip signature|is this a zip file/i.test(raw)) {
    return 'That Office file is damaged (its ZIP container cannot be read). Re-save it in Word/Excel/PowerPoint and try again.'
  }
  if (/page.*out of range|invalid page|no page at index/i.test(raw)) {
    return 'One of the selected pages does not exist in this PDF. Reload the file and pick pages again.'
  }
  if (/unknown task/i.test(raw)) {
    return 'Something went wrong inside the PDF engine. Reload the page and try again.'
  }
  if (/tesseract|traineddata|failed to load.*worker/i.test(raw)) {
    return 'The OCR engine could not be loaded. Check your connection and try again.'
  }
  return raw
}

export function isEncryptedError(e: unknown): boolean {
  if (e instanceof EncryptedPdfError) return true
  const raw = e instanceof Error ? `${e.name} ${e.message}` : String(e)
  return (
    /PasswordException|EncryptedPDFError/.test(raw) ||
    ENCRYPTED_PATTERNS.some((p) => p.test(raw)) ||
    /Expected instance of PDFDict, but got instance of undefined/.test(raw)
  )
}

/**
 * Cheap trailer scan: qpdf/pdf-lib write the /Encrypt reference in the
 * (plaintext) trailer or xref-stream dictionary, so this catches encrypted
 * files without parsing them. It is a heuristic for messaging/verification,
 * not a security check — a content stream could contain the literal bytes.
 * Only the tail is scanned, where trailers live.
 */
export function looksEncryptedPdf(bytes: Uint8Array): boolean {
  const tail = bytes.subarray(Math.max(0, bytes.length - 65536))
  const text = new TextDecoder('latin1').decode(tail)
  return /\/Encrypt\b/.test(text)
}

export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))
  return head.includes('%PDF-')
}

/** Guardrail against silent empty "success" downloads (H11). */
export function assertNonEmptyOutput(bytes: Uint8Array | null, blob?: Blob): void {
  if (bytes && bytes.length > 0) return
  if (blob && blob.size > 0) return
  throw new Error('The tool produced an empty file, so there is nothing to download. Check the input and try again.')
}
