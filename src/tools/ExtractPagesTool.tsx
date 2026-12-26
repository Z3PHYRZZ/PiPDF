import { useEffect, useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { useThumbnails, PageSelector } from '../components/PageSelector'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function ExtractPagesTool() {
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
    run(async (_setProgress, signal) => {
      if (!file) throw new Error('Choose a PDF first.')
      if (!ready) throw new Error('Pages are still loading — wait for every thumbnail before extracting.')
      if (!selected.size) throw new Error('Select at least one page to keep.')
      const keep = [...selected].sort((a, b) => a - b)
      const bytes = await readBytes(file)
      const out = await runPdfTask({ type: 'extractPages', file: bytes, keep }, [], signal)
      return { filename: 'extracted.pdf', bytes: out, note: `${keep.length} pages kept.` }
    })

  return (
    <ToolLayout title="Extract Pages" description="Keep only the pages you select, in the original order.">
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
                label="Pages to keep"
              />
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!selected.size || !ready}>
                {ready
                  ? `Extract ${selected.size} page${selected.size === 1 ? '' : 's'}`
                  : 'Loading pages…'}
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
