import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes, loadPdfLib } from '../lib/pdf'

export default function MetadataTool() {
  const [file, setFile] = useState<File | null>(null)
  const [meta, setMeta] = useState({
    title: '',
    author: '',
    subject: '',
    keywords: '',
    creator: '',
    producer: '',
  })
  const { running, error, result, run, reset } = useToolRun()

  const loadCurrent = async (f: File) => {
    const doc = await loadPdfLib(await readBytes(f))
    const t = doc.getTitle() ?? ''
    setMeta({
      title: t,
      author: doc.getAuthor() ?? '',
      subject: doc.getSubject() ?? '',
      keywords: (doc.getKeywords() ?? '') as string,
      creator: doc.getCreator() ?? '',
      producer: doc.getProducer() ?? '',
    })
  }

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = await readBytes(file)
      const out = await runPdfTask({ type: 'metadata', file: bytes, meta })
      return { filename: 'metadata.pdf', bytes: out }
    })

  const fields: [keyof typeof meta, string][] = [
    ['title', 'Title'],
    ['author', 'Author'],
    ['subject', 'Subject'],
    ['keywords', 'Keywords (comma separated)'],
    ['creator', 'Creator'],
    ['producer', 'Producer'],
  ]

  return (
    <ToolLayout title="Edit Metadata" description="Change the document properties of your PDF.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone
              accept="application/pdf"
              multiple={false}
              onFiles={(f) => {
                setFile(f[0])
                loadCurrent(f[0]).catch(() => {})
              }}
            />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <div className="grid gap-4 sm:grid-cols-2">
                {fields.map(([k, label]) => (
                  <Field key={k} label={label}>
                    <input
                      className={inputCls}
                      value={meta[k]}
                      onChange={(e) => setMeta({ ...meta, [k]: e.target.value })}
                    />
                  </Field>
                ))}
              </div>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Save metadata
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
