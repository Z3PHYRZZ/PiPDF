import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { loadPdfJs, readBytes, renderPageToCanvas } from '../lib/pdf'

export type Thumb = { page: number; url: string; w: number; h: number }

export function useThumbnails(file: File | null, deps: unknown[] = []) {
  const [thumbs, setThumbs] = useState<Thumb[]>([])
  const [numPages, setNumPages] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    let revoked: string[] = []
    let cancelled = false
    setThumbs([])
    setError('')
    if (!file) {
      setNumPages(0)
      return
    }
    ;(async () => {
      try {
        const bytes = await readBytes(file)
        const doc = await loadPdfJs(bytes)
        setNumPages(doc.numPages)
        const scale = Math.min(1, 220 / 792)
        for (let i = 1; i <= doc.numPages; i++) {
          if (cancelled) return
          const canvas = await renderPageToCanvas(doc, i, scale)
          const url = canvas.toDataURL('image/jpeg', 0.75)
          revoked.push(url)
          if (cancelled) return
          setThumbs((t) => [...t, { page: i, url, w: canvas.width, h: canvas.height }])
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load PDF')
      }
    })()
    return () => {
      cancelled = true
      revoked.forEach((u) => URL.revokeObjectURL(u))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, ...deps])

  return { thumbs, numPages, error }
}

export function PageSelector({
  thumbs,
  selected,
  onToggle,
  onToggleAll,
  label = 'Select pages',
}: {
  thumbs: Thumb[]
  selected: Set<number>
  onToggle: (page: number) => void
  onToggleAll?: (sel: boolean) => void
  label?: string
}) {
  if (!thumbs.length) return null
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wide text-ink-400">
          {label} ({selected.size}/{thumbs.length})
        </span>
        {onToggleAll && (
          <button
            className="text-xs text-accent hover:underline"
            onClick={() => onToggleAll(selected.size !== thumbs.length)}
          >
            {selected.size === thumbs.length ? 'Deselect all' : 'Select all'}
          </button>
        )}
      </div>
      <div className="grid max-h-[26rem] grid-cols-3 gap-3 overflow-y-auto rounded-xl border border-ink-700 bg-ink-900 p-3 sm:grid-cols-4 md:grid-cols-5">
        {thumbs.map((t) => {
          const on = selected.has(t.page)
          return (
            <button
              key={t.page}
              onClick={() => onToggle(t.page)}
              className={`group relative overflow-hidden rounded-lg border-2 transition ${
                on ? 'border-accent' : 'border-transparent hover:border-ink-600'
              }`}
            >
              <img src={t.url} alt={`Page ${t.page}`} className="w-full" />
              <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white">
                {t.page}
              </span>
              {on && (
                <span className="absolute right-1 top-1 rounded-full bg-accent p-0.5">
                  <Check className="h-3 w-3 text-white" />
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
