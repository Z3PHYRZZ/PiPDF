import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { loadPdfJs, readBytes, renderPageToCanvas } from '../lib/pdf'
import { describeError } from '../lib/errors'

export type Thumb = { page: number; url: string; w: number; h: number }

/** Thumbnails rendered per document (M5). A 1000-page PDF used to render
 *  1000 canvases as base64 data URLs in the DOM. Past the cap, "Select
 *  all" still covers every page (it derives from numPages, not thumbs);
 *  individual picking beyond the cap is disclosed in the selector. */
export const THUMBNAIL_CAP = 200

export function thumbnailsExpected(numPages: number): number {
  return Math.min(numPages, THUMBNAIL_CAP)
}

export function useThumbnails(file: File | null, deps: unknown[] = []) {
  const [thumbs, setThumbs] = useState<Thumb[]>([])
  const [numPages, setNumPages] = useState(0)
  const [error, setError] = useState('')
  // True once the document is known and its (capped) thumbnails are in.
  // Select-all derives from numPages, so a partial thumbnail list can
  // never silently drop pages (H3) while huge documents stay usable.
  const ready = numPages > 0 && thumbs.length >= thumbnailsExpected(numPages)

  useEffect(() => {
    let urls: string[] = []
    let cancelled = false
    setThumbs([])
    setError('')
    if (!file) {
      setNumPages(0)
      return
    }
    ;(async () => {
      let doc: Awaited<ReturnType<typeof loadPdfJs>> | null = null
      try {
        const bytes = await readBytes(file)
        doc = await loadPdfJs(bytes)
        if (cancelled) return
        setNumPages(doc.numPages)
        const scale = Math.min(1, 220 / 792)
        const total = thumbnailsExpected(doc.numPages)
        let batch: Thumb[] = []
        for (let i = 1; i <= total; i++) {
          if (cancelled) return
          const canvas = await renderPageToCanvas(doc, i, scale)
          // Object URLs, not base64 data URLs (+33% and retained as
          // strings for every page) (M5).
          const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, 'image/jpeg', 0.75),
          )
          if (!blob || cancelled) continue
          const url = URL.createObjectURL(blob)
          urls.push(url)
          batch.push({ page: i, url, w: canvas.width, h: canvas.height })
          if (batch.length >= 20 || i === total) {
            const flush = batch
            batch = []
            setThumbs((t) => [...t, ...flush])
          }
        }
      } catch (e) {
        if (!cancelled) setError(describeError(e))
      } finally {
        // pdf.js documents were never destroyed; each preview leaked one
        // in the pdf.js worker until GC (M5).
        await doc?.destroy().catch(() => {})
      }
    })()
    return () => {
      cancelled = true
      urls.forEach((u) => URL.revokeObjectURL(u))
      urls = []
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, ...deps])

  return { thumbs, numPages, ready, error }
}

export function PageSelector({
  thumbs,
  selected,
  onToggle,
  onToggleAll,
  numPages,
  label = 'Select pages',
}: {
  thumbs: Thumb[]
  selected: Set<number>
  onToggle: (page: number) => void
  onToggleAll?: (sel: boolean) => void
  // Total pages in the document. Required: without it "Select all" silently
  // selects only the thumbnails rendered so far (H3).
  numPages: number
  label?: string
}) {
  const total = numPages
  // Selection is only meaningful once the document is known: select-all
  // derives from numPages, so it covers pages past the thumbnail cap too.
  const allLoaded = total > 0 && thumbs.length >= thumbnailsExpected(total)
  const capped = total > THUMBNAIL_CAP
  if (!thumbs.length && !total) return null
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold uppercase tracking-[0.04em] text-slate">
          {label} ({selected.size}/{total}){allLoaded ? '' : ' — loading…'}
        </span>
        {onToggleAll && (
          <button
            className="text-xs text-link hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!allLoaded}
            onClick={() => onToggleAll(selected.size !== total)}
          >
            {selected.size === total ? 'Deselect all' : 'Select all'}
          </button>
        )}
      </div>
      {capped && allLoaded && (
        <p className="text-xs text-slate">
          Showing the first {THUMBNAIL_CAP} of {total} pages. “Select all” still covers every page;
          pages past {THUMBNAIL_CAP} cannot be picked individually here.
        </p>
      )}
      <div className="grid max-h-[26rem] grid-cols-3 gap-3 overflow-y-auto rounded-stadium border border-taupe bg-lifted p-3 sm:grid-cols-4 md:grid-cols-5">
        {thumbs.map((t) => {
          const on = selected.has(t.page)
          return (
            <button
              key={t.page}
              onClick={() => onToggle(t.page)}
              className={`group relative overflow-hidden rounded-lg border-2 transition ${
                on ? 'border-signal' : 'border-transparent hover:border-slate'
              }`}
            >
              <img src={t.url} alt={`Page ${t.page}`} className="w-full" loading="lazy" />
              <span className="absolute bottom-1 left-1 rounded bg-ink/70 px-1.5 py-0.5 text-[11px] text-canvas">
                {t.page}
              </span>
              {on && (
                <span className="absolute right-1 top-1 rounded-full bg-signal p-0.5">
                  <Check className="h-3 w-3 text-canvas" />
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
