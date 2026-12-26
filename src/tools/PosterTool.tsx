import { useEffect, useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { useThumbnails, PageSelector } from '../components/PageSelector'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function PosterTool() {
  const [file, setFile] = useState<File | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [tiles, setTiles] = useState<'2x2' | '3x3' | '4x4' | 'custom'>('2x2')
  const [customX, setCustomX] = useState(3)
  const [customY, setCustomY] = useState(3)
  const [overlap, setOverlap] = useState(18)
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

  const grid = (): [number, number] => {
    if (tiles === 'custom') return [Math.max(1, customX), Math.max(1, customY)]
    const [x, y] = tiles.split('x').map(Number)
    return [x, y]
  }

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      if (!ready) throw new Error('Pages are still loading — wait a moment and try again.')
      const pages = selected.size ? [...selected].sort((a, b) => a - b) : Array.from({ length: numPages }, (_, i) => i + 1)
      if (!pages.length) throw new Error('No pages to tile.')
      const [tilesX, tilesY] = grid()
      const bytes = await readBytes(file)
      const out = await runPdfTask({
        type: 'poster',
        file: bytes,
        pages,
        tilesX,
        tilesY,
        overlap,
      })
      return {
        filename: 'poster.pdf',
        bytes: out,
        note: `${pages.length * tilesX * tilesY} sheets (${tilesX}×${tilesY} per page, ${overlap}pt overlap).`,
      }
    })

  return (
    <ToolLayout title="Poster PDF" description="Split pages into a grid of sheets you can print and glue together.">
      {!file ? (
        <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
      ) : !result ? (
        <div className="space-y-5">
          <FileChips files={[file]} onClear={() => setFile(null)} />
          {thumbError && <ErrorNote message={thumbError} />}
          <PageSelector
                  numPages={numPages}
            thumbs={thumbs}
            selected={selected}
            onToggle={toggle}
            onToggleAll={(on) => setSelected(on ? new Set(Array.from({ length: numPages }, (_, i) => i + 1)) : new Set())}
            label="Pages to tile (empty = all)"
          />
          <Field label="Grid">
            <Segmented
              value={tiles}
              onChange={setTiles}
              options={[
                { value: '2x2', label: '2×2' },
                { value: '3x3', label: '3×3' },
                { value: '4x4', label: '4×4' },
                { value: 'custom', label: 'Custom' },
              ]}
            />
          </Field>
          {tiles === 'custom' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Columns">
                <input type="number" min={1} max={10} className={inputCls} value={customX} onChange={(e) => setCustomX(Number(e.target.value) || 1)} />
              </Field>
              <Field label="Rows">
                <input type="number" min={1} max={10} className={inputCls} value={customY} onChange={(e) => setCustomY(Number(e.target.value) || 1)} />
              </Field>
            </div>
          )}
          <Field label={`Overlap in points (${overlap})`}>
            <input type="range" min={0} max={40} value={overlap} onChange={(e) => setOverlap(Number(e.target.value))} className="w-full" />
          </Field>
          {error && <ErrorNote message={error} />}
          <Button onClick={doRun} loading={running} disabled={!ready}>
            Create poster sheets
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <ResultCard result={result} onReset={reset} />
          <Button variant="ghost" onClick={reset}>
            Start over
          </Button>
        </div>
      )}
    </ToolLayout>
  )
}
