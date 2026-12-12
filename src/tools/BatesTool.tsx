import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

const POSITIONS = ['bottom-right', 'bottom-center', 'bottom-left', 'top-right', 'top-left', 'top-center']

export default function BatesTool() {
  const [file, setFile] = useState<File | null>(null)
  const [prefix, setPrefix] = useState('ABC-')
  const [start, setStart] = useState(1)
  const [digits, setDigits] = useState(6)
  const [position, setPosition] = useState('bottom-right')
  const [fontSize, setFontSize] = useState(9)
  const [margin, setMargin] = useState(24)
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = await readBytes(file)
      const out = await runPdfTask({
        type: 'bates',
        file: bytes,
        prefix,
        start,
        digits: Math.max(1, Math.min(12, digits)),
        position,
        fontSize,
        margin,
      })
      return { filename: 'bates.pdf', bytes: out, note: `Numbers ${prefix}${String(start).padStart(digits, '0')} onward.` }
    })

  return (
    <ToolLayout title="Bates Numbering" description="Stamp sequential legal-style identifiers on every page.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Prefix">
                  <input className={inputCls} value={prefix} onChange={(e) => setPrefix(e.target.value)} />
                </Field>
                <Field label="Start at">
                  <input type="number" min={0} className={inputCls} value={start} onChange={(e) => setStart(Number(e.target.value) || 0)} />
                </Field>
                <Field label="Digits">
                  <input type="number" min={1} max={12} className={inputCls} value={digits} onChange={(e) => setDigits(Number(e.target.value) || 6)} />
                </Field>
                <Field label="Font size">
                  <input type="number" min={6} max={24} className={inputCls} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value) || 9)} />
                </Field>
                <Field label="Margin (pt)">
                  <input type="number" min={0} max={100} className={inputCls} value={margin} onChange={(e) => setMargin(Number(e.target.value) || 24)} />
                </Field>
              </div>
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
              <p className="text-sm text-ink-400">
                Preview: <span className="font-mono text-ink-300">{prefix}{String(start).padStart(Math.max(1, digits), '0')}</span>
              </p>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Apply numbering
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
