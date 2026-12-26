import { useState } from 'react'
import { FileText } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, useFileInput, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs, renderPageToBlob, formatBytes, outputName, clampRenderScale } from '../lib/pdf'
import { zipEntries } from '../lib/zip'

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

export default function PdfToImagesTool() {
  const [format, setFormat] = useState<'jpeg' | 'png' | 'webp'>('jpeg')
  const [dpi, setDpi] = useState(144)
  const { running, progress, error, result, run, reset } = useToolRun()
  // Tokened preload (M8): page count belongs to the current file only, a
  // corrupt/encrypted file says so immediately instead of at Run (M6).
  const { file, setFile, data: numPages, error: loadError } = useFileInput(async (f) => {
    const doc = await loadPdfJs(await readBytes(f))
    try {
      return doc.numPages
    } finally {
      await doc.destroy().catch(() => {})
    }
  })

  const doRun = () =>
    run(async (setProgress, signal) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Loading PDF...')
      const bytes = await readBytes(file)
      const doc = await loadPdfJs(bytes)
      try {
        const scale = dpi / 72
        const mime = `image/${format}` as 'image/jpeg' | 'image/png' | 'image/webp'
        const blobs: Blob[] = []
        let clamped = false
        for (let i = 1; i <= doc.numPages; i++) {
          if (signal.aborted) throw new Error('Cancelled.')
          setProgress(`Rendering page ${i} / ${doc.numPages}`)
          const page = await doc.getPage(i)
          const base = page.getViewport({ scale: 1 })
          if (clampRenderScale(base.width, base.height, scale) < scale) clamped = true
          blobs.push(await renderPageToBlob(doc, i, scale, mime, 0.92))
        }
        // Name from the actual encoded type: where WebP encoding is
        // unsupported the canvas returns PNG bytes, which must not ship
        // under a .webp name (M15).
        const actualMime = blobs[0]?.type || mime
        const ext = EXT_BY_MIME[actualMime] ?? 'png'
        const notes: string[] = []
        if (actualMime !== mime) {
          notes.push(`This browser cannot encode ${format.toUpperCase()}, so pages were saved as ${ext.toUpperCase()} instead.`)
        }
        if (clamped) {
          notes.push('Some pages were rendered below the requested DPI to stay within browser canvas limits.')
        }
        if (blobs.length === 1) {
          return {
            filename: outputName(file.name, 'p1', ext),
            bytes: null,
            blob: blobs[0],
            note: notes.join(' ') || undefined,
          }
        }
        const zipBlob = await zipEntries(
          blobs.map((b, i) => ({ name: outputName(file.name, `p${i + 1}`, ext), data: b })),
        )
        return {
          filename: outputName(file.name, 'pages', 'zip'),
          bytes: null,
          blob: zipBlob,
          note: `${doc.numPages} pages rendered at ${formatBytes(blobs.reduce((s, b) => s + b.size, 0))} total. ${notes.join(' ')}`.trim(),
        }
      } finally {
        await doc.destroy().catch(() => {})
      }
    })

  return (
    <ToolLayout title="PDF to Images" description="Render each PDF page as an image file.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              {loadError && <ErrorNote message={loadError} />}
              {!!numPages && (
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
              <Button onClick={doRun} loading={running} disabled={!!loadError}>
                Convert to {format.toUpperCase()}
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
