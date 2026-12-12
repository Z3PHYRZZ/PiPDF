import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function BookletTool() {
  const [file, setFile] = useState<File | null>(null)
  const [perSheet, setPerSheet] = useState<'2' | '4'>('2')
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = await readBytes(file)
      const out = await runPdfTask({ type: 'booklet', file: bytes, perSheet: Number(perSheet) as 2 | 4 })
      return {
        filename: 'booklet.pdf',
        bytes: out,
        note:
          perSheet === '2'
            ? 'Print double-sided, flip on short edge, then fold.'
            : 'Print double-sided, flip on short edge, then cut and fold.',
      }
    })

  return (
    <ToolLayout
      title="Booklet Creator"
      description="Impose pages for saddle-stitch printing. Print double-sided and fold."
    >
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <Field label="Pages per sheet">
                <Segmented
                  value={perSheet}
                  onChange={setPerSheet}
                  options={[
                    { value: '2', label: '2 (fold once)' },
                    { value: '4', label: '4 (fold + cut)' },
                  ]}
                />
              </Field>
              <p className="rounded-xl border border-ink-700 bg-ink-900 p-3 text-sm text-ink-400">
                Blank pages are added automatically when the page count is not a multiple of four.
              </p>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Create booklet
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
