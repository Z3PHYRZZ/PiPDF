import { useEffect, useState } from 'react'
import { RotateCw } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { useThumbnails, PageSelector } from '../components/PageSelector'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function RotateTool() {
  const [file, setFile] = useState<File | null>(null)
  const [angle, setAngle] = useState<'90' | '180' | '270'>('90')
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
      if (!ready) throw new Error('Still reading the PDF. Try again in a moment.')
      const pages = selected.size ? [...selected] : Array.from({ length: numPages }, (_, i) => i + 1)
      const bytes = await readBytes(file)
      const out = await runPdfTask({ type: 'rotate', file: bytes, pages, angle: Number(angle) })
      return { filename: 'rotated.pdf', bytes: out, note: `${pages.length} pages rotated ${angle} degrees.` }
    })

  return (
    <ToolLayout title="Rotate PDF" description="Turn pages clockwise. Leave selection empty to rotate all.">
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
              <Segmented
                value={angle}
                onChange={setAngle}
                options={[
                  { value: '90', label: '90°' },
                  { value: '180', label: '180°' },
                  { value: '270', label: '270°' },
                ]}
              />
              <PageSelector
                  numPages={numPages}
                thumbs={thumbs}
                selected={selected}
                onToggle={toggle}
                onToggleAll={(on) => setSelected(on ? new Set(Array.from({ length: numPages }, (_, i) => i + 1)) : new Set())}
                label="Pages to rotate (empty = all)"
              />
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!ready}>
                <RotateCw className="h-4 w-4" /> Rotate {selected.size || 'all'} pages
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
