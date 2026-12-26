// Dependency-free formatting/download/naming helpers. These used to live in
// lib/pdf.ts, which statically imports pdf-lib + pdf.js — so the home page
// shipped both engines just to format a file size. lib/pdf.ts re-exports
// them for existing callers.

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`
  if (n < 1024 * 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
  return `${(n / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`
}

/** The one download mechanic (L6): appended anchor, object URL revoked
 *  after a generous delay so a slow download start cannot race the revoke. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export function downloadBytes(bytes: Uint8Array, filename: string, mime = 'application/pdf') {
  // Blob copies the view's bytes itself; no full-size slice first (M5).
  downloadBlob(new Blob([bytes as BlobPart], { type: mime }), filename)
}

// --- Download naming (M9) -------------------------------------------------
// Repeated jobs used to pile up as merged.pdf, merged (1).pdf, … with no
// trace of their inputs. Output names now derive from the source file.

/** "Quarterly Report.PDF" -> "Quarterly Report"; ".pdf" -> "document". */
export function baseName(name: string): string {
  const clean = name.split(/[\\/]/).pop() ?? ''
  const stem = clean.replace(/\.[^.]+$/, '').trim()
  return stem || 'document'
}

/** outputName('report.pdf', 'merged') -> 'report-merged.pdf' */
export function outputName(source: string, suffix: string, ext = 'pdf'): string {
  const cleanSuffix = suffix.replace(/^-+/, '')
  return cleanSuffix ? `${baseName(source)}-${cleanSuffix}.${ext}` : `${baseName(source)}.${ext}`
}

/** Compact page label: [5,6,7,8] -> "p5-8", [3] -> "p3", [1,3,5] -> "p1-3-5"
 *  (capped so a 500-page part does not produce a 2 KB filename). */
export function pageRangeLabel(pages: number[]): string {
  if (!pages.length) return 'pages'
  const sorted = [...pages].sort((a, b) => a - b)
  const contiguous = sorted.every((p, i) => i === 0 || p === sorted[i - 1] + 1)
  if (contiguous) {
    return sorted.length === 1 ? `p${sorted[0]}` : `p${sorted[0]}-${sorted[sorted.length - 1]}`
  }
  const shown = sorted.slice(0, 6).join('-')
  return sorted.length > 6 ? `p${shown}-etc` : `p${shown}`
}

/** Generic result filenames tools return, mapped to the suffix that should
 *  be attached to the source name instead. useToolRun applies this so the
 *  ~30 tools with hardcoded names get source-derived names from the shared
 *  shell; tools may also call outputName directly (preferred for new code). */
const GENERIC_OUTPUT_SUFFIX: Record<string, string> = {
  'merged.pdf': 'merged',
  'split.pdf': 'split',
  'extracted.pdf': 'extracted',
  'removed-pages.pdf': 'pages-removed',
  'reordered.pdf': 'reordered',
  'rotated.pdf': 'rotated',
  'cropped.pdf': 'cropped',
  'booklet.pdf': 'booklet',
  'poster.pdf': 'poster',
  'nup.pdf': 'nup',
  'compressed.pdf': 'compressed',
  'flattened.pdf': 'flattened',
  'grayscale.pdf': 'grayscale',
  'watermarked.pdf': 'watermarked',
  'numbered.pdf': 'numbered',
  'with-toc.pdf': 'with-toc',
  'bates.pdf': 'bates',
  'annotated.pdf': 'annotated',
  'signed.pdf': 'signed',
  'filled-form.pdf': 'filled',
  'form-created.pdf': 'with-form',
  'metadata.pdf': 'metadata',
  'protected.pdf': 'protected',
  'unlocked.pdf': 'unlocked',
  'repaired.pdf': 'repaired',
  'sanitized.pdf': 'sanitized',
  'redacted.pdf': 'redacted',
  'office-files.pdf': 'combined',
  'office-files.zip': 'converted',
  'split-parts.zip': 'split-parts',
  'pdf-pages.zip': 'pages',
  'images.zip': 'images',
}

/**
 * If `filename` is a known generic name and we know the source file(s),
 * derive the download name from the first source. Anything already
 * source-derived (or unknown) passes through unchanged.
 */
export function sourceDerivedName(filename: string, sources: { name: string }[]): string {
  const suffix = GENERIC_OUTPUT_SUFFIX[filename.toLowerCase()]
  if (!suffix || !sources.length) return filename
  const ext = filename.split('.').pop() ?? 'pdf'
  const extra = sources.length > 1 && suffix === 'merged' ? `-and-${sources.length - 1}-more` : ''
  return outputName(sources[0].name, `${suffix}${extra}`, ext)
}
