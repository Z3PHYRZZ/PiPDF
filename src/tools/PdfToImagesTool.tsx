import { useState } from 'react'
import { FileText } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs, renderPageToBlob, formatBytes } from '../lib/pdf'
import { zipAndDownload } from '../lib/zip'

export default function PdfToImagesTool() {
  const [file, setFile] = useState<File | null>(null)
  const [format, setFormat] = useState<'jpeg' | 'png' | 'webp'>('jpeg')
  const [dpi, setDpi] = useState(144)
  const [numPages, setNumPages] = useState(0)
  const { running, progress, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Loading PDF...')
      const bytes = await readBytes(file)
      const doc = await loadPdfJs(bytes)
      const scale = dpi / 72
      const ext = format === 'jpeg' ? 'jpg' : format
      const mime = `image/${format}` as 'image/jpeg' | 'image/png' | 'image/webp'
      const blobs: Blob[] = []
      for (let i = 1; i <= doc.numPages; i++) {
        setProgress(`Rendering page ${i} / ${doc.numPages}`)
        blobs.push(await renderPageToBlob(doc, i, scale, mime, 0.92))
      }
      if (blobs.length === 1) {
        return { filename: `page-1.${ext}`, bytes: null, blob: blobs[0] }
      }
      const zipBlob = await zipAndDownload(
        blobs.map((b, i) => ({ name: `page-${i + 1}.${ext}`, data: b })),
        'pdf-pages.zip',
      )
      return {
        filename: 'pdf-pages.zip',
        bytes: null,
        blob: zipBlob,
        note: `${doc.numPages} pages rendered at ${formatBytes(blobs.reduce((s, b) => s + b.size, 0))} total.`,
      }
    })

  return (
    <ToolLayout title="PDF to Images" description="Render each PDF page as an image file.">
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
                readBytes(f[0]).then(loadPdfJs).then((d) => setNumPages(d.numPages)).catch(() => {})
              }}
            />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              {numPages > 0 && (
                <p className="flex items-center gap-2 text-sm text-slate">
                  <FileText className="h-4 w-4" /> {numPages} pages
                </p>
              )}
              <Field label="Format">
                <Segmented
                  value={format}
                  onChange={setFormat}
                  options={[
                    { value: 'jpeg', label: 'JPG' },
                    { value: 'png', label: 'PNG' },
                    { value: 'webp', label: 'WebP' },
                  ]}
                />
              </Field>
              <Field label="Resolution (DPI)">
                <input
                  type="number"
                  min={72}
                  max={600}
                  value={dpi}
                  onChange={(e) => setDpi(Math.max(72, Math.min(600, Number(e.target.value) || 144)))}
                  className="w-full rounded-lg border border-taupe bg-lifted px-3 py-2 text-sm focus:border-signal focus:outline-none"
                />
              </Field>
              {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Convert to {format.toUpperCase()}
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
