import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function ImagesToPdfTool() {
  const [files, setFiles] = useState<File[]>([])
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!files.length) throw new Error('Choose at least one image.')
      const images = await Promise.all(files.map(readBytes))
      const out = await runPdfTask({ type: 'buildFromRenders', images, landscape: false })
      return { filename: 'images.pdf', bytes: out, note: `${files.length} page(s) created.` }
    })

  return (
    <ToolLayout title="Images to PDF" description="Turn JPG, PNG or WebP images into a PDF, one image per page.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          <Dropzone
            accept="image/png,image/jpeg,image/webp"
            onFiles={(f) => setFiles((prev) => [...prev, ...f])}
            hint="JPG, PNG or WebP — sorted by the order below"
          />
          <FileChips
            files={files}
            onRemove={(i) => setFiles(files.filter((_, j) => j !== i))}
            onClear={() => setFiles([])}
          />
          {error && <ErrorNote message={error} />}
          <Button onClick={doRun} loading={running} disabled={!files.length}>
            Convert {files.length || ''} image{files.length === 1 ? '' : 's'} to PDF
          </Button>
        </div>
      )}
    </ToolLayout>
  )
}
