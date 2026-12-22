import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs, downloadBlob } from '../lib/pdf'
import { zipAndDownload } from '../lib/zip'

export default function ExtractImagesTool() {
  const [file, setFile] = useState<File | null>(null)
  const { running, progress, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Scanning for images...')
      const bytes = await readBytes(file)
      const doc = await loadPdfJs(bytes)
      const seen = new Set<string>()
      const found: { name: string; blob: Blob }[] = []
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i)
        const ops = await page.getOperatorList()
        for (let j = 0; j < ops.fnArray.length; j++) {
          if (ops.fnArray[j] !== 85) continue // paintImageXObject
          const name = ops.argsArray[j][0]
          if (typeof name !== 'string' || seen.has(name)) continue
          seen.add(name)
          try {
            const img = await new Promise<any>((resolve, reject) => {
              const obj = (page as any).objs.get(name) ?? (page as any).commonObjs.get(name)
              if (obj) return resolve(obj)
              ;(page as any).objs.get(name, (o: any) => resolve(o))
              setTimeout(() => reject(new Error('timeout')), 5000)
            })
            const bitmap: ImageBitmap | HTMLCanvasElement | undefined =
              img.bitmap ?? img.canvas
            if (bitmap) {
              const blob = await new Promise<Blob | null>((r) => {
                const b = bitmap as ImageBitmap & { convertToBlob?: (o?: { type: string }) => Promise<Blob> }
                if (typeof b.convertToBlob === 'function') b.convertToBlob({ type: 'image/png' }).then(r)
                else (bitmap as HTMLCanvasElement).toBlob(r, 'image/png')
              })
              if (blob) found.push({ name: `img-p${i}-${found.length + 1}.png`, blob })
            } else if (img.data && img.width && img.height) {
              // raw RGBA buffer
              const canvas = document.createElement('canvas')
              canvas.width = img.width
              canvas.height = img.height
              const ctx = canvas.getContext('2d')!
              const imageData = ctx.createImageData(img.width, img.height)
              imageData.data.set(img.data)
              ctx.putImageData(imageData, 0, 0)
              const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'))
              if (blob) found.push({ name: `img-p${i}-${found.length + 1}.png`, blob })
            }
          } catch {
            // skip unreadable image
          }
        }
        setProgress(`Page ${i} / ${doc.numPages}`)
      }
      if (!found.length) throw new Error('No extractable images found (they may be vector graphics).')
      if (found.length === 1) {
        return { filename: found[0].name, bytes: null, blob: found[0].blob }
      }
      const zipBlob = await zipAndDownload(found.map((f) => ({ name: f.name, data: f.blob })), 'images.zip')
      return { filename: 'images.zip', bytes: null, blob: zipBlob, note: `${found.length} images extracted.` }
    })

  return (
    <ToolLayout title="Extract Images" description="Pull embedded raster images out of a PDF.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Extract images
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
