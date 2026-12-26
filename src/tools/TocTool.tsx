import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes, loadPdfJs } from '../lib/pdf'

type Entry = { title: string; page: number }

export default function TocTool() {
  const [file, setFile] = useState<File | null>(null)
  const [entries, setEntries] = useState<Entry[]>([{ title: 'Chapter 1', page: 1 }])
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const doc = await loadPdfJs(await readBytes(file))
      const numPages = doc.numPages
      await doc.destroy().catch(() => {})
      const valid = entries
        .filter((e) => e.title.trim() && e.page >= 1 && e.page <= numPages)
        .sort((a, b) => a.page - b.page)
      const dropped = entries.length - valid.length
      if (!valid.length) {
        throw new Error(`Add at least one valid entry (title + page between 1 and ${numPages}).`)
      }
      const bytes = await readBytes(file)
      const out = await runPdfTask({ type: 'toc', file: bytes, entries: valid })
      return {
        filename: 'with-toc.pdf',
        bytes: out,
        note: `Contents inserted at the front.${dropped ? ` ${dropped} invalid entr${dropped === 1 ? 'y was' : 'ies were'} left out (blank title or page outside 1-${numPages}).` : ''}`,
      }
    })

  const update = (i: number, patch: Partial<Entry>) =>
    setEntries(entries.map((e, j) => (j === i ? { ...e, ...patch } : e)))

  return (
    <ToolLayout title="Add Table of Contents" description="Insert a contents page as page 1.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <div className="space-y-2">
                {entries.map((e, i) => (
                  <div key={i} className="flex gap-2">
                    <input
                      className={`${inputCls} flex-1`}
                      placeholder="Title"
                      value={e.title}
                      onChange={(ev) => update(i, { title: ev.target.value })}
                    />
                    <input
                      type="number"
                      min={1}
                      className={`${inputCls} w-24`}
                      value={e.page}
                      onChange={(ev) => update(i, { page: Number(ev.target.value) || 1 })}
                    />
                    <button
                      aria-label="Remove entry"
                      className="rounded-lg border border-taupe px-3 text-slate hover:text-canvas"
                      onClick={() => setEntries(entries.filter((_, j) => j !== i))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
              <Button variant="ghost" onClick={() => setEntries([...entries, { title: '', page: 1 }])}>
                <Plus className="h-4 w-4" /> Add entry
              </Button>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Insert TOC page
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
