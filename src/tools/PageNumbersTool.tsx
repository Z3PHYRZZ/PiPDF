import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

const POSITIONS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right']

export default function PageNumbersTool() {
  const [file, setFile] = useState<File | null>(null)
  const [format, setFormat] = useState('{n}')
  const [position, setPosition] = useState('bottom-center')
  const [start, setStart] = useState(1)
  const [fontSize, setFontSize] = useState(11)
  const [margin, setMargin] = useState(28)
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = await readBytes(file)
      const out = await runPdfTask({ type: 'pageNumbers', file: bytes, format, position, start, fontSize, margin })
      return { filename: 'numbered.pdf', bytes: out }
    })

  return (
    <ToolLayout title="Page Numbers" description="Add page numbers. Use {n} for number, {total} for total.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <Field label="Format">
                <Segmented
                  value={format}
                  onChange={setFormat}
                  options={[
                    { value: '{n}', label: '1' },
                    { value: '{n} / {total}', label: '1 / N' },
                    { value: 'Page {n} of {total}', label: 'Page X of Y' },
                  ]}
                />
              </Field>
              <Field label="Position">
                <div className="grid grid-cols-3 gap-1">
                  {POSITIONS.map((p) => (
                    <button
                      key={p}
                      onClick={() => setPosition(p)}
                      className={`rounded-lg border px-2 py-1.5 text-xs capitalize ${
                        position === p ? 'border-accent bg-accent-soft text-accent' : 'border-ink-700 bg-ink-900 text-ink-400'
                      }`}
                    >
                      {p.replace('-', ' ')}
                    </button>
                  ))}
                </div>
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Start at">
                  <input type="number" min={0} className={inputCls} value={start} onChange={(e) => setStart(Number(e.target.value) || 1)} />
                </Field>
                <Field label="Font size">
                  <input type="number" min={6} max={36} className={inputCls} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value) || 11)} />
                </Field>
                <Field label="Margin (pt)">
                  <input type="number" min={0} max={100} className={inputCls} value={margin} onChange={(e) => setMargin(Number(e.target.value) || 28)} />
                </Field>
              </div>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Add page numbers
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
