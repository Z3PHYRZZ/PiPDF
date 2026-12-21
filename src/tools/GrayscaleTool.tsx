import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs, canvasToJpegBytes, formatBytes, PDFDocument } from '../lib/pdf'

export default function GrayscaleTool() {
  const [file, setFile] = useState<File | null>(null)
  const { running, progress, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Rendering pages...')
      const bytes = await readBytes(file)
      const doc = await loadPdfJs(bytes)
      const out = await PDFDocument.create()
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i)
        const viewport = page.getViewport({ scale: 1.5 })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        await page.render({ canvasContext: ctx, viewport }).promise
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const px = data.data
        for (let p = 0; p < px.length; p += 4) {
          const g = (px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114) | 0
          px[p] = px[p + 1] = px[p + 2] = g
        }
        ctx.putImageData(data, 0, 0)
        const jpeg = await canvasToJpegBytes(canvas, 0.85)
        const img = await out.embedJpg(jpeg)
        const pdfPage = out.addPage([viewport.width / 1.5, viewport.height / 1.5])
        pdfPage.drawImage(img, { x: 0, y: 0, width: viewport.width / 1.5, height: viewport.height / 1.5 })
        setProgress(`Page ${i} / ${doc.numPages}`)
      }
      const saved = await out.save({ useObjectStreams: true })
      return {
        filename: 'grayscale.pdf',
        bytes: saved,
        note: `${formatBytes(file.size)} → ${formatBytes(saved.length)}`,
      }
    })

  return (
    <ToolLayout
      title="PDF to Grayscale"
      description="Turns every page black and white. Note: output is rasterized pages, like a scan."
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
              {progress && <p className="animate-pulse-soft text-sm text-[#9a3a0a]">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Convert to grayscale
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
