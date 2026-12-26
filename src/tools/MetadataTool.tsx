import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, useFileInput, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes, loadPdfLib } from '../lib/pdf'

const EMPTY_META = { title: '', author: '', subject: '', keywords: '', creator: '', producer: '' }

export default function MetadataTool() {
  const [meta, setMeta] = useState(EMPTY_META)
  const { running, error, result, run, reset } = useToolRun()
  // Tokened preload (M8): metadata from a previous file can never linger
  // on the next one, and a corrupt/encrypted file says so immediately
  // instead of showing blank fields until Run fails (M6).
  const { file, setFile, error: loadError } = useFileInput(async (f) => {
    const doc = await loadPdfLib(await readBytes(f))
    const loaded = {
      title: doc.getTitle() ?? '',
      author: doc.getAuthor() ?? '',
      subject: doc.getSubject() ?? '',
      keywords: (doc.getKeywords() ?? '') as string,
      creator: doc.getCreator() ?? '',
      producer: doc.getProducer() ?? '',
    }
    setMeta(loaded)
    return loaded
  })
  const pickFile = (f: File | null) => {
    setMeta(EMPTY_META)
    setFile(f)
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
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => pickFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => pickFile(null)} />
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
              {loadError && <ErrorNote message={loadError} />}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!!loadError}>
                Save metadata
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
