import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs, canvasToJpegBytes, formatBytes, PDFDocument, downloadBlob } from '../lib/pdf'

export default function CompressTool() {
  const [file, setFile] = useState<File | null>(null)
  const [preset, setPreset] = useState<'low' | 'medium' | 'high'>('medium')
  const [targetMb, setTargetMb] = useState('')
  const { running, progress, error, result, run, reset } = useToolRun()

  const presets = { low: 0.8, medium: 0.6, high: 0.35 } as const

  const compressOnce = async (bytes: ArrayBuffer, quality: number): Promise<Uint8Array> => {
    const doc = await loadPdfJs(bytes)
    const out = await PDFDocument.create()
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const viewport = page.getViewport({ scale: 1.4 })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: ctx, viewport }).promise
      const jpeg = await canvasToJpegBytes(canvas, quality)
      const img = await out.embedJpg(jpeg)
      const pdfPage = out.addPage([viewport.width / 1.4, viewport.height / 1.4])
      pdfPage.drawImage(img, {
        x: 0,
        y: 0,
        width: viewport.width / 1.4,
        height: viewport.height / 1.4,
      })
    }
    return await out.save({ useObjectStreams: true })
  }

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = await readBytes(file)
      let quality = presets[preset]

      if (targetMb) {
        const target = Number(targetMb) * 1024 * 1024
        if (!target) throw new Error('Target size must be a number (MB).')
        // Binary search on quality for target size.
        let lo = 0.15
        let hi = 0.85
        let best: Uint8Array | null = null
        setProgress('Estimating size...')
        for (let iter = 0; iter < 5; iter++) {
          const q = (lo + hi) / 2
          const attempt = await compressOnce(bytes, q)
          if (attempt.length <= target) {
            best = attempt
            lo = q
          } else {
            hi = q
          }
          setProgress(`Pass ${iter + 1}: ${formatBytes(attempt.length)}`)
        }
        if (!best) throw new Error('Could not reach that size without making the text unreadable.')
        return {
          filename: 'compressed.pdf',
          bytes: best,
          note: `${formatBytes(file.size)} → ${formatBytes(best.length)} at quality ${(lo * 100).toFixed(0)}%`,
        }
      }

      setProgress('Re-encoding pages...')
      const out = await compressOnce(bytes, quality)
      return {
        filename: 'compressed.pdf',
        bytes: out,
        note: `${formatBytes(file.size)} → ${formatBytes(out.length)}`,
      }
    })

  return (
    <ToolLayout
      title="Compress PDF"
      description="Re-encodes pages as JPEG to shrink the file. Best for scans and image-heavy PDFs."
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
              <Field label="Quality preset">
                <Segmented
                  value={preset}
                  onChange={setPreset}
                  options={[
                    { value: 'low', label: 'Best quality' },
                    { value: 'medium', label: 'Balanced' },
                    { value: 'high', label: 'Smallest' },
                  ]}
                />
              </Field>
              <Field label="Or target size (MB, overrides preset)">
                <input
                  type="number"
                  step="0.1"
                  min="0.1"
                  placeholder="e.g. 1.0"
                  value={targetMb}
                  onChange={(e) => setTargetMb(e.target.value)}
                  className="w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm focus:border-accent focus:outline-none"
                />
              </Field>
              {progress && <p className="animate-pulse-soft text-sm text-accent">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Compress
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
