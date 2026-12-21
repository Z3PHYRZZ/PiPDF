import { useState } from 'react'
import { ShieldCheck, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes } from '../lib/pdf'
import { sanitizePdf } from '../lib/sanitize'

/** What gets stripped and what pdf-lib actually supports. */
type Option = {
  key: 'metadata' | 'annotations' | 'javascript' | 'attachments' | 'links' | 'thumbnails'
  label: string
  description: string
  supported: boolean
}

const OPTIONS: Option[] = [
  { key: 'metadata', label: 'Document metadata', description: 'Title, author, subject, keywords, dates, producer.', supported: true },
  { key: 'annotations', label: 'Annotations', description: 'Notes, highlights, form field values and widget appearances.', supported: true },
  { key: 'javascript', label: 'Embedded JavaScript', description: 'Document-level and page-level scripts in the catalog.', supported: true },
  { key: 'attachments', label: 'Embedded files', description: 'File attachments carried inside the PDF.', supported: true },
  { key: 'links', label: 'Link annotations', description: 'Clicking areas that open URLs.', supported: false },
  { key: 'thumbnails', label: 'Page thumbnails', description: 'Preview images cached in the outline tree.', supported: true },
]

export default function SanitizeTool() {
  const [file, setFile] = useState<File | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set(['metadata', 'annotations', 'javascript', 'attachments', 'thumbnails']))
  const { running, error, result, run, reset } = useToolRun()

  const toggle = (key: string) =>
    setSelected((s) => {
      const n = new Set(s)
      n.has(key) ? n.delete(key) : n.add(key)
      return n
    })

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const { bytes: out, removed } = await sanitizePdf(await readBytes(file), selected)
      return { filename: 'sanitized.pdf', bytes: out, note: `Removed: ${removed.join(', ')}.` }
    })


  return (
    <ToolLayout
      title="Sanitize PDF"
      description="Strip metadata, annotations, scripts and embedded files before sharing."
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
              <div className="space-y-2">
                {OPTIONS.map((o) => (
                  <label
                    key={o.key}
                    className={`flex items-start gap-3 rounded-xl border p-3 transition ${
                      selected.has(o.key) ? 'border-signal/60 bg-bone' : 'border-taupe bg-white'
                    } ${!o.supported ? 'opacity-50' : ''}`}
                  >
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4 accent-signal"
                      checked={selected.has(o.key)}
                      disabled={!o.supported}
                      onChange={() => toggle(o.key)}
                    />
                    <span>
                      <span className="block font-medium">
                        {o.label}
                        {!o.supported && <span className="ml-2 text-xs text-slate">needs full annotation parser</span>}
                      </span>
                      <span className="block text-sm text-slate">{o.description}</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="rounded-cta border border-signal/30 bg-white px-4 py-3 text-sm text-[#9a3a0a]">
                Sanitizing keeps the visible content. Link annotations are kept because removing them safely
                needs per-annotation parsing. Re-save the file after any redaction.
              </p>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                <ShieldCheck className="h-4 w-4" /> Sanitize and save
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
