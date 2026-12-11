import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function FlattenTool() {
  const [file, setFile] = useState<File | null>(null)
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = await readBytes(file)
      const out = await runPdfTask({ type: 'flatten', file: bytes })
      return { filename: 'flattened.pdf', bytes: out, note: 'Form fields are now flat content.' }
    })

  return (
    <ToolLayout
      title="Flatten PDF"
      description="Bakes fillable form fields into the page so they can no longer be edited."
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
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Flatten
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
