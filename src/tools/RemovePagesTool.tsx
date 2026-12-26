import { useEffect, useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { useThumbnails, PageSelector } from '../components/PageSelector'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function RemovePagesTool() {
  const [file, setFile] = useState<File | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const { thumbs, numPages, ready, error: thumbError } = useThumbnails(file)
  const { running, error, result, run, reset } = useToolRun()
  // Selections are per-file: clear them whenever the input file changes.
  useEffect(() => {
    setSelected(new Set())
  }, [file])

  const toggle = (p: number) =>
    setSelected((s) => {
      const n = new Set(s)
      n.has(p) ? n.delete(p) : n.add(p)
      return n
    })

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      if (!ready) throw new Error('Pages are still loading — wait a moment and try again.')
      if (selected.size === 0) throw new Error('Select the pages you want to remove.')
      if (selected.size >= numPages) throw new Error('You cannot remove every page.')
      const bytes = await readBytes(file)
      const out = await runPdfTask({ type: 'removePages', file: bytes, remove: [...selected] })
      return { filename: 'removed-pages.pdf', bytes: out, note: `${numPages - selected.size} pages kept.` }
    })

  return (
    <ToolLayout title="Remove Pages" description="Pick pages to delete from your PDF.">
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
              <PageSelector
                  numPages={numPages}
                thumbs={thumbs}
                selected={selected}
                onToggle={toggle}
                onToggleAll={(on) => setSelected(on ? new Set(Array.from({ length: numPages }, (_, i) => i + 1)) : new Set())}
                label="Pages to remove"
              />
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!selected.size || !ready}>
                Remove {selected.size} page{selected.size === 1 ? '' : 's'}
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
