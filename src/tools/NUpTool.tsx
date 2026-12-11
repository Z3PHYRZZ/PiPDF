import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function NUpTool() {
  const [file, setFile] = useState<File | null>(null)
  const [per, setPer] = useState<'2' | '4' | '6' | '9'>('2')
  const [landscape, setLandscape] = useState(false)
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = await readBytes(file)
      const out = await runPdfTask({
        type: 'nup',
        file: bytes,
        per: Number(per),
        landscape,
        margin: 24,
      })
      return { filename: 'nup.pdf', bytes: out, note: `${per} pages per sheet.` }
    })

  return (
    <ToolLayout title="N-Up Pages" description="Print multiple pages on one sheet, like handouts.">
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
                  value={per}
                  onChange={setPer}
                  options={[
                    { value: '2', label: '2' },
                    { value: '4', label: '4' },
                    { value: '6', label: '6' },
                    { value: '9', label: '9' },
                  ]}
                />
              </Field>
              <Field label="Sheet orientation">
                <Segmented
                  value={landscape ? 'landscape' : 'portrait'}
                  onChange={(v) => setLandscape(v === 'landscape')}
                  options={[
                    { value: 'portrait', label: 'Portrait A4' },
                    { value: 'landscape', label: 'Landscape A4' },
                  ]}
                />
              </Field>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Build {per}-up PDF
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
