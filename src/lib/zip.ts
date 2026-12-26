import JSZip from 'jszip'

export type ZipEntry = { name: string; data: Uint8Array | Blob | string }

/** Strip path traversal / absolute paths; ZIP entries are flat names here. */
export function sanitizeZipName(name: string): string {
  const base = name.split(/[\\/]/).filter(Boolean).pop() ?? 'file'
  return base.replace(/^\.+/, '') || 'file'
}

/** Case-insensitive dedupe: "report.pdf", "report (2).pdf", … */
export function dedupeZipNames(entries: ZipEntry[]): ZipEntry[] {
  const used = new Set<string>()
  return entries.map((e) => {
    const clean = sanitizeZipName(e.name)
    if (!used.has(clean.toLowerCase())) {
      used.add(clean.toLowerCase())
      return { ...e, name: clean }
    }
    const dot = clean.lastIndexOf('.')
    const stem = dot > 0 ? clean.slice(0, dot) : clean
    const ext = dot > 0 ? clean.slice(dot) : ''
    let n = 2
    let candidate = `${stem} (${n})${ext}`
    while (used.has(candidate.toLowerCase())) candidate = `${stem} (${++n})${ext}`
    used.add(candidate.toLowerCase())
    return { ...e, name: candidate }
  })
}

/**
 * Build a ZIP blob and return it — no download side effect (H10). The
 * download happens once, from the result card, on a real user gesture.
 * STORE (no compression): entries are PDFs/JPEGs that do not shrink, and
 * DEFLATE just burns CPU on large batches.
 */
export async function zipEntries(entries: ZipEntry[]): Promise<Blob> {
  if (!entries.length) throw new Error('Nothing to put in the ZIP — no files were produced.')
  for (const e of entries) {
    const size = e.data instanceof Blob ? e.data.size : e.data.length
    if (!size) throw new Error(`"${e.name}" came out empty, so the ZIP was not created.`)
  }
  const zip = new JSZip()
  for (const e of dedupeZipNames(entries)) {
    zip.file(e.name, e.data as any)
  }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true })
  if (!blob.size) throw new Error('The ZIP came out empty, so there is nothing to download.')
  return blob
}

/**
 * @deprecated Kept for callers that still import it; despite the name it no
 * longer downloads (H10 double-download). Use zipEntries and let the result
 * card download once.
 */
export async function zipAndDownload(entries: ZipEntry[], _zipName?: string): Promise<Blob> {
  return zipEntries(entries)
}
