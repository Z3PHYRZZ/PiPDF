import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { useThumbnails, thumbnailsExpected } from '../components/PageSelector'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function ReorderPagesTool() {
  const [file, setFile] = useState<File | null>(null)
  const [order, setOrder] = useState<number[]>([])
  const { thumbs, numPages, error: thumbError } = useThumbnails(file)
  const { running, error, result, run, reset } = useToolRun()
  // The order belongs to one document: clear it whenever the file changes.
  useEffect(() => {
    setOrder([])
  }, [file])

  // Sync order to thumbnails when they load. While loading, order derives
  // from numPages so Save can never act on a partial page list.
  const loaded = numPages > 0 && thumbs.length >= thumbnailsExpected(numPages)
  const current = order.length === numPages ? order : Array.from({ length: numPages }, (_, i) => i + 1)

  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= current.length) return
    const next = [...current]
    ;[next[i], next[j]] = [next[j], next[i]]
    setOrder(next)
  }

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = await readBytes(file)
      const out = await runPdfTask({ type: 'reorderPages', file: bytes, order: current })
      return { filename: 'reordered.pdf', bytes: out }
    })

  const byPage = new Map(thumbs.map((t) => [t.page, t]))

  return (
    <ToolLayout title="Reorder Pages" description="Move pages left or right to change their order.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              {thumbError && <ErrorNote message={thumbError} />}
              <div className="grid grid-cols-3 gap-3 rounded-xl border border-taupe bg-lifted p-3 sm:grid-cols-4 md:grid-cols-5">
                {current.map((p, i) => {
                  const t = byPage.get(p)
                  return (
                    <div key={`${p}-${i}`} className="space-y-1">
                      <div className="overflow-hidden rounded-lg border border-taupe">
                        {t && <img src={t.url} alt={`Page ${p}`} className="w-full" />}
                      </div>
                      <div className="flex items-center justify-between text-xs text-slate">
                        <button
                          aria-label="Move left"
                          onClick={() => move(i, -1)}
                          disabled={i === 0}
                          className="rounded p-1 hover:bg-bone hover:text-ink disabled:opacity-30"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                        <span>#{p}</span>
                        <button
                          aria-label="Move right"
                          onClick={() => move(i, 1)}
                          disabled={i === current.length - 1}
                          className="rounded p-1 hover:bg-bone hover:text-ink disabled:opacity-30"
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!loaded}>
                Save new order
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
