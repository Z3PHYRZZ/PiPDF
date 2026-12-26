import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

export default function MergeTool() {
  const [files, setFiles] = useState<File[]>([])
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (_setProgress, signal) => {
      if (files.length < 2) throw new Error('Pick at least 2 PDFs to merge.')
      // Sequential reads: Promise.all held every file's bytes at once on
      // top of the worker copies (M3). Buffers are transferred, not cloned.
      const buffers: ArrayBuffer[] = []
      for (const f of files) buffers.push(await readBytes(f))
      const bytes = await runPdfTask(
        { type: 'merge', files: buffers, names: files.map((f) => f.name) },
        [],
        signal,
      )
      return { filename: 'merged.pdf', bytes }
    })

  return (
    <ToolLayout title="Merge PDF" description="Combine multiple PDFs into one file. Drag the chips to reorder.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          <Dropzone accept="application/pdf" disabled={running} onFiles={(f) => setFiles((prev) => [...prev, ...f])} />
          <FileChips
            files={files}
            onRemove={(i) => setFiles(files.filter((_, j) => j !== i))}
            onClear={() => setFiles([])}
            onReorder={setFiles}
          />
          {error && <ErrorNote message={error} />}
          <Button onClick={doRun} loading={running} disabled={files.length < 2}>
            Merge {files.length > 1 ? `${files.length} files` : 'PDF'}
          </Button>
        </div>
      )}
    </ToolLayout>
  )
}
